/**
 * File Name aprs.ts
 * NA7KR Packet Suite - URONode-NG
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
 * Part of : APRS
 * Purpose : Digipeater, iGate, beacons and the list of positions.
 *
 * APRS on the node's AX.25 ports: a WIDEn-N digipeater (per port), an iGate to APRS-IS
 * (RF → internet, and messages for local stations internet → RF), station / object beacons,
 * and the list of positions heard.
 */
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { Addr, Frame, PID_NONE, callStr, parseCall } from '../ax25/frame';
import type { Ax25Stack } from '../ax25/stack';
import type { Port } from '../transports/port';
import type { AprsBeacon, Config } from '../config';
import { bus } from '../bus';
import {
  TOCALL, digiPath, distBearing, locatorToLatLon, latLonToLocator, messageTo, objectInfo, parsePath,
  parsePosition, parseTnc2, rfToIsLine, stationInfo,
} from './packet';

/** The last position of a station or object. */
export interface HeardPosition {
  call: string;
  lat: number; lon: number; locator: string;
  km: number | null; bearing: number | null;
  symbol: string; comment: string;
  /** port name, or "APRS-IS" */
  via: string;
  path: string;
  first: number; last: number; count: number;
  /** objects / items: who sent it */
  from?: string;
}

/** What the APRS page shows. */
export interface AprsStatus {
  enabled: boolean;
  call: string;
  igate: { enabled: boolean; state: 'off' | 'connecting' | 'connected' | 'down'; server: string; verified: boolean; since: number; detail: string };
  counts: { heard: number; digipeated: number; rfToIs: number; isToRf: number; beacons: number; fromIs: number };
  ports: { name: string; digi: string; igate: boolean; isToRf: boolean; up: boolean }[];
}

const VERSION_TEXT = 'URONode-NG 0.1';

/** APRS for the whole node. Which port does what is in the settings. */
export class Aprs {
  private positions = new Map<string, HeardPosition>();
  /** call → last time heard on RF (for "is this station local?") */
  private rfHeard = new Map<string, { ts: number; port: string }>();
  /** packet → last time seen (src>dest:info) */
  private dupes = new Map<string, number>();
  private timers: NodeJS.Timeout[] = [];
  /** the APRS-IS connection's own timers: call again, and watch whether the server is still there */
  private retryTimer: NodeJS.Timeout | null = null;
  private watchTimer: NodeJS.Timeout | null = null;
  private sock: net.Socket | null = null;
  private sockBuf = '';
  private reconnectMs = 15_000;
  private lastRx = 0;
  private isToRfTimes: number[] = [];
  private stopped = true;
  private listening = '';
  readonly file: string;
  igateState: AprsStatus['igate'] = { enabled: false, state: 'off', server: '', verified: false, since: 0, detail: '' };
  counts: AprsStatus['counts'] = { heard: 0, digipeated: 0, rfToIs: 0, isToRf: 0, beacons: 0, fromIs: 0 };

  /** `mine` = does the node answer to this call? */
  constructor(private getCfg: () => Config, private stack: Ax25Stack, dataDir: string, private mine: (call: string) => boolean) {
    this.file = path.join(dataDir, 'aprs-positions.json');
    this.load();
  }

  /** The APRS settings of now. */
  private get cfg() { return this.getCfg().aprs; }
  /** the APRS call: its own, else the node call */
  get call(): string { return (this.cfg.call || this.getCfg().node.call).toUpperCase(); }
  /** Our APRS call as an address. */
  private get me(): Addr { return parseCall(this.call) ?? { call: 'N0CALL', ssid: 0 }; }
  /** Where the node is, from its locator; null when that is not set. */
  private get home() { return locatorToLatLon(this.getCfg().node.locator ?? ''); }

  // ------------------------------------------------------------ life

  /** Hook into the stack, start beacons (first after 30 s) and the iGate. */
  start() {
    this.stopped = false;
    this.stack.aprs = (port, f) => this.onFrame(port, f);
    if (!this.cfg.enabled) { this.igateState = { ...this.igateState, enabled: false, state: 'off', detail: 'APRS is off' }; return; }
    // its own APRS call (when not the node's) answers as a digipeater alias
    if (this.call !== this.getCfg().node.call.toUpperCase() && !this.mine(this.call)) { this.stack.listen(this.call); this.listening = this.call; }
    for (const b of this.cfg.beacons ?? []) {
      if (!b.enabled || !(b.everyMin > 0)) continue;
      const send = () => this.beacon(b);
      this.timers.push(setTimeout(send, 30_000), setInterval(send, Math.max(5, b.everyMin) * 60_000));
    }
    this.timers.push(setInterval(() => this.tidy(), 60_000), setInterval(() => this.save(), 10 * 60_000));
    if (this.cfg.igate.enabled) this.connect();
    else this.igateState = { enabled: false, state: 'off', server: '', verified: false, since: 0, detail: 'iGate is off' };
    bus.info('aprs', `APRS on as ${this.call}: ${(this.cfg.ports ?? []).map(p => `${p.name} (digi ${p.digi}${p.igate ? ', iGate' : ''}${p.isToRf ? ', IS→RF' : ''})`).join(', ') || 'no ports'}`);
  }

  /** Stop it all and save the positions. */
  stop() {
    this.stopped = true;
    for (const t of this.timers) { clearTimeout(t); clearInterval(t); }
    this.timers = [];
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.stack.aprs = null;
    if (this.listening) this.stack.unlisten(this.listening);
    this.listening = '';
    if (this.sock) { this.sock.removeAllListeners(); this.sock.destroy(); this.sock = null; }
    this.igateState = { ...this.igateState, state: 'off' };
    this.save();
  }

  /** After a change of the settings. */
  restart() { this.stop(); this.start(); }

  /** The positions of last time. */
  private load() {
    try {
      const rows = JSON.parse(fs.readFileSync(this.file, 'utf8')) as HeardPosition[];
      for (const r of rows) if (r && r.call) this.positions.set(r.call, r);
    } catch { /* first run */ }
  }

  /** Write the positions; also every 10 minutes. */
  save() {
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...this.positions.values()]));
      fs.renameSync(tmp, this.file);
    } catch (e) { bus.warn('aprs', `cannot save positions: ${(e as Error).message}`); }
  }

  /** Every minute: forget what is too old. */
  private tidy() {
    const now = Date.now();
    const keep = Math.max(1, this.cfg.positions?.keepHours ?? 24) * 3600_000;
    for (const [k, p] of this.positions) if (now - p.last > keep) this.positions.delete(k);
    for (const [k, t] of this.dupes) if (now - t > 120_000) this.dupes.delete(k);
    const local = Math.max(1, this.cfg.igate.localMin) * 60_000;
    for (const [k, v] of this.rfHeard) if (now - v.ts > Math.max(local, 3600_000)) this.rfHeard.delete(k);
  }

  /** What APRS does on this port; undefined = nothing. */
  private portCfg(name: string) { return (this.cfg.ports ?? []).find(p => p.name === name); }

  /** true if this packet was seen within dupeSec (and remembers it now) */
  private dupe(src: string, dest: string, info: string): boolean {
    const k = `${src}>${dest.replace(/-\d+$/, '')}:${info}`;
    const now = Date.now(), t = this.dupes.get(k);
    this.dupes.set(k, now);
    return t !== undefined && now - t < (this.cfg.dupeSec || 30) * 1000;
  }

  // ------------------------------------------------------------ RF in

  /** Every UI frame with no layer 3 heard on a port. Returns true if APRS repeated it (the stack then leaves it alone). */
  onFrame(port: Port, f: Frame): boolean {
    if (!this.cfg.enabled || f.type !== 'UI' || f.pid !== PID_NONE) return false;
    const pc = this.portCfg(port.name);
    if (!pc) return false;
    const src = callStr(f.src);
    if (src === this.call) return false;
    const info = f.info?.toString('latin1') ?? '';
    this.counts.heard++;
    // a station heard straight (nobody repeated it yet) or through digipeaters is local to this port
    this.rfHeard.set(src, { ts: Date.now(), port: port.name });
    const firstTime = !this.dupe(src, callStr(f.dest), info);
    if (firstTime) this.notePosition(src, callStr(f.dest), info, port.name, f.digis.map(d => callStr(d) + (d.h ? '*' : '')).join(','));

    if (pc.igate && firstTime && this.igateState.state === 'connected') {
      if (this.igateState.verified) {
        const line = rfToIsLine(f, this.call);
        if (line) { this.sendIs(line); this.counts.rfToIs++; }
      }
    }

    // digipeat: our path entry or a WIDE alias; a packet we repeated recently is not repeated again
    if (pc.digi === 'off') return false;
    if (f.digis.some(d => d.h && callStr(d) === this.call)) return true;
    const out = digiPath(f, this.me, c => c === this.call || this.mine(c), pc.digi, pc.maxHops || 2);
    if (!out) return false;
    if (!firstTime && !this.mine(callStr(f.digis.find(d => !d.h)!))) return true;
    this.stack.sendFrame(port, out, true);
    this.counts.digipeated++;
    return true;
  }

  /**
   * Put a position in the list, with distance and bearing from us. An object that was "killed" is taken out. At most
   * 5000 are kept.
   */
  private notePosition(src: string, dest: string, info: string, via: string, pathText: string) {
    const p = parsePosition(dest, info);
    if (!p || !isFinite(p.lat) || !isFinite(p.lon) || (p.lat === 0 && p.lon === 0)) return;
    const key = p.name ?? src;
    if (p.name && p.alive === false) { this.positions.delete(key); return; }
    const home = this.home;
    const db = home ? distBearing(home, p) : null;
    const old = this.positions.get(key);
    const now = Date.now();
    this.positions.set(key, {
      call: key, lat: Math.round(p.lat * 1e5) / 1e5, lon: Math.round(p.lon * 1e5) / 1e5, locator: latLonToLocator(p.lat, p.lon),
      km: db ? Math.round(db.km * 10) / 10 : null, bearing: db ? Math.round(db.bearing) : null,
      symbol: p.symbol, comment: p.comment.replace(/[^\x20-\x7e\xa0-\xff]/g, '').slice(0, 80), via, path: pathText,
      first: old?.first ?? now, last: now, count: (old?.count ?? 0) + 1, from: p.name ? src : undefined,
    });
    if (this.positions.size > 5000) {
      const oldest = [...this.positions.values()].sort((a, b) => a.last - b.last).slice(0, this.positions.size - 5000);
      for (const o of oldest) this.positions.delete(o.call);
    }
  }

  /** Newest first. */
  positionsList(): HeardPosition[] { return [...this.positions.values()].sort((a, b) => b.last - a.last); }

  // ------------------------------------------------------------ beacons

  /** Send one beacon on its ports, and to APRS-IS if set. */
  private beacon(b: AprsBeacon) {
    if (this.stopped || !this.cfg.enabled) return;
    const home = this.home;
    const lat = b.lat ?? home?.lat, lon = b.lon ?? home?.lon;
    if (lat === undefined || lon === undefined || lat === null || lon === null) { bus.warn('aprs', 'beacon has no position: set the node locator or the beacon latitude / longitude'); return; }
    const info = b.kind === 'object' && b.name ? objectInfo(b.name, lat, lon, b.symbol, b.comment) : stationInfo(lat, lon, b.symbol, b.comment);
    const digis = parsePath(b.path ?? '').map(callStr);
    let sent = false;
    for (const name of b.ports ?? []) {
      const p = this.stack.ports.get(name);
      if (!p?.up) continue;
      this.stack.sendUI(p, this.call, TOCALL, PID_NONE, Buffer.from(info, 'latin1'), digis, true);
      sent = true;
    }
    if (b.toIs && this.igateState.state === 'connected' && this.igateState.verified) { this.sendIs(`${this.call}>${TOCALL},TCPIP*:${info}`); sent = true; }
    if (sent) this.counts.beacons++;
  }

  /** send every enabled beacon now (the web console's button) */
  beaconNow() { for (const b of this.cfg.beacons ?? []) if (b.enabled) this.beacon(b); }

  // ------------------------------------------------------------ APRS-IS

  /**
   * Connect to an APRS-IS server. After a drop we wait longer each time, up to 5 minutes; a login that is answered
   * sets that back.
   */
  private connect() {
    if (this.stopped) return;
    const ig = this.cfg.igate;
    const host = ig.server || 'rotate.aprs2.net', port = ig.port || 14580;
    this.igateState = { enabled: true, state: 'connecting', server: `${host}:${port}`, verified: false, since: Date.now(), detail: 'connecting' };
    const s = net.connect({ host, port });
    this.sock = s;
    this.sockBuf = '';
    this.lastRx = Date.now();
    s.setEncoding('latin1');
    s.setKeepAlive(true, 60_000);
    s.on('connect', () => {
      const filter = ig.filter?.trim() ? ` filter ${ig.filter.trim()}` : '';
      // an empty or wrong passcode logs in read-only (-1)
      const pass = /^-?\d{1,5}$/.test(String(ig.passcode ?? '').trim()) ? String(ig.passcode).trim() : '-1';
      s.write(`user ${this.call} pass ${pass} vers ${VERSION_TEXT}${filter}\r\n`);
      this.igateState = { ...this.igateState, state: 'connected', since: Date.now(), detail: 'logging in' };
    });
    s.on('data', (d: string) => {
      this.lastRx = Date.now();
      this.sockBuf += d;
      if (this.sockBuf.length > 100_000) this.sockBuf = this.sockBuf.slice(-10_000);
      let i;
      while ((i = this.sockBuf.search(/\r?\n/)) >= 0) {
        const line = this.sockBuf.slice(0, i);
        this.sockBuf = this.sockBuf.slice(i + (this.sockBuf[i] === '\r' ? 2 : 1));
        if (line) this.isLine(line);
      }
    });
    const down = (why: string) => {
      if (this.sock !== s) return;
      this.sock = null;
      s.removeAllListeners();
      s.destroy();
      if (this.watchTimer) clearInterval(this.watchTimer);
      if (this.stopped) return;
      this.igateState = { ...this.igateState, state: 'down', verified: false, since: Date.now(), detail: why };
      bus.warn('aprs', `APRS-IS ${host}:${port}: ${why}; trying again in ${Math.round(this.reconnectMs / 1000)} s`);
      this.retryTimer = setTimeout(() => this.connect(), this.reconnectMs);
      this.reconnectMs = Math.min(this.reconnectMs * 2, 5 * 60_000);
    };
    s.on('error', e => down(e.message));
    s.on('close', () => down('connection closed'));
    // servers send a comment line every 20 s or so: nothing for 2 minutes means the link is dead
    this.watchTimer = setInterval(() => { if (this.sock === s && Date.now() - this.lastRx > 120_000) down('nothing from the server for 2 minutes'); }, 30_000);
  }

  /** One line to APRS-IS. Line ends inside it are taken out: they would start a new packet. */
  private sendIs(line: string) {
    if (this.sock && !this.sock.destroyed) this.sock.write(line.replace(/[\r\n]/g, ' ') + '\r\n', 'latin1');
  }

  /** One line from the server: the answer to our login, or a packet. */
  private isLine(line: string) {
    if (line.startsWith('#')) {
      const m = /^# logresp (\S+) (verified|unverified)/i.exec(line);
      if (m) {
        const ok = m[2].toLowerCase() === 'verified';
        this.igateState = { ...this.igateState, verified: ok, detail: ok ? `verified${/server (\S+)/.exec(line) ? ' by ' + /server (\S+)/.exec(line)![1] : ''}` : 'not verified: check the passcode (receive only)' };
        this.reconnectMs = 15_000;
        bus[ok ? 'info' : 'warn']('aprs', `APRS-IS login as ${m[1]}: ${m[2]}${ok ? '' : ' (wrong or no passcode: nothing is sent to APRS-IS)'}`);
      }
      return;
    }
    const p = parseTnc2(line);
    if (!p) return;
    this.counts.fromIs++;
    if (this.cfg.positions?.fromIs) this.notePosition(p.src, p.dest, p.info, 'APRS-IS', p.path.join(','));
    this.maybeToRf(p.src, p.dest, p.path, p.info);
  }

  /** an APRS-IS message for a station heard on RF lately (and not itself on RF) goes out on that station's port */
  private maybeToRf(src: string, dest: string, pathWords: string[], info: string) {
    const to = messageTo(info);
    if (!to || to === this.call || src === this.call) return;
    if (pathWords.some(w => /^(TCPXX|NOGATE|RFONLY)\*?$/.test(w))) return;
    const now = Date.now(), local = Math.max(1, this.cfg.igate.localMin) * 60_000;
    const heard = this.rfHeard.get(to);
    if (!heard || now - heard.ts > local) return;
    const srcRf = this.rfHeard.get(src);
    if (srcRf && now - srcRf.ts < local) return;
    const pc = this.portCfg(heard.port);
    const port = this.stack.ports.get(heard.port);
    if (!pc?.isToRf || !port?.up) return;
    if (this.dupe(src, dest, info)) return;
    // at most 6 a minute: a busy server must not fill the channel
    this.isToRfTimes = this.isToRfTimes.filter(t => now - t < 60_000);
    if (this.isToRfTimes.length >= 6) return;
    this.isToRfTimes.push(now);
    const third = `}${src}>${dest},TCPIP,${this.call}*:${info}`;
    this.stack.sendUI(port, this.call, TOCALL, PID_NONE, Buffer.from(third, 'latin1'), parsePath(this.cfg.igate.isToRfPath ?? '').map(callStr), true);
    this.counts.isToRf++;
    bus.info('aprs', `APRS-IS → ${heard.port}: message ${src} → ${to}`);
  }

  // ------------------------------------------------------------ console

  /** Everything for the APRS page. */
  status(): AprsStatus {
    return {
      enabled: this.cfg.enabled, call: this.call, igate: this.igateState, counts: this.counts,
      ports: (this.cfg.ports ?? []).map(p => ({ name: p.name, digi: p.digi, igate: p.igate, isToRf: p.isToRf, up: !!this.stack.ports.get(p.name)?.up })),
    };
  }
}
