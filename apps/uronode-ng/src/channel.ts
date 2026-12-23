/**
 * File Name channel.ts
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
 * Part of : Links
 * Purpose : One connected station, whatever link it came in on.
 *
 * A Channel is one connected station, whatever the link (telnet, AX.25,
 * NET/ROM). Sessions read lines or raw bytes from it with async calls, which
 * keeps the BBS and forwarding code straight-line instead of state machines.
 */
import { EventEmitter } from 'node:events';
import { bus } from './bus';

/** The one read a session is waiting for; pump() answers it when enough has come in. Only one can be open at a time. */
type Waiter =
  | { kind: 'line'; resolve: (s: string | null) => void; timer?: NodeJS.Timeout }
  | { kind: 'bytes'; n: number; resolve: (b: Buffer | null) => void; timer?: NodeJS.Timeout }
  | { kind: 'expect'; pat: string; resolve: (ok: boolean | null) => void; timer?: NodeJS.Timeout }
  | { kind: 'some'; resolve: (b: Buffer | null) => void; timer?: NodeJS.Timeout };

/** the longest line taken from a station; no program or person sends one like this */
export const MAX_LINE = 64 * 1024;
/** the most kept while the session is busy with something else */
export const MAX_WAITING = 4 * 1024 * 1024;

/** The kind of link; shown in the console and used as the log category. */
export type ChannelKind = 'telnet' | 'ax25' | 'netrom' | 'rose' | 'vara' | 'ardop' | 'pactor' | 'local';

/** What the web console is told about a channel. Holds no text of the session. */
export interface ChannelInfo {
  id: number; call: string; port: string; kind: ChannelKind; started: number;
  state: string; outgoing: boolean; talk: boolean; bytesIn: number; bytesOut: number;
}

/**
 * The base of every link. A transport calls feed() and ended() and supplies sendRaw(), disconnect() and queued(); a
 * session uses the read and write methods and never sees which link it has.
 */
export abstract class Channel extends EventEmitter {
  private static seq = 0;
  readonly id = ++Channel.seq;
  readonly started = Date.now();
  /** what the session is doing, for the console ("login", "BBS", "forward N7XYZ", "reading 1234") */
  state = 'connecting';
  /** sysop chat: user lines go to the console instead of the session */
  talk = false;
  closed = false;
  bytesIn = 0;
  bytesOut = 0;
  /** last ~16 KB of the session for the console's channel view */
  transcript = '';

  private buf: Buffer = Buffer.alloc(0);
  private waiter: Waiter | null = null;
  private skipLF = false;
  /** sent more than we keep: nothing more is read, and the link is being closed */
  private dropped = false;

  /** `call` can be filled in later, after the login; `eol` is what \n becomes on this link. */
  constructor(
    public call: string,
    readonly port: string,
    readonly kind: ChannelKind,
    public eol: string,
    readonly outgoing = false,
  ) { super(); }

  /** transport → channel */
  protected feed(d: Buffer) {
    if (!d.length || this.dropped) return;
    this.bytesIn += d.length;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    this.record('rx', d);
    this.pump();
    this.checkSize();
  }

  /** Text without an end of line, or a flood nobody reads, would fill the memory: close the link instead. */
  private checkSize() {
    // waiting for a prompt: only the end of what came before it matters
    if (this.waiter?.kind === 'expect' && this.buf.length > MAX_LINE) this.buf = Buffer.from(this.buf.subarray(-MAX_LINE));
    const line = this.talk || this.waiter?.kind === 'line';
    if (this.buf.length <= (line ? MAX_LINE : MAX_WAITING)) return;
    bus.warn(this.kind, `${this.call || this.port}: ${line ? `a line over ${MAX_LINE / 1024} KB` : `over ${MAX_WAITING / 1048576} MB waiting`}, disconnected`);
    this.dropped = true;
    this.flushInput();
    const w = this.waiter;
    this.waiter = null;
    if (w) { if (w.timer) clearTimeout(w.timer); (w.resolve as (v: null) => void)(null); }
    this.disconnect();
  }

  /** transport → channel when the link is gone */
  protected ended(reason = '') {
    if (this.closed) return;
    this.closed = true;
    const w = this.waiter;
    this.waiter = null;
    if (w) { if (w.timer) clearTimeout(w.timer); (w.resolve as (v: null) => void)(null); }
    bus.emit('channel:closed', this.info());
    this.emit('closed', reason);
  }

  /** Hand bytes to the transport as they are. */
  protected abstract sendRaw(b: Buffer): void;
  /** Ask the transport to close the link; ended() follows when it is really gone. */
  abstract disconnect(): void;
  /** bytes accepted but not yet on the air / wire */
  abstract queued(): number;

  /**
   * Keep the end of the session for the console and pass the text on to whoever watches. Received control characters
   * are left out, so a station cannot send some to the sysop's screen.
   */
  private record(dir: 'rx' | 'tx', d: Buffer) {
    const text = d.toString('latin1');
    this.transcript += dir === 'rx' ? text.replace(/[^\r\n\t\x20-\x7e\xa0-\xff]/g, '') : text;
    if (this.transcript.length > 16384) this.transcript = this.transcript.slice(-12288);
    bus.emit('channel:data', { id: this.id, dir, text });
  }

  /** Answer the open read if what has arrived is enough. In sysop chat, whole lines go to the console instead. */
  private pump() {
    if (this.talk) {
      for (;;) {
        const line = this.takeLine();
        if (line === null) break;
        bus.emit('channel:talk', { id: this.id, call: this.call, text: line });
      }
      return;
    }
    const w = this.waiter;
    if (!w) return;
    if (w.kind === 'line') {
      const line = this.takeLine();
      if (line === null) return;
      this.waiter = null;
      if (w.timer) clearTimeout(w.timer);
      w.resolve(line);
    } else if (w.kind === 'some') {
      if (this.skipLF && this.buf.length) { if (this.buf[0] === 0x0a) this.buf = this.buf.subarray(1); this.skipLF = false; }
      if (!this.buf.length) return;
      const out = Buffer.from(this.buf);
      this.buf = Buffer.alloc(0);
      this.waiter = null;
      if (w.timer) clearTimeout(w.timer);
      w.resolve(out);
    } else if (w.kind === 'expect') {
      const i = this.buf.toString('latin1').toUpperCase().indexOf(w.pat);
      if (i < 0) return;
      this.buf = this.buf.subarray(i + w.pat.length);
      this.waiter = null;
      if (w.timer) clearTimeout(w.timer);
      w.resolve(true);
    } else {
      // a CR LF peer's LF can arrive after we already took the line on CR
      if (this.skipLF && this.buf.length) { if (this.buf[0] === 0x0a) this.buf = this.buf.subarray(1); this.skipLF = false; }
      if (this.buf.length < w.n) return;
      const out = Buffer.from(this.buf.subarray(0, w.n));
      this.buf = this.buf.subarray(w.n);
      this.waiter = null;
      if (w.timer) clearTimeout(w.timer);
      w.resolve(out);
    }
  }

  /** Take one line out of the buffer (ended by CR, LF or CR LF), or null if there is none yet. */
  private takeLine(): string | null {
    if (this.skipLF && this.buf.length) {
      if (this.buf[0] === 0x0a) this.buf = this.buf.subarray(1);
      this.skipLF = false;
    }
    let i = 0;
    for (; i < this.buf.length; i++) if (this.buf[i] === 0x0d || this.buf[i] === 0x0a) break;
    if (i >= this.buf.length) return null;
    const line = this.buf.subarray(0, i).toString('latin1').replace(/\0/g, '');
    if (this.buf[i] === 0x0d) this.skipLF = true;
    this.buf = this.buf.subarray(i + 1);
    if (this.skipLF && this.buf.length) { if (this.buf[0] === 0x0a) this.buf = this.buf.subarray(1); this.skipLF = false; }
    // backspace / delete editing for raw terminals
    let out = '';
    for (const ch of line) { if (ch === '\b' || ch === '\x7f') out = out.slice(0, -1); else out += ch; }
    return out;
  }

  /** Next line, or null on disconnect / timeout. */
  readLine(timeoutMs = 0): Promise<string | null> {
    if ((this.closed || this.dropped) && !this.buf.length) return Promise.resolve(null);
    return new Promise(resolve => {
      const w: Waiter = { kind: 'line', resolve };
      if (timeoutMs > 0) w.timer = setTimeout(() => { if (this.waiter === w) { this.waiter = null; resolve(null); } }, timeoutMs);
      this.waiter = w;
      this.pump();
      if (this.waiter === w && this.closed) { this.waiter = null; resolve(null); }
    });
  }

  /** Exactly `n` bytes, for binary transfers, or null on disconnect / timeout. */
  readBytes(n: number, timeoutMs = 0): Promise<Buffer | null> {
    if ((this.closed || this.dropped) && this.buf.length < n) return Promise.resolve(null);
    return new Promise(resolve => {
      const w: Waiter = { kind: 'bytes', n, resolve };
      if (timeoutMs > 0) w.timer = setTimeout(() => { if (this.waiter === w) { this.waiter = null; resolve(null); } }, timeoutMs);
      this.waiter = w;
      this.pump();
    });
  }

  /** Whatever has arrived (at least one byte), or null on disconnect / timeout. Used by gateway bridges. */
  readSome(timeoutMs = 0): Promise<Buffer | null> {
    if ((this.closed || this.dropped) && !this.buf.length) return Promise.resolve(null);
    return new Promise(resolve => {
      const w: Waiter = { kind: 'some', resolve };
      if (timeoutMs > 0) w.timer = setTimeout(() => { if (this.waiter === w) { this.waiter = null; resolve(null); } }, timeoutMs);
      this.waiter = w;
      this.pump();
      if (this.waiter === w && this.closed) { this.waiter = null; resolve(null); }
    });
  }

  /** Wait for `text` anywhere in the input (prompts without end of line, e.g. "Callsign :"). */
  expect(text: string, timeoutMs = 60000): Promise<boolean> {
    if (this.closed || this.dropped) return Promise.resolve(false);
    return new Promise(resolve => {
      const w: Waiter = { kind: 'expect', pat: text.toUpperCase(), resolve: v => resolve(!!v) };
      if (timeoutMs > 0) w.timer = setTimeout(() => { if (this.waiter === w) { this.waiter = null; resolve(false); } }, timeoutMs);
      this.waiter = w;
      this.pump();
    });
  }

  /** Give a pending read null without closing (a gateway bridge handing the user back to the node). */
  cancelRead() {
    const w = this.waiter;
    if (!w) return;
    this.waiter = null;
    if (w.timer) clearTimeout(w.timer);
    (w.resolve as (v: null) => void)(null);
  }

  /** Drop anything typed ahead (used before binary transfers). */
  flushInput() { this.buf = Buffer.alloc(0); this.skipLF = false; }

  /** Text out: \n becomes the link's end of line (CR on RF, CR LF on telnet). */
  write(text: string) {
    if (this.closed) return;
    const b = Buffer.from(text.replace(/\r?\n/g, this.eol), 'latin1');
    this.bytesOut += b.length;
    this.record('tx', b);
    this.sendRaw(b);
  }

  /** One line of text with this channel's own end of line. */
  writeLine(text = '') { this.write(text + '\n'); }

  /** Bytes out unchanged and not in the transcript (binary transfers). */
  writeBin(b: Buffer) {
    if (this.closed) return;
    this.bytesOut += b.length;
    this.sendRaw(b);
  }

  /** Resolve once the outgoing queue is below `limit` bytes (or the link closed). */
  async drain(limit = 1024): Promise<void> {
    while (!this.closed && this.queued() > limit) await new Promise(r => setTimeout(r, 200));
  }

  /** Sysop chat on or off. Lines typed meanwhile go to the console; afterwards the session goes on where it was. */
  setTalk(on: boolean) {
    this.talk = on;
    bus.emit('channels:changed');
    if (!on) this.pump();
  }

  /** Say what the session is doing, for the console. */
  setState(s: string) {
    this.state = s;
    bus.emit('channels:changed');
  }

  echo(_on: boolean) { /* telnet overrides */ }

  /** A copy of the channel's data for the console. */
  info(): ChannelInfo {
    return {
      id: this.id, call: this.call, port: this.port, kind: this.kind, started: this.started,
      state: this.state, outgoing: this.outgoing, talk: this.talk, bytesIn: this.bytesIn, bytesOut: this.bytesOut,
    };
  }
}
