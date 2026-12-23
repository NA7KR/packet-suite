/**
 * File Name ax25.ts
 * DigiStation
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
 * Part of : Main process – Packet and terminal
 * Purpose : AX.25 frames, the connected-mode link and KISS framing.
 *
 * AX.25 v2.0 frames and a connected-mode data link (modulo 8), plus KISS framing.
 *
 * Enough of AX.25 for a terminal: outgoing connects (SABM/UA), I-frames with
 * a sliding window, RR/RNR/REJ, T1 retries with go-back-N recovery, T3 idle
 * polls, DISC/DM. Incoming connects are refused with DM.
 */
import { EventEmitter } from 'node:events';

// ---------------------------------------------------------------- addresses and frames

/** An address field. bit7 is the C bit in source and destination, the has-been-repeated bit in a digipeater. */
export interface Addr { call: string; ssid: number; bit7: boolean }

/** "CALL" or "CALL-n" into call and SSID. Throws on anything that cannot go into an AX.25 address. */
export function parseCall(s: string): { call: string; ssid: number } {
  const [c, ssid] = s.trim().toUpperCase().split('-');
  if (!/^[A-Z0-9]{1,6}$/.test(c ?? '')) throw new Error(`Not a valid callsign: ${s}`);
  const n = ssid === undefined ? 0 : Number(ssid);
  if (!Number.isInteger(n) || n < 0 || n > 15) throw new Error(`Bad SSID in ${s}`);
  return { call: c, ssid: n };
}

export const callText = (a: { call: string; ssid: number }) => (a.ssid ? `${a.call}-${a.ssid}` : a.call);
const sameCall = (a: { call: string; ssid: number }, b: { call: string; ssid: number }) => a.call === b.call && a.ssid === b.ssid;

/** Seven address bytes: the call shifted left one bit, then SSID, bit 7 and the end-of-addresses bit. */
function encAddr(a: { call: string; ssid: number }, bit7: boolean, last: boolean): Buffer {
  const b = Buffer.alloc(7);
  const c = a.call.padEnd(6, ' ');
  for (let i = 0; i < 6; i++) b[i] = c.charCodeAt(i) << 1;
  b[6] = 0x60 | ((a.ssid & 15) << 1) | (bit7 ? 0x80 : 0) | (last ? 1 : 0);
  return b;
}

/** Reads seven address bytes at `off`; the reverse of encAddr. */
function decAddr(b: Buffer, off: number): Addr & { last: boolean } {
  let call = '';
  for (let i = 0; i < 6; i++) call += String.fromCharCode(b[off + i] >> 1);
  const s = b[off + 6];
  return { call: call.trim(), ssid: (s >> 1) & 15, bit7: !!(s & 0x80), last: !!(s & 1) };
}

export const U = { SABM: 0x2f, SABME: 0x6f, DISC: 0x43, DM: 0x0f, UA: 0x63, FRMR: 0x87, UI: 0x03, XID: 0xaf, TEST: 0xe3 } as const;
export const S = { RR: 0, RNR: 1, REJ: 2, SREJ: 3 } as const;

/** A received frame, taken apart. */
export interface Frame {
  dest: Addr;
  src: Addr;
  /** bit7 = has-been-repeated */
  digis: Addr[];
  /** true = command, false = response, null = AX.25 v1 (no C bits) */
  command: boolean | null;
  control: number;
  kind: 'I' | 'S' | 'U';
  pf: boolean;
  ns: number;
  nr: number;
  /** S: RR/RNR/REJ/SREJ number; U: control with P/F masked */
  type: number;
  pid?: number;
  info: Buffer;
}

/** Takes a frame (without FCS) apart, or null when it is too short or its addresses never end. */
export function decodeFrame(b: Buffer): Frame | null {
  if (b.length < 15) return null;
  const dest = decAddr(b, 0);
  const src = decAddr(b, 7);
  const digis: Addr[] = [];
  let off = 14;
  let last = src.last;
  while (!last) {
    if (off + 7 > b.length || digis.length >= 8) return null;
    const d = decAddr(b, off);
    digis.push(d);
    last = d.last;
    off += 7;
  }
  if (off >= b.length) return null;
  const control = b[off++];
  const command = dest.bit7 === src.bit7 ? null : dest.bit7;
  const f: Frame = {
    dest, src, digis, command, control, kind: 'U', pf: !!(control & 0x10),
    ns: 0, nr: 0, type: 0, info: Buffer.alloc(0),
  };
  if ((control & 1) === 0) {
    f.kind = 'I'; f.ns = (control >> 1) & 7; f.nr = (control >> 5) & 7;
  } else if ((control & 3) === 1) {
    f.kind = 'S'; f.type = (control >> 2) & 3; f.nr = (control >> 5) & 7;
  } else {
    f.kind = 'U'; f.type = control & 0xef;
  }
  if (f.kind === 'I' || (f.kind === 'U' && f.type === U.UI)) {
    if (off >= b.length) return null;
    f.pid = b[off++];
  }
  f.info = Buffer.from(b.subarray(off));
  return f;
}

/** A frame to send. */
export interface FrameOut {
  dest: { call: string; ssid: number };
  src: { call: string; ssid: number };
  digis?: { call: string; ssid: number }[];
  command: boolean;
  control: number;
  pid?: number;
  info?: Buffer;
}

/** Builds a frame without FCS: the TNC adds that, and soundmodem.ts does for the built-in modem. */
export function encodeFrame(f: FrameOut): Buffer {
  const digis = f.digis ?? [];
  const parts = [encAddr(f.dest, f.command, false), encAddr(f.src, !f.command, digis.length === 0)];
  digis.forEach((d, i) => parts.push(encAddr(d, false, i === digis.length - 1)));
  parts.push(Buffer.from([f.control]));
  if (f.pid !== undefined) parts.push(Buffer.from([f.pid]));
  if (f.info) parts.push(f.info);
  return Buffer.concat(parts);
}

/** One-line monitor text, like Direwolf/AGW: N0CALL>N0BBS-1,WIDE1-1* <I C R2 S5 pid=F0>: text */
export function frameToText(f: Frame): string {
  const path = f.digis.map(d => callText(d) + (d.bit7 ? '*' : '')).join(',');
  const cr = f.command === null ? '' : f.command ? ' C' : ' R';
  const pf = f.pf ? (f.command === false ? ' F' : ' P') : '';
  let what: string;
  if (f.kind === 'I') what = `I${cr} R${f.nr} S${f.ns}${pf}`;
  else if (f.kind === 'S') what = `${['RR', 'RNR', 'REJ', 'SREJ'][f.type]}${cr} R${f.nr}${pf}`;
  else what = `${(Object.entries(U).find(([, v]) => v === f.type) ?? [`U${f.type.toString(16)}`])[0]}${cr}${pf}`;
  const pid = f.pid !== undefined ? ` pid=${f.pid.toString(16).toUpperCase().padStart(2, '0')}` : '';
  const text = f.info.length ? ': ' + f.info.toString('latin1').replace(/[\r\n]+$/, '').replace(/\r/g, '\n    ') : '';
  return `${callText(f.src)}>${callText(f.dest)}${path ? ',' + path : ''} <${what}${pid}>${text}`;
}

// ---------------------------------------------------------------- KISS

const FEND = 0xc0, FESC = 0xdb, TFEND = 0xdc, TFESC = 0xdd;

/** Wraps a frame for a KISS TNC: FEND, port and command 0 (data), the escaped frame, FEND. */
export function kissEncode(frame: Buffer, port = 0): Buffer {
  const out: number[] = [FEND, (port & 15) << 4];
  for (const b of frame) {
    if (b === FEND) out.push(FESC, TFEND);
    else if (b === FESC) out.push(FESC, TFESC);
    else out.push(b);
  }
  out.push(FEND);
  return Buffer.from(out);
}

/** Splits a KISS byte stream into data frames (other KISS commands are ignored). */
export class KissDecoder {
  private buf: number[] = [];
  private esc = false;
  private inFrame = false;

  /** Feeds bytes from the TNC and returns the data frames completed by them. Other KISS commands are dropped. */
  push(chunk: Buffer): { port: number; frame: Buffer }[] {
    const out: { port: number; frame: Buffer }[] = [];
    for (const b of chunk) {
      if (b === FEND) {
        if (this.inFrame && this.buf.length > 1) {
          const cmd = this.buf[0];
          if ((cmd & 15) === 0) out.push({ port: cmd >> 4, frame: Buffer.from(this.buf.slice(1)) });
        }
        this.buf = [];
        this.esc = false;
        this.inFrame = true;
        continue;
      }
      if (!this.inFrame) continue;
      if (this.esc) {
        this.buf.push(b === TFEND ? FEND : b === TFESC ? FESC : b);
        this.esc = false;
      } else if (b === FESC) this.esc = true;
      else this.buf.push(b);
      if (this.buf.length > 4096) { this.buf = []; this.inFrame = false; }
    }
    return out;
  }
}

// ---------------------------------------------------------------- connected-mode link

/** How to set up a link; ranges are limited in Ax25Link's constructor. */
export interface LinkOptions {
  mycall: string;
  remote: string;
  digis?: string[];
  paclen?: number;
  window?: number;
  /** T1 (FRACK) in ms; default 3 s per hop there and back */
  t1?: number;
  /** retries before giving up */
  n2?: number;
  /** idle poll interval in ms */
  t3?: number;
  /** accept an incoming connect (SABM) from `remote` — used by the test BBS */
  listen?: boolean;
}

/** The states of the link. Timers T1 and T3 only run outside 'disconnected'. */
type LinkState = 'disconnected' | 'connecting' | 'connected' | 'disconnecting';

/**
 * Events: 'frame' (Buffer to transmit), 'data' (Buffer received), 'connected',
 * 'disconnected' (reason), 'status' (text).
 */
export class Ax25Link extends EventEmitter {
  readonly me: { call: string; ssid: number };
  readonly peer: { call: string; ssid: number };
  readonly path: { call: string; ssid: number }[];
  state: LinkState = 'disconnected';
  private vs = 0;
  private vr = 0;
  private va = 0;
  private retries = 0;
  private sent: (Buffer | undefined)[] = new Array(8);
  private txq: Buffer[] = [];
  private txBytes = 0;
  private peerBusy = false;
  private rejSent = false;
  private t1: NodeJS.Timeout | null = null;
  private t3: NodeJS.Timeout | null = null;
  private ackTimer: NodeJS.Timeout | null = null;
  private readonly paclen: number;
  private readonly k: number;
  private readonly t1ms: number;
  private readonly n2: number;
  private readonly t3ms: number;
  private readonly listen: boolean;

  /** Settings are clamped to what modulo-8 AX.25 allows: PACLEN 32 to 256, window 1 to 7, 8 digipeaters. */
  constructor(o: LinkOptions) {
    super();
    this.me = parseCall(o.mycall);
    this.peer = parseCall(o.remote);
    this.path = (o.digis ?? []).filter(Boolean).slice(0, 8).map(parseCall);
    this.paclen = Math.min(256, Math.max(32, o.paclen ?? 128));
    this.k = Math.min(7, Math.max(1, o.window ?? 4));
    this.t1ms = o.t1 ?? 3000 * (2 * this.path.length + 1);
    this.n2 = o.n2 ?? 10;
    this.t3ms = o.t3 ?? 180_000;
    this.listen = !!o.listen;
  }

  /** Is this received frame for this link? (Fully digipeated, from our peer, to us.) */
  accepts(f: Frame): boolean {
    return sameCall(f.dest, this.me) && sameCall(f.src, this.peer) && f.digis.every(d => d.bit7);
  }

  /** Sends SABM and waits for UA; T1 repeats it. */
  connect() {
    if (this.state === 'connected' || this.state === 'connecting') return;
    this.reset();
    this.state = 'connecting';
    this.sendU(U.SABM, true, true);
    this.startT1();
  }

  /** Sends DISC and waits for UA. What was not sent yet is dropped; while connecting it just gives up. */
  disconnect() {
    if (this.state === 'disconnected') return;
    if (this.state === 'connecting') { this.down('cancelled'); return; }
    this.txq = []; this.txBytes = 0;
    this.state = 'disconnecting';
    this.retries = 0;
    this.stopT3();
    this.sendU(U.DISC, true, true);
    this.startT1();
  }

  /** Queues data, cut into PACLEN pieces, and sends what the window allows. */
  write(data: Buffer) {
    for (let i = 0; i < data.length; i += this.paclen) {
      const c = Buffer.from(data.subarray(i, i + this.paclen));
      this.txq.push(c);
      this.txBytes += c.length;
    }
    this.pump();
  }

  /** bytes accepted but not yet acknowledged by the other station */
  queued(): number {
    let n = this.txBytes;
    for (let i = 0; i < this.outstanding(); i++) n += this.sent[(this.va + i) % 8]?.length ?? 0;
    return n;
  }

  /** Every frame from the other station for this link comes in here. */
  receive(f: Frame) {
    if (f.kind === 'U') return this.onU(f);
    if (this.state !== 'connected') {
      // Stray frame for a link we don't have: tell them (only to commands with P set).
      if (this.state === 'disconnected' && f.command && f.pf) this.sendU(U.DM, false, true);
      return;
    }
    this.startT3();
    if (f.kind === 'S') return this.onS(f);
    this.onI(f);
  }

  // ------------------------------------------------------------ internals

  /** Sequence numbers and flags as for a new link. The transmit queue is kept. */
  private reset() {
    this.vs = this.vr = this.va = 0;
    this.retries = 0;
    this.sent = new Array(8);
    this.peerBusy = false;
    this.rejSent = false;
  }

  /** I-frames sent and not yet acked (modulo 8). */
  private outstanding() { return (this.vs - this.va + 8) % 8; }

  /** Hands a finished frame to whoever owns the TNC, as a 'frame' event. */
  private emitFrame(command: boolean, control: number, pid?: number, info?: Buffer) {
    this.emit('frame', encodeFrame({ dest: this.peer, src: this.me, digis: this.path, command, control, pid, info }));
  }

  /** Sends an unnumbered frame (SABM, UA, DISC, DM). */
  private sendU(type: number, command: boolean, pf: boolean) {
    this.emitFrame(command, type | (pf ? 0x10 : 0));
  }

  /** Sends RR, RNR or REJ with our N(R). That acks everything received, so a waiting ack is dropped. */
  private sendS(type: number, command: boolean, pf: boolean) {
    this.emitFrame(command, (this.vr << 5) | (pf ? 0x10 : 0) | (type << 2) | 1);
    this.clearAck();
  }

  /** Sends one I-frame; its N(R) acks what we received, so a waiting ack is dropped. */
  private sendI(ns: number, info: Buffer, p: boolean) {
    this.emitFrame(true, (this.vr << 5) | (p ? 0x10 : 0) | (ns << 1), 0xf0, info);
    this.clearAck();
  }

  /** Unnumbered frames: the link's set-up, reset and end. */
  private onU(f: Frame) {
    switch (f.type) {
      case U.SABM:
      case U.SABME:
        if (this.state === 'connecting' || this.state === 'connected') {
          // Collision or the other side reset the link: accept and start fresh.
          const was = this.state;
          this.reset();
          this.sendU(U.UA, false, f.pf);
          this.up(was === 'connected' ? 'link reset by the other station' : undefined);
        } else if (this.listen && this.state === 'disconnected') {
          this.reset();
          this.sendU(U.UA, false, f.pf);
          this.up();
        } else {
          this.sendU(U.DM, false, f.pf);
        }
        break;
      case U.UA:
        if (this.state === 'connecting') { this.reset(); this.up(); }
        else if (this.state === 'disconnecting') this.down('disconnected');
        break;
      case U.DM:
        if (this.state === 'connecting') this.down('busy — the station refused the connection (DM)');
        else if (this.state !== 'disconnected') this.down('disconnected by the other station');
        break;
      case U.DISC:
        if (this.state === 'connected' || this.state === 'disconnecting') {
          this.sendU(U.UA, false, f.pf);
          this.down('disconnected by the other station');
        } else this.sendU(U.DM, false, f.pf);
        break;
      case U.FRMR:
        if (this.state === 'connected') {
          this.emit('status', 'Frame reject from the other station; resetting the link');
          this.reset();
          this.state = 'connecting';
          this.sendU(U.SABM, true, true);
          this.startT1();
        }
        break;
    }
  }

  /** The link is up. With a note it was only reset, which is a 'status' event and not a new 'connected'. */
  private up(note?: string) {
    this.state = 'connected';
    this.stopT1();
    this.retries = 0;
    this.startT3();
    if (note) this.emit('status', note);
    else this.emit('connected');
    this.pump();
  }

  /** The link is gone: every timer stops, queued data is dropped, 'disconnected' says why. */
  private down(reason: string) {
    this.state = 'disconnected';
    this.stopT1(); this.stopT3(); this.clearAck();
    this.txq = []; this.txBytes = 0;
    this.emit('disconnected', reason);
  }

  /** Acknowledge our frames up to nr. Returns false if nr makes no sense. */
  private ackTo(nr: number): boolean {
    if ((nr - this.va + 8) % 8 > this.outstanding()) return false;
    if (nr !== this.va) this.retries = 0;
    while (this.va !== nr) {
      this.sent[this.va] = undefined;
      this.va = (this.va + 1) % 8;
    }
    if (this.outstanding() === 0) this.stopT1(); else this.startT1(true);
    return true;
  }

  /** RR, RNR and REJ: acks, the other side's busy state, and answers to polls. */
  private onS(f: Frame) {
    this.ackTo(f.nr);
    if (f.type === S.RNR) this.peerBusy = true;
    else this.peerBusy = false;
    if (f.command && f.pf) this.sendS(S.RR, false, true); // answer a poll
    // A response to our poll (F=1) proves the other station is alive, even when it acknowledges nothing new.
    // ackTo only clears the retry count when N(R) advances, so without this a link where every other poll is
    // answered but nothing is acked would still be dropped as "too many retries".
    if (f.command === false && f.pf) this.retries = 0;
    if (f.type === S.REJ || (f.command === false && f.pf)) this.retransmit();
    this.pump();
  }

  /** Data from the other station: taken only in sequence; a gap is answered with one REJ. */
  private onI(f: Frame) {
    this.ackTo(f.nr);
    if (f.command === false && f.pf) this.retries = 0; // a response I-frame answering our poll: the link is alive
    if (f.ns === this.vr) {
      this.vr = (this.vr + 1) % 8;
      this.rejSent = false;
      if (f.info.length) this.emit('data', f.info);
      if (f.pf) this.sendS(S.RR, false, true);
      else this.scheduleAck();
    } else if (!this.rejSent) {
      this.rejSent = true;
      this.sendS(S.REJ, false, f.pf);
    } else if (f.pf) {
      this.sendS(S.RR, false, true);
    }
    this.pump();
  }

  /** Sends queued data while the window has room and the other side is not busy. */
  private pump() {
    if (this.state !== 'connected') return;
    while (!this.peerBusy && this.txq.length && this.outstanding() < this.k) {
      const info = this.txq.shift()!;
      this.txBytes -= info.length;
      const ns = this.vs;
      this.sent[ns] = info;
      this.vs = (this.vs + 1) % 8;
      this.sendI(ns, info, false);
      if (!this.t1) this.startT1();
    }
  }

  /** Go-back-N: send every unacknowledged frame again, polling on the last. */
  private retransmit() {
    const n = this.outstanding();
    for (let i = 0; i < n; i++) {
      const ns = (this.va + i) % 8;
      const info = this.sent[ns];
      if (info) this.sendI(ns, info, i === n - 1);
    }
    if (n) this.startT1(true);
  }

  /** Acks received data soon, unless a frame that carries the ack goes out first. */
  private scheduleAck() {
    if (this.ackTimer) return;
    // Wait briefly so the ack can ride on an I-frame or cover several frames.
    this.ackTimer = setTimeout(() => { this.ackTimer = null; if (this.state === 'connected') this.sendS(S.RR, false, false); }, 300);
  }

  /** The ack has gone out with another frame, or is not needed any more. */
  private clearAck() {
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.ackTimer = null;
  }

  /** Starts the retry timer. A running one is left alone unless `restart` is set. */
  private startT1(restart = false) {
    if (this.t1 && !restart) return;
    this.stopT1();
    this.t1 = setTimeout(() => this.onT1(), this.t1ms);
  }

  /** Stops the retry timer. */
  private stopT1() {
    if (this.t1) clearTimeout(this.t1);
    this.t1 = null;
  }

  /** Restarts the idle timer, which polls a quiet link to see if it is still there. */
  private startT3() {
    this.stopT3();
    if (this.state === 'connected') this.t3 = setTimeout(() => this.onT3(), this.t3ms);
  }

  /** Stops the idle timer. */
  private stopT3() {
    if (this.t3) clearTimeout(this.t3);
    this.t3 = null;
  }

  /** No answer in time: tries again, or gives the link up after n2 tries. */
  private onT1() {
    this.t1 = null;
    if (++this.retries > this.n2) {
      if (this.state === 'connecting') this.down(`no answer from ${callText(this.peer)} after ${this.n2} tries`);
      else if (this.state === 'disconnecting') this.down('disconnected (no answer to DISC)');
      else { this.sendU(U.DISC, true, false); this.down('link lost — too many retries'); }
      return;
    }
    if (this.state === 'connecting') { this.sendU(U.SABM, true, true); this.startT1(); return; }
    if (this.state === 'disconnecting') { this.sendU(U.DISC, true, true); this.startT1(); return; }
    if (this.state !== 'connected') return;
    if (this.outstanding()) this.retransmit();
    else { this.sendS(this.peerBusy ? S.RR : S.RR, true, true); this.startT1(); }
  }

  /** The link was quiet for T3: polls with RR; T1 then waits for the answer. */
  private onT3() {
    this.t3 = null;
    if (this.state !== 'connected' || this.outstanding()) return;
    this.sendS(S.RR, true, true);
    this.startT1();
  }
}
