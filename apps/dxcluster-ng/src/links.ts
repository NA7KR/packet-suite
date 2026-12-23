/**
 * File Name links.ts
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
 * Part of : Node network
 * Purpose : One link to a partner node: the handshake, and every PC line in and out.
 *
 * One link to another cluster node, in either direction.
 *
 * Handshake, as DXSpider does it:
 *   the node that was called sends   PC18 (software, "pc9x" if it does PC92/PC93)
 *   the caller answers with its config (PC92 A/K/C, or PC19 + PC16) and PC20
 *   the called node sends its config and PC22; both sides are now "normal".
 */
import type { Channel } from './channel';
import type { Cluster } from './node';
import type { Spot } from './db';
import type { FilterItem } from './filter';
import type { Partner } from './config';
import { bus } from './bus';
import { parsePc, decHops, dupeKey, keepHops, pc, encode92, decode92, Pc, NODE_VERSION } from './protocol';
import { parseClDate, isCallsign, secondsOfDay, isPublicIp } from './util';

/**
 * One link, from the login until it closes. A change here is felt by the real cluster network: test it between two
 * nodes first.
 */
export class NodeLink {
  state: 'init' | 'normal' | 'closed' = 'init';
  pc9x = false;
  version = 5000;
  software = '';
  readonly started = Date.now();
  linesIn = 0;
  linesOut = 0;
  /** last ping round trip, ms */
  rtt: number | null = null;
  private pingSent = 0;
  private missed = 0;
  private timers: NodeJS.Timeout[] = [];

  /** `outbound` = we called them, which decides who begins the handshake. */
  constructor(
    readonly node: Cluster,
    readonly ch: Channel,
    readonly call: string,
    readonly outbound: boolean,
    readonly partner?: Partner,
  ) {}

  /** Is the handshake done? */
  get ready() { return this.state === 'normal'; }
  /** Must no routing of other nodes go to or come from this partner? */
  get isolate() { return !!this.partner?.isolate; }

  /** One PC line to the partner. */
  send(line: string) {
    if (this.state === 'closed') return;
    this.linesOut++;
    this.ch.writeLine(line);
    this.node.emit('pc', { link: this.call, dir: 'tx', line });
  }

  /** Run the link until it closes. */
  async run() {
    bus.info('link', `${this.call} ${this.outbound ? 'outbound' : 'inbound'} link starting`);
    this.ch.setState(`node ${this.call}`);
    if (!this.outbound) this.send(pc[18]());
    const initTimeout = setTimeout(() => {
      if (this.state === 'init') { bus.warn('link', `${this.call}: no handshake after 3 minutes, dropping`); this.close(); }
    }, 180_000);
    this.timers.push(initTimeout);
    try {
      for (;;) {
        const line = await this.ch.readLine();
        if (line === null) break;
        this.linesIn++;
        let t = line.trim();
        if (!t) continue;
        // a prompt without a line end ("login: ") can end up in front of the first sentence
        const at = t.search(/PC\d\d\^/);
        if (at > 0) t = t.slice(at);
        this.node.emit('pc', { link: this.call, dir: 'rx', line: t });
        const p = parsePc(t);
        if (!p) continue; // prompts, banners
        try { this.handle(p); } catch (e) { bus.error('link', `${this.call} ${t.slice(0, 60)}: ${(e as Error).message}`); }
      }
    } finally {
      this.close();
    }
  }

  /** Hang up. Safe to call more than once. */
  close() {
    if (this.state === 'closed') return;
    const was = this.state;
    this.state = 'closed';
    for (const t of this.timers) { clearTimeout(t); clearInterval(t); }
    if (was === 'normal') this.node.linkDown(this);
    try { this.ch.disconnect(); } catch { /* gone */ }
    bus.info('link', `${this.call} link closed`);
  }

  /** The handshake is done: join the node, and start the pings (and for PC92 partners the hourly update). */
  private goNormal() {
    if (this.state !== 'init') return;
    this.state = 'normal';
    bus.info('link', `${this.call} link up (${this.pc9x ? 'PC92' : 'PC16/PC19'} routing${this.software ? ', ' + this.software : ''})`);
    this.node.linkUp(this);
    const ping = this.node.cfg.links.pingIntervalSec * 1000;
    if (ping > 0) this.timers.push(setInterval(() => this.ping(), ping));
    if (this.pc9x) this.timers.push(setInterval(() => { this.send(pc[92](this.node.call, 'K', this.kSlots())); this.send(this.config92()); }, 3600_000));
  }

  /** Ask for a sign of life. Too many without an answer drops the link. */
  ping() {
    if (this.pingSent && Date.now() - this.pingSent > 0) {
      this.missed++;
      if (this.missed > this.node.cfg.links.pingObscount) {
        bus.warn('link', `${this.call}: ${this.missed} pings unanswered, dropping the link`);
        this.close();
        return;
      }
    }
    this.pingSent = Date.now();
    this.send(pc[51](this.call, this.node.call, 1));
  }

  // ------------------------------------------------------------ our config

  /** The content of our PC92 K line: how many nodes and users we have. */
  private kSlots() {
    const me = this.node.route.get(this.node.call)!;
    return [`${encode92(this.node.call, true, true, NODE_VERSION)}`, String(me.nodes.size), String(me.users.size), ' ', 'ng'];
  }

  /** PC92 C: us, our users and our directly linked nodes. */
  private config92() {
    const me = this.node.route.get(this.node.call)!;
    const slots = [encode92(this.node.call, true, true, NODE_VERSION)];
    for (const u of me.users) slots.push(encode92(u, false, this.node.locals.get(u)?.here ?? true));
    for (const n of me.nodes) if (n !== this.call && !this.node.links.get(n)?.isolate) slots.push(encode92(n, true, true, this.node.links.get(n)?.version, !this.node.links.get(n)?.pc9x));
    return pc[92](this.node.call, 'C', slots);
  }

  /** Tell the partner who is here, in the new way (PC92) or the old (PC19 and PC16). */
  private sendConfig() {
    if (this.pc9x) {
      this.send(pc[92](this.node.call, 'A', ['', encode92(this.call, true, true, this.version)]));
      this.send(pc[92](this.node.call, 'K', this.kSlots()));
      this.send(this.config92());
      return;
    }
    // old style: PC19 for us and our other links, PC16 with users per node
    const nodes = [{ call: this.node.call, here: true, version: NODE_VERSION }];
    if (!this.isolate) {
      for (const l of this.node.links.values()) if (l !== this && l.ready && !l.isolate) nodes.push({ call: l.call, here: true, version: l.version });
    }
    for (let i = 0; i < nodes.length; i += 4) this.send(pc[19](nodes.slice(i, i + 4)));
    const users = [...this.node.locals.values()].map(u => ({ call: u.call, here: u.here }));
    for (let i = 0; i < users.length; i += 10) this.send(pc[16](this.node.call, users.slice(i, i + 10)));
  }

  // ------------------------------------------------------------ incremental routing

  // t: one PC92 time stamp per event, the same on every link
  userAdded(call: string, here: boolean, t: string) {
    if (this.pc9x) this.send(pc[92](this.node.call, 'A', ['', encode92(call, false, here)], t));
    else this.send(pc[16](this.node.call, [{ call, here }]));
  }
  /** A user left. */
  userGone(call: string, t: string) {
    if (this.pc9x) this.send(pc[92](this.node.call, 'D', ['', encode92(call, false, true)], t));
    else this.send(pc[17](call, this.node.call));
  }
  /** A node was linked. */
  nodeAdded(call: string, version: number, t: string) {
    if (this.pc9x) this.send(pc[92](this.node.call, 'A', ['', encode92(call, true, true, version)], t));
    else this.send(pc[19]([{ call, here: true, version }]));
  }
  /** A node is gone. */
  nodeGone(call: string, t: string) {
    if (this.pc9x) this.send(pc[92](this.node.call, 'D', ['', encode92(call, true, true)], t));
    else this.send(pc[21](call));
  }

  // ------------------------------------------------------------ traffic out

  /** A spot. One that came from another node goes on as it came (`raw`) when this partner knows that kind of line. */
  sendSpot(s: Spot, raw?: string) {
    if (raw && (raw.startsWith('PC11^') || (raw.startsWith('PC61^') && this.pc9x))) { this.send(raw); return; }
    // PC61 carries the spotter's IP; DXSpider drops it when that IP is private, so those go as PC11
    if ((this.pc9x || this.partner?.kind === 'spider') && s.ip && isPublicIp(s.ip)) this.send(keepHops(pc[61](s.freq, s.call, s.time, s.comment, s.spotter, s.origin, s.ip), raw));
    else this.send(keepHops(pc[11](s.freq, s.call, s.time, s.comment, s.spotter, s.origin), raw));
  }

  /** An announcement, as PC93 or PC12. */
  sendAnnounce(from: string, to: string, text: string, sysop: boolean, wx: boolean, origin: string, raw: string | undefined, t: string) {
    if (raw && raw.startsWith(this.pc9x ? 'PC93^' : 'PC12^')) { this.send(raw); return; }
    if (this.pc9x) this.send(keepHops(pc[93](origin, wx ? 'WX' : sysop ? 'SYSOP' : to, from, '*', text, undefined, t), raw));
    else this.send(keepHops(pc[12](from, to, text, sysop, origin, wx), raw));
  }

  /** Text for one user, as PC93 or PC10. */
  sendTalk(from: string, to: string, text: string, toNode: string, origin: string, t: string) {
    if (this.pc9x) this.send(pc[93](origin, to, from, toNode || '*', text, undefined, t));
    else this.send(pc[10](from, to, text, toNode, origin));
  }

  /** A WWV report. */
  sendWwv(w: { time: number; sfi: number; a: number; k: number; forecast: string; logger: string; origin: string }, raw?: string) {
    this.send(raw && raw.startsWith('PC23^') ? raw : keepHops(pc[23](w.time, w.sfi, w.a, w.k, w.forecast, w.logger, w.origin), raw));
  }

  /** A WCY report. */
  sendWcy(w: { time: number; sfi: number; a: number; k: number; expk: number; r: number; sa: string; gmf: string; aurora: string; logger: string; origin: string }, raw?: string) {
    this.send(raw && raw.startsWith('PC73^') ? raw : keepHops(pc[73](w.time, w, w.logger, w.origin), raw));
  }

  // ------------------------------------------------------------ traffic in

  /** The line for the other nodes with one hop less, or null when no hop is left: then it must not go on. */
  private relayed(p: Pc): string | null { return decHops(p); }

  /**
   * Does the sysop's input filter for this partner let it in? When not, the line is forgotten again, for another
   * partner may bring the same one.
   */
  private accepts(p: Pc, kind: string, x: FilterItem): boolean {
    if (this.node.acceptsFrom(this.call, kind, x)) return true;
    this.node.forget(`pc|${dupeKey(p)}`);
    return false;
  }

  /**
   * One line from the partner. The first part is the link itself (handshake, ping); the rest is traffic, and that is
   * only looked at the first time we see it.
   */
  private handle(p: Pc) {
    const f = p.f;
    const n = this.node;
    switch (p.no) {
      case 18: {
        this.software = (f[1] ?? '').trim();
        const v = /Version:\s*(\d+(?:\.\d+)?)/i.exec(this.software);
        if (/DXCluster-NG/i.test(this.software)) this.version = NODE_VERSION; // our own version numbers aren't DXSpider's
        else if (v) this.version = Number(v[1]) < 100 ? Math.round(Number(v[1]) * 100) + 5300 : Number(v[1]);
        if (/\bpc9x\b/i.test(this.software) || /CC\s*Cluster/i.test(this.software)) this.pc9x = true;
        if (this.outbound) { this.sendConfig(); this.send(pc[20]()); }
        return;
      }
      case 20:
        if (!this.outbound && this.state === 'init') { this.sendConfig(); this.send(pc[22]()); this.goNormal(); }
        return;
      case 22:
        if (this.outbound) this.goNormal();
        return;
      case 39:
        bus.info('link', `${this.call} sent PC39 (${f[2] ?? ''}), closing`);
        this.close();
        return;
      case 51: {
        const [to, from, val] = [f[1], f[2], f[3]];
        if (to === n.call) {
          if (val === '1') this.send(pc[51](from, n.call, 0));
          else if (from === this.call) { this.rtt = Date.now() - this.pingSent; this.pingSent = 0; this.missed = 0; n.emit('links'); }
          else n.emit('ping', { from, to, rtt: null });
        } else {
          const where = n.route.get(to);
          const l = where && n.links.get(where.via);
          if (l && l !== this) l.send(p.line);
        }
        return;
      }
    }
    // Anything else counts as traffic: before PC20/PC22 only routing makes sense
    if (!this.dedupe(p)) return;
    switch (p.no) {
      case 11: case 26: case 61: {
        const freq = Number(f[1]);
        const time = parseClDate(f[3], f[4]);
        if (!Number.isFinite(freq) || !Number.isFinite(time)) return;
        if (time > Date.now() + 15 * 60_000 || time < Date.now() - 3 * 3600_000) return; // too old / in the future
        const spotter = (f[6] ?? '').trim(), origin = (f[7] ?? '').trim();
        if (!isCallsign(f[2] ?? '') && !/^[A-Z0-9/]+$/i.test(f[2] ?? '')) return;
        if (!this.accepts(p, 'spots', { freq, call: f[2].trim().toUpperCase(), info: (f[5] ?? '').trim(), by: spotter.toUpperCase(), origin })) return;
        n.spot({ freq, call: f[2].trim(), comment: (f[5] ?? '').trim(), spotter, origin, ip: p.no === 61 ? (f[8] ?? '').trim() : '', time }, this, this.relayed(p));
        return;
      }
      case 12: {
        const [from, to, text, sysop, origin, wx] = [f[1], f[2], f[3], f[4], f[5], f[6]];
        if (!this.accepts(p, 'ann', { by: from, origin, info: text ?? '', wx: wx === '1', dest: to })) return;
        n.announce(from, to === '*' ? '*' : to, (text ?? '').replace(/~/g, '^'), { sysop: sysop === '*', wx: wx === '1', origin }, this, this.relayed(p));
        return;
      }
      case 10: {
        const [from, u1, text, , u2, origin] = [f[1], f[2], f[3], f[4], f[5], f[6]];
        const to = (u2 ?? '').trim() ? u2 : u1;
        n.talk(from, to, text ?? '', this, origin);
        return;
      }
      case 93: {
        const [, origin, , to, from, via, text, onode] = f;
        const t = (text ?? '').replace(/~/g, '^');
        if (to === '*' || to === 'SYSOP' || to === 'WX' || to === 'LOCAL') {
          if (!this.accepts(p, 'ann', { by: from, origin: onode || origin, info: t, wx: to === 'WX', dest: to })) return;
          n.announce(from, to === 'WX' ? '*' : to, t, { sysop: to === 'SYSOP', wx: to === 'WX', origin: onode || origin }, this, this.relayed(p));
        } else if (isCallsign(to)) {
          if (via && via !== '*' && via !== n.call && n.route.get(via)) {
            const l = n.links.get(n.route.get(via)!.via);
            if (l && l !== this) { l.send(p.line); return; }
          }
          n.talk(from, to, t, this, origin);
        } else {
          // chat groups: pass on to other pc9x links
          for (const l of n.links.values()) if (l !== this && l.ready && l.pc9x) l.send(p.line);
        }
        return;
      }
      case 23: case 27: {
        const hour = Number(f[2]);
        const time = parseClDate(f[1], `${String(hour).padStart(2, '0')}18`);
        if (!Number.isFinite(time) || hour < 0 || hour > 23) return;
        if (!this.accepts(p, 'wwv', { by: (f[7] ?? '').replace(/-\d+$/, ''), origin: f[8] ?? '', info: (f[6] ?? '').trim() })) return;
        n.wwv({ time, sfi: Number(f[3]) || 0, a: Number(f[4]) || 0, k: Number(f[5]) || 0, forecast: (f[6] ?? '').trim(), logger: (f[7] ?? '').replace(/-\d+$/, ''), origin: f[8] ?? '' }, this, this.relayed(p));
        return;
      }
      case 73: {
        const hour = Number(f[2]);
        const time = parseClDate(f[1], `${String(hour).padStart(2, '0')}18`);
        if (!Number.isFinite(time)) return;
        if (!this.accepts(p, 'wcy', { by: f[11] ?? '', origin: f[12] ?? '' })) return;
        n.wcy({ time, sfi: Number(f[3]) || 0, a: Number(f[4]) || 0, k: Number(f[5]) || 0, expk: Number(f[6]) || 0, r: Number(f[7]) || 0, sa: f[8] ?? '', gmf: f[9] ?? '', aurora: f[10] ?? '', logger: f[11] ?? '', origin: f[12] ?? '' }, this, this.relayed(p));
        return;
      }
      case 92: this.handle92(p); return;
      case 16: {
        const node = f[1];
        for (const slot of f.slice(2)) {
          const m = /^([A-Z0-9/-]+)\s+[-*]\s*(\d)?/i.exec(slot);
          if (m && isCallsign(m[1])) n.addRouteUser(node, m[1], this.call, m[2] !== '0');
        }
        this.relayOld(p);
        return;
      }
      case 17: n.delRouteUser(f[2], f[1]); this.relayOld(p); return;
      case 19: {
        for (let i = 1; i + 3 < f.length; i += 4) {
          const call = f[i + 1];
          if (call && isCallsign(call) && call !== n.call) n.ensureRouteNode(call, this.call, Number(f[i + 3]) || undefined);
        }
        this.relayOld(p);
        return;
      }
      case 21: if (f[1] !== this.call) n.delRouteNode(f[1]); this.relayOld(p); return;
      case 41: {
        const [call, sort, info] = [f[1], Number(f[2]), (f[3] ?? '').trim()];
        if (!isCallsign(call) || !info || n.locals.has(call)) return;
        const u = n.store.getUser(call);
        if (!u) return; // only keep info on calls we know
        const fld = sort === 1 ? 'name' : sort === 2 ? 'qth' : sort === 4 ? 'homenode' : sort === 5 ? 'qra' : null;
        if (fld && !(u as any)[fld]) n.store.updateUser(call, { [fld]: info } as any);
        return;
      }
      case 24: case 50: case 38:
        return;
      case 28: case 29: case 30: case 31: case 32: case 33: case 34: case 35: case 36: case 37: case 40: case 42:
      case 44: case 45: case 46: case 47: case 48: case 49: case 84: case 85:
        // mail forwarding, remote commands and database queries are not supported yet
        return;
      default:
        return;
    }
  }

  /** first time we see this PC line from anyone? */
  private dedupe(p: Pc): boolean {
    if (p.no === 92 || p.no === 93) return true; // checked by time stamp
    return this.node.fresh(`pc|${dupeKey(p)}`, 3 * 3600_000);
  }

  /** Pass an old-style routing line on to the other partners that use those. */
  private relayOld(p: Pc) {
    if (this.isolate) return;
    const line = decHops(p);
    if (!line) return;
    for (const l of this.node.links.values()) if (l !== this && l.ready && !l.pc9x && !l.isolate) l.send(line);
  }

  /** A PC92 routing line. Its time must be near ours and each is used once, or old news would go round for ever. */
  private handle92(p: Pc) {
    const f = p.f;
    const n = this.node;
    const origin = f[1], t = Number(f[2]), sort = f[3];
    if (!origin || origin === n.call || !Number.isFinite(t)) return;
    // time sanity: within 15 minutes of ours (DXSpider uses 15 too)
    const now = secondsOfDay();
    const diff = Math.abs(now - t);
    if (diff > 900 && 86400 - diff > 900) return;
    if (!n.fresh(`92|${origin}|${f[2]}|${sort}`, 3600_000)) return;
    this.pc9x = true;
    const slots = f.slice(4).filter(s => !/^H\d+$/.test(s));
    const nodeR = n.ensureRouteNode(origin, this.call);
    if (sort === 'A' || sort === 'D') {
      for (const s of slots) {
        if (!s) continue;
        const d = decode92(s);
        if (!d || d.call === n.call) continue;
        if (sort === 'A') {
          if (d.node) { n.ensureRouteNode(d.call, this.call, d.version || undefined); nodeR.nodes.add(d.call); }
          else n.addRouteUser(origin, d.call, this.call, d.here);
        } else {
          if (d.node) { nodeR.nodes.delete(d.call); if (!this.node.links.has(d.call)) n.delRouteNode(d.call); }
          else n.delRouteUser(origin, d.call);
        }
      }
    } else if (sort === 'C') {
      const [first, ...rest] = slots.map(decode92);
      if (first?.version) nodeR.version = first.version;
      nodeR.users.clear();
      nodeR.nodes.clear();
      for (const d of rest) {
        if (!d || d.call === n.call) continue;
        if (d.node) { n.ensureRouteNode(d.call, this.call, d.version || undefined); nodeR.nodes.add(d.call); }
        else nodeR.users.add(d.call);
      }
    } else if (sort === 'K') {
      const d = decode92(slots[0] ?? '');
      if (d?.version) nodeR.version = d.version;
    }
    if (this.isolate) return;
    for (const l of n.links.values()) if (l !== this && l.ready && l.pc9x && !l.isolate) l.send(p.line);
  }
}
