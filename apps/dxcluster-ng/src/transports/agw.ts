/**
 * File Name agw.ts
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
 * Part of : Links
 * Purpose : AX.25 radio connections through an AGWPE engine (Direwolf, SoundModem, BPQ).
 *
 * AGWPE TCP API client: Direwolf and SoundModem (Windows/Linux), AGW Packet
 * Engine, BPQ32/LinBPQ AGW port, QtSoundModem. One engine connection carries
 * every AX.25 session on every radio port; each becomes an Ax25Channel.
 */
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { Channel } from '../channel';
import { bus } from '../bus';
import type { AgwConfig } from '../config';

/** How long a disconnect waits for our data to go out, and for the engine to confirm it. */
export const agwTiming = { drainMs: 120_000, confirmMs: 60_000 };

/** One AGWPE frame, taken apart. `kind` is the protocol's one-letter code: C connect, D data, d disconnect and so on. */
interface Frame { port: number; kind: string; pid: number; from: string; to: string; data: Buffer }

/** Build a frame to send: the 36-byte header (port, kind, PID, both calls, length, low byte first) and the data. */
function frame(kind: string, o: { port?: number; pid?: number; from?: string; to?: string; data?: Buffer } = {}): Buffer {
  const data = o.data ?? Buffer.alloc(0);
  const h = Buffer.alloc(36);
  h[0] = o.port ?? 0;
  h[4] = kind.charCodeAt(0);
  h[6] = o.pid ?? 0;
  h.write((o.from ?? '').toUpperCase().slice(0, 9), 8, 'ascii');
  h.write((o.to ?? '').toUpperCase().slice(0, 9), 18, 'ascii');
  h.writeUInt32LE(data.length, 28);
  return Buffer.concat([h, data]);
}

const cstr = (b: Buffer) => { const z = b.indexOf(0); return b.subarray(0, z < 0 ? b.length : z).toString('ascii').trim().toUpperCase(); };

/**
 * One AX.25 connection. The engine does the AX.25 protocol; this only keeps its own queue short, so that a disconnect
 * or a new message does not wait behind minutes of data.
 */
export class Ax25Channel extends Channel {
  queue: Buffer[] = [];
  queuedBytes = 0;
  outstanding = 0;
  linkUp = false;
  /** a disconnect was asked for; the engine has not confirmed it yet */
  closing = false;
  private poll: NodeJS.Timeout | null = null;

  /** `local` is our call and SSID on this link, `remote` the station's. */
  constructor(private eng: AgwEngine, readonly radioPort: number, readonly local: string, remote: string, outgoing: boolean) {
    super(remote, `${eng.cfg.name}:${radioPort}`, 'ax25', '\r', outgoing);
  }

  /** The name this connection has in the engine's list. */
  get key() { return AgwEngine.key(this.radioPort, this.local, this.call); }

  /** Data from the station. */
  rx(d: Buffer) { this.feed(d); }
  /** The link is closed. */
  gone(reason: string) { this.stopPoll(); this.queue = []; this.queuedBytes = 0; this.ended(reason); }

  /** Cut into packets of at most paclen bytes and queue them. */
  protected sendRaw(b: Buffer) {
    const paclen = this.eng.paclen;
    for (let i = 0; i < b.length; i += paclen) {
      const c = b.subarray(i, i + paclen);
      this.queue.push(c);
      this.queuedBytes += c.length;
    }
    this.pumpTx();
  }

  /**
   * Give the engine the next packets, never more than `window` unacknowledged ones. While some are out, ask once a
   * second how many are left.
   */
  pumpTx() {
    if (!this.linkUp) return;
    while (this.queue.length && this.outstanding < this.eng.window) {
      const c = this.queue.shift()!;
      this.queuedBytes -= c.length;
      this.eng.send(frame('D', { port: this.radioPort, from: this.local, to: this.call, pid: 0xf0, data: c }));
      this.outstanding++;
    }
    if (this.queue.length || this.outstanding) this.startPoll(); else this.stopPoll();
  }

  /** Direwolf told us how many frames the station has not confirmed. */
  setOutstanding(n: number) { this.outstanding = n; this.pumpTx(); }

  /** Ask the engine every second how many of our frames are not acknowledged yet (kind Y). */
  private startPoll() {
    if (this.poll) return;
    this.poll = setInterval(() => this.eng.send(frame('Y', { port: this.radioPort, from: this.local, to: this.call })), 1000);
  }
  /** Stop asking how much is still on its way. */
  private stopPoll() { if (this.poll) clearInterval(this.poll); this.poll = null; }

  /** Bytes that still have to go out. */
  queued() { return this.queuedBytes + this.outstanding * 64; }

  /**
   * Send what is queued (2 minutes at most), then disconnect. If the engine never confirms, the channel is closed
   * after another minute.
   */
  disconnect() {
    if (this.closed || this.closing) return;
    this.closing = true;
    let sent = false;
    // let queued text go out first, like a TNC's "disconnect after send"
    const go = () => {
      if (this.closed || sent) return;
      sent = true;
      this.eng.send(frame('d', { port: this.radioPort, from: this.local, to: this.call }));
      setTimeout(() => this.gone('disconnect timeout'), agwTiming.confirmMs).unref();
    };
    if (!this.queue.length && !this.outstanding) go();
    else {
      const t = setInterval(() => {
        if (this.closed || (!this.queue.length && !this.outstanding)) { clearInterval(t); go(); }
      }, 500);
      setTimeout(() => { clearInterval(t); go(); }, agwTiming.drainMs).unref();
    }
  }
}

/** A monitored frame, for the heard list. */
export interface HeardEvent { engine: string; port: number; from: string; to: string; text: string }

/** The TCP connection to one engine. It carries all sessions on all its radio ports and is opened again after a loss. */
export class AgwEngine extends EventEmitter {
  private sock: net.Socket | null = null;
  private rxb: Buffer = Buffer.alloc(0);
  private chans = new Map<string, Ax25Channel>();
  private pendingOut = new Map<string, { resolve: (c: Ax25Channel) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; ch: Ax25Channel }>();
  private reconnect: NodeJS.Timeout | null = null;
  private stopped = false;
  ports: string[] = [];
  up = false;
  readonly paclen = 236;
  readonly window = 4;

  /** The name of a connection: port, our call and theirs. */
  static key(port: number, local: string, remote: string) { return `${port}|${local}|${remote}`.toUpperCase(); }

  /** Put a link in the list; it takes itself out when it closes, whatever the reason. */
  private keep(k: string, ch: Ax25Channel) {
    this.chans.set(k, ch);
    ch.once('closed', () => { if (this.chans.get(k) === ch) this.chans.delete(k); });
  }

  /** `onIncoming` gets every station that connects to one of our calls. */
  constructor(readonly cfg: AgwConfig, private onIncoming: (ch: Ax25Channel) => void) { super(); }

  /**
   * Connect, register our calls and ask for the port list. When the connection is lost every session on it ends, and
   * it tries again after 10 s.
   */
  start() {
    this.stopped = false;
    const { host, port } = this.cfg;
    const s = net.connect({ host, port });
    this.sock = s;
    s.setNoDelay(true);
    s.on('connect', () => {
      this.up = true;
      bus.info('agw', `${this.cfg.name}: connected to ${host}:${port}`);
      this.send(frame('R'));
      this.send(frame('G'));
      for (const c of this.cfg.calls) this.send(frame('X', { from: c }));
      if (this.cfg.monitor) this.send(frame('m'));
      bus.emit('agw:changed');
    });
    s.on('data', d => this.onData(d));
    s.on('error', e => bus.warn('agw', `${this.cfg.name}: ${e.message}`));
    s.on('close', () => {
      const was = this.up;
      this.up = false;
      this.sock = null;
      for (const ch of this.chans.values()) ch.gone('AGW engine lost');
      this.chans.clear();
      for (const p of this.pendingOut.values()) { clearTimeout(p.timer); p.reject(new Error('AGW engine lost')); }
      this.pendingOut.clear();
      if (was) bus.warn('agw', `${this.cfg.name}: engine connection closed`);
      bus.emit('agw:changed');
      if (!this.stopped) this.reconnect = setTimeout(() => this.start(), 10_000);
    });
  }

  /** Give our calls back, close, and do not connect again. */
  stop() {
    this.stopped = true;
    if (this.reconnect) clearTimeout(this.reconnect);
    for (const c of this.cfg.calls) this.send(frame('x', { from: c }));
    this.sock?.end();
  }

  /** One frame to Direwolf or AGWPE. */
  send(b: Buffer) { this.sock?.write(b); }

  /** Cut the TCP stream into frames. An error in one frame is logged and does not stop the others. */
  private onData(d: Buffer) {
    this.rxb = this.rxb.length ? Buffer.concat([this.rxb, d]) : d;
    while (this.rxb.length >= 36) {
      const len = this.rxb.readUInt32LE(28);
      if (this.rxb.length < 36 + len) break;
      const f: Frame = {
        port: this.rxb[0], kind: String.fromCharCode(this.rxb[4]), pid: this.rxb[6],
        from: cstr(this.rxb.subarray(8, 18)), to: cstr(this.rxb.subarray(18, 28)),
        data: Buffer.from(this.rxb.subarray(36, 36 + len)),
      };
      this.rxb = this.rxb.subarray(36 + len);
      try { this.handle(f); } catch (e) { bus.error('agw', `frame ${f.kind}: ${(e as Error).message}`); }
    }
  }

  /**
   * Act on one frame. In C, D and d frames from the engine, `from` is the other station and `to` is our call; in Y it
   * is the other way round.
   */
  private handle(f: Frame) {
    switch (f.kind) {
      case 'R':
        if (f.data.length >= 8) bus.info('agw', `${this.cfg.name}: engine version ${f.data.readUInt16LE(0)}.${f.data.readUInt16LE(4)}`);
        break;
      case 'G': {
        const txt = f.data.toString('latin1').replace(/\0.*$/s, '');
        this.ports = txt.split(';').slice(1).filter(Boolean).map(s => s.trim());
        bus.info('agw', `${this.cfg.name}: radio ports ${this.ports.map((p, i) => `${i}=${p}`).join(', ')}`);
        bus.emit('agw:changed');
        break;
      }
      case 'X':
        if (f.data[0] !== 1) bus.error('agw', `${this.cfg.name}: could not register ${f.from} (in use by another program?)`);
        break;
      case 'C': {
        // incoming: from = remote, to = our call. Reply to our own connect: from = remote too.
        const remote = f.from, local = f.to;
        const k = AgwEngine.key(f.port, local, remote);
        const pend = this.pendingOut.get(k);
        if (pend) {
          this.pendingOut.delete(k);
          clearTimeout(pend.timer);
          pend.ch.linkUp = true;
          this.keep(k, pend.ch);
          pend.resolve(pend.ch);
          break;
        }
        const old = this.chans.get(k);
        if (old && !old.closing) break;
        // it connects again while we still wait for the end of the last link: that one is over
        old?.gone('connected again');
        const allowed = !this.cfg.radioPorts?.length || this.cfg.radioPorts.map(Number).includes(f.port);
        const ch = new Ax25Channel(this, f.port, local, remote, false);
        ch.linkUp = true;
        this.keep(k, ch);
        bus.info('agw', `${this.cfg.name}:${f.port} ${remote} connected to ${local}`);
        if (!allowed) { ch.writeLine('Sorry, this port is not open for users.'); ch.disconnect(); break; }
        this.onIncoming(ch);
        break;
      }
      case 'D': {
        const ch = this.chans.get(AgwEngine.key(f.port, f.to, f.from));
        ch?.rx(f.data);
        break;
      }
      case 'd': {
        const k = AgwEngine.key(f.port, f.to, f.from);
        const pend = this.pendingOut.get(k);
        if (pend) {
          this.pendingOut.delete(k);
          clearTimeout(pend.timer);
          pend.reject(new Error(f.data.toString('latin1').replace(/[\r\n\0]+/g, ' ').trim() || 'connect failed'));
          break;
        }
        const ch = this.chans.get(k);
        if (ch) { this.chans.delete(k); ch.gone('link disconnected'); }
        break;
      }
      case 'Y': {
        const ch = this.chans.get(AgwEngine.key(f.port, f.from, f.to));
        if (ch && f.data.length >= 4) ch.setOutstanding(f.data.readUInt32LE(0));
        break;
      }
      case 'U': case 'I': case 'S': case 'T': {
        if (f.kind === 'T') break; // our own transmissions
        const text = f.data.toString('latin1').replace(/\0/g, '');
        this.emit('heard', { engine: this.cfg.name, port: f.port, from: f.from, to: f.to, text } as HeardEvent);
        break;
      }
    }
  }

  /** Open an AX.25 connection to `target` (via digipeaters) from `local`. */
  connect(radioPort: number, local: string, target: string, digis: string[] = [], timeoutMs = 120_000): Promise<Ax25Channel> {
    if (!this.up) return Promise.reject(new Error(`AGW engine ${this.cfg.name} is not connected`));
    const k = AgwEngine.key(radioPort, local, target);
    if (this.chans.has(k) || this.pendingOut.has(k)) return Promise.reject(new Error(`already connected to ${target}`));
    const ch = new Ax25Channel(this, radioPort, local.toUpperCase(), target.toUpperCase(), true);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingOut.delete(k);
        this.send(frame('d', { port: radioPort, from: local, to: target }));
        reject(new Error(`no answer from ${target}`));
      }, timeoutMs);
      this.pendingOut.set(k, { resolve, reject, timer, ch });
      const via = digis.filter(Boolean).slice(0, 7);
      if (!via.length) this.send(frame('C', { port: radioPort, from: local, to: target, pid: 0xf0 }));
      else {
        const data = Buffer.alloc(1 + via.length * 10);
        data[0] = via.length;
        via.forEach((v, i) => data.write(v.toUpperCase().slice(0, 9), 1 + i * 10, 'ascii'));
        this.send(frame('v', { port: radioPort, from: local, to: target, pid: 0xf0, data }));
      }
    });
  }

  /** Send a UI frame (beacons, e.g. "MAIL for:" lists). */
  sendUI(radioPort: number, from: string, to: string, text: string) {
    this.send(frame('M', { port: radioPort, from, to, pid: 0xf0, data: Buffer.from(text, 'latin1') }));
  }
}
