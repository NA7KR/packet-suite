/**
 * File Name node.ts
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
 * Part of : Program core
 * Purpose : The cluster itself: who is here, which nodes there are, and passing traffic on.
 *
 * The cluster node: local users, linked nodes, the routing table, and the
 * spot / announce / talk / WWV / WCY traffic between them.
 */
import { EventEmitter } from 'node:events';
import type { ConfigStore, Config } from './config';
import { Store, User, Spot, NODE_SORTS } from './db';
import { bus } from './bus';
import { cty } from './prefix';
import { passes, parseFilters, FilterItem, FilterSet } from './filter';
import { pc, encode92, pc9xT, NODE_VERSION } from './protocol';
import { baseCall, cldate, ztime, latLonToLocator, locatorToLatLon } from './util';
import type { Channel } from './channel';
import type { NodeLink } from './links';

/** A local user session as the node sees it. */
export interface LocalUser {
  call: string;
  channel: Channel;
  user(): User;
  /** deliver a line of traffic (spot, announce, talk …) to the user */
  deliver(kind: 'dx' | 'ann' | 'talk' | 'wwv' | 'wcy' | 'wx' | 'info', text: string): void;
  here: boolean;
  /** filters, reloaded when the user changes them */
  filters: FilterSet;
}

/** A node of the network with its users, as we heard about it. */
export interface RouteNode {
  call: string;
  version: number;
  here: boolean;
  /** the direct link we heard about it through ('' = us) */
  via: string;
  users: Set<string>;
  /** directly connected nodes of this node (from PC92 C / A) */
  nodes: Set<string>;
  lastid?: number;
  updated: number;
}

/** A spot before it is kept. */
export interface SpotIn {
  freq: number; call: string; comment: string; spotter: string; origin: string; ip?: string; time?: number;
}

/** Did this come from another node, with no hop left (`rawLine` null)? Then it ends here. */
const noHopsLeft = (fromLink: NodeLink | undefined, rawLine: string | null) => !!fromLink && rawLine === null;

/** The one object everything else works with. It also tells the web console what happens, as events. */
export class Cluster extends EventEmitter {
  readonly startedAt = Date.now();
  readonly locals = new Map<string, LocalUser>();
  readonly links = new Map<string, NodeLink>();
  readonly route = new Map<string, RouteNode>();
  /** recently seen PC lines (minus hops) → expiry, to stop broadcast loops */
  private seen = new Map<string, number>();
  private lastSpotBy = new Map<string, number>();
  shuttingDown = false;
  /** set by main.ts so commands can start links */
  connectPartner?: (call: string) => Promise<string>;

  /** Put ourselves in the routing table and start the clean-up every minute. */
  constructor(readonly conf: ConfigStore, readonly store: Store) {
    super();
    this.setMaxListeners(100);
    this.route.set(this.call, this.newNode(this.call, ''));
    setInterval(() => this.housekeep(), 60_000).unref();
  }

  /** The settings as they are now. */
  get cfg(): Config { return this.conf.cfg; }
  /** Our own callsign. */
  get call() { return this.cfg.node.call.toUpperCase(); }
  /** The sysop's call, without SSID. */
  get sysop() { return baseCall(this.cfg.node.sysopCall || this.call); }

  /** An empty entry for the routing table. */
  private newNode(call: string, via: string): RouteNode {
    return { call, version: NODE_VERSION, here: true, via, users: new Set(), nodes: new Set(), updated: Date.now() };
  }

  /** Position of the node, from its locator. */
  get myLatLon(): [number, number] {
    return locatorToLatLon(this.cfg.node.locator) ?? [0, 0];
  }

  // ------------------------------------------------------------ dedupe

  /** true the first time a key is seen (within ttl) */
  fresh(key: string, ttlMs = 3 * 3600_000): boolean {
    const now = Date.now();
    const exp = this.seen.get(key);
    if (exp && exp > now) return false;
    this.seen.set(key, now + ttlMs);
    return true;
  }

  /** As if this key was never seen. */
  forget(key: string) { this.seen.delete(key); }

  /** Every minute: forget what is too old, and every six hours remove old spots. */
  private housekeep() {
    const now = Date.now();
    for (const [k, v] of this.seen) if (v < now) this.seen.delete(k);
    for (const [k, v] of this.lastSpotBy) if (v < now - 3600_000) this.lastSpotBy.delete(k);
    // routes we have not heard about for 2 days and that are not linked any more
    for (const [k, n] of this.route) {
      if (k === this.call || this.links.has(k)) continue;
      if (!this.links.has(n.via) || now - n.updated > 2 * 86400_000) this.route.delete(k);
    }
    const last = Number(this.store.kvGet('purge.last') ?? 0);
    if (now - last > 6 * 3600_000) {
      const n = this.store.purgeSpots(now - this.cfg.spots.keepDays * 86400_000);
      this.store.kvSet('purge.last', String(now));
      if (n) bus.info('node', `purged ${n} old spots`);
    }
  }

  // ------------------------------------------------------------ users and routing

  /** A user came in: tell the other nodes. */
  userLoggedIn(u: LocalUser, addr: string) {
    this.locals.set(u.call, u);
    this.route.get(this.call)!.users.add(u.call);
    bus.info('node', `${u.call} logged in from ${addr}`);
    this.broadcastRoute((link, t) => link.userAdded(u.call, u.here, t));
    this.emit('users');
  }

  /** A user left. Nothing happens for a session that was already replaced by a newer one. */
  userLoggedOut(u: LocalUser) {
    if (this.locals.get(u.call) !== u) return;
    this.locals.delete(u.call);
    this.route.get(this.call)!.users.delete(u.call);
    bus.info('node', `${u.call} logged out`);
    this.broadcastRoute((link, t) => link.userGone(u.call, t));
    this.emit('users');
  }

  /** A link finished its handshake: it now takes part in the traffic. */
  linkUp(link: NodeLink) {
    const old = this.links.get(link.call);
    this.links.set(link.call, link);
    // two links with one node: the new one stays. It is in the list already, so the end of the old one takes nothing along.
    if (old && old !== link) { bus.warn('link', `${link.call} is linked again; closing the old link`); old.close(); }
    const n = this.route.get(link.call) ?? this.newNode(link.call, link.call);
    n.via = link.call;
    n.updated = Date.now();
    this.route.set(link.call, n);
    this.route.get(this.call)!.nodes.add(link.call);
    this.broadcastRoute((l, t) => l.nodeAdded(link.call, link.version, t), link);
    this.emit('links');
  }

  /** A link is gone, and with it every node we only knew through it. */
  linkDown(link: NodeLink) {
    if (this.links.get(link.call) !== link) return;
    this.links.delete(link.call);
    this.route.get(this.call)!.nodes.delete(link.call);
    const gone: string[] = [];
    for (const [k, n] of this.route) if (n.via === link.call && k !== this.call) { this.route.delete(k); gone.push(k); }
    this.broadcastRoute((l, t) => l.nodeGone(link.call, t));
    bus.info('node', `link to ${link.call} down; ${gone.length} node(s) dropped from the routing table`);
    this.emit('links');
  }

  /** One routing event to every link, with a single PC92 time stamp (DXSpider dedupes on origin + stamp). */
  private broadcastRoute(f: (l: NodeLink, t: string) => void, except?: NodeLink) {
    const t = pc9xT();
    for (const l of this.links.values()) if (l !== except && l.ready && !l.isolate) { try { f(l, t); } catch (e) { bus.error('route', String(e)); } }
  }

  /** Learned from a link: a user is at a node. */
  addRouteUser(node: string, user: string, via: string, here = true) {
    if (node === this.call) return;
    const n = this.ensureRouteNode(node, via);
    n.users.add(user.toUpperCase());
    n.here = n.here || here;
    n.updated = Date.now();
  }
  /** Learned from a link: a user left a node. */
  delRouteUser(node: string, user: string) { this.route.get(node)?.users.delete(user.toUpperCase()); }
  /** The node's entry; made when it is new. */
  ensureRouteNode(node: string, via: string, version?: number): RouteNode {
    let n = this.route.get(node);
    if (!n) { n = this.newNode(node, via); this.route.set(node, n); }
    if (version) n.version = version;
    n.updated = Date.now();
    return n;
  }
  /** Learned from a link: a node is gone. Our own partners stay. */
  delRouteNode(node: string) { if (node !== this.call && !this.links.has(node)) this.route.delete(node); }

  /** Where is this user? local, at a node, or unknown. */
  findUser(call: string): { node: string; via: string } | null {
    const c = call.toUpperCase();
    if (this.locals.has(c)) return { node: this.call, via: '' };
    for (const n of this.route.values()) if (n.users.has(c)) return { node: n.call, via: n.via };
    return null;
  }

  /** Everything in the routing table, for SH/CLUSTER, SH/CONF, the web console. */
  routeTable() {
    return [...this.route.values()].map(n => ({
      call: n.call, version: n.version, via: n.via || '(here)', users: [...n.users].sort(), nodes: [...n.nodes].sort(),
      direct: this.links.has(n.call) || n.call === this.call,
    })).sort((a, b) => (a.call === this.call ? -1 : b.call === this.call ? 1 : a.call.localeCompare(b.call)));
  }

  // ------------------------------------------------------------ spots

  /** "DX de" line for one user, as DXSpider prints it. */
  formatDx(s: Spot | SpotIn & { time: number }, user?: User, width = 80): string {
    const clth = 30 + width - 80;
    let comment = (s.comment || '').replace(/\t/g, ' ').slice(0, clth).padEnd(clth);
    let slot1 = '', slot2 = '';
    if (user) {
      const flags = user.flags.split(',');
      const want = (f: string) => flags.includes(f);
      if (want('dxgrid')) {
        const u = this.store.getUser(baseCall(s.call));
        if (u?.qra) slot1 = ' ' + u.qra.slice(0, 4);
        const o = this.store.getUser(baseCall(s.spotter));
        if (o?.qra) slot2 = ' ' + o.qra.slice(0, 4);
      }
      if (!slot1 && (want('dxitu') || want('dxcq'))) {
        const e = cty.lookup(s.call);
        if (e) slot1 = ` ${String(want('dxitu') ? e.itu : e.cq).padStart(2)}`;
      }
      if (!slot2 && (want('dxitu') || want('dxcq'))) {
        const e = cty.lookup(s.spotter);
        if (e) slot2 = ` ${String(want('dxitu') ? e.itu : e.cq).padStart(2)}`;
      }
      if (slot1) comment = comment.slice(0, clth - slot1.length) + slot1;
    }
    let o = `${s.spotter}:`.padEnd(9);
    const qrg = s.freq.toFixed(1).padStart(8);
    if (qrg.length >= 9) while (o.length + qrg.length > 17 && o.endsWith(' ')) o = o.slice(0, -1);
    let front = `DX de ${o} ${qrg}  ${s.call.padEnd(12)}`;
    while (front.length > 38 && front.endsWith('  ')) front = front.slice(0, -1);
    return `${front} ${comment} ${ztime(s.time!)}${slot2}`;
  }

  /**
   * VE7CC / CC User client format (after SET/VE7CC), field for field as DXSpider's VE7CC.pm:
   * CC11^freq^call^date^time^comment^spotter^call dxcc^spotter dxcc^origin^call itu^call cq^spotter itu^spotter cq^
   *      call state^spotter state^call country^spotter country^call grid^spotter grid
   */
  formatCC11(s: { freq: number; call: string; time: number; comment: string; spotter: string; origin: string }): string {
    const a = cty.lookup(s.call), b = cty.lookup(s.spotter);
    const num = (e: typeof a) => (e ? cty.number(e) : 0);
    const name = (e: typeof a) => (e ? `${e.name}-${e.prefix}`.replace(/[\s^]+/g, '-') : '');
    const grid = (c: string) => (this.store.getUser(baseCall(c))?.qra ?? '').slice(0, 4);
    const f = [
      s.freq.toFixed(1), s.call, cldate(s.time), ztime(s.time), (s.comment || '').replace(/\^/g, '~'), s.spotter,
      num(a), num(b), s.origin, a?.itu ?? '', a?.cq ?? '', b?.itu ?? '', b?.cq ?? '', '', '',
      name(a), name(b), grid(s.call), grid(s.spotter),
    ];
    return 'CC11^' + f.join('^');
  }

  /** SH/DX line: "  14025.0 K1ABC       20-Nov-2026 1234Z comment       <G4XYZ>" */
  formatShow(s: Spot, width = 80) {
    const head = `${s.freq.toFixed(1).padStart(9)} ${s.call.padEnd(11)} ${cldate(s.time)} ${ztime(s.time)}`;
    const spotter = `<${s.spotter}>`;
    const w = width - spotter.length - head.length - 4;
    let c = (s.comment || '').replace(/\t+/g, ' ');
    c = c.length > w ? c.slice(0, w) : c.padEnd(w);
    return `${head} ${c}${spotter}`;
  }

  /**
   * A spot from a local user or a link. Returns an error text for a local
   * user when it is refused, otherwise null.
   */
  spot(s: SpotIn, fromLink?: NodeLink, rawLine: string | null = null): string | null {
    const time = s.time ?? Math.floor(Date.now() / 60_000) * 60_000;
    const call = s.call.toUpperCase(), spotter = s.spotter.toUpperCase();
    if (!(s.freq > 0)) return 'Invalid frequency';
    // the exact same spot (same minute, call, freq, spotter) is a dupe from any route
    const key = `spot|${call}|${Math.round(s.freq)}|${spotter}|${Math.floor(time / 60_000)}`;
    if (!this.fresh(key, 26 * 3600_000)) return 'Duplicate spot';
    if (!fromLink) {
      const k = `${spotter}|${call}|${Math.round(s.freq)}`;
      const last = this.lastSpotBy.get(k);
      const window = this.cfg.spots.dupeMinutes * 60_000;
      if ((last && Date.now() - last < window) || this.store.isDupeSpot(call, s.freq, Date.now() - window, spotter)) return `Duplicate spot: you spotted ${call} on ${s.freq.toFixed(1)} less than ${this.cfg.spots.dupeMinutes} minutes ago`;
      this.lastSpotBy.set(k, Date.now());
    }
    const saved = this.store.addSpot({ freq: s.freq, call, time, comment: s.comment ?? '', spotter, origin: s.origin, ip: s.ip ?? '' });
    this.deliverSpot(saved);
    for (const l of this.links.values()) {
      if (l === fromLink || !l.ready || noHopsLeft(fromLink, rawLine)) continue;
      l.sendSpot(saved, rawLine ?? undefined);
    }
    this.emit('spot', saved);
    return null;
  }

  /** Show a new spot to every user who wants it. */
  private deliverSpot(s: Spot) {
    const item: FilterItem = { freq: s.freq, call: s.call, info: s.comment, by: s.spotter, origin: s.origin };
    for (const u of this.locals.values()) {
      const usr = u.user();
      if (!Store.flag(usr, 'dx')) continue;
      if (!passes(u.filters, 'spots', item)) continue;
      if (Store.flag(usr, 've7cc')) { u.deliver('dx', this.formatCC11(s)); continue; }
      u.deliver('dx', this.formatDx(s, usr) + (Store.flag(usr, 'beep') ? '\x07' : ''));
    }
  }

  /** Skimmer spot from the RBN: local users who asked for them, never forwarded. */
  skimmerSpot(s: SpotIn & { time: number }) {
    const item: FilterItem = { freq: s.freq, call: s.call, info: s.comment, by: s.spotter, origin: s.origin };
    const line = this.formatDx(s as Spot);
    for (const u of this.locals.values()) {
      const usr = u.user();
      if (!Store.flag(usr, 'skimmer') && !Store.flag(usr, 'rbn')) continue;
      if (!passes(u.filters, 'spots', item)) continue;
      u.deliver('dx', Store.flag(usr, 've7cc') ? this.formatCC11(s) : line);
    }
    this.emit('skimmer', s);
  }

  // ------------------------------------------------------------ announce / talk

  /**
   * An announcement from a user or a link. False when it was dropped, because the same was said in the last 3 hours.
   * to: '*' full (all nodes), 'LOCAL' this node only, 'SYSOP' sysops, a node call, or 'WX'.
   */
  announce(from: string, to: string, text: string, opts: { sysop?: boolean; wx?: boolean; origin?: string } = {}, fromLink?: NodeLink, rawLine: string | null = null): boolean {
    const origin = opts.origin ?? this.call;
    if (!this.fresh(`ann|${from}|${to}|${text}`, 3 * 3600_000)) return false;
    this.store.addAnn({ time: Date.now(), from_call: from, to, text, origin, sysop: opts.sysop ? 1 : 0 });
    const target = opts.wx ? 'WX' : to === '*' ? 'ALL' : to;
    const line = `To ${target} de ${from}: ${text}`;
    const item: FilterItem = { by: from, origin, info: text, wx: !!opts.wx, dest: to };
    for (const u of this.locals.values()) {
      const usr = u.user();
      if (to === 'SYSOP' && usr.priv < 5) continue;
      if (opts.wx ? !Store.flag(usr, 'wx') : !Store.flag(usr, 'announce')) continue;
      if (!passes(u.filters, 'ann', item)) continue;
      u.deliver(opts.wx ? 'wx' : 'ann', line + (Store.flag(usr, 'beep') ? '\x07' : ''));
    }
    this.emit('announce', { time: Date.now(), from, to, text, origin, wx: !!opts.wx });
    if (to === 'LOCAL' || to === this.call || noHopsLeft(fromLink, rawLine)) return true;
    const t = pc9xT();
    for (const l of this.links.values()) if (l !== fromLink && l.ready) l.sendAnnounce(from, to, text, !!opts.sysop, !!opts.wx, origin, rawLine ?? undefined, t);
    return true;
  }

  /** Talk to a user here or elsewhere. Returns a message for the sender. */
  talk(from: string, to: string, text: string, fromLink?: NodeLink, origin?: string): string | null {
    const dest = to.toUpperCase();
    text = text.replace(/^#\d+ /, ''); // DXSpider numbers its PC93 talk lines
    const local = this.locals.get(dest) ?? [...this.locals.values()].find(u => baseCall(u.call) === dest);
    if (local) {
      if (!Store.flag(local.user(), 'talk')) return `${dest} is not accepting talk`;
      local.deliver('talk', `${dest} de ${from}: ${text}`);
      this.emit('talk', { from, to: dest, text });
      return null;
    }
    const where = this.findUser(dest);
    const t = pc9xT();
    const send = (l: NodeLink) => l.sendTalk(from, dest, text, where?.node ?? '', origin ?? this.call, t);
    if (where?.via && this.links.get(where.via)?.ready) { send(this.links.get(where.via)!); return null; }
    if (fromLink) return null; // we don't know them either; don't bounce
    let n = 0;
    for (const l of this.links.values()) if (l.ready) { send(l); n++; }
    return n ? null : `${dest} is not connected`;
  }

  // ------------------------------------------------------------ WWV / WCY

  /** A WWV report from a user or a link: keep it, show it, pass it on. */
  wwv(w: { time: number; sfi: number; a: number; k: number; forecast: string; logger: string; origin: string }, fromLink?: NodeLink, rawLine: string | null = null) {
    if (this.store.isDupeWwv(w.time, w.logger) || !this.fresh(`wwv|${w.time}|${w.logger}`)) return;
    this.store.addWwv(w);
    const line = `WWV de ${w.logger} <${new Date(w.time).getUTCHours().toString().padStart(2, '0')}>:   SFI=${w.sfi}, A=${w.a}, K=${w.k}, ${w.forecast}`;
    for (const u of this.locals.values()) {
      if (!Store.flag(u.user(), 'wwv')) continue;
      if (!passes(u.filters, 'wwv', { by: w.logger, origin: w.origin, info: w.forecast })) continue;
      u.deliver('wwv', line);
    }
    this.emit('wwv', w);
    if (noHopsLeft(fromLink, rawLine)) return;
    for (const l of this.links.values()) if (l !== fromLink && l.ready) l.sendWwv(w, rawLine ?? undefined);
  }

  /** A WCY report, in the same way. */
  wcy(w: { time: number; sfi: number; a: number; k: number; expk: number; r: number; sa: string; gmf: string; aurora: string; logger: string; origin: string }, fromLink?: NodeLink, rawLine: string | null = null) {
    if (this.store.isDupeWcy(w.time) || !this.fresh(`wcy|${w.time}`)) return;
    this.store.addWcy(w);
    const line = `WCY de ${w.logger} <${new Date(w.time).getUTCHours().toString().padStart(2, '0')}> : K=${w.k} expK=${w.expk} A=${w.a} R=${w.r} SFI=${w.sfi} SA=${w.sa} GMF=${w.gmf} Au=${w.aurora}`;
    for (const u of this.locals.values()) {
      if (!Store.flag(u.user(), 'wcy')) continue;
      if (!passes(u.filters, 'wcy', { by: w.logger, origin: w.origin })) continue;
      u.deliver('wcy', line);
    }
    this.emit('wcy', w);
    if (noHopsLeft(fromLink, rawLine)) return;
    for (const l of this.links.values()) if (l !== fromLink && l.ready) l.sendWcy(w, rawLine ?? undefined);
  }

  // ------------------------------------------------------------ users

  /** Login record for a callsign, created on first sight. */
  loginUser(call: string): User {
    const u = this.store.ensureUser(call);
    if (!u.homenode) this.store.updateUser(call, { homenode: this.call });
    return this.store.getUser(call)!;
  }

  /** Is this call a node and not a person? */
  isNodeCall(call: string): boolean {
    const u = this.store.getUser(call);
    return !!u && NODE_SORTS.has(u.sort);
  }

  /** partners' filters, read when they are first needed */
  private inFilters = new Map<string, FilterSet>();
  /** The sysop's input filter for a partner ("reject/spots <node> input ..."): may this come in from there? */
  acceptsFrom(partner: string, kind: string, x: FilterItem): boolean {
    let f = this.inFilters.get(partner);
    if (!f) { f = parseFilters(this.store.getUser(partner)?.filters ?? ''); this.inFilters.set(partner, f); }
    return passes(f, `${kind}_in`, x);
  }

  /** The user's filters were changed: use the new ones at once. */
  reloadFilters(call: string) {
    this.inFilters.delete(call.toUpperCase());
    const u = this.locals.get(call.toUpperCase());
    if (u) u.filters = parseFilters(u.user().filters);
  }

  /** Make sure the sysop and node records exist with the right privileges. */
  ensureSysop() {
    const sysop = this.sysop;
    this.store.ensureUser(sysop);
    const s = this.store.getUser(sysop)!;
    const f: Partial<User> = {};
    if (s.priv < 9) f.priv = 9;
    if (!s.name && this.cfg.node.sysopName) f.name = this.cfg.node.sysopName;
    if (!s.qra && this.cfg.node.locator) f.qra = this.cfg.node.locator;
    if (!s.qth && this.cfg.node.qth) f.qth = this.cfg.node.qth;
    f.homenode = this.call;
    this.store.updateUser(sysop, f);
    const n = this.store.ensureUser(this.call, 'S');
    this.store.updateUser(this.call, { sort: 'S', priv: 9, homenode: this.call, qth: this.cfg.node.qth, qra: n.qra || this.cfg.node.locator });
    for (const p of this.cfg.partners) {
      const u = this.store.ensureUser(p.call);
      const sort = p.kind === 'spider' ? 'S' : p.kind === 'arcluster' ? 'R' : p.kind === 'clx' ? 'C' : p.kind === 'ccluster' ? 'L' : 'A';
      if (u.sort !== sort) this.store.updateUser(p.call, { sort, priv: Math.max(u.priv, 1) });
    }
  }

  /** Locator for a call: user record first, then the country's centre. */
  locatorOf(call: string): { loc: string; lat: number; lon: number; from: string } | null {
    const u = this.store.getUser(baseCall(call));
    if (u?.qra) { const ll = locatorToLatLon(u.qra); if (ll) return { loc: u.qra, lat: ll[0], lon: ll[1], from: 'user' }; }
    if (u && u.lat !== null && u.lon !== null) return { loc: latLonToLocator(u.lat, u.lon), lat: u.lat, lon: u.lon, from: 'user' };
    const e = cty.lookup(call);
    if (e) return { loc: latLonToLocator(e.lat, e.lon), lat: e.lat, lon: e.lon, from: e.name };
    return null;
  }

  /** Lines sent to the whole node (sysop broadcast, shutdown notice). */
  broadcastLocal(text: string) { for (const u of this.locals.values()) u.deliver('info', text); }
}

export { pc, encode92 };
