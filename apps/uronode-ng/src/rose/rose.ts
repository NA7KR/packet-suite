/**
 * File Name rose.ts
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
 * Part of : ROSE
 * Purpose : The ROSE network layer: neighbours, routes and calls.
 *
 * ROSE (RATS Open Systems Environment), the network layer of FPAC nodes and RATS switches: links to neighbours
 * with restart, calls to a callsign at a 10-digit address, flow control, reset and clearing. Written from F6BVP's
 * specification (see packet.ts); section numbers in the comments are that document's.
 *
 * This node is an end point: it makes calls and answers calls for its own address. It does not relay calls for
 * others (they are cleared as "not obtainable", as Linux does with routing_control 0), and routes are typed in.
 */
import { EventEmitter } from 'node:events';
import type { Config, RoseNeighbourConfig } from '../config';
import type { Ax25Link } from '../ax25/link';
import type { Ax25Stack } from '../ax25/stack';
import { normCall } from '../ax25/frame';
import { bus } from '../bus';
import {
  CAUSE, CallRequest, PID_ROSE, PID_SEGMENT, Reassembler, T, buildCallRequest, clearText, dataPacket, newTag, normAddress, packet,
  readCallRequest, readHeader, showAddress,
} from './packet';

/** ms (section 8); drain = how long a disconnect waits for queued data. The tests shorten them. */
export const TIMERS = { t0: 180_000, t1: 200_000, t2: 180_000, t3: 180_000, holdback: 1000, linkFail: 120_000, drain: 120_000 };

const WINDOW = 7;
/** acknowledge at once after this many packets (the window is 7, but a switch may use less) */
const ACK_AFTER = 3;
/** Linux's maximum_virtual_circuits */
const MAX_LCI = 50;
const MAX_DATA = 250;

/** 'resetting' and 'clearing' wait for the other end's confirmation. */
export type RoseCallState = 'calling' | 'data' | 'resetting' | 'clearing' | 'closed';

/** A neighbour from the settings and all that goes on with it now. */
export interface RoseNeighbour {
  call: string;
  port: string;
  digis: string[];
  link: Ax25Link | null;
  opening: boolean;
  /** the restart handshake is done: calls may be set up (3.2) */
  restarted: boolean;
  /** which end of the channel numbers we pick from (6.2) */
  ascending: boolean;
  calls: Map<number, RoseCall>;
  /** channels we cleared without a call object, until they are confirmed */
  clearing: Map<number, NodeJS.Timeout>;
  /** calls waiting for the link */
  waiting: RoseCall[];
  t0: NodeJS.Timeout | null;
  failedAt: number;
  segments: Reassembler;
  detach: () => void;
}

/**
 * One call. `vs` is the next number to send, `va` the oldest not acknowledged, `vr` the next we expect. Emits
 * 'connected', 'data', 'failed' and 'closed' (reason).
 */
export class RoseCall extends EventEmitter {
  private static seq = 0;
  readonly id = ++RoseCall.seq;
  readonly started = Date.now();
  state: RoseCallState = 'calling';
  nb: RoseNeighbour | null = null;
  lci = 0;
  /** neighbours still to try, in the route's order */
  candidates: RoseNeighbour[] = [];
  bytesIn = 0;
  bytesOut = 0;
  vs = 0;
  vr = 0;
  va = 0;
  private unacked: Buffer[] = [];
  private txq: Buffer[] = [];
  private peerBusy = false;
  private toAck = 0;
  private ackTimer: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private closeWhenDrained = false;

  constructor(private rose: Rose, readonly outgoing: boolean, readonly request: CallRequest) { super(); }

  /** the callsign and address at the other end */
  get remoteCall() { return this.outgoing ? this.request.called.call : this.request.calling.call; }
  /** The ROSE address of the other end. */
  get remoteAddress() { return this.outgoing ? this.request.called.address : this.request.calling.address; }
  /** the callsign on this node */
  get localCall() { return this.outgoing ? this.request.calling.call : this.request.called.call; }
  /** Bytes not acknowledged yet, sent or waiting. */
  get queued() { return [...this.txq, ...this.unacked].reduce((n, b) => n + b.length, 0); }

  /** Is the call in one of these states? */
  private is(...s: RoseCallState[]) { return s.includes(this.state); }
  /** A packet to the neighbour this call goes through. */
  private out(b: Buffer) { if (this.nb) this.rose.transmit(this.nb, b); }
  /** The one timer of a call; what it waits for depends on the state. */
  private startTimer(ms: number, fn: () => void) {
    this.stopTimer();
    this.timer = setTimeout(() => { this.timer = null; fn(); }, ms);
    this.timer.unref();
  }
  /** What we waited for has come. */
  private stopTimer() { if (this.timer) clearTimeout(this.timer); this.timer = null; }

  /** the link is ready: send the Call Request on this channel */
  place(nb: RoseNeighbour, lci: number) {
    this.nb = nb;
    this.lci = lci;
    this.out(buildCallRequest(lci, this.request));
    this.startTimer(TIMERS.t1, () => { this.emit('failed', 'no answer'); this.clear(CAUSE.NORMAL, 0, 'no answer'); });
  }

  /** an incoming call is taken (5.7: no addresses, no facilities) */
  accept(nb: RoseNeighbour, lci: number) {
    this.nb = nb;
    this.lci = lci;
    this.state = 'data';
    this.out(packet(lci, T.CALL_ACCEPTED, 0, 0));
  }

  /** Queue data; it is cut to what fits one AX.25 frame. After disconnect() nothing more is taken. */
  send(d: Buffer) {
    if (this.is('closed', 'clearing') || this.closeWhenDrained) return;
    const max = this.nb ? this.rose.maxData(this.nb) : 128;
    for (let i = 0; i < d.length; i += max) this.txq.push(Buffer.from(d.subarray(i, i + max)));
    this.pump();
  }

  /** Send as far as the window allows, and finish a disconnect that waited for the last acknowledgement. */
  private pump() {
    if (!this.is('data')) return;
    while (this.txq.length && !this.peerBusy && this.unacked.length < WINDOW) {
      const d = this.txq.shift()!;
      this.unacked.push(d);
      this.bytesOut += d.length;
      this.out(dataPacket(this.lci, this.vr, this.vs, d));
      this.vs = (this.vs + 1) % 8;
      this.acked();
    }
    if (this.closeWhenDrained && !this.txq.length && !this.unacked.length) this.clear(CAUSE.NORMAL, 0, 'disconnected');
  }

  /** our P(R) went out */
  private acked() { this.toAck = 0; if (this.ackTimer) clearTimeout(this.ackTimer); this.ackTimer = null; }
  /** Acknowledge without data. */
  private sendRR() { this.acked(); this.out(packet(this.lci, (this.vr << 5) | T.RR)); }

  /** P(R) from the other end; false = it acknowledges something we didn't send */
  private onPR(pr: number): boolean {
    const n = (pr - this.va + 8) % 8;
    if (n > this.unacked.length) return false;
    this.unacked.splice(0, n);
    this.va = pr;
    return true;
  }

  /**
   * Every packet of this call. The order counts: clearing first, then the states that wait for one answer, then data
   * and flow control.
   */
  handle(b: Buffer, type: number, q: boolean) {
    if (this.is('closed')) return;
    if (type === T.CLEAR_REQUEST) {
      // both ends clearing at once: each takes the other's request as the end (7.8)
      if (!this.is('clearing')) this.out(packet(this.lci, T.CLEAR_CONFIRMATION));
      this.end(clearText(b[3] ?? 0, b[4] ?? 0));
      return;
    }
    if (type === T.CLEAR_CONFIRMATION) { this.end(this.is('clearing') ? 'disconnected' : 'cleared by the network'); return; }
    if (this.is('clearing')) return;
    if (this.is('calling')) {
      if (type !== T.CALL_ACCEPTED) return;
      this.stopTimer();
      this.state = 'data';
      this.emit('connected');
      this.rose.changed();
      this.pump();
      return;
    }
    switch (type) {
      case T.CALL_ACCEPTED: return;
      case T.RESET_REQUEST:
        this.resetCounters();
        this.stopTimer(); // two resets that crossed: theirs also answers ours
        this.state = 'data';
        this.out(packet(this.lci, T.RESET_CONFIRMATION));
        this.pump();
        return;
      case T.RESET_CONFIRMATION:
        if (!this.is('resetting')) return;
        this.stopTimer();
        this.state = 'data';
        this.pump();
        return;
      case T.INTERRUPT: this.out(packet(this.lci, T.INTERRUPT_CONFIRMATION)); return;
      case T.INTERRUPT_CONFIRMATION: return;
    }
    if (this.is('resetting')) return; // sent before they saw our reset
    if ((type & 0x1f) === T.RR || (type & 0x1f) === T.RNR) {
      if (!this.onPR(type >> 5)) { this.reset(); return; }
      this.peerBusy = (type & 0x1f) === T.RNR;
      this.pump();
      return;
    }
    if (type & 1) return; // REJ and registration are reserved: nobody sends them (5.2)

    // Data
    if (!this.onPR(type >> 5)) { this.reset(); return; }
    if (((type >> 1) & 7) !== this.vr) { this.sendRR(); this.reset(); return; } // one was lost inside a switch (7.6)
    this.vr = (this.vr + 1) % 8;
    this.toAck++;
    const d = b.subarray(3);
    // qualified data (Q bit) is for a program such as FPAC's, not for the user
    if (!q && d.length) { this.bytesIn += d.length; this.emit('data', Buffer.from(d)); }
    this.pump(); // may carry the acknowledgement, or end the call
    if (!this.is('data') || !this.toAck) return;
    if (this.toAck >= ACK_AFTER) this.sendRR();
    else if (!this.ackTimer) {
      this.ackTimer = setTimeout(() => { this.ackTimer = null; if (this.is('data')) this.sendRR(); }, TIMERS.holdback);
      this.ackTimer.unref();
    }
  }

  /** back to 0 on both sides; what wasn't acknowledged is sent again (7.7) */
  private resetCounters() {
    this.vs = this.vr = this.va = 0;
    this.peerBusy = false;
    this.txq = [...this.unacked, ...this.txq];
    this.unacked = [];
    this.acked();
  }

  /** The numbers do not fit any more: ask the other end to begin again at 0. Nothing is lost, but data may arrive twice. */
  private reset() {
    bus.warn('rose', `call with ${this.remoteCall} got out of step: reset`);
    this.resetCounters();
    this.state = 'resetting';
    this.out(packet(this.lci, T.RESET_REQUEST, 0, 0));
    this.startTimer(TIMERS.t2, () => this.clear(CAUSE.NORMAL, 0, 'no answer to a reset'));
  }

  /** disconnect once everything queued has been acknowledged */
  disconnect() {
    if (this.is('closed', 'clearing') || this.closeWhenDrained) return;
    if (this.is('calling')) { this.clear(CAUSE.NORMAL, 0, 'disconnected'); return; }
    this.closeWhenDrained = true;
    setTimeout(() => this.clear(CAUSE.NORMAL, 0, 'disconnected'), TIMERS.drain).unref();
    this.pump();
  }

  /** End the call now. The channel stays ours until the other end confirms, or T3 runs out. */
  clear(cause: number, diag: number, why: string) {
    if (this.is('closed', 'clearing')) return;
    if (!this.nb) { this.end(why); return; }
    this.state = 'clearing';
    this.acked();
    this.out(packet(this.lci, T.CLEAR_REQUEST, cause, diag));
    this.startTimer(TIMERS.t3, () => this.end(why));
    this.rose.changed();
  }

  /** the call is over and its channel is free */
  end(why: string) {
    if (this.is('closed')) return;
    this.state = 'closed';
    this.stopTimer();
    this.acked();
    this.txq = [];
    this.unacked = [];
    if (this.nb?.calls.get(this.lci) === this) this.nb.calls.delete(this.lci);
    this.emit('closed', why);
    this.rose.changed();
  }

  /** The call for the web console. */
  info() {
    return {
      id: this.id, outgoing: this.outgoing, localCall: this.localCall, remoteCall: this.remoteCall, remoteAddress: this.remoteAddress,
      neighbour: this.nb?.call ?? '', lci: this.lci, state: this.state, started: this.started, bytesIn: this.bytesIn, bytesOut: this.bytesOut,
    };
  }
}

/** Layer 3 for ROSE. Emits 'incoming' (RoseCall) for calls to this node. */
export class Rose extends EventEmitter {
  neighbours = new Map<string, RoseNeighbour>();
  /** what is wrong with the settings, if ROSE can't run */
  problem = '';
  running = false;
  private listening = '';
  /** does anything on this node answer to this callsign? (set by the node) */
  answers: (call: string) => boolean = () => false;

  /** inUse: is this callsign already one of the node's own? */
  constructor(private cfg: () => Config, private stack: Ax25Stack, private inUse: (call: string) => boolean) { super(); }

  /** the callsign of our ROSE links, while ROSE runs */
  get call() { return this.listening; }
  /** Our ROSE address, or '' when ROSE does not run. */
  get address() { return this.running ? this.cfg().rose.address : ''; }

  // ---------------------------------------------------------------- start / stop

  /** What is wrong with the settings; '' = nothing. */
  private check(): string {
    const c = this.cfg().rose;
    if (!normCall(c.call)) return 'give the ROSE call, with an SSID of its own (e.g. N0CALL-9)';
    if (this.inUse(normCall(c.call))) return `${c.call} is already used by this node: ROSE needs an SSID of its own`;
    if (!normAddress(c.address)) return 'give this node\'s ROSE address: 10 digits (3100 and six more in the US)';
    return '';
  }

  /** Start with the settings of now. Links are opened when the first call needs them. */
  start() {
    this.stop();
    const c = this.cfg().rose;
    if (!c.enabled) return;
    this.problem = this.check();
    if (this.problem) { bus.warn('rose', `ROSE is off: ${this.problem}`); return; }
    this.running = true;
    this.listening = normCall(c.call);
    this.stack.listen(this.listening);
    for (const n of c.neighbours) if (n.enabled && normCall(n.call)) this.neighbours.set(normCall(n.call), this.newNeighbour(n));
    bus.info('rose', `ROSE is on: ${this.listening} at ${showAddress(c.address)}, ${this.neighbours.size} neighbour(s)`);
    this.changed();
  }

  /** End all calls and links. */
  stop() {
    this.problem = '';
    this.running = false;
    for (const nb of this.neighbours.values()) {
      const l = nb.link;
      this.lost(nb, 'ROSE was stopped');
      l?.disconnect();
    }
    this.neighbours.clear();
    if (this.listening) this.stack.unlisten(this.listening);
    this.listening = '';
  }

  /** Let the web console know. */
  changed() { bus.emit('circuits:changed'); }

  /** A neighbour with nothing going on yet. */
  private newNeighbour(n: RoseNeighbourConfig): RoseNeighbour {
    return {
      call: normCall(n.call), port: n.port, digis: n.digis ?? [], link: null, opening: false, restarted: false, ascending: false,
      calls: new Map(), clearing: new Map(), waiting: [], t0: null, failedAt: 0, segments: new Reassembler(), detach: () => {},
    };
  }

  // ---------------------------------------------------------------- links

  /** only the neighbours in the settings may open a ROSE link to us */
  isNeighbour(port: string, call: string) { return this.running && this.neighbours.get(call)?.port === port; }

  /** A neighbour has connected to us. If calls wait for it we restart the link, else we leave that to them. */
  adoptLink(link: Ax25Link) {
    const nb = this.neighbours.get(link.remoteCall);
    if (!nb || !this.running) { link.disconnect(); return; }
    this.attach(nb, link);
    if (nb.waiting.length) this.restart(nb);
  }

  /** Take over a link's data. PID 0x01 is a whole packet, PID 0x08 a part of one. */
  private attach(nb: RoseNeighbour, link: Ax25Link) {
    if (nb.link === link) return;
    if (nb.link) this.lost(nb, 'the neighbour connected again');
    nb.link = link;
    nb.segments = new Reassembler();
    link.owner = 'rose';
    const onData = (pid: number, d: Buffer) => {
      if (pid === PID_ROSE) this.receive(nb, d);
      else if (pid === PID_SEGMENT) { const r = nb.segments.add(d); if (r?.pid === PID_ROSE) this.receive(nb, r.data); }
    };
    const onClosed = (why: string) => {
      nb.failedAt = Date.now();
      bus.info('rose', `link to ${nb.call} on ${nb.port} is down: ${why}`);
      this.lost(nb, `the link to ${nb.call} was lost`);
    };
    link.on('data', onData);
    link.once('closed', onClosed);
    nb.detach = () => { link.off('data', onData); link.off('closed', onClosed); };
    bus.info('rose', `link to ${nb.call} on ${nb.port} is up`);
  }

  /** The link is gone: so are its calls, and it has to be restarted (7.10). Calls still waiting try the next neighbour. */
  private lost(nb: RoseNeighbour, why: string) {
    nb.detach();
    nb.detach = () => {};
    nb.link = null;
    nb.restarted = false;
    this.stopT0(nb);
    for (const t of nb.clearing.values()) clearTimeout(t);
    nb.clearing.clear();
    this.dropCalls(nb, why);
    const waiting = nb.waiting;
    nb.waiting = [];
    for (const c of waiting) this.tryNext(c, why);
    this.changed();
  }

  /** End every call through this neighbour. */
  private dropCalls(nb: RoseNeighbour, why: string) { for (const c of [...nb.calls.values()]) c.end(why); }

  /** Connect to a neighbour, then restart. The settings may have changed while we were connecting. */
  private async open(nb: RoseNeighbour) {
    if (nb.opening || nb.link) return;
    nb.opening = true;
    try {
      const link = await this.stack.connect(nb.port, this.listening, nb.call, nb.digis);
      nb.opening = false;
      if (this.neighbours.get(nb.call) !== nb) { link.disconnect(); return; }
      this.attach(nb, link);
      this.restart(nb);
    } catch (e) {
      nb.opening = false;
      nb.failedAt = Date.now();
      if (this.neighbours.get(nb.call) === nb) this.lost(nb, `no link to ${nb.call}: ${(e as Error).message}`);
    }
  }

  /** The restart was answered. */
  private stopT0(nb: RoseNeighbour) { if (nb.t0) clearTimeout(nb.t0); nb.t0 = null; }

  /** Send a Restart Request, and again each T0 until it is answered. No call may be set up before that. */
  private restart(nb: RoseNeighbour) {
    if (nb.restarted || nb.t0) return;
    const send = () => {
      this.transmit(nb, packet(0, T.RESTART_REQUEST, 0, 0));
      nb.t0 = setTimeout(send, TIMERS.t0);
      nb.t0.unref();
    };
    send();
  }

  /** The restart is done: the calls that waited can go. */
  private ready(nb: RoseNeighbour) {
    this.stopT0(nb);
    nb.restarted = true;
    const waiting = nb.waiting;
    nb.waiting = [];
    for (const c of waiting) this.place(nb, c);
    this.changed();
  }

  /** A packet over the neighbour's link. Without a link it is lost; lost() has then already ended the calls. */
  transmit(nb: RoseNeighbour, b: Buffer) { nb.link?.send(b, PID_ROSE); }

  /** user data per packet: one packet has to fit one AX.25 frame */
  maxData(nb: RoseNeighbour) {
    const paclen = this.stack.ports.get(nb.port)?.cfg.paclen ?? 128;
    return Math.max(16, Math.min(MAX_DATA, paclen - 3));
  }

  // ---------------------------------------------------------------- calls out

  /** Neighbours for an address: those of the route with the longest matching prefix (4.2), links that are up first, just failed ones last. */
  route(address: string): RoseNeighbour[] {
    const best = this.cfg().rose.routes.filter(r => address.startsWith(r.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0];
    const list = (best?.neighbours ?? []).map(c => this.neighbours.get(normCall(c))).filter((n): n is RoseNeighbour => !!n);
    const rank = (nb: RoseNeighbour) => (nb.restarted ? 0 : Date.now() - nb.failedAt < TIMERS.linkFail ? 2 : 1);
    return [...new Set(list)].sort((a, b) => rank(a) - rank(b));
  }

  /** Call `call` at `address` for `user`; resolves when it is accepted. */
  connect(user: string, call: string, address: string): Promise<RoseCall> {
    if (!this.running) return Promise.reject(new Error(this.problem || 'ROSE is off'));
    const a = normAddress(address), to = normCall(call), from = normCall(user);
    if (!a) return Promise.reject(new Error(`${address} is not a ROSE address`));
    if (!to || !from) return Promise.reject(new Error(`bad callsign ${!to ? call : user}`));
    if (a === this.address) return Promise.reject(new Error('that is this node\'s own address'));
    const candidates = this.route(a);
    if (!candidates.length) return Promise.reject(new Error(`no route to ${showAddress(a)}`));
    const c = new RoseCall(this, true, { called: { address: a, call: to }, calling: { address: this.address, call: from }, tag: newTag() });
    c.candidates = candidates;
    return new Promise((resolve, reject) => {
      c.once('connected', () => resolve(c));
      c.once('failed', (why: string) => reject(new Error(why)));
      c.once('closed', (why: string) => reject(new Error(why)));
      this.tryNext(c, '');
    });
  }

  /** Try the next neighbour of the route; `why` is what the user reads when there is none left. */
  private tryNext(c: RoseCall, why: string) {
    if (c.state !== 'calling') return;
    const nb = this.running ? c.candidates.shift() : undefined;
    if (!nb) { c.end(why || 'no route'); return; }
    if (nb.restarted) { this.place(nb, c); return; }
    nb.waiting.push(c);
    if (nb.link) this.restart(nb); else void this.open(nb);
  }

  /** Put a call on a free channel of a neighbour that is ready. */
  private place(nb: RoseNeighbour, c: RoseCall) {
    if (c.state !== 'calling') return;
    const lci = this.freeChannel(nb);
    if (!lci) { this.tryNext(c, `no free channel to ${nb.call}`); return; }
    nb.calls.set(lci, c);
    c.place(nb, lci);
    this.changed();
  }

  /**
   * A channel number not in use, or 0. We search from one end and the neighbour from the other, so that calls do not
   * collide.
   */
  private freeChannel(nb: RoseNeighbour): number {
    for (let i = 1; i <= MAX_LCI; i++) {
      const lci = nb.ascending ? i : MAX_LCI + 1 - i;
      if (!nb.calls.has(lci) && !nb.clearing.has(lci)) return lci;
    }
    return 0;
  }

  // ---------------------------------------------------------------- in

  /** Every packet from a neighbour. Channel 0 is about the link itself, the others belong to calls. */
  private receive(nb: RoseNeighbour, b: Buffer) {
    const h = readHeader(b);
    if (!h) return;
    if (h.lci === 0) {
      if (h.type === T.RESTART_REQUEST) {
        // on a link that was already restarted: they lost every call on it (3.2)
        if (nb.restarted) this.dropCalls(nb, `${nb.call} restarted the link`);
        nb.ascending = (b[3] ?? 0) === 0;
        this.transmit(nb, packet(0, T.RESTART_CONFIRMATION));
        this.ready(nb);
      } else if (h.type === T.RESTART_CONFIRMATION) {
        if (!nb.restarted && nb.t0) { nb.ascending = false; this.ready(nb); }
      } else if (h.type === T.DIAGNOSTIC) bus.warn('rose', `${nb.call} reports a problem packet: diagnostic ${b[3] ?? '?'}`);
      return;
    }
    if (!nb.restarted) return;
    if (h.type === T.CALL_REQUEST) { this.onCallRequest(nb, h.lci, b); return; }
    const c = nb.calls.get(h.lci);
    if (c) { c.handle(b, h.type, h.q); return; }
    if (h.type === T.CLEAR_CONFIRMATION || h.type === T.CLEAR_REQUEST) { this.freed(nb, h.lci); return; } // no answer (7.9)
    // no such call here, unless our own Clear Request is still on its way to them
    if (!nb.clearing.has(h.lci)) this.refuse(nb, h.lci, CAUSE.LOCAL_ERROR, 36);
  }

  /** The other end confirmed our clear: the channel can be used again. */
  private freed(nb: RoseNeighbour, lci: number) {
    clearTimeout(nb.clearing.get(lci));
    nb.clearing.delete(lci);
  }

  /** Clear a call we have no object for; the channel is kept back until that is confirmed. */
  private refuse(nb: RoseNeighbour, lci: number, cause: number, diag: number) {
    this.freed(nb, lci);
    this.transmit(nb, packet(lci, T.CLEAR_REQUEST, cause, diag));
    const t = setTimeout(() => nb.clearing.delete(lci), TIMERS.t3);
    t.unref();
    nb.clearing.set(lci, t);
  }

  /** Somebody calls. Only calls to our own address and to a callsign that answers here are taken. */
  private onCallRequest(nb: RoseNeighbour, lci: number, b: Buffer) {
    const r = readCallRequest(b);
    if (r === 'bad') return;
    // a new call on a channel in use replaces the old one: they have lost it (6.3)
    nb.calls.get(lci)?.end('the neighbour used its channel for a new call');
    this.freed(nb, lci);
    if (r.address !== this.address) { this.refuse(nb, lci, CAUSE.NOT_OBTAINABLE, 0); return; }
    if (!r.request) { this.refuse(nb, lci, CAUSE.INVALID_FACILITY, 76); return; }
    if (!this.answers(r.request.called.call)) { this.refuse(nb, lci, CAUSE.CONGESTION, 120); return; }
    const c = new RoseCall(this, false, r.request);
    nb.calls.set(lci, c);
    c.accept(nb, lci);
    bus.info('rose', `call from ${c.remoteCall} at ${showAddress(c.remoteAddress)} via ${nb.call} to ${c.localCall}`);
    this.changed();
    this.emit('incoming', c);
  }

  // ---------------------------------------------------------------- for the console

  /** The calls going on, also those that still wait for a link. */
  calls(): RoseCall[] { return [...this.neighbours.values()].flatMap(n => [...n.calls.values(), ...n.waiting]).filter(c => c.state !== 'closed'); }

  /** Everything for the web console. */
  status() {
    const c = this.cfg().rose;
    return {
      enabled: c.enabled, running: this.running, problem: this.problem, call: this.listening, address: this.address,
      neighbours: [...this.neighbours.values()].map(n => ({
        call: n.call, port: n.port, link: n.link ? n.link.state : n.opening ? 'connecting' : '', restarted: n.restarted, calls: n.calls.size,
      })),
      calls: this.calls().map(x => x.info()),
    };
  }
}
