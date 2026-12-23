/**
 * File Name link.ts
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
 * Part of : AX.25
 * Purpose : One AX.25 connection: numbering, acknowledging, sending again.
 *
 * One AX.25 v2.0 connected-mode link (modulo 8), the layer-2 state machine
 * a TNC or the Linux kernel would normally run: SABM/UA set-up, I frames
 * with a sliding window, RR/RNR/REJ, T1 retries with polling, T3 keep-alive,
 * DISC/DM clear-down.
 */
import { EventEmitter } from 'node:events';
import { Addr, Frame, callStr, PID_NONE } from './frame';
import type { Port } from '../transports/port';

/** 'recovery' means that T1 ran out and we have asked the other end where it is; nothing new is sent meanwhile. */
export type LinkState = 'connecting' | 'connected' | 'recovery' | 'disconnecting' | 'closed';

/** What a link needs from the stack. */
export interface LinkSink {
  /** send a frame on this link's port */
  sendFrame(port: Port, f: Frame): void;
  /** the link is closed and should be forgotten */
  linkClosed(l: Ax25Link): void;
}

/** An I frame's contents, kept until it is acknowledged. */
interface Sent { pid: number; data: Buffer }

const T3_MS = 180_000;
/** AXUDP: least time between a frame with one N(R) and a frame with a newer one (see out()). */
const NR_GAP_MS = 50;

/**
 * The layer-2 state machine. `vs` is the next number to send, `va` the oldest not acknowledged, `vr` the next we
 * expect. Emits 'connected', 'data' (pid, bytes) and 'closed' (reason).
 */
export class Ax25Link extends EventEmitter {
  state: LinkState = 'connecting';
  vs = 0;
  vr = 0;
  va = 0;
  retries = 0;
  peerBusy = false;
  rejSent = false;
  readonly started = Date.now();
  lastActivity = Date.now();
  framesIn = 0;
  framesOut = 0;
  bytesQueued = 0;
  /** who uses this link: a user session, a NET/ROM neighbour, ... */
  owner: 'none' | 'user' | 'netrom' | 'rose' | 'gateway' = 'none';

  private sent: (Sent | undefined)[] = new Array(8);
  /** the last poll we answered on an I frame: N(R) and when */
  private answeredNr = -1;
  private answeredAt = 0;
  private txq: Sent[] = [];
  private t1: NodeJS.Timeout | null = null;
  private t2: NodeJS.Timeout | null = null;
  private t3: NodeJS.Timeout | null = null;
  private closeWhenDrained = false;
  /** the N(R) last sent and when, and the frames waiting because it changed (AXUDP only) */
  private sentNr = -1;
  private sentNrAt = 0;
  private held: Frame[] = [];
  private gap: NodeJS.Timeout | null = null;

  /** Sends nothing yet: call connect() for an outgoing link, accept() for an incoming one. */
  constructor(
    private sink: LinkSink,
    readonly port: Port,
    readonly local: Addr,
    readonly remote: Addr,
    /** digipeaters from us to them */
    readonly digis: Addr[],
    readonly outgoing: boolean,
  ) { super(); }

  /** This link's name in the stack's table. */
  get key() { return Ax25Link.key(this.port.name, callStr(this.local), callStr(this.remote)); }
  /** The name of a link in the stack's table: port, our call, their call. */
  static key(port: string, local: string, remote: string) { return `${port}|${local}|${remote}`; }

  /** Our callsign on this link; not always the node's own call. */
  get localCall() { return callStr(this.local); }
  /** The station at the other end. */
  get remoteCall() { return callStr(this.remote); }
  /** I frames sent and not acknowledged (modulo 8). */
  get outstanding() { return (this.vs - this.va + 8) % 8; }
  /** Bytes not acknowledged yet, sent or waiting. A sender waits for this to go down. */
  get queued() { return this.bytesQueued; }

  /** T1 from the port's "frack" setting, longer for each digipeater on the path. */
  private get t1ms() { return Math.max(1, this.port.cfg.frack) * 1000 * (1 + 2 * this.digis.length); }
  /** How long an acknowledgement is held back for more frames or data of our own. */
  private get t2ms() { return this.port.cfg.kind === 'axudp' ? 30 : 600; }
  /** The window: at most 7, because the numbers run from 0 to 7. */
  private get maxframe() { return Math.min(7, Math.max(1, this.port.cfg.maxframe)); }
  /** Tries before the link is given up. */
  private get n2() { return Math.max(1, this.port.cfg.retries); }

  // ---------------------------------------------------------------- sending

  /** A frame of this link with our N(R) of this moment. */
  private frame(type: Frame['type'], cmd: boolean, pf: boolean, extra: Partial<Frame> = {}): Frame {
    return {
      dest: this.remote, src: this.local, digis: this.digis.map(d => ({ ...d, h: false })),
      cmd, type, pf, ns: 0, nr: this.vr, ...extra,
    };
  }

  /**
   * Every frame leaves here. Over the internet two packets sent right after each other can swap places. BPQ takes an
   * older N(R) that arrives after a newer one as valid: it drops frames it has not sent yet and never sends again on
   * the link, or resets it. So on AXUDP a frame with a new N(R) keeps NR_GAP_MS away from the last frame with the old
   * one; what is waiting then goes out together, all with the N(R) of that moment.
   */
  private out(f: Frame) {
    if (this.port.cfg.kind === 'axudp') {
      if (f.type === 'I' || f.type === 'RR' || f.type === 'RNR' || f.type === 'REJ') {
        const wait = this.vr === this.sentNr ? 0 : this.sentNrAt + NR_GAP_MS - Date.now();
        if (this.held.length || wait > 0) {
          this.held.push(f);
          this.gap ??= setTimeout(() => this.releaseHeld(), Math.min(NR_GAP_MS, Math.max(1, wait)));
          return;
        }
        this.sentNr = this.vr;
        this.sentNrAt = Date.now();
      } else if (f.type === 'SABM' || f.type === 'UA') {
        this.dropHeld(); // the numbering starts again (or the link ends)
        this.sentNr = -1;
      } else {
        this.releaseHeld(); // DISC, DM: what was before it goes first
      }
    }
    this.put(f);
  }

  /** Hand a frame to the port now. Everything but out() and releaseHeld() must go through out(). */
  private put(f: Frame) {
    this.framesOut++;
    this.sink.sendFrame(this.port, f);
  }

  /** The gap is over: send what waited, all with the newest N(R). */
  private releaseHeld() {
    const held = this.held;
    this.dropHeld();
    if (!held.length) return;
    this.sentNr = this.vr;
    this.sentNrAt = Date.now();
    // the frame a REJ asked for may have come while it waited
    for (const f of held) this.put({ ...f, type: f.type === 'REJ' && !this.rejSent ? 'RR' : f.type, nr: this.vr });
  }

  /** Throw away what waited for the gap (the link is reset or over). */
  private dropHeld() { if (this.gap) clearTimeout(this.gap); this.gap = null; this.held = []; }

  /** Start an outgoing connection. */
  connect() {
    this.state = 'connecting';
    this.retries = 0;
    this.out(this.frame('SABM', true, true));
    this.startT1();
  }

  /** An incoming SABM was accepted. */
  accept() {
    this.state = 'connected';
    this.out(this.frame('UA', false, true));
    this.startT3();
  }

  /** Queue data (already cut to paclen by the caller, or cut here). */
  send(data: Buffer, pid = PID_NONE) {
    if (this.state === 'closed' || this.state === 'disconnecting') return;
    // A NET/ROM packet (up to 20 bytes of L3/L4 header + 236 of data = 256) is one frame: cutting it
    // at paclen loses the end of the packet at the far node.
    if (pid !== PID_NONE) {
      const c = Buffer.from(data);
      this.txq.push({ pid, data: c });
      this.bytesQueued += c.length;
      this.pump();
      return;
    }
    const paclen = Math.max(32, this.port.cfg.paclen);
    for (let i = 0; i < data.length; i += paclen) {
      const c = Buffer.from(data.subarray(i, i + paclen));
      this.txq.push({ pid, data: c });
      this.bytesQueued += c.length;
    }
    this.pump();
  }

  /** Disconnect once everything queued has been sent and acknowledged. */
  disconnect() {
    if (this.state === 'closed' || this.state === 'disconnecting') return;
    if (this.state === 'connecting') { this.sendDisc(); return; }
    this.closeWhenDrained = true;
    this.maybeClose();
    // give up waiting after a while
    setTimeout(() => { if (this.state !== 'closed' && this.state !== 'disconnecting') this.sendDisc(); }, 120_000).unref();
  }

  /** Drop it now (no waiting). */
  abort(reason = 'aborted') {
    if (this.state === 'closed') return;
    if (this.state !== 'connecting') this.out(this.frame('DM', false, true));
    this.close(reason);
  }

  /** Send DISC if a disconnect was asked for and everything has been acknowledged. */
  private maybeClose() {
    if (this.closeWhenDrained && !this.txq.length && this.outstanding === 0 && (this.state === 'connected')) this.sendDisc();
  }

  /** Start clearing the link down; T1 repeats the DISC until it is answered. */
  private sendDisc() {
    this.state = 'disconnecting';
    this.retries = 0;
    this.stopT3();
    this.out(this.frame('DISC', true, true));
    this.startT1();
  }

  /** Send queued data as far as the window allows. Nothing in recovery or while the other end is busy (RNR). */
  private pump() {
    if (this.state !== 'connected' || this.peerBusy) return;
    let any = false;
    while (this.txq.length && this.outstanding < this.maxframe) {
      const s = this.txq.shift()!;
      this.bytesQueued -= s.data.length;
      this.sent[this.vs] = s;
      this.out(this.frame('I', true, false, { ns: this.vs, pid: s.pid, info: s.data }));
      this.vs = (this.vs + 1) % 8;
      any = true;
    }
    if (any) {
      this.cancelT2(); // the I frames carried our N(R)
      this.stopT3();
      if (!this.t1) this.startT1();
    }
  }

  /** The link was reset: put what was sent but not acknowledged back at the front of the queue, oldest first. */
  private requeueSent() {
    const back: Sent[] = [];
    for (let k = this.va; k !== this.vs; k = (k + 1) % 8) { const s = this.sent[k]; if (s) { back.push(s); this.bytesQueued += s.data.length; } }
    this.txq.unshift(...back);
  }

  /** Send every unacknowledged frame again, from number `n` on. */
  private resendFrom(n: number) {
    let k = n;
    let first = true;
    while (k !== this.vs) {
      const s = this.sent[k];
      if (s) this.out(this.frame('I', true, false, { ns: k, pid: s.pid, info: s.data }));
      k = (k + 1) % 8;
      first = false;
    }
    if (!first) { this.cancelT2(); this.startT1(); }
  }

  // ---------------------------------------------------------------- timers

  /** Wait for an answer; when it does not come, onT1 asks or sends again. */
  private startT1() { this.stopT1(); this.t1 = setTimeout(() => { this.t1 = null; this.onT1(); }, this.t1ms); }
  /** The answer came. */
  private stopT1() { if (this.t1) clearTimeout(this.t1); this.t1 = null; }
  /** A quiet link is polled now and then, to notice that the other end is gone. */
  private startT3() { this.stopT3(); this.t3 = setTimeout(() => { this.t3 = null; this.onT3(); }, T3_MS); }
  /** No quiet-link check while T1 runs. */
  private stopT3() { if (this.t3) clearTimeout(this.t3); this.t3 = null; }
  /** Acknowledge after T2, so that a burst gets one answer, or none when our own data carries it. */
  private scheduleAck() {
    if (this.t2) return;
    this.t2 = setTimeout(() => { this.t2 = null; if (this.state === 'connected' || this.state === 'recovery') this.out(this.frame('RR', false, false)); }, this.t2ms);
  }
  /** The acknowledgement has gone out some other way. */
  private cancelT2() { if (this.t2) clearTimeout(this.t2); this.t2 = null; }

  /**
   * No answer in time: call again, or ask where the other end is. After the port's number of retries the link is
   * given up.
   */
  private onT1() {
    switch (this.state) {
      case 'connecting':
        if (++this.retries > this.n2) { this.close(`no answer from ${this.remoteCall}`); return; }
        this.out(this.frame('SABM', true, true));
        this.startT1();
        break;
      case 'disconnecting':
        if (++this.retries > this.n2) { this.close('disconnected (no answer to DISC)'); return; }
        this.out(this.frame('DISC', true, true));
        this.startT1();
        break;
      case 'connected':
        this.state = 'recovery';
        this.retries = 1;
        this.poll();
        break;
      case 'recovery':
        if (++this.retries > this.n2) {
          this.out(this.frame('DM', false, true));
          this.close(`link to ${this.remoteCall} failed (retry count exceeded)`);
          return;
        }
        this.poll();
        break;
    }
  }

  /** Ask the other end where it is: resend the oldest unacknowledged I frame with P, else RR with P. */
  private poll() {
    const s = this.outstanding ? this.sent[this.va] : undefined;
    if (s) this.out(this.frame('I', true, true, { ns: this.va, pid: s.pid, info: s.data }));
    else this.out(this.frame('RR', true, true));
    this.cancelT2();
    this.startT1();
  }

  /** Nothing heard for 3 minutes: ask whether the other end is still there. */
  private onT3() {
    if (this.state !== 'connected') return;
    this.state = 'recovery';
    this.retries = 1;
    this.poll();
  }

  // ---------------------------------------------------------------- receiving

  /** Everything before `nr` has arrived there. False when `nr` is outside of what we have sent; it is then ignored. */
  private ackUpTo(nr: number): boolean {
    const out = this.outstanding;
    const n = (nr - this.va + 8) % 8;
    if (n > out) return false; // N(R) error: ignore it
    for (let i = 0; i < n; i++) { this.sent[this.va] = undefined; this.va = (this.va + 1) % 8; }
    if (n) {
      // In recovery T1 keeps running until our poll is answered (onS): this may be a late ack, and without T1 a lost
      // answer would never be asked for again and the link would stay in recovery, sending nothing.
      if (this.state === 'connected') {
        this.retries = 0;
        if (this.outstanding === 0) { this.stopT1(); this.startT3(); } else this.startT1();
      }
    }
    return true;
  }

  /** A frame for this link has come in. */
  handle(f: Frame) {
    this.framesIn++;
    this.lastActivity = Date.now();
    switch (this.state) {
      case 'connecting':
        if (f.type === 'UA') {
          this.stopT1();
          this.state = 'connected';
          this.vs = this.vr = this.va = 0;
          this.retries = 0;
          this.startT3();
          this.emit('connected');
          this.pump();
        } else if (f.type === 'DM') {
          this.close(`${this.remoteCall} busy (DM)`);
        } else if (f.type === 'SABM') {
          // both ends called at once
          this.stopT1();
          this.state = 'connected';
          this.vs = this.vr = this.va = 0;
          this.out(this.frame('UA', false, f.pf));
          this.startT3();
          this.emit('connected');
          this.pump();
        } else if (f.type === 'DISC') {
          this.out(this.frame('DM', false, f.pf));
        }
        return;

      case 'disconnecting':
        if (f.type === 'UA' || f.type === 'DM') this.close('disconnected');
        else if (f.type === 'DISC') { this.out(this.frame('UA', false, f.pf)); this.close('disconnected'); }
        else if (f.cmd && f.pf) this.out(this.frame('DM', false, true));
        return;

      case 'closed':
        return;
    }

    // connected / recovery
    switch (f.type) {
      case 'SABM': case 'SABME':
        if (f.type === 'SABME') { this.out(this.frame('DM', false, f.pf)); return; }
        // link reset by the other end: start numbering again, keep unsent data
        this.requeueSent();
        this.sent = new Array(8);
        this.vs = this.vr = this.va = 0;
        this.state = 'connected';
        this.retries = 0;
        this.peerBusy = false;
        this.rejSent = false;
        this.answeredNr = -1;
        this.stopT1();
        this.out(this.frame('UA', false, f.pf));
        this.startT3();
        this.pump();
        return;
      case 'DISC':
        this.out(this.frame('UA', false, f.pf));
        this.close(`${this.remoteCall} disconnected`);
        return;
      case 'DM':
        this.close(`${this.remoteCall} disconnected (DM)`);
        return;
      case 'FRMR':
        this.out(this.frame('DM', false, true));
        this.close(`${this.remoteCall} rejected a frame (FRMR)`);
        return;
      case 'UA':
        return;
      case 'I':
        this.onI(f);
        break;
      case 'RR': case 'RNR': case 'REJ':
        this.onS(f);
        break;
      default:
        return;
    }
    this.maybeClose();
  }

  /**
   * Data. In order: pass it on and acknowledge. Behind us: only say where we are. Ahead of us: ask once (REJ) for
   * what is missing.
   */
  private onI(f: Frame) {
    if (this.state === 'recovery' && !f.cmd) return;
    this.ackUpTo(f.nr);
    if (f.ns === this.vr) {
      this.vr = (this.vr + 1) % 8;
      this.rejSent = false;
      if (f.pf) this.answerPoll(); else this.scheduleAck();
      this.emit('data', f.pid ?? PID_NONE, f.info ?? Buffer.alloc(0));
    } else if ((f.ns - this.vr + 8) % 8 >= 4) {
      // Behind us: we have this one already (sent twice, or overtaken on the way). A REJ would make the other end
      // send everything again, and that again...; only say where we are.
      if (f.pf) this.answerPoll(true); else this.scheduleAck();
    } else if (!this.rejSent) {
      this.rejSent = true;
      this.cancelT2();
      this.out(this.frame('REJ', false, f.pf));
    } else if (f.pf) {
      this.answerPoll(true);
    }
    if (this.state === 'connected') this.pump();
  }

  /**
   * RR with F. Linux sends its whole window again for every one it gets while it is recovering, so copies of the same
   * polled frame (`repeat`) that come in a bunch get one answer; if that is lost, its T1 polls again.
   */
  private answerPoll(repeat = false) {
    const now = Date.now();
    if (repeat && this.vr === this.answeredNr && now - this.answeredAt < this.t2ms) return;
    this.answeredNr = this.vr;
    this.answeredAt = now;
    this.cancelT2();
    this.out(this.frame('RR', false, true));
  }

  /** RR, RNR or REJ: how far they are, whether they are busy, and in recovery the answer to our poll. */
  private onS(f: Frame) {
    this.peerBusy = f.type === 'RNR';
    if (f.cmd && f.pf) { this.cancelT2(); this.out(this.frame('RR', false, true)); }
    if (this.state === 'recovery') {
      if (!f.cmd && f.pf) {
        // the answer to our poll: carry on from where they are
        if (!this.ackUpTo(f.nr)) return; // T1 polls again
        this.stopT1();
        this.state = 'connected';
        this.retries = 0;
        if (this.outstanding && !this.peerBusy) this.resendFrom(this.va);
        else if (!this.outstanding) this.startT3();
        if (this.peerBusy) this.startT1();
        this.pump();
      } else {
        this.ackUpTo(f.nr);
      }
      return;
    }
    if (!this.ackUpTo(f.nr)) return;
    if (f.type === 'REJ' && this.outstanding) this.resendFrom(this.va);
    if (this.peerBusy) { if (!this.t1) this.startT1(); return; }
    this.pump();
  }

  /** The end of the link, once: stop all timers, forget the queue and tell the stack and the owner. */
  private close(reason: string) {
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.stopT1(); this.stopT3(); this.cancelT2(); this.dropHeld();
    this.txq = [];
    this.bytesQueued = 0;
    this.sink.linkClosed(this);
    this.emit('closed', reason);
  }

  /** The link's state for the web console. */
  info() {
    return {
      port: this.port.name, local: this.localCall, remote: this.remoteCall, via: this.digis.map(callStr).join(','),
      state: this.state, outgoing: this.outgoing, owner: this.owner, started: this.started,
      vs: this.vs, vr: this.vr, va: this.va, outstanding: this.outstanding, queued: this.bytesQueued, retries: this.retries,
      framesIn: this.framesIn, framesOut: this.framesOut,
    };
  }
}
