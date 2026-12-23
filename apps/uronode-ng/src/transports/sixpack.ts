/**
 * File Name sixpack.ts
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
 * Part of : Ports
 * Purpose : A 6PACK TNC as an AX.25 port.
 *
 * 6PACK: the TNC protocol of TNC2s with 6PACK firmware (and the Linux
 * kernel's 6pack driver). The TNC sits on a serial port; the node reaches
 * it through a serial-to-TCP bridge (ser2net in raw mode, or similar).
 *
 * Bytes from the TNC: 0xE9 = "TNC found" (answer to our 0xE8); 1xxxxxxx =
 * priority / status (0x20 TX, 0x10 RX, 0x08 DCD, low 3 bits the channel);
 * 01xxxxxx = standard commands (0x40 start / end of frame, 0x48 TX
 * underrun, 0x50 RX overrun, 0x58 RX buffer overflow); 00xxxxxx = data,
 * 6 bits a byte, 4 of them carrying 3 bytes. A frame is
 * [TX delay or status byte, AX.25 frame, checksum], all bytes adding up to
 * 0xFF. Each status byte is answered with an LED byte (0x60), which also
 * keeps the TNC talking: no status for a while and we sync again.
 * The node does the channel access (p-persistence, slot time, DCD), as
 * the kernel does.
 */
import net from 'node:net';
import { Port } from './port';
import { bus } from '../bus';
import type { PortConfig } from '../config';

export const SIXP_INIT = 0xe8, SIXP_FOUND_TNC = 0xe9, SIXP_SEOF = 0x40;
const PRIO = 0x80, STD = 0x40, PRIO_DATA = 0x38, DCD = 0x08, RX_DCD = 0x18;
const TX_URUN = 0x48, RX_ORUN = 0x50, RX_BUF_OVL = 0x58;
const LED_ON_AIR = 0x70, LED_IDLE = 0x60;

/** 6PACK bytes for one AX.25 frame (no FCS): TX-priority byte, SEOF, the packed data and checksum, SEOF. */
export function encodeSixpack(frame: Buffer, txDelay10ms: number): Buffer {
  const buf = Buffer.concat([Buffer.from([txDelay10ms & 0xff]), frame, Buffer.alloc(1)]);
  let sum = 0;
  for (let i = 0; i < buf.length - 1; i++) sum = (sum + buf[i]) & 0xff;
  buf[buf.length - 1] = (0xff - sum) & 0xff;
  const out: number[] = [PRIO | 0x20, SIXP_SEOF];
  for (let i = 0; i < buf.length; i += 3) {
    const a = buf[i], b = buf[i + 1], c = buf[i + 2];
    out.push(a & 0x3f);
    if (b === undefined) { out.push((a >> 2) & 0x30); break; }
    out.push(((a >> 2) & 0x30) | (b & 0x0f));
    if (c === undefined) { out.push((b >> 2) & 0x3c); break; }
    out.push(((b >> 2) & 0x3c) | (c & 0x03));
    out.push(c >> 2);
  }
  out.push(SIXP_SEOF);
  return Buffer.from(out);
}

/** What the decoder tells the port. */
export interface SixpackEvents {
  frame(f: Buffer): void;
  status(s: number): void;
  found(): void;
  bad(why: string): void;
}

/** Reads the TNC's byte stream: frames, status, "TNC found", errors. */
export class SixpackDecoder {
  /** RX / DCD / TX bits from the last status byte */
  status = 0;
  private raw: number[] = [];
  private cooked: number[] = [];

  constructor(private on: SixpackEvents) {}

  /** Take the bytes in as they come. Status bytes may stand in the middle of a frame. */
  push(d: Buffer) {
    for (const b of d) {
      if (b === SIXP_FOUND_TNC) { this.on.found(); continue; }
      if (b & PRIO) {
        // RX + DCD only counts when DCD was already up (the kernel's rule); else it's noise
        let cmd = b;
        if (cmd & PRIO_DATA) {
          if (!(this.status & DCD) && (cmd & RX_DCD) === RX_DCD) cmd &= ~RX_DCD;
          this.status = cmd & PRIO_DATA;
        }
        this.on.status(cmd);
        continue;
      }
      if (b & STD) {
        const c = b & 0xf8;
        if (c === SIXP_SEOF) this.endOfFrame();
        else if (c === TX_URUN) this.on.bad('TX underrun');
        else if (c === RX_ORUN) this.on.bad('RX overrun');
        else if (c === RX_BUF_OVL) this.on.bad('RX buffer overflow');
        continue;
      }
      this.data(b);
    }
  }

  /** Four data bytes make three bytes of the frame. More than 1024 cannot be a frame. */
  private data(b: number) {
    if (this.raw.length < 3) { this.raw.push(b); return; }
    const [r0, r1, r2] = this.raw;
    this.cooked.push((r0 | ((r1 << 2) & 0xc0)) & 0xff, ((r1 & 0x0f) | ((r2 << 2) & 0xf0)) & 0xff, ((r2 & 0x03) | (b << 2)) & 0xff);
    this.raw = [];
    if (this.cooked.length > 1024) { this.cooked = []; this.on.bad('frame too long'); }
  }

  /**
   * SEOF both opens and closes a frame, so with nothing collected it is an opening. A frame counts only when its
   * bytes add up to 0xFF.
   */
  private endOfFrame() {
    if (!this.raw.length && !this.cooked.length) return;
    // the last 1 or 2 bytes come in 2 or 3 sextets: pad and unpack, then drop the padding
    const rest = this.raw.length;
    if (rest) {
      while (this.raw.length < 3) this.raw.push(0);
      this.data(0);
      // 2 sextets carried 1 byte, 3 carried 2
      if (rest === 2) this.cooked.length -= 2;
      else if (rest === 3) this.cooked.length -= 1;
    }
    const c = this.cooked;
    this.cooked = []; this.raw = [];
    if (c.length < 3) return;
    let sum = 0;
    for (const x of c) sum = (sum + x) & 0xff;
    if (sum !== 0xff) { this.on.bad(`bad checksum ${sum.toString(16)}`); return; }
    this.on.frame(Buffer.from(c.slice(1, -1)));
  }
}

/** The port: finds the TNC, watches that it is alive, and decides when to transmit. */
export class SixpackPort extends Port {
  private sock: net.Socket | null = null;
  private dec: SixpackDecoder;
  private retry: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private slotTimer: NodeJS.Timeout | null = null;
  private stopped = true;
  private inSync = false;
  private txq: Buffer[] = [];
  private dcd = false;
  /** the last thing the TNC reported wrong (bad checksum, overrun), shown in the port detail */
  lastError = '';

  /** Opens nothing yet. */
  constructor(cfg: PortConfig) {
    super(cfg);
    this.dec = this.newDecoder();
  }

  /** A fresh decoder for a new connection: half a frame of the old one must not stay behind. */
  private newDecoder() {
    return new SixpackDecoder({
      frame: f => this.received(f),
      status: s => this.onStatus(s),
      found: () => this.onFound(),
      bad: why => { this.rxErrors++; this.lastError = why; },
    });
  }

  /** Where the serial-to-TCP bridge is. */
  private get host() { return this.cfg.host || '127.0.0.1'; }
  /** The bridge's TCP port. */
  private get tcp() { return this.cfg.tcpPort ?? 4001; }

  /** Connect to the bridge; `up` only when the TNC itself has answered. After a drop it is tried again in 15 s. */
  start() {
    this.stopped = false;
    const s = net.connect({ host: this.host, port: this.tcp });
    this.sock = s;
    s.setNoDelay(true);
    s.on('connect', () => {
      this.dec = this.newDecoder();
      bus.info('6pack', `${this.name}: connected to ${this.host}:${this.tcp}, looking for the TNC`);
      this.resync();
    });
    s.on('data', d => this.dec.push(d));
    s.on('error', e => { if (!this.stopped) bus.warn('6pack', `${this.name}: ${this.host}:${this.tcp}: ${e.message}`); });
    s.on('close', () => {
      this.down(`connection to ${this.host}:${this.tcp} closed`);
      this.sock = null;
      if (this.syncTimer) clearTimeout(this.syncTimer);
      if (!this.stopped) this.retry = setTimeout(() => this.start(), 15_000);
    });
  }

  /** Close and forget what was waiting to be sent. */
  stop() {
    this.stopped = true;
    for (const t of [this.retry, this.syncTimer, this.slotTimer]) if (t) clearTimeout(t);
    this.retry = this.syncTimer = this.slotTimer = null;
    this.sock?.destroy();
    this.sock = null;
    this.up = false;
    this.txq = [];
  }

  /** Raw bytes to the TNC, if there is a connection. */
  private write(b: Buffer | number[]) { if (this.sock && !this.sock.destroyed) this.sock.write(Buffer.from(b)); }

  /** ask "is there a TNC?" (0xE8); asked again every 5 s until it answers 0xE9 */
  private resync() {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.write([LED_IDLE, SIXP_INIT]);
    this.syncTimer = setTimeout(() => this.resync(), 5000);
  }

  /** The TNC answered. */
  private onFound() {
    if (!this.inSync) {
      this.inSync = true;
      this.up = true;
      bus.info('6pack', `${this.name}: TNC found at ${this.host}:${this.tcp}`);
      bus.emit('ports:changed');
      this.emit('up');
    }
    this.watch();
  }

  /** in sync, the TNC sends status bytes all the time (each answered with an LED byte); none for 3 s and we look again */
  private watch() {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => { this.down('the TNC stopped answering'); if (this.sock) this.resync(); }, 3000);
  }

  /** The TNC or the bridge is gone; logged only once. */
  private down(why: string) {
    const was = this.up;
    this.up = false;
    this.inSync = false;
    this.dcd = false;
    if (was) { bus.warn('6pack', `${this.name}: ${why}`); bus.emit('ports:changed'); }
  }

  /** A status byte: is the channel busy? Each one is answered. */
  private onStatus(cmd: number) {
    // channel busy = DCD in the latest status byte (a plain 0x80 clears it), as the kernel's status1
    this.dcd = !!(cmd & DCD);
    this.write([LED_IDLE]);
    if (this.inSync) this.watch();
  }

  /** Queue a frame for the air; with more than 50 waiting the oldest is dropped. */
  send(frame: Buffer) {
    if (!this.sock || !this.up) return;
    this.txq.push(frame);
    if (this.txq.length > 50) this.txq.shift();
    this.tryAir();
  }

  /** p-persistence: when the channel is clear, send with probability persist/256, else wait a slot */
  private tryAir() {
    if (this.slotTimer || !this.txq.length) return;
    const persist = Math.max(1, Math.min(255, this.cfg.persist ?? 63));
    if (!this.dcd && Math.random() * 256 < persist) {
      const txd = Math.round((this.cfg.txDelay ?? 250) / 10);
      while (this.txq.length) {
        const f = this.txq.shift()!;
        this.write(Buffer.concat([Buffer.from([LED_ON_AIR]), encodeSixpack(f, txd), Buffer.from([LED_IDLE])]));
        this.txFrames++;
      }
      return;
    }
    this.slotTimer = setTimeout(() => { this.slotTimer = null; this.tryAir(); }, Math.max(10, this.cfg.slotTime ?? 100));
  }

  /** The bridge, whether there is a TNC, and its last error. */
  detail() { return `6PACK TNC through ${this.host}:${this.tcp}${this.up ? '' : this.sock ? ' (no TNC yet)' : ''}${this.lastError ? ` · last error: ${this.lastError}` : ''}`; }
}
