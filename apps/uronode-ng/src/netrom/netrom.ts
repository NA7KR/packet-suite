/**
 * File Name netrom.ts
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
 * Part of : NET/ROM
 * Purpose : Routing between nodes: NODES and INP3, packets passed on, and circuits.
 *
 * NET/ROM: NODES broadcasts and the routing table (layer 3), packets
 * forwarded between neighbours over AX.25 links with PID 0xCF, and
 * layer-4 circuits for users connecting node to node. Compatible with
 * BPQ32/LinBPQ, Xrouter, JNOS and the Linux kernel's netrom.
 *
 * INP3 (on ports where the sysop turns it on): every l3rttSec an L3RTT
 * frame goes to each neighbour, which sends it straight back; the round
 * trip is that link's time. Neighbours whose own L3RTT frames carry "$N"
 * speak INP3 and get routing information frames (RIF: 0xFF, then per
 * node call, hops, transport time in 10 ms units, options, 0x00). Their
 * routes are kept with that time, plus the link's, and are preferred to
 * quality-only routes. A time of 60000 (the horizon) says "gone".
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Addr, callStr, encodeAddr, decodeAddr, parseCall, PID_NETROM, Frame } from '../ax25/frame';
import type { Ax25Stack } from '../ax25/stack';
import type { Ax25Link } from '../ax25/link';
import type { Port } from '../transports/port';
import type { Config } from '../config';
import { bus } from '../bus';

/**
 * How long an acknowledgement waits for the rest of a burst. Packets sent together arrive within a
 * millisecond or two of each other; one ack for all of them goes out after this. With an ack for each
 * packet, every ack is an I frame with a newer N(R). When the network swapped two of those, BPQ took the
 * older N(R) for a new one, dropped frames it had not sent yet and never sent again on that link.
 */
const ACK_DELAY_MS = 30;
/**
 * After a "choke" we wait this long for the "go on". It may have been lost, and nobody sends it twice, so after that
 * we try again; a node that is still busy answers with another choke. (Linux: 3 minutes as well.)
 */
export const nrTiming = { chokeMs: 180_000 };

const OP_CONREQ = 1, OP_CONACK = 2, OP_DISREQ = 3, OP_DISACK = 4, OP_INFO = 5, OP_INFOACK = 6;
const CHOKE = 0x80, NAK = 0x40, MORE = 0x20;
const MAX_DATA = 236;

// ---------------------------------------------------------------- INP3 frames

/** transport time meaning "unreachable" (10 ms units) */
export const INP3_HORIZON = 60000;
export const INP3_MAX_HOPS = 30;
const RIF_MAX = 256;

/** one routing information packet in a RIF */
export interface Rip { call: string; hops: number; tt: number; alias: string }

/** RIF frames (I-frame info, PID 0xCF): 0xFF, then RIPs, each frame at most 256 bytes. */
export function encodeRif(rips: Rip[]): Buffer[] {
  const out: Buffer[] = [];
  let cur: Buffer[] = [Buffer.from([0xff])], len = 1;
  for (const r of rips) {
    const c = parseCall(r.call);
    if (!c) continue;
    const alias = r.alias ? Buffer.from(r.alias.toUpperCase().slice(0, 6), 'latin1') : Buffer.alloc(0);
    const tt = Math.max(0, Math.min(INP3_HORIZON, Math.round(r.tt)));
    const rip = Buffer.concat([
      encodeAddr(c, false, false), Buffer.from([Math.min(255, r.hops), tt >> 8, tt & 0xff]),
      alias.length ? Buffer.concat([Buffer.from([alias.length + 2, 0]), alias]) : Buffer.alloc(0),
      Buffer.from([0]),
    ]);
    if (len + rip.length > RIF_MAX) { out.push(Buffer.concat(cur)); cur = [Buffer.from([0xff])]; len = 1; }
    cur.push(rip); len += rip.length;
  }
  if (len > 1) out.push(Buffer.concat(cur));
  return out;
}

/** The RIPs in a RIF; stops at anything that doesn't fit. */
export function parseRif(b: Buffer): Rip[] {
  const out: Rip[] = [];
  if (!b.length || b[0] !== 0xff) return out;
  let i = 1;
  while (i + 10 <= b.length) {
    const call = callStr(decodeAddr(b, i).a);
    const hops = b[i + 7], tt = b.readUInt16BE(i + 8);
    i += 10;
    let alias = '';
    while (i < b.length && b[i] !== 0) {
      const ol = b[i];
      if (ol < 2 || i + ol > b.length) return out;
      if (b[i + 1] === 0) alias = b.subarray(i + 2, i + ol).toString('latin1').replace(/[\0 ]+$/, '').trim().toUpperCase();
      i += ol;
    }
    i++; // the 0 that ends the options
    out.push({ call, hops, tt, alias });
  }
  return out;
}

/** A node we reach directly over one AX.25 link. `key` is "port|call"; `queue` waits while the link is being made. */
export interface Neighbour {
  key: string;
  port: string;
  call: string;
  digis: string[];
  quality: number;
  locked: boolean;
  link: Ax25Link | null;
  connecting: boolean;
  queue: Buffer[];
  lastUsed: number;
  lastHeard: number;
  /** the last link to this neighbour ended normally (DISC, idle close): its next "up" isn't logged */
  quietReopen?: boolean;
  /** INP3: the neighbour said "$N" in its L3RTT, or sent us a RIF */
  inp3?: boolean;
  /** INP3: smoothed L3RTT round trip, ms */
  rtt?: number;
  /** INP3: when our last L3RTT went out and is still unanswered (0 = answered) */
  rttSent?: number;
  rttMissed?: number;
  /** INP3: stopped calling this heard-only neighbour (lastHeard then); called again once heard again */
  rttGaveUp?: number;
  /** INP3: what we last told this neighbour, node call → transport time (10 ms) */
  advertised?: Map<string, { tt: number; hops: number }>;
}

/** tt / hops: an INP3 route (transport time in 10 ms units, hops from us) */
export interface Route { nb: string; quality: number; obs: number; locked: boolean; tt?: number; hops?: number }
/** A node we know of, with up to three routes to it, the best first. */
export interface Dest { call: string; alias: string; routes: Route[]; heard: number }

// ---------------------------------------------------------------- layer 4 circuit

/** The life of a circuit; it never comes back from 'closed'. */
export type CircuitState = 'connecting' | 'connected' | 'disconnecting' | 'closed';

/**
 * A layer-4 connection to another node, for one user. Numbered from 0 to 255 and acknowledged end to end. Emits
 * 'connected', 'data' (bytes) and 'closed' (reason).
 */
export class NrCircuit extends EventEmitter {
  state: CircuitState = 'connecting';
  yourIdx = 0;
  yourId = 0;
  window: number;
  vs = 0;
  vr = 0;
  va = 0;
  retries = 0;
  peerChoked = false;
  readonly started = Date.now();
  bytesQueued = 0;
  private sent = new Map<number, Buffer>();
  private txq: Buffer[] = [];
  private timer: NodeJS.Timeout | null = null;
  private ackTimer: NodeJS.Timeout | null = null;
  private chokeTimer: NodeJS.Timeout | null = null;
  private closeWhenDrained = false;

  /** `myIdx` and `myId` are our name for the circuit; the far node puts them on every packet to us. */
  constructor(
    private nr: NetRom,
    readonly myIdx: number,
    readonly myId: number,
    /** the far node */
    readonly remoteNode: string,
    /** the user this circuit carries: who they are and which node they came from */
    readonly user: string,
    readonly userNode: string,
    readonly outgoing: boolean,
    /** our side of the circuit: the node's call, or an application call the far end connected to */
    readonly localCall: string = nr.myCall,
  ) {
    super();
    this.window = nr.cfg.netrom.window;
  }

  /** Packets sent and not acknowledged (modulo 256). */
  private get outstanding() { return (this.vs - this.va + 256) % 256; }

  /** The 5-byte layer-4 header. What a, b, c and d mean depends on `op`. */
  private hdr(op: number, a: number, b: number, c: number, d: number): Buffer { return Buffer.from([a, b, c, d, op]); }

  /** Send a layer-4 packet to the far node. */
  private l3(l4: Buffer, data?: Buffer) { this.nr.sendL3(this.remoteNode, data ? Buffer.concat([l4, data]) : l4, undefined, this.localCall); }

  /** Ask for the connection: our window, the user, and the node the user is on. Repeated by the timer. */
  startConnect() {
    const data = Buffer.concat([Buffer.from([this.window]), encodeAddr(parseCall(this.user)!, false, false), encodeAddr(parseCall(this.userNode)!, false, false)]);
    this.l3(this.hdr(OP_CONREQ, this.myIdx, this.myId, 0, 0), data);
    this.arm();
  }

  /** Answer an incoming connect request. */
  acceptFrom(yourIdx: number, yourId: number, window: number) {
    this.yourIdx = yourIdx; this.yourId = yourId;
    this.window = Math.max(1, Math.min(this.window, window || this.window));
    this.state = 'connected';
    this.l3(this.hdr(OP_CONACK, yourIdx, yourId, this.myIdx, this.myId), Buffer.from([this.window]));
  }

  /** Queue data, cut to the 236 bytes one packet can hold. */
  send(data: Buffer) {
    if (this.state === 'closed' || this.state === 'disconnecting') return;
    for (let i = 0; i < data.length; i += MAX_DATA) { const c = Buffer.from(data.subarray(i, i + MAX_DATA)); this.txq.push(c); this.bytesQueued += c.length; }
    this.pump();
  }

  /** Bytes not acknowledged yet, sent or waiting. */
  get queued() { return this.bytesQueued; }

  /** Disconnect after everything has arrived there, or after 2 minutes at most. */
  disconnect() {
    if (this.state === 'closed' || this.state === 'disconnecting') return;
    if (this.state === 'connecting') { this.close('cancelled'); return; }
    this.closeWhenDrained = true;
    this.maybeClose();
    setTimeout(() => { if (this.state === 'connected') this.sendDisc(); }, 120_000).unref();
  }

  /** Send the disconnect if it was asked for and nothing is left to be acknowledged. */
  private maybeClose() {
    if (this.closeWhenDrained && this.state === 'connected' && !this.txq.length && this.outstanding === 0) this.sendDisc();
  }

  /** Acknowledge everything up to `vr` now. */
  private sendAck() {
    this.cancelAck();
    this.l3(this.hdr(OP_INFOACK, this.yourIdx, this.yourId, 0, this.vr));
  }

  /** The acknowledgement has gone out with something else. */
  private cancelAck() { if (this.ackTimer) clearTimeout(this.ackTimer); this.ackTimer = null; }

  /** Send a waiting acknowledgement, then the disconnect request. */
  private sendDisc() {
    if (this.ackTimer) this.sendAck();
    this.state = 'disconnecting';
    this.retries = 0;
    this.l3(this.hdr(OP_DISREQ, this.yourIdx, this.yourId, 0, 0));
    this.arm();
  }

  /** Send queued data as far as the window allows, but nothing while the far node says "choke". */
  private pump() {
    if (this.state !== 'connected' || this.peerChoked) return;
    while (this.txq.length && this.outstanding < this.window) {
      const d = this.txq.shift()!;
      this.bytesQueued -= d.length;
      this.sent.set(this.vs, d);
      this.l3(this.hdr(OP_INFO, this.yourIdx, this.yourId, this.vs, this.vr), d);
      this.vs = (this.vs + 1) % 256;
      if (!this.timer) this.arm();
    }
  }

  /** The far node says whether it can take more. */
  private setChoked(on: boolean) {
    this.peerChoked = on;
    if (this.chokeTimer) clearTimeout(this.chokeTimer);
    this.chokeTimer = on ? setTimeout(() => { this.chokeTimer = null; this.peerChoked = false; this.pump(); }, nrTiming.chokeMs) : null;
  }

  /** Start the answer timer again. */
  private arm() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.onTimeout(); }, this.nr.cfg.netrom.timeoutSec * 1000);
  }

  /** Stop the timer that waits for an answer. */
  private disarm() { if (this.timer) clearTimeout(this.timer); this.timer = null; }

  /** No answer in time: send the request or all unacknowledged data again, and give up after the set number of tries. */
  private onTimeout() {
    if (++this.retries > this.nr.cfg.netrom.retries) {
      this.close(this.state === 'connecting' ? `no answer from ${this.remoteNode}` : `circuit to ${this.remoteNode} timed out`);
      return;
    }
    if (this.state === 'connecting') { this.startConnect(); return; }
    if (this.state === 'disconnecting') { this.l3(this.hdr(OP_DISREQ, this.yourIdx, this.yourId, 0, 0)); this.arm(); return; }
    // send everything unacknowledged again
    for (let k = this.va; k !== this.vs; k = (k + 1) % 256) {
      const d = this.sent.get(k);
      if (d) this.l3(this.hdr(OP_INFO, this.yourIdx, this.yourId, k, this.vr), d);
    }
    if (this.outstanding) this.arm();
  }

  /** Everything before `nr` has arrived there. A number we have not sent is ignored. */
  private ack(nr: number) {
    const n = (nr - this.va + 256) % 256;
    if (n > this.outstanding) return;
    for (let i = 0; i < n; i++) { this.sent.delete(this.va); this.va = (this.va + 1) % 256; }
    if (n) { this.retries = 0; if (this.outstanding) this.arm(); else this.disarm(); }
  }

  /** L4 packet for this circuit. */
  handle(op: number, flags: number, tx: number, rx: number, data: Buffer) {
    switch (op) {
      case OP_CONACK:
        if (this.state !== 'connecting') return;
        this.disarm();
        if (flags & CHOKE) { this.close(`${this.remoteNode} refused the connection (busy)`); return; }
        this.yourIdx = tx; this.yourId = rx;
        if (data.length) this.window = Math.max(1, Math.min(this.window, data[0]));
        this.state = 'connected';
        this.retries = 0;
        this.emit('connected');
        this.pump();
        return;
      case OP_DISREQ:
        this.nr.sendL3(this.remoteNode, this.hdr(OP_DISACK, this.yourIdx, this.yourId, 0, 0), undefined, this.localCall);
        this.close(`${this.remoteNode} disconnected`);
        return;
      case OP_DISACK:
        this.close('disconnected');
        return;
      case OP_INFO:
        if (this.state !== 'connected' && this.state !== 'disconnecting') return;
        this.setChoked(!!(flags & CHOKE));
        this.ack(rx);
        if (tx === this.vr) {
          this.vr = (this.vr + 1) % 256;
          this.emit('data', data);
        }
        // acknowledge (an in-order packet, or tell them where we are), once for the whole burst
        this.ackTimer ??= setTimeout(() => this.sendAck(), ACK_DELAY_MS);
        this.pump();
        this.maybeClose();
        return;
      case OP_INFOACK:
        this.setChoked(!!(flags & CHOKE));
        this.ack(rx);
        if (flags & NAK) {
          // resend from what they asked for
          for (let k = this.va; k !== this.vs; k = (k + 1) % 256) { const d = this.sent.get(k); if (d) this.l3(this.hdr(OP_INFO, this.yourIdx, this.yourId, k, this.vr), d); }
        }
        this.pump();
        this.maybeClose();
        return;
    }
  }

  /** The end of the circuit, once: stop the timers, forget the data and tell the node and the session. */
  close(reason: string) {
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.disarm();
    this.cancelAck();
    this.setChoked(false);
    this.txq = []; this.sent.clear(); this.bytesQueued = 0;
    this.nr.circuitClosed(this);
    this.emit('closed', reason);
  }

  /** The circuit's state for the web console. */
  info() {
    return { idx: this.myIdx, remoteNode: this.remoteNode, user: this.user, userNode: this.userNode, state: this.state, outgoing: this.outgoing, started: this.started, window: this.window, outstanding: this.outstanding, queued: this.bytesQueued };
  }
}

// ---------------------------------------------------------------- routing + layer 3

/** Layers 3 and 4 of the node. Emits 'incoming' and 'circuit' (NrCircuit). */
export class NetRom extends EventEmitter {
  neighbours = new Map<string, Neighbour>();
  dests = new Map<string, Dest>();
  circuits = new Map<number, NrCircuit>();
  private timers: NodeJS.Timeout[] = [];
  l3In = 0;
  l3Out = 0;
  l3Fwd = 0;

  /** where the routing table is kept across restarts (set by the node); '' = not kept */
  stateFile = '';

  /** `cfg` is the live configuration: a changed setting counts from the next use. */
  constructor(public cfg: Config, private stack: Ax25Stack) { super(); }

  /** Save neighbours and routes, so a restart doesn't wait for every neighbour's next NODES broadcast. */
  saveState() {
    if (!this.stateFile) return;
    const nbs = [...this.neighbours.values()].map(n => ({ key: n.key, port: n.port, call: n.call, digis: n.digis, quality: n.quality, locked: n.locked, lastHeard: n.lastHeard }));
    const dests = [...this.dests.values()];
    try { fs.writeFileSync(this.stateFile + '.tmp', JSON.stringify({ saved: Date.now(), neighbours: nbs, dests })); fs.renameSync(this.stateFile + '.tmp', this.stateFile); }
    catch (e) { bus.warn('netrom', `saving routes: ${(e as Error).message}`); }
  }

  /** Routes saved within the last obsInit intervals come back, ageing as usual from here. */
  loadState() {
    if (!this.stateFile || !fs.existsSync(this.stateFile)) return;
    try {
      const st = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      const maxAge = Math.max(1, this.cfg.netrom.nodesIntervalMin) * 60_000 * Math.max(1, this.cfg.netrom.obsInit);
      if (!st.saved || Date.now() - st.saved > maxAge) return;
      const ports = new Set(this.cfg.ports.filter(p => p.enabled && p.quality > 0).map(p => p.name));
      for (const n of st.neighbours ?? []) {
        if (!ports.has(n.port) || this.neighbours.has(n.key)) continue;
        this.neighbours.set(n.key, { ...n, link: null, connecting: false, queue: [], lastUsed: 0 });
      }
      let k = 0;
      for (const d of st.dests ?? []) {
        if (d.call === this.myCall || this.appFor(d.call)) continue;
        // INP3 times are only good while the neighbour is measured: they come back with its next RIF
        const routes = (d.routes ?? []).filter((r: Route) => this.neighbours.has(r.nb)).map((r: Route) => ({ nb: r.nb, quality: r.quality, obs: r.obs, locked: r.locked }));
        if (!routes.length || this.dests.has(d.call)) continue;
        this.dests.set(d.call, { ...d, routes });
        k++;
      }
      bus.info('netrom', `${k} node(s) back from the saved routing table`);
    } catch (e) { bus.warn('netrom', `loading routes: ${(e as Error).message}`); }
  }

  /** The node's own NET/ROM call. */
  get myCall() { return this.cfg.node.call; }

  /**
   * Listen for NODES, load the saved table and start the timers (broadcast and ageing, idle links, L3RTT). Does
   * nothing when NET/ROM is off.
   */
  start() {
    if (!this.cfg.netrom.enabled) return;
    this.stack.on('ui', (port: Port, f: Frame) => { if (f.pid === PID_NETROM && callStr(f.dest) === 'NODES') this.onNodes(port, f); });
    this.loadLocked();
    this.loadState();
    // first broadcast soon after start, then every interval
    this.timers.push(setTimeout(() => this.broadcast(), 15_000));
    this.timers.push(setInterval(() => { this.age(); this.broadcast(); this.saveState(); }, Math.max(1, this.cfg.netrom.nodesIntervalMin) * 60_000));
    this.timers.push(setInterval(() => this.idleLinks(), 60_000));
    this.timers.push(setInterval(() => this.rttTick(), Math.max(1, this.cfg.netrom.l3rttSec || 60) * 1000));
  }

  /** Stop the timers, save the table and close circuits and links. */
  stop() {
    for (const t of this.timers) { clearTimeout(t); clearInterval(t); }
    this.timers = [];
    if (this.rifTimer) { clearTimeout(this.rifTimer); this.rifTimer = null; }
    this.saveState();
    for (const c of [...this.circuits.values()]) c.close('node shutting down');
    for (const n of this.neighbours.values()) n.link?.disconnect();
  }

  /** Neighbours with a fixed quality (Ports → peer quality). */
  loadLocked() {
    for (const p of this.cfg.ports) {
      if (!p.enabled || p.kind !== 'axudp') continue;
      for (const peer of p.peers ?? []) {
        if (!peer.enabled || !peer.quality) continue;
        const nb = this.neighbour(p.name, peer.call, []);
        nb.quality = peer.quality;
        nb.locked = true;
      }
    }
  }

  /** The entry for a neighbour; made when it is new, with its port's quality. */
  private neighbour(port: string, call: string, digis: string[]): Neighbour {
    const key = `${port}|${call}`;
    let nb = this.neighbours.get(key);
    if (!nb) {
      const pc = this.cfg.ports.find(p => p.name === port);
      nb = { key, port, call, digis, quality: pc?.quality ?? 0, locked: false, link: null, connecting: false, queue: [], lastUsed: 0, lastHeard: 0 };
      this.neighbours.set(key, nb);
    }
    return nb;
  }

  // ---------------------------------------------------------------- NODES

  /**
   * A NODES broadcast: the sender itself and every node it lists. A route's quality is the listed one times our
   * quality for that neighbour, over 256. Routes that lead back through us are left out.
   */
  private onNodes(port: Port, f: Frame) {
    const info = f.info ?? Buffer.alloc(0);
    if (!info.length || info[0] !== 0xff) return;
    if (f.digis.length) return; // only from direct neighbours
    const pq = port.cfg.quality;
    if (!pq) return;
    const from = callStr(f.src);
    if (from === this.myCall) return;
    const alias = info.subarray(1, 7).toString('latin1').replace(/[\0 ]+$/, '').trim();
    const nb = this.neighbour(port.name, from, []);
    nb.lastHeard = Date.now();
    const q = nb.locked ? nb.quality : pq;
    if (!nb.locked) nb.quality = pq;
    const ttlObs = this.cfg.netrom.obsInit;
    this.setRoute(from, alias, nb.key, q, ttlObs);
    let n = 0;
    for (let off = 7; off + 21 <= info.length; off += 21) {
      const dest = callStr(decodeAddr(info, off).a);
      const dAlias = info.subarray(off + 7, off + 13).toString('latin1').replace(/[\0 ]+$/, '').trim();
      const best = callStr(decodeAddr(info, off + 13).a);
      const eq = info[off + 20];
      if (dest === this.myCall || best === this.myCall || this.appFor(dest)) continue; // split horizon; our own application calls are ours
      const quality = Math.floor((eq * q + 128) / 256);
      if (quality < this.cfg.netrom.minQuality) continue;
      this.setRoute(dest, dAlias, nb.key, quality, ttlObs);
      n++;
    }
    bus.emit('nodes:changed');
    void n;
  }

  /** A route heard in NODES: put it in or make it fresh again. A locked route keeps its values. */
  private setRoute(call: string, alias: string, nbKey: string, quality: number, obs: number) {
    let d = this.dests.get(call);
    if (!d) { d = { call, alias, routes: [], heard: Date.now() }; this.dests.set(call, d); }
    if (alias) d.alias = alias;
    d.heard = Date.now();
    let r = d.routes.find(x => x.nb === nbKey);
    if (!r) { r = { nb: nbKey, quality, obs, locked: false }; d.routes.push(r); }
    if (!r.locked) { r.quality = quality; r.obs = obs; }
    this.sortRoutes(d);
  }

  /** INP3 routes (by transport time) before quality-only ones (by quality); three kept */
  private sortRoutes(d: Dest) {
    d.routes.sort((a, b) => (a.tt === undefined ? 1 : 0) - (b.tt === undefined ? 1 : 0) || (a.tt ?? 0) - (b.tt ?? 0) || b.quality - a.quality);
    if (d.routes.length > 3) d.routes.length = 3;
  }

  /** each broadcast interval routes we have not heard again lose a point; at 0 they are gone */
  private age() {
    for (const [k, d] of this.dests) {
      d.routes = d.routes.filter(r => r.locked || --r.obs > 0);
      if (!d.routes.length) this.dests.delete(k);
    }
    bus.emit('nodes:changed');
    this.scheduleRif();
  }

  /** an application call of ours (NODES destination with its own call) */
  appFor(call: string) { return (this.cfg.applications ?? []).find(a => a.call && a.call.toUpperCase() === call.toUpperCase()); }

  private lastPortBroadcast = new Map<string, number>();

  /** NODES on one port only (when it comes up), at most once a minute per port */
  broadcastPort(port: Port) {
    const last = this.lastPortBroadcast.get(port.name) ?? 0;
    if (Date.now() - last < 60_000) return;
    this.broadcast(port);
  }

  /** NODES on every port that broadcasts (or only on one); returns the ports it went out on */
  broadcast(only?: Port): string[] {
    if (!this.cfg.netrom.enabled) return [];
    const entries: Buffer[] = [];
    // our application calls first: "reach SALCHT:NA7KR-4 through me"
    const me = parseCall(this.myCall);
    for (const a of this.cfg.applications ?? []) {
      const ac = parseCall(a.call);
      if (!ac || !me) continue;
      const e = Buffer.alloc(21, 0x20);
      encodeAddr(ac, false, false).copy(e, 0);
      e.write(a.alias.toUpperCase().padEnd(6, ' ').slice(0, 6), 7, 'latin1');
      encodeAddr(me, false, false).copy(e, 13);
      e[20] = Math.max(1, Math.min(255, a.quality || 255));
      entries.push(e);
    }
    const own = entries.length; // up to here: ours, all that a port with "only my own nodes" sends
    for (const d of this.dests.values()) {
      const r = d.routes[0];
      if (!r || r.quality < this.cfg.netrom.minQuality || (!r.locked && r.obs < this.cfg.netrom.obsMinBroadcast)) continue;
      const nb = this.neighbours.get(r.nb);
      const dc = parseCall(d.call), nc = nb && parseCall(nb.call);
      if (!dc || !nc) continue;
      const e = Buffer.alloc(21, 0x20);
      encodeAddr(dc, false, false).copy(e, 0);
      e.write(d.alias.padEnd(6, ' ').slice(0, 6), 7, 'latin1');
      encodeAddr(nc, false, false).copy(e, 13);
      e[20] = r.quality;
      entries.push(e);
    }
    const head = Buffer.concat([Buffer.from([0xff]), Buffer.from(this.cfg.node.alias.padEnd(6, ' ').slice(0, 6), 'latin1')]);
    const sent: string[] = [], fullPorts: string[] = [], ownPorts: string[] = [];
    for (const port of this.stack.ports.values()) {
      if (only && port !== only) continue;
      if (!port.cfg.enabled || !port.cfg.nodesBroadcast || !port.cfg.quality || !port.up) continue;
      this.lastPortBroadcast.set(port.name, Date.now());
      const list = port.cfg.nodesOwnOnly ? entries.slice(0, own) : entries;
      // every route goes out on every port with the full list; a neighbour that is itself the best way to a node drops that entry (see the check of 'best' in the receiving part)
      const chunks: Buffer[][] = [];
      for (let i = 0; i < list.length; i += 11) chunks.push(list.slice(i, i + 11));
      if (!chunks.length) chunks.push([]);
      for (const c of chunks) this.stack.sendUI(port, this.myCall, 'NODES', PID_NETROM, Buffer.concat([head, ...c]));
      sent.push(port.name);
      (port.cfg.nodesOwnOnly ? ownPorts : fullPorts).push(port.name);
    }
    // only what really went out: a port with NODES broadcast off (fm991) logged "NODES broadcast on fm991" before
    const up = only ? ' (port up)' : '';
    if (fullPorts.length) bus.info('netrom', `NODES broadcast on ${fullPorts.join(', ')}${up}: ${entries.length} destination(s)`);
    if (ownPorts.length) bus.info('netrom', `NODES broadcast on ${ownPorts.join(', ')}${up}: only this node and its ${own} application call(s)`);
    return sent;
  }

  // ---------------------------------------------------------------- lookups

  /** Look a node up by callsign or alias. */
  findDest(name: string): Dest | undefined {
    const n = name.toUpperCase();
    if (this.dests.has(n)) return this.dests.get(n);
    const c = parseCall(n);
    if (c && this.dests.has(callStr(c))) return this.dests.get(callStr(c));
    for (const d of this.dests.values()) if (d.alias === n) return d;
    return undefined;
  }

  // ---------------------------------------------------------------- layer 3 out

  /** Send a layer-4 packet to a node. Without a route it is dropped; the circuit's timer sends it again. */
  sendL3(dest: string, l4: Buffer, ttl = this.cfg.netrom.ttl, from = this.myCall) {
    const o = parseCall(from), d = parseCall(dest);
    if (!o || !d) return;
    // BPQ ignores NET/ROM packets of only 20 bytes (L3 + a bare L4 header): pad INFOACK, DISREQ,
    // DISACK … with one zero byte, as BPQ itself does. Without it BPQ never saw our acks and only
    // carried on after its own timeout (the "stalls"), and kept repeating disconnects.
    const body = l4.length === 5 ? Buffer.concat([l4, Buffer.from([0])]) : l4;
    const pkt = Buffer.concat([encodeAddr(o, false, false), encodeAddr(d, false, true), Buffer.from([ttl]), body]);
    this.l3Out++;
    this.route(dest, pkt);
  }

  /**
   * Pass a packet to the best neighbour for `dest`, but not to `exclude` (where it came from). False when there is no
   * route.
   */
  private route(dest: string, pkt: Buffer, exclude?: string): boolean {
    const d = this.dests.get(dest);
    const r = d?.routes.find(x => x.nb !== exclude && this.neighbours.has(x.nb));
    if (!r) return false;
    this.toNeighbour(this.neighbours.get(r.nb)!, pkt);
    return true;
  }

  /**
   * Send on the neighbour's link. Without a link the packet waits (200 at most) while one is made; if that fails,
   * what waited is dropped.
   */
  private toNeighbour(nb: Neighbour, pkt: Buffer) {
    nb.lastUsed = Date.now();
    if (nb.link && (nb.link.state === 'connected' || nb.link.state === 'recovery')) { nb.link.send(pkt, PID_NETROM); return; }
    nb.queue.push(pkt);
    if (nb.queue.length > 200) nb.queue.shift();
    if (nb.connecting) return;
    nb.connecting = true;
    this.stack.connect(nb.port, this.myCall, nb.call, nb.digis).then(link => {
      nb.connecting = false;
      this.attach(nb, link);
    }, e => {
      nb.connecting = false;
      nb.queue = [];
      bus.warn('netrom', `link to neighbour ${nb.call} on ${nb.port} failed: ${(e as Error).message}`);
    });
  }

  private linkHandlers = new Map<Ax25Link, (pid: number, d: Buffer) => void>();

  /** Use this AX.25 link for the neighbour from now on, instead of one it may have had, and send what waited. */
  private attach(nb: Neighbour, link: Ax25Link) {
    if (nb.link && nb.link !== link && nb.link.state !== 'closed') nb.link.disconnect();
    nb.link = link;
    link.owner = 'netrom';
    const onData = (pid: number, d: Buffer) => { if (pid === PID_NETROM) this.l3Received(nb, d); };
    this.linkHandlers.set(link, onData);
    link.on('data', onData);
    link.once('closed', (reason?: string) => {
      this.linkHandlers.delete(link);
      if (nb.link !== link) return;
      nb.link = null;
      // links close when idle and open again when needed, many times a day: only a real loss is news
      nb.quietReopen = !linkLost(reason);
      if (!nb.quietReopen) bus.warn('netrom', `link to neighbour ${nb.call} on ${nb.port} lost: ${reason}`);
      if (nb.inp3 && !nb.quietReopen) this.inp3Lost(nb, `link lost: ${reason}`);
      else nb.advertised = undefined; // a new link starts with the whole table again
    });
    const q = nb.queue; nb.queue = [];
    for (const p of q) link.send(p, PID_NETROM);
    if (!nb.quietReopen) bus.info('netrom', `link to neighbour ${nb.call} on ${nb.port} is up`);
  }

  /**
   * An incoming AX.25 link that carries NET/ROM: its first I frame had PID 0xCF, or it comes
   * from a known neighbour (BPQ opens the link and stays quiet until it has traffic).
   */
  adoptLink(link: Ax25Link, first?: Buffer) {
    const nb = this.neighbour(link.port.name, link.remoteCall, link.digis.map(callStr));
    nb.lastHeard = Date.now();
    this.attach(nb, link);
    if (first) this.l3Received(nb, first);
  }

  /** Give an adopted link back (a person at that call typed text instead). */
  releaseLink(link: Ax25Link) {
    const h = this.linkHandlers.get(link);
    if (h) link.off('data', h);
    this.linkHandlers.delete(link);
    for (const nb of this.neighbours.values()) if (nb.link === link) nb.link = null;
    link.owner = 'none';
  }

  /** A node we have heard NODES from, or a configured, enabled peer on that port. */
  isNeighbour(port: string, call: string): boolean {
    const nb = this.neighbours.get(`${port}|${call}`);
    if (nb && (nb.locked || nb.lastHeard > 0)) return true;
    const pc = this.cfg.ports.find(p => p.name === port);
    return !!pc?.peers?.some(p => p.enabled && p.call === call);
  }

  /** Every minute: close links unused for the set time, unless a circuit or INP3 needs them. */
  private idleLinks() {
    const limit = Date.now() - this.cfg.netrom.linkIdleMin * 60_000;
    for (const nb of this.neighbours.values()) {
      if (!nb.link || nb.lastUsed > limit || nb.link.lastActivity > limit) continue;
      if (nb.inp3 && this.inp3Port(nb)) continue; // INP3 neighbour links stay up (L3RTT keeps them busy anyway)
      const used = [...this.circuits.values()].some(c => this.dests.get(c.remoteNode)?.routes[0]?.nb === nb.key);
      if (!used) { nb.link.disconnect(); }
    }
  }

  // ---------------------------------------------------------------- INP3

  private rifTimer: NodeJS.Timeout | null = null;

  /** INP3 is on for this neighbour's port */
  inp3Port(nb: Neighbour): boolean {
    const pc = this.cfg.ports.find(p => p.name === nb.port);
    return !!(pc?.enabled && pc.inp3 && pc.quality > 0);
  }

  /** Is there a working link to this neighbour now? */
  private linkUp(nb: Neighbour) { return !!nb.link && (nb.link.state === 'connected' || nb.link.state === 'recovery'); }

  /** this neighbour link's time, 10 ms units (1 s until measured) */
  private linkTt(nb: Neighbour) { return nb.rtt !== undefined ? Math.max(1, Math.round(nb.rtt / 10)) : 100; }

  /** each l3rttSec: measure every INP3 neighbour, count the ones that stopped answering, pass on changes */
  rttTick() {
    if (!this.cfg.netrom.enabled) return;
    for (const nb of this.neighbours.values()) {
      if (!this.inp3Port(nb)) continue;
      // measured: neighbours with a link, configured ones, and ones heard lately (NODES, a link in);
      // one only heard that never answers isn't called again until it is heard again
      if (!this.linkUp(nb) && !nb.locked && !nb.inp3) {
        const lately = Date.now() - Math.max(1, this.cfg.netrom.nodesIntervalMin) * 2 * 60_000;
        if (nb.lastHeard < lately || nb.rttGaveUp === nb.lastHeard) continue;
        if ((nb.rttMissed ?? 0) >= 3) { nb.rttGaveUp = nb.lastHeard; nb.rttSent = 0; nb.rttMissed = 0; continue; }
      }
      if (nb.rttSent) {
        nb.rttMissed = (nb.rttMissed ?? 0) + 1;
        if (nb.rttMissed >= 3 && nb.inp3) this.inp3Lost(nb, 'no answer to L3RTT');
        // a configured neighbour that is down: try every 10th time, not every minute
        if (nb.rttMissed >= 3 && !this.linkUp(nb) && nb.rttMissed % 10) continue;
      }
      this.sendRtt(nb);
    }
    this.sendRifUpdates();
  }

  /** Send an L3RTT frame, which comes back with our own time in it. "$N" in it says that we speak INP3. */
  private sendRtt(nb: Neighbour) {
    const me = parseCall(this.myCall), to = parseCall('L3RTT');
    if (!me || !to) return;
    const t = String(Date.now() % 1e9).padStart(10);
    const text = `L3RTT:${t}${t}${t}${t} ${this.cfg.node.alias.padEnd(6)} LEVEL3_V2.1 URONode-NG $M${INP3_HORIZON} $N\r`;
    nb.rttSent = Date.now();
    this.toNeighbour(nb, Buffer.concat([encodeAddr(me, false, false), encodeAddr(to, false, true), Buffer.from([this.cfg.netrom.ttl, 0, 0, 0, 0, OP_INFO]), Buffer.from(text, 'latin1')]));
  }

  /** An L3RTT frame: ours coming back (a measurement), or a neighbour's, which goes straight back. */
  private onL3rtt(nb: Neighbour, origin: string, pkt: Buffer) {
    const text = pkt.subarray(20).toString('latin1');
    if (origin === this.myCall) {
      const m = /^L3RTT:\s*(\d+)/.exec(text);
      if (!m) return;
      const rtt = (Date.now() % 1e9 - Number(m[1]) + 1e9) % 1e9;
      if (rtt > 300_000) return;
      const first = nb.rtt === undefined;
      nb.rtt = first ? rtt : Math.round((nb.rtt! * 7 + rtt) / 8);
      nb.rttSent = 0; nb.rttMissed = 0;
      // routes through a neighbour that answers stay fresh
      for (const d of this.dests.values()) for (const r of d.routes) if (r.nb === nb.key && r.tt !== undefined && !r.locked) r.obs = this.cfg.netrom.obsInit;
      if (first && nb.inp3 && this.inp3Port(nb)) this.sendRif(nb, true);
      return;
    }
    this.toNeighbour(nb, Buffer.from(pkt));
    if (this.inp3Port(nb) && text.includes('$N') && !nb.inp3) {
      nb.inp3 = true;
      bus.info('netrom', `neighbour ${nb.call} on ${nb.port} speaks INP3`);
      if (nb.rtt !== undefined) this.sendRif(nb, true);
    }
  }

  /** A routing information frame from an INP3 neighbour. */
  private onRif(nb: Neighbour, pkt: Buffer) {
    if (!this.inp3Port(nb)) return;
    if (!nb.inp3) { nb.inp3 = true; bus.info('netrom', `neighbour ${nb.call} on ${nb.port} speaks INP3`); }
    nb.lastHeard = Date.now();
    const lt = this.linkTt(nb);
    for (const r of parseRif(pkt)) {
      if (r.call === this.myCall || this.appFor(r.call)) continue;
      const tt = r.tt + lt, hops = r.hops + 1;
      if (r.tt >= INP3_HORIZON || tt >= INP3_HORIZON || hops > INP3_MAX_HOPS) { this.dropInp3(r.call, nb.key); continue; }
      this.setInp3Route(r.call, r.alias, nb, tt, hops);
    }
    if (!nb.advertised && nb.rtt !== undefined) this.sendRif(nb, true);
    bus.emit('nodes:changed');
    this.scheduleRif();
  }

  /** A route from INP3, with its time. Also gets a quality, for neighbours that only know NODES. */
  private setInp3Route(call: string, alias: string, nb: Neighbour, tt: number, hops: number) {
    let d = this.dests.get(call);
    if (!d) { d = { call, alias, routes: [], heard: Date.now() }; this.dests.set(call, d); }
    if (alias) d.alias = alias;
    d.heard = Date.now();
    // a quality for NODES broadcasts to neighbours without INP3: the neighbour's, less a little per hop
    const q = Math.max(this.cfg.netrom.minQuality, Math.floor(nb.quality * Math.pow(0.9, hops - 1)));
    let r = d.routes.find(x => x.nb === nb.key);
    if (!r) { r = { nb: nb.key, quality: q, obs: this.cfg.netrom.obsInit, locked: false }; d.routes.push(r); }
    if (!r.locked) { r.quality = q; r.obs = this.cfg.netrom.obsInit; }
    r.tt = tt; r.hops = hops;
    this.sortRoutes(d);
  }

  /** Forget the INP3 route to `call` through this neighbour, and the node with it if it was the last one. */
  private dropInp3(call: string, nbKey: string) {
    const d = this.dests.get(call);
    if (!d) return;
    d.routes = d.routes.filter(r => r.locked || r.nb !== nbKey || r.tt === undefined);
    if (!d.routes.length) this.dests.delete(call);
  }

  /** an INP3 neighbour gone (link lost, L3RTT unanswered): its routes go now, not hours later */
  private inp3Lost(nb: Neighbour, why: string) {
    nb.inp3 = false; nb.rtt = undefined; nb.rttSent = 0; nb.advertised = undefined;
    for (const d of [...this.dests.values()]) for (const r of [...d.routes]) if (r.nb === nb.key && r.tt !== undefined) this.dropInp3(d.call, nb.key);
    bus.warn('netrom', `INP3 neighbour ${nb.call} on ${nb.port}: ${why}, its routes are gone`);
    bus.emit('nodes:changed');
    this.scheduleRif();
  }

  /** what we tell one neighbour: ourselves, our application calls, our INP3 routes not through it (not on a port with "only my own nodes") */
  private rifTable(nb: Neighbour): Map<string, Rip> {
    const t = new Map<string, Rip>();
    t.set(this.myCall, { call: this.myCall, hops: 0, tt: 0, alias: this.cfg.node.alias });
    for (const a of this.cfg.applications ?? []) if (a.call) t.set(a.call.toUpperCase(), { call: a.call.toUpperCase(), hops: 0, tt: 0, alias: a.alias });
    if (this.cfg.ports.find(p => p.name === nb.port)?.nodesOwnOnly) return t;
    for (const d of this.dests.values()) {
      const r = d.routes[0];
      if (!r || r.tt === undefined || r.hops === undefined || r.nb === nb.key || r.hops >= INP3_MAX_HOPS || t.has(d.call)) continue;
      t.set(d.call, { call: d.call, hops: r.hops, tt: r.tt, alias: d.alias });
    }
    return t;
  }

  /** Send a neighbour the whole table, or what changed since last time (gone = horizon). */
  sendRif(nb: Neighbour, full: boolean) {
    const table = this.rifTable(nb);
    const adv = full || !nb.advertised ? new Map<string, { tt: number; hops: number }>() : nb.advertised;
    const rips: Rip[] = [];
    for (const [call, r] of table) {
      const old = adv.get(call);
      if (old && old.hops === r.hops && Math.abs(old.tt - r.tt) <= Math.max(5, old.tt / 10)) continue;
      rips.push(r);
      adv.set(call, { tt: r.tt, hops: r.hops });
    }
    for (const [call, old] of [...adv]) if (!table.has(call)) { rips.push({ call, hops: old.hops, tt: INP3_HORIZON, alias: '' }); adv.delete(call); }
    nb.advertised = adv;
    for (const f of encodeRif(rips)) this.toNeighbour(nb, f);
  }

  /** Tell every measured INP3 neighbour what has changed. */
  private sendRifUpdates() {
    for (const nb of this.neighbours.values()) if (nb.inp3 && nb.rtt !== undefined && this.inp3Port(nb) && this.linkUp(nb)) this.sendRif(nb, false);
  }

  /** pass changes on soon, a few at once */
  private scheduleRif() {
    if (this.rifTimer) return;
    this.rifTimer = setTimeout(() => { this.rifTimer = null; this.sendRifUpdates(); }, 2000);
  }

  // ---------------------------------------------------------------- layer 3 in

  /**
   * A packet from a neighbour: INP3 or L3RTT, one to pass on (its time to live one less, so that a loop ends), or one
   * for us. For a circuit both the index and the id must be right.
   */
  private l3Received(nb: Neighbour, pkt: Buffer) {
    nb.lastUsed = Date.now();
    if (pkt.length && pkt[0] === 0xff) { this.onRif(nb, pkt); return; }
    if (pkt.length < 20) return;
    const origin = callStr(decodeAddr(pkt, 0).a);
    const dest = callStr(decodeAddr(pkt, 7).a);
    const ttl = pkt[14];
    if (dest === 'L3RTT') { this.onL3rtt(nb, origin, pkt); return; }
    if (origin === this.myCall) return;
    // make sure we can answer: a node we hear traffic from is reachable through this neighbour
    if (!this.dests.has(origin) || !this.dests.get(origin)!.routes.length) {
      this.setRoute(origin, '', nb.key, Math.max(this.cfg.netrom.minQuality, Math.floor(nb.quality / 2)), this.cfg.netrom.obsInit);
    }
    if (dest !== this.myCall && !this.appFor(dest)) {
      if (ttl <= 1) return;
      const fwd = Buffer.from(pkt);
      fwd[14] = ttl - 1;
      if (this.route(dest, fwd, nb.key) || this.route(dest, fwd)) this.l3Fwd++;
      return;
    }
    this.l3In++;
    const l4 = pkt.subarray(15);
    const [a, b, tx, rx, opf] = l4;
    const op = opf & 0x0f, flags = opf & 0xf0, data = Buffer.from(l4.subarray(5));
    if (op === OP_CONREQ) { this.onConnectRequest(origin, a, b, data, dest); return; }
    // everything else is addressed to one of our circuits by our index / id
    const c = this.circuits.get(a);
    if (!c || c.myId !== b) {
      if (op === OP_DISREQ) this.sendL3(origin, Buffer.from([a, b, 0, 0, OP_DISACK]));
      return;
    }
    c.handle(op, flags, tx, rx, data);
  }

  /**
   * A free circuit number, picked at random so that a late packet of an old circuit does not fit; null when all 256
   * are taken.
   */
  private newIndex(): number | null {
    for (let i = 0; i < 256; i++) {
      const k = (crypto.randomInt(0, 256) + i) % 256;
      if (!this.circuits.has(k)) return k;
    }
    return null;
  }

  /** Another node asks for a circuit. A repeat of the same request gets the same answer again, not a second circuit. */
  private onConnectRequest(origin: string, yourIdx: number, yourId: number, data: Buffer, to: string = this.myCall) {
    // a repeat of a request we already answered
    for (const c of this.circuits.values()) {
      if (!c.outgoing && c.remoteNode === origin && c.yourIdx === yourIdx && c.yourId === yourId) { c.acceptFrom(yourIdx, yourId, c.window); return; }
    }
    if (data.length < 15) return;
    const window = data[0];
    const user = callStr(decodeAddr(data, 1).a);
    const userNode = callStr(decodeAddr(data, 8).a);
    const idx = this.newIndex();
    if (idx === null || this.listenerCount('incoming') === 0) {
      this.sendL3(origin, Buffer.from([yourIdx, yourId, 0, 0, OP_CONACK | CHOKE]), this.cfg.netrom.ttl);
      return;
    }
    const c = new NrCircuit(this, idx, crypto.randomInt(0, 256), origin, user, userNode, false, to.toUpperCase());
    this.circuits.set(idx, c);
    c.acceptFrom(yourIdx, yourId, window);
    bus.info('netrom', `circuit from ${user} at ${userNode} via ${origin}${to.toUpperCase() !== this.myCall ? ` to ${to.toUpperCase()}` : ''}`);
    bus.emit('circuits:changed');
    this.emit('circuit', c);
    this.emit('incoming', c);
  }

  /** Open a circuit to a NET/ROM node, carrying `user`. */
  connect(destName: string, user: string): Promise<NrCircuit> {
    const d = this.findDest(destName);
    if (!d) return Promise.reject(new Error(`${destName} is not in the nodes list`));
    const idx = this.newIndex();
    if (idx === null) return Promise.reject(new Error('no free circuits'));
    const c = new NrCircuit(this, idx, crypto.randomInt(0, 256), d.call, user, this.myCall, true);
    this.circuits.set(idx, c);
    bus.emit('circuits:changed');
    this.emit('circuit', c);
    return new Promise((resolve, reject) => {
      const up = () => { c.off('closed', fail); resolve(c); };
      const fail = (why: string) => { c.off('connected', up); reject(new Error(why)); };
      c.once('connected', up);
      c.once('closed', fail);
      c.startConnect();
    });
  }

  /** A circuit has ended, forget it. */
  circuitClosed(c: NrCircuit) {
    if (this.circuits.get(c.myIdx) === c) this.circuits.delete(c.myIdx);
    bus.emit('circuits:changed');
  }

  // ---------------------------------------------------------------- views

  /** The known nodes with their best route, for the console and the NODES command. */
  nodesList() {
    return [...this.dests.values()].map(d => {
      const r = d.routes[0];
      const nb = r && this.neighbours.get(r.nb);
      return { call: d.call, alias: d.alias, quality: r?.quality ?? 0, obs: r?.obs ?? 0, via: nb?.call ?? '', port: nb?.port ?? '', routes: d.routes.length,
        /** INP3: transport time in ms and hops, when the best route has them */
        time: r?.tt !== undefined ? r.tt * 10 : null, hops: r?.hops ?? null };
    }).sort((a, b) => (a.alias || a.call).localeCompare(b.alias || b.call));
  }

  /** The neighbours, for the console and the ROUTES command. */
  routesList() {
    return [...this.neighbours.values()].map(n => ({
      port: n.port, call: n.call, quality: n.quality, locked: n.locked, link: n.link?.state ?? '',
      dests: [...this.dests.values()].filter(d => d.routes.some(r => r.nb === n.key)).length,
      lastHeard: n.lastHeard,
      inp3: !!n.inp3 && this.inp3Port(n), rtt: n.rtt ?? null,
    }));
  }
}

export type { Addr };

/** an AX.25 link that ended without a normal disconnect: no answer, retries used up, busy, FRMR */
export function linkLost(reason = ''): boolean {
  return /no answer from|retry count exceeded|busy \(DM\)|FRMR/.test(reason);
}
