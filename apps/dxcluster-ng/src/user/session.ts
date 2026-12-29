/**
 * File Name session.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Part of : User session
 * Purpose : One connection: login, greeting and the prompt.
 *
 * A user (or a node) connecting by telnet or AX.25: login, then the command
 * loop. Node calls are handed to a NodeLink after the login.
 */
import type { Channel } from '../channel';
import type { Cluster, LocalUser } from '../node';
import { Store, User, NODE_SORTS } from '../db';
import { bus } from '../bus';
import { LoginLimit, LOCKED_OUT, hostOf } from '@na7kr/packet-common/dist/access';
import { parseFilters, FilterSet } from '../filter';
import { NodeLink } from '../links';
import { SOFTWARE, VERSION } from '../protocol';
import { cldate, ztime, isCallsign, uptime } from '../util';
import { runCommand } from './commands';

/** One user who is logged in. */
export class UserSession implements LocalUser {
  call = '';
  here = true;
  filters: FilterSet = {};
  /** effective privilege for this login (0 when a privileged user came in without a password) */
  priv = 0;
  quitting = false;
  /** lines waiting while the user is in the middle of typing a multi-line message */
  private held: string[] = [];
  holding = false;
  readonly connectedAt = Date.now();
  readonly addr: string;

  constructor(readonly node: Cluster, readonly channel: Channel, addr: string) { this.addr = addr; }

  /** The user as the database has them now. */
  user(): User { return this.node.store.getUser(this.call) ?? this.node.store.ensureUser(this.call); }

  /** Columns on the screen. */
  get width() { return 80; }

  /** One line to the user. */
  writeLine(s = '') { this.channel.writeLine(s); }

  /** A spot or another line of traffic. It waits while the user types a message or a password. */
  deliver(_kind: string, text: string) {
    if (this.holding) { this.held.push(text); return; }
    this.channel.writeLine(text);
  }

  /** The typing is done: show what waited. */
  releaseHeld() {
    this.holding = false;
    for (const l of this.held.splice(0)) this.channel.writeLine(l);
  }

  /** The prompt. Logging programs look for its form, so keep it as DXSpider has it. */
  prompt() {
    const u = this.user();
    if (!Store.flag(u, 'prompt')) return;
    const call = this.here ? this.call : `(${this.call})`;
    const now = Date.now();
    this.channel.write(`${call} de ${this.node.call} ${cldate(now)} ${ztime(now)} dxspider >\n`);
  }

  /** Read a line from the user (for multi-line commands like SEND). */
  readLine(timeoutMs = 0) { return this.channel.readLine(timeoutMs); }
}

/** Wrong passwords at the login and after SYSOP, by address. */
export const wrong = new LoginLimit();

/**
 * Run one inbound connection to completion.
 * authed: the privilege of a web console sign-in (no password asked), or false
 */
export async function runInbound(node: Cluster, ch: Channel, addr: string, presetCall = '', authed: number | false = false) {
  const cfg = node.cfg;
  let call = presetCall.toUpperCase();
  ch.setState('login');
  if (!call) {
    ch.writeLine(`Hello, this is ${node.call} running ${SOFTWARE} ${VERSION}`);
    for (let tries = 0; tries < 3 && !call; tries++) {
      ch.write('login: ');
      const l = await ch.readLine(120_000);
      if (l === null) { ch.disconnect(); return; }
      const c = l.trim().toUpperCase();
      if (isCallsign(c)) call = c;
      else if (c) ch.writeLine(`Sorry, ${c} is an invalid callsign`);
    }
    if (!call) { ch.disconnect(); return; }
  }
  if (call === node.call) { ch.writeLine(`You cannot log in as this node's own callsign (${call}).`); ch.disconnect(); return; }

  const existing = node.store.getUser(call);
  if (existing?.lockout) {
    bus.warn('login', `${call} is locked out (from ${addr})`);
    ch.writeLine('Sorry, you are not allowed to connect here.');
    ch.disconnect();
    return;
  }

  // ---- a partner node
  if (existing && NODE_SORTS.has(existing.sort) && authed === false) {
    const partner = cfg.partners.find(p => p.call === call);
    if (partner && !partner.enabled) { ch.writeLine('Link disabled.'); ch.disconnect(); return; }
    if (node.links.has(call)) { bus.warn('link', `${call} connected again; dropping the old link`); node.links.get(call)!.close(); }
    const connId = node.store.logConnect(call, 'node', addr);
    ch.call = call;
    const link = new NodeLink(node, ch, call, false, partner);
    await link.run();
    node.store.logDisconnect(connId);
    return;
  }

  if (!existing && !cfg.telnet.allowNewUsers) {
    ch.writeLine('Sorry, this node only accepts registered users.');
    ch.disconnect();
    return;
  }
  if (node.locals.size >= cfg.limits.maxUsers) { ch.writeLine('Sorry, the node is full. Try again later.'); ch.disconnect(); return; }

  // the callsign is enough on the radio (a password could be heard there) and through a packet node we trust
  const needPassword = cfg.telnet.requirePassword && authed === false && ch.kind === 'telnet' && !(cfg.telnet.trustedHosts ?? []).includes(hostOf(addr));
  const lock = LoginLimit.key(addr, call, ch.kind === 'telnet');

  // ---- password. Like DXSpider: logging programs only send the call, so by default nobody is asked for one.
  // Privileged users then start at privilege 0 and type SYSOP (password) to get their privilege.
  // With "users must have a password" on, everyone on telnet is asked at login.
  let priv = existing?.priv ?? 0;
  if (authed !== false) {
    priv = authed; // signed in to the web console already
  } else if (existing?.password && needPassword) {
    if (wrong.blocked(lock)) { ch.writeLine(LOCKED_OUT); ch.disconnect(); return; }
    ch.write('password: ');
    ch.echo(false);
    const pw = await ch.readLine(120_000);
    ch.echo(true);
    ch.writeLine();
    if (pw === null) { ch.disconnect(); return; }
    // counted before the check, for those that come during it
    const may = !wrong.blocked(lock);
    if (may) wrong.fail(lock);
    if (!may || !await node.store.signIn(call, existing.password, pw.trim())) {
      bus.warn('login', `wrong password for ${call} from ${addr}`);
      await new Promise(r => setTimeout(r, 1500));
      ch.writeLine('Sorry, wrong password.');
      ch.disconnect();
      return;
    }
    wrong.ok(lock);
  } else {
    if (needPassword) { ch.writeLine('Ask the sysop to set a password for you.'); ch.disconnect(); return; }
    if (priv > 0) priv = 0; // SYSOP raises it again with the password
  }

  // one login per call: the newer one wins (DXSpider $bumpexisting)
  const old = node.locals.get(call) as UserSession | undefined;
  if (old) { old.writeLine('*** You have been connected again elsewhere; this session is closing.'); old.quitting = true; old.channel.disconnect(); node.userLoggedOut(old); }

  const s = new UserSession(node, ch, addr);
  s.call = call;
  s.priv = priv;
  ch.call = call;
  ch.setState('user');
  const u = node.loginUser(call);
  node.store.updateUser(call, { last_in: Date.now(), logins: u.logins + 1 });
  s.filters = parseFilters(u.filters);
  s.here = Store.flag(u, 'here');
  const connId = node.store.logConnect(call, ch.kind === 'telnet' ? 'telnet' : 'ax25', addr);

  // ---- greeting, like DXSpider's
  const users = [...node.route.values()].reduce((a, n) => a + n.users.size, 0) + 1;
  ch.writeLine(`Hello ${u.name || call}, this is ${node.call} in ${cfg.node.qth}`);
  ch.writeLine(`running ${SOFTWARE} ${VERSION}`);
  ch.writeLine('Capabilities: ve7cc rbn'); // DXSpider says this; CC User looks for it
  ch.writeLine();
  ch.writeLine(`Cluster: ${node.route.size} nodes, ${node.locals.size + 1} local / ${users} total users  Uptime ${uptime(Date.now() - node.startedAt)}`);
  ch.writeLine();
  const motd = cfg.node.motd.replace(/\$C/g, node.call).replace(/\$N/g, u.name || call).replace(/\$U/g, call);
  if (motd.trim()) { for (const l of motd.split('\n')) ch.writeLine(l); ch.writeLine(); }
  if (!u.name) ch.writeLine('Please enter your name with  set/name <your name>');
  if (!u.qth) ch.writeLine('Please enter your QTH with  set/qth <your town>');
  if (!u.qra) ch.writeLine('Please enter your locator with  set/qra <locator>');
  const unread = node.store.unreadFor(call);
  if (unread) ch.writeLine(`You have ${unread} new message${unread > 1 ? 's' : ''}; type READ to read ${unread > 1 ? 'them' : 'it'}.`);
  node.userLoggedIn(s, addr);
  s.prompt();

  const idle = cfg.limits.idleTimeoutMin * 60_000;
  try {
    while (!s.quitting) {
      const line = await ch.readLine(idle);
      if (line === null) break;
      const t = line.trim();
      if (!t) { s.prompt(); continue; }
      try {
        await runCommand(s, t);
      } catch (e) {
        bus.error('cmd', `${call}: ${t}: ${(e as Error).stack}`);
        s.writeLine(`Sorry, that command failed: ${(e as Error).message}`);
      }
      if (!s.quitting) s.prompt();
    }
  } finally {
    node.userLoggedOut(s);
    node.store.updateUser(call, { last_out: Date.now() });
    node.store.logDisconnect(connId);
    ch.disconnect();
  }
}
