/**
 * File Name chat.ts
 * NA7KR Packet Suite - Chat-NG
 * Copyright (c) 2026 NA7KR
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */
/*
 * Part of : Program core
 * Purpose : The chat itself: who is on, topics, and what chat servers say to each other.
 *
 * The chat server: users, topics, other chat nodes, and the BPQ Chat
 * node-to-node protocol, so Chat-NG links with LinBPQ / BPQ32 chat servers.
 *
 * Link protocol (version 1). Every frame is one line: Ctrl-A, a type letter,
 * then fields separated by spaces ("node", "user", "to" are callsigns):
 *   ^AD<node> <user> <text>        text for a topic
 *   ^AI<node> <user> <name> <qth>  user changed name / QTH
 *   ^AJ<node> <user> <name> <qth>  user joined
 *   ^AL<node> <user> <name> <qth>  user left
 *   ^AN<node> <node2> <alias> [v]  node2 is reachable through node
 *   ^AQ<node> <node2>              node2 is gone
 *   ^AS<node> <from> <to> <text>   text for one user
 *   ^AT<node> <user> <topic>       user changed topic
 *   ^AK<node> <peer> <version>     keepalive (answered with R)
 *   ^AP<node> <peer> / ^AR...      poll / poll response
 * Link set-up: the caller reaches the other chat server, which sends its
 * "[BPQChatServer-x]" line; the caller sends *RTL and gets OK.
 */
import { EventEmitter } from 'node:events';
import { bus } from './bus';
import { Store, User, UserFlags } from './store';
import { ConfigStore, ChatLink, expand } from './config';
import type { LinkCircuit } from './link';

export const SOFTWARE = 'Chat-NG';
export const VERSION = '0.1.0';
/** our version as other chat nodes see it (no spaces) */
export const LINK_VERSION = `ChatNG-${VERSION}`;
export const FMT = '\x01';
export const DEFAULT_TOPIC = 'General';

/** Something that happened, as every member gets it. */
export type ChatEvent =
  | { type: 'text'; ts: number; call: string; node: string; name: string; topic: string; text: string; to?: string }
  | { type: 'join'; ts: number; call: string; node: string; name: string; qth: string; topic: string }
  | { type: 'leave'; ts: number; call: string; node: string; name: string; topic: string }
  | { type: 'topic'; ts: number; call: string; node: string; name: string; topic: string; left: string }
  | { type: 'info'; ts: number; text: string };

/** Someone on this chat server: a telnet session or a web page. */
export interface Member {
  readonly call: string;
  readonly kind: 'telnet' | 'web';
  readonly from: string;
  user: ChatUser | null;
  /** the stored user (flags, name, QTH) */
  readonly account: User;
  deliver(e: ChatEvent): void;
  close(reason: string): void;
}

/** Someone on the chat, here or at another chat server. */
export interface ChatUser {
  call: string;
  /** the chat node they are on (ours for local users) */
  node: string;
  name: string;
  qth: string;
  topic: string;
  /** local users */
  member?: Member;
  /** users on other nodes: the link they are reached through */
  via?: LinkCircuit;
  since: number;
  lastMsg: number;
}

/** Another chat server we can reach, and the link it is behind. */
export interface ChatNode { call: string; alias: string; version: string; via: LinkCircuit; since: number }

/** How a link we set up is doing. `delay` counts the rounds until the next try. */
export interface LinkState { state: 'idle' | 'setup' | 'up' | 'failed'; delay: number; lastError: string; since: number }

/** Lines from telnet and links arrive as latin1 bytes: make them text (UTF-8 if they are, else Windows-1252-ish latin1). */
export function fromWire(s: string): string {
  const b = Buffer.from(s, 'latin1');
  const t = b.toString('utf8');
  return t.includes('�') ? s : t;
}
/** Text out to telnet and links as UTF-8 bytes (the channel writes latin1 chars as bytes). */
export function toWire(s: string): string { return Buffer.from(s, 'utf8').toString('latin1'); }

const key = (call: string, node: string) => `${call.toUpperCase()}@${node.toUpperCase()}`;
const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
/** fields in link frames are separated by spaces: names travel as one word */
const oneWord = (s: string, dflt: string) => (String(s ?? '').trim().replace(/\s+/g, '_') || dflt).slice(0, 30);

/** The one object everything else works with. What BPQ does is the rule here: other chat servers count on it. */
export class ChatServer extends EventEmitter {
  readonly users = new Map<string, ChatUser>();
  readonly nodes = new Map<string, ChatNode>();
  readonly circuits = new Set<LinkCircuit>();
  readonly members = new Set<Member>();
  readonly linkState = new Map<string, LinkState>();
  readonly startedAt = Date.now();
  shuttingDown = false;
  /** the Stats page's log (set by main) */
  stats: import('./stats').ChatStats | null = null;
  /** set by main: start an outgoing link */
  dial: (link: ChatLink) => void = () => {};
  private dups = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private ticks = 0;
  private closeLinksAt = 0;

  constructor(readonly conf: ConfigStore, readonly store: Store) { super(); this.setMaxListeners(100); }

  /** The settings as they are now. */
  get cfg() { return this.conf.cfg; }
  /** Our own callsign. */
  get call() { return this.cfg.chat.call.toUpperCase(); }
  /** Our NET/ROM alias. */
  get alias() { return this.cfg.chat.alias.toUpperCase(); }
  /** The sysop's call. */
  get sysop() { return this.cfg.chat.sysopCall.toUpperCase() || Store.base(this.call); }

  /** Begin the round of every 10 seconds. */
  start() {
    this.timer = setInterval(() => this.tick(), 10_000);
    this.timer.unref();
  }

  /** Say goodbye to the members and close the links. */
  stop() {
    this.shuttingDown = true;
    if (this.timer) clearInterval(this.timer);
    for (const m of [...this.members]) m.close('The chat server is shutting down. 73!');
    for (const c of [...this.circuits]) c.close('shutting down');
  }

  /** Tell the web pages that something is different. */
  changed() { bus.emit('chat:changed'); }

  // ---------------------------------------------------------------- lookups

  /** A user by call; with a node, only at that one. */
  findUser(call: string, node?: string): ChatUser | undefined {
    if (node) return this.users.get(key(call, node));
    for (const u of this.users.values()) if (same(u.call, call)) return u;
    return undefined;
  }

  /** The alias of a chat server, or its call when we do not know it. */
  nodeAlias(call: string) { return same(call, this.call) ? this.alias : this.nodes.get(call.toUpperCase())?.alias ?? call; }

  /** Is anyone reached through this link in `topic`? (Only then does topic text go down it, as in BPQ.) */
  private topicOn(c: LinkCircuit, topic: string) {
    for (const u of this.users.values()) if (u.via === c && same(u.topic, topic)) return true;
    return false;
  }

  /** Every topic in use, with its users. */
  topics(): Map<string, ChatUser[]> {
    const m = new Map<string, ChatUser[]>();
    for (const u of this.users.values()) {
      const k = [...m.keys()].find(t => same(t, u.topic)) ?? u.topic;
      m.set(k, [...(m.get(k) ?? []), u]);
    }
    return m;
  }

  /** Users sorted: local first, then by call. */
  userList(): ChatUser[] {
    return [...this.users.values()].sort((a, b) => (a.via ? 1 : 0) - (b.via ? 1 : 0) || a.call.localeCompare(b.call));
  }

  // ---------------------------------------------------------------- local delivery

  /** The time. */
  private now() { return Date.now(); }

  /** To local members: everyone ('all'), the user's topic ('topic'), or one call. The sender sees it only with Echo on. */
  private tell(from: ChatUser, e: ChatEvent, who: 'all' | 'topic' | string, topic = from.topic) {
    for (const m of this.members) {
      const u = m.user;
      if (!u) continue;
      // telnet users see their own text only with Echo on; the web page always shows it
      if (u === from && m.kind === 'telnet' && !m.account.flags.echo && e.type !== 'join') continue;
      if (u === from && e.type === 'join') continue;
      if (who === 'topic' && !same(u.topic, topic)) continue;
      if (who !== 'all' && who !== 'topic' && !same(u.call, who)) continue;
      try { m.deliver(e); } catch (err) { bus.error('chat', `deliver to ${m.call}: ${(err as Error).message}`); }
    }
    this.emit('event', e);
  }

  /** A line for one member only. */
  info(m: Member, text: string) { m.deliver({ type: 'info', ts: this.now(), text }); }

  /** Remember a line for /HISTORY and count it. */
  private history(u: ChatUser, text: string) {
    this.store.addHistory({ ts: this.now(), call: u.call, node: u.node, topic: u.topic, text }, this.cfg.chat.historyHours);
    this.stats?.said(u.call, u.node, u.topic);
  }

  // ---------------------------------------------------------------- link output

  /** A frame to every link that is up. */
  private sendAll(line: string, except?: LinkCircuit) {
    for (const c of this.circuits) if (c.state === 'up' && c !== except) c.send(line);
  }

  /** Relay a frame to every other link that does not lead back to its node. */
  private echo(from: LinkCircuit, node: string, line: string) {
    for (const c of this.circuits) if (c !== from && c.state === 'up' && !c.nodes.has(node.toUpperCase())) c.send(line);
  }

  /** The frame that says a user joined (J), left (L) or changed name or QTH (I). */
  private userFrame(kind: 'J' | 'L' | 'I', u: ChatUser) { return `${FMT}${kind}${u.node} ${u.call} ${oneWord(u.name, '?_name')} ${u.qth.trim() || '?'}`; }

  // ---------------------------------------------------------------- local users

  /** A member joins: true, or a reason they cannot. */
  join(m: Member): true | string {
    const call = Store.base(m.call);
    const other = this.findUser(call);
    if (other) {
      if (other.via) return '*** Already connected at another node.';
      // signed in again here (another tab, a new telnet): the old session goes
      if (other.member && other.member !== m) { other.member.user = null; other.member.close('*** You connected again elsewhere - this session is closed.'); this.members.delete(other.member); }
      this.users.delete(key(other.call, other.node));
    }
    const acct = m.account;
    const u: ChatUser = {
      call, node: this.call, name: acct.name || call, qth: acct.qth || '', topic: acct.topic || DEFAULT_TOPIC,
      member: m, since: this.now(), lastMsg: this.now(),
    };
    this.users.set(key(call, this.call), u);
    m.user = u;
    this.members.add(m);
    this.store.loggedIn(call);
    this.stats?.joined(m, call);
    this.closeLinksAt = 0;
    this.tell(u, { type: 'join', ts: this.now(), call, node: this.call, name: u.name, qth: u.qth, topic: u.topic }, 'all');
    this.sendAll(this.userFrame('J', u));
    if (!same(u.topic, DEFAULT_TOPIC)) this.sendAll(`${FMT}T${this.call} ${u.call} ${u.topic}`);
    bus.info('chat', `${call} joined (${m.kind} ${m.from}), topic ${u.topic}`);
    this.changed();
    return true;
  }

  /** A member goes. Their topic is remembered; the links close a little later when nobody is left. */
  leave(m: Member) {
    this.members.delete(m);
    this.stats?.left(m);
    const u = m.user;
    m.user = null;
    if (!u || this.users.get(key(u.call, u.node)) !== u) return;
    this.users.delete(key(u.call, u.node));
    this.store.updateUser(u.call, { topic: same(u.topic, DEFAULT_TOPIC) ? '' : u.topic });
    this.tell(u, { type: 'leave', ts: this.now(), call: u.call, node: u.node, name: u.name, topic: u.topic }, 'all');
    this.sendAll(this.userFrame('L', u));
    bus.info('chat', `${u.call} left`);
    if (!this.users.size) this.closeLinksAt = this.now() + 20_000;
    this.changed();
  }

  /** Text from a local user to their topic. */
  say(m: Member, raw: string) {
    const u = m.user;
    const text = raw.replace(/[\x00-\x08\x0a-\x1f]/g, '').slice(0, 2000);
    if (!u || !text.trim()) return;
    u.lastMsg = this.now();
    this.tell(u, { type: 'text', ts: this.now(), call: u.call, node: u.node, name: u.name, topic: u.topic, text }, 'topic');
    this.history(u, text);
    for (const c of this.circuits) if (c.state === 'up' && this.topicOn(c, u.topic)) c.send(`${FMT}D${this.call} ${u.call} ${text}`);
  }

  /** /S CALL text */
  sendTo(m: Member, to: string, raw: string): string | null {
    const u = m.user;
    if (!u) return null;
    const text = raw.replace(/[\x00-\x08\x0a-\x1f]/g, '').slice(0, 2000);
    const su = this.findUser(to);
    if (!su) return '*** That user is not logged in.';
    u.lastMsg = this.now();
    const e: ChatEvent = { type: 'text', ts: this.now(), call: u.call, node: u.node, name: u.name, topic: u.topic, text, to: su.call };
    if (su.member) { su.member.deliver(e); this.emit('event', e); }
    else su.via?.send(`${FMT}S${this.call} ${u.call} ${su.call} ${text}`);
    if (m.kind === 'web' || m.account.flags.echo) m.deliver(e);
    return null;
  }

  /** A local user goes to another topic; false when they were there already. */
  setTopic(m: Member, topic: string): boolean {
    const u = m.user;
    const t = topic.trim().split(/\s+/)[0]?.slice(0, 30);
    if (!u || !t || same(u.topic, t)) return false;
    this.changeTopic(u, t);
    this.sendAll(`${FMT}T${this.call} ${u.call} ${u.topic}`);
    return true;
  }

  /** Move a user, and tell both topics. */
  private changeTopic(u: ChatUser, t: string) {
    const old = u.topic;
    this.tell(u, { type: 'text', ts: this.now(), call: u.call, node: u.node, name: u.name, topic: old, text: `*** Left Topic: ${old}` }, 'topic', old);
    // join an existing topic with its spelling
    u.topic = [...this.topics().keys()].find(x => same(x, t)) ?? t;
    this.tell(u, { type: 'text', ts: this.now(), call: u.call, node: u.node, name: u.name, topic: u.topic, text: `*** Joined Topic: ${u.topic}` }, 'topic');
    this.emit('event', { type: 'topic', ts: this.now(), call: u.call, node: u.node, name: u.name, topic: u.topic, left: old });
    this.changed();
  }

  /** A local user has another name. */
  setName(m: Member, name: string) {
    const u = m.user;
    if (!u) return;
    u.name = name.trim().slice(0, 30);
    this.store.updateUser(u.call, { name: u.name });
    this.sendAll(this.userFrame('I', u));
    this.changed();
  }

  /** A local user has another QTH. */
  setQth(m: Member, qth: string) {
    const u = m.user;
    if (!u) return;
    u.qth = qth.trim().slice(0, 60);
    this.store.updateUser(u.call, { qth: u.qth });
    this.sendAll(this.userFrame('I', u));
    this.changed();
  }

  /** Turn one of the user's switches over; gives its new state. */
  setFlag(m: Member, f: keyof UserFlags): boolean {
    const flags = { ...m.account.flags, [f]: !m.account.flags[f] };
    this.store.updateUser(m.account.call, { flags });
    return flags[f];
  }

  /** /F: bring up the links now. */
  forceLinks() { for (const s of this.linkState.values()) { s.delay = 0; if (s.state === 'failed') s.state = 'idle'; } this.makeLinks(); }

  // ---------------------------------------------------------------- links

  /** The link set up for this callsign, when it is switched on. */
  linkFor(call: string): ChatLink | undefined {
    return this.cfg.links.find(l => l.enabled && same(l.call, call));
  }

  /** The state of a link; made when it is new. */
  state(link: ChatLink): LinkState {
    const k = link.call.toUpperCase();
    let s = this.linkState.get(k);
    if (!s) { s = { state: 'idle', delay: 0, lastError: '', since: 0 }; this.linkState.set(k, s); }
    return s;
  }

  /** Note a new state, and why. */
  setLinkState(link: ChatLink, state: LinkState['state'], err = '') {
    const s = this.state(link);
    s.state = state;
    s.since = this.now();
    if (err) s.lastError = err;
    this.changed();
  }

  /**
   * Is this node reached through another partner already? A link with it would make a loop. When it is known from a
   * link of its own, that link has broken at its side: linkUp() closes it and keeps the new one.
   */
  wouldLoop(call: string): boolean {
    const n = this.nodes.get(call.toUpperCase());
    return !!n && !same(n.via.link.call, call);
  }

  /**
   * A link that reached "OK" (outgoing) or sent *RTL (incoming). Refused when
   * its node is already known through another link (that would make a loop).
   */
  linkUp(c: LinkCircuit, version: string): boolean {
    const call = c.link.call.toUpperCase();
    if (this.wouldLoop(call)) {
      bus.warn('chat', `refusing link with ${call}: already reached through ${this.nodes.get(call)!.via.link.call} (it would make a loop)`);
      return false;
    }
    // a second connect from a node that is already linked: keep the new one
    for (const o of this.circuits) if (o !== c && same(o.link.call, call)) o.close('connected again');
    this.circuits.add(c);
    c.state = 'up';
    c.since = this.now();
    this.setLinkState(c.link, 'up');
    this.state(c.link).delay = 0;
    const node: ChatNode = { call, alias: c.link.alias || call, version: version || '', via: c, since: this.now() };
    this.nodes.set(call, node);
    c.nodes.add(call);
    // tell the other links about the new node
    this.sendAll(`${FMT}N${this.call} ${node.call} ${node.alias}${node.version ? ' ' + node.version : ''}`, c);
    // tell the new node what we know: nodes on other links, then every user and their topic
    for (const n of this.nodes.values()) if (n.via !== c) c.send(`${FMT}N${this.call} ${n.call} ${n.alias}${n.version ? ' ' + n.version : ''}`);
    for (const u of this.users.values()) {
      if (u.via === c) continue;
      c.send(this.userFrame('J', u));
      c.send(`${FMT}T${this.call} ${u.call} ${u.topic}`);
    }
    bus.info('link', `chat link with ${c.link.alias}:${call} is up (${c.outgoing ? 'we called' : 'it called us'})`);
    this.stats?.linkUp(c, call, c.link.alias || call, c.outgoing);
    this.changed();
    return true;
  }

  /** A link went: its users and the nodes behind it are gone; tell everyone. */
  linkDown(c: LinkCircuit, reason: string) {
    const wasUp = c.state === 'up';
    this.circuits.delete(c);
    c.state = 'closed';
    this.stats?.linkDown(c);
    const st = this.state(c.link);
    if (wasUp) this.setLinkState(c.link, 'idle', reason);
    else if (st.state === 'setup' || st.state === 'up') this.setLinkState(c.link, 'failed', reason);
    for (const u of [...this.users.values()]) {
      if (u.via !== c) continue;
      this.users.delete(key(u.call, u.node));
      this.tell(u, { type: 'leave', ts: this.now(), call: u.call, node: u.node, name: u.name, topic: u.topic }, 'all');
      this.sendAll(this.userFrame('L', u));
    }
    for (const n of [...this.nodes.values()]) {
      if (n.via !== c) continue;
      this.nodes.delete(n.call);
      this.sendAll(`${FMT}Q${this.call} ${n.call}`);
    }
    if (wasUp) bus.info('link', `chat link with ${c.link.alias}:${c.link.call} closed (${reason})`);
    if (!this.users.size && !this.closeLinksAt) this.closeLinksAt = this.now() + 20_000;
    this.changed();
  }

  /** Did this user say the same in the last 30 seconds? Then it came to us over two ways. */
  private isDup(call: string, text: string) {
    const now = this.now();
    for (const [k, t] of this.dups) if (now - t > 30_000) this.dups.delete(k);
    const k = `${call.toUpperCase()}|${text.slice(0, 99)}`;
    const seen = this.dups.has(k);
    this.dups.set(k, now);
    return seen;
  }

  /** One line from a linked chat node. */
  linkRx(c: LinkCircuit, rawLine: string) {
    if (rawLine[0] !== FMT || rawLine.length < 3) return;
    let line = fromWire(rawLine).replace(/\t/g, ' ');
    if (/[\x00-\x06\x08-\x1f]/.test(line.slice(1))) { bus.warn('link', `corrupt frame from ${c.link.call} dropped`); return; }
    line = line.replace(/\r$/, '');
    const kind = line[1];
    const body = line.slice(2);
    const sp1 = body.indexOf(' ');
    if (sp1 < 0) return;
    const ncall = body.slice(0, sp1).toUpperCase();
    const rest = body.slice(sp1 + 1);
    const sp2 = rest.indexOf(' ');
    const ucall = (sp2 < 0 ? rest : rest.slice(0, sp2)).toUpperCase();
    const f1 = sp2 < 0 ? '' : rest.slice(sp2 + 1);
    // frames from nodes we do not know, or from ourselves (a loop), are dropped
    const node = this.nodes.get(ncall);
    if (!node || ncall === this.call) {
      if (kind === 'K' || kind === 'P') { /* still answer below */ } else return;
    }
    c.lastRx = this.now();
    const now = this.now();

    switch (kind) {
      case 'D': {
        if (this.isDup(ucall, f1)) return;
        const u = this.findUser(ucall, ncall);
        if (!u) return;
        u.lastMsg = now;
        this.tell(u, { type: 'text', ts: now, call: u.call, node: u.node, name: u.name, topic: u.topic, text: f1 }, 'topic');
        this.history(u, f1);
        for (const o of this.circuits) if (o !== c && o.state === 'up' && !o.nodes.has(ncall) && this.topicOn(o, u.topic)) o.send(line);
        return;
      }
      case 'I': {
        const u = this.findUser(ucall, ncall);
        if (!u) return;
        const [name, ...q] = f1.split(' ');
        const qth = q.join(' ');
        if (u.name === name && u.qth === qth) return;
        this.echo(c, ncall, line);
        u.name = name; u.qth = qth;
        this.changed();
        return;
      }
      case 'J': {
        if (this.findUser(ucall, ncall)) return;
        if (!this.nodes.has(ncall)) return;
        this.echo(c, ncall, line);
        const [name, ...q] = f1.split(' ');
        const u: ChatUser = { call: ucall, node: ncall, name: name || ucall, qth: q.join(' '), topic: DEFAULT_TOPIC, via: c, since: now, lastMsg: now };
        this.users.set(key(ucall, ncall), u);
        this.closeLinksAt = 0;
        this.tell(u, { type: 'join', ts: now, call: u.call, node: u.node, name: u.name, qth: u.qth, topic: u.topic }, 'all');
        this.changed();
        return;
      }
      case 'L': {
        const u = this.findUser(ucall, ncall);
        if (!u) return;
        this.echo(c, ncall, line);
        this.users.delete(key(u.call, u.node));
        this.tell(u, { type: 'leave', ts: now, call: u.call, node: u.node, name: u.name, topic: u.topic }, 'all');
        if (!this.users.size) this.closeLinksAt = now + 20_000;
        this.changed();
        return;
      }
      case 'N': {
        if (this.nodes.has(ucall) || ucall === this.call) { const n = this.nodes.get(ucall); if (n) n.since = Math.max(n.since, now - 4000); return; }
        const [alias, version] = f1.split(' ');
        this.nodes.set(ucall, { call: ucall, alias: alias || ucall, version: version || '', via: c, since: now });
        c.nodes.add(ucall);
        this.echo(c, ncall, line);
        this.changed();
        return;
      }
      case 'Q': {
        const n = this.nodes.get(ucall);
        if (!n || n.via !== c) return;
        this.nodes.delete(ucall);
        c.nodes.delete(ucall);
        for (const u of [...this.users.values()]) {
          if (!same(u.node, ucall)) continue;
          this.users.delete(key(u.call, u.node));
          this.tell(u, { type: 'leave', ts: now, call: u.call, node: u.node, name: u.name, topic: u.topic }, 'all');
        }
        this.echo(c, ncall, line);
        this.changed();
        return;
      }
      case 'S': {
        const u = this.findUser(ucall, ncall);
        if (!u) return;
        const sp = f1.indexOf(' ');
        if (sp < 0) return;
        const to = f1.slice(0, sp).toUpperCase(), text = f1.slice(sp + 1);
        const su = this.findUser(to);
        if (!su) return;
        if (su.member) {
          const e: ChatEvent = { type: 'text', ts: now, call: u.call, node: u.node, name: u.name, topic: u.topic, text, to: su.call };
          su.member.deliver(e);
          this.emit('event', e);
        } else this.echo(c, ncall, line);
        return;
      }
      case 'T': {
        // BPQ sends its own node call here even for users on other nodes: find the user by call
        const u = this.findUser(ucall, ncall) ?? [...this.users.values()].find(x => x.via === c && same(x.call, ucall));
        const t = f1.trim().split(' ')[0];
        if (!u || !t || same(u.topic, t)) return;
        this.echo(c, ncall, line);
        this.changeTopic(u, t);
        return;
      }
      case 'K': {
        const n = this.nodes.get(ncall);
        if (n && !n.version && f1) { n.version = f1.trim(); this.changed(); }
        c.send(`${FMT}R${this.call} ${c.link.call}`);
        return;
      }
      case 'P':
        c.supportsPolls = now;
        c.send(`${FMT}R${this.call} ${c.link.call}`);
        return;
      case 'R':
        c.supportsPolls = now;
        if (c.pollSent) { c.rtt = Math.round((now - c.pollSent) / 1000); c.pollSent = 0; }
        return;
      default:
        return;
    }
  }

  // ---------------------------------------------------------------- timers

  /** Bring up one link at a time while anyone is on the chat (as BPQ does), with 2 minutes between tries. */
  makeLinks() {
    if (!this.users.size || this.shuttingDown) return;
    for (const l of this.cfg.links) {
      const st = this.state(l);
      if (st.state === 'setup') return;
    }
    for (const l of this.cfg.links) {
      if (!l.enabled || !l.outbound || !l.connect.host) continue;
      const st = this.state(l);
      if (st.state === 'up' || st.state === 'setup') continue;
      if (this.nodes.has(l.call.toUpperCase())) continue; // already reached through another node
      if (st.delay > 0) { st.delay--; continue; }
      st.delay = 12;
      this.setLinkState(l, 'setup');
      this.dial(l);
      return;
    }
  }

  /** Every 10 seconds: idle users, keepalives, polls, and bringing links up or down. */
  private tick() {
    const now = this.now();
    this.ticks++;
    // users: idle limit and keepalives
    for (const m of [...this.members]) {
      const u = m.user;
      if (!u) continue;
      if (this.cfg.chat.idleMin > 0 && now - u.lastMsg > this.cfg.chat.idleMin * 60_000) { m.close('*** Disconnected - Idle time exceeded'); continue; }
      if (m.kind === 'telnet' && m.account.flags.keepalive && now - (m as any).lastSent > 600_000) { this.info(m, 'Chat Keepalive'); (m as any).lastSent = now; }
    }
    // links: one poll after a minute of quiet; no answer in 30 s drops the link
    for (const c of [...this.circuits]) {
      if (c.state !== 'up') continue;
      if (now - c.lastRx > 60_000) {
        if (c.supportsPolls && c.pollSent && now - c.pollSent > 30_000) { c.close(`no poll response for ${Math.round((now - c.pollSent) / 1000)} s`); continue; }
        // it still has time to answer; a partner that never answers polls gets one a minute, to keep the path open
        if (c.pollSent >= c.lastRx && (c.supportsPolls || now - c.pollSent < 60_000)) continue;
        c.pollSent = now;
        c.send(`${FMT}P${this.call} ${c.link.call}`);
      }
    }
    if (this.ticks % 60 === 0) {
      // every 10 minutes: keepalives, which are also polls
      for (const c of this.circuits) if (c.state === 'up') { c.send(`${FMT}K${this.call} ${c.link.call} ${LINK_VERSION}`); c.pollSent ||= now; }
    }
    // nobody on the chat anywhere: close the links (they come back when someone joins)
    if (!this.users.size && this.closeLinksAt && now >= this.closeLinksAt) {
      this.closeLinksAt = 0;
      for (const c of [...this.circuits]) c.close('no users');
    }
    this.makeLinks();
  }

  /** The welcome text for this user. */
  welcome(user: string) { return expand(this.cfg.chat.welcome, this.cfg, user); }
}
