/**
 * File Name soundmodem.ts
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
 * Purpose : A packet modem on the sound card: 1200, 300 and 9600 baud.
 *
 * DigiStation's own packet modem: a sound card and the radio as a KISS TNC, with no Direwolf or TNC needed.
 *  - 1200 Bd: Bell 202 AFSK on 1200 / 2200 Hz (VHF/UHF FM packet, APRS).
 *  - 300 Bd: AFSK on 1600 / 1800 Hz (HF packet, on SSB).
 *  - 9600 Bd: G3RUH (scrambled, baseband, for a radio's 9600 data port), at 48 kHz.
 * Frames are HDLC: flags, bit stuffing, AX.25's FCS, NRZI on the line. The receivers track the bit clock with a
 * digital PLL nudged at each transition and hand the line bits to a receiver of frames (HDLC here; FX.25 and IL2P
 * read the same bits).
 */
import { EventEmitter } from 'node:events';
import { fcs, fcsOk } from './scandetect';
import { Fx25Receiver, Il2pReceiver, fx25Bits, il2pBytes } from './fec';

/** The speeds the modem has, in baud. */
export type PacketSpeed = '1200' | '300' | '9600';
export const PACKET_SPEEDS: PacketSpeed[] = ['1200', '300', '9600'];
/** A speed's tones and sample rate; 9600 has no tones (G3RUH). */
export interface SpeedSpec { baud: number; rate: number; mark?: number; space?: number; label: string }
export const SPEED: Record<PacketSpeed, SpeedSpec> = {
  '1200': { baud: 1200, rate: 12000, mark: 1200, space: 2200, label: '1200 Bd AFSK (VHF/UHF FM, APRS)' },
  '300': { baud: 300, rate: 12000, mark: 1600, space: 1800, label: '300 Bd AFSK 1600/1800 Hz (HF, SSB)' },
  '9600': { baud: 9600, rate: 48000, label: '9600 Bd G3RUH (radio\'s 9600 data port)' },
};
export function isPacketSpeed(s: unknown): s is PacketSpeed { return PACKET_SPEEDS.includes(s as PacketSpeed); }

// ------------------------------------------------------------------ HDLC

/** a frame's bits (its FCS added, low bit first), with bit stuffing: a 0 after five 1s */
export function stuffedBits(frame: Uint8Array): number[] {
  const c = fcs(frame), all = [...frame, c & 255, c >> 8], out: number[] = [];
  let ones = 0;
  for (const v of all) for (let i = 0; i < 8; i++) {
    const b = (v >> i) & 1;
    out.push(b);
    if (b) { if (++ones === 5) { out.push(0); ones = 0; } } else ones = 0;
  }
  return out;
}
const FLAG = [0, 1, 1, 1, 1, 1, 1, 0];

/** NRZI: a 0 changes the line level, a 1 keeps it */
export class Nrzi {
  level = 0;
  /** Bits to line levels: a 0 changes the level, a 1 keeps it. */
  encode(bits: ArrayLike<number>): Uint8Array {
    const out = new Uint8Array(bits.length);
    for (let i = 0; i < bits.length; i++) { if (!bits[i]) this.level ^= 1; out[i] = this.level; }
    return out;
  }
}

/** the line bits for one transmission: `pre` flags, the frames (a flag between), `post` flags; NRZI coded */
export function hdlcLine(frames: Uint8Array[], pre: number, post = 2): Uint8Array {
  const bits: number[] = [];
  for (let i = 0; i < pre; i++) bits.push(...FLAG);
  frames.forEach((f, i) => { if (i) bits.push(...FLAG); bits.push(...stuffedBits(f)); });
  for (let i = 0; i < post; i++) bits.push(...FLAG);
  return new Nrzi().encode(bits);
}

/** something that takes the line bits as they come (HDLC here; FX.25 and IL2P too) */
export interface LineSink { bit(level: number): void }

/** frames from the line bits: NRZI decoded, flags, stuffed zeros dropped, the FCS checked */
export class HdlcReceiver implements LineSink {
  private last = 0;
  private ones = 0;
  private inFrame = false;
  private bits: number[] = [];
  /** a flag or frame bits in the last bits: the channel is busy */
  lastFlagAt = -1e9;
  private count = 0;
  constructor(private onFrame: (f: Uint8Array) => void) {}
  /** One line level in: undoes NRZI and bit stuffing, and collects a frame between flags. */
  bit(level: number) {
    this.count++;
    const b = level === this.last ? 1 : 0;
    this.last = level;
    if (b) {
      if (++this.ones > 6) { this.inFrame = false; this.bits = []; }
      else if (this.inFrame) this.bits.push(1);
      return;
    }
    if (this.ones === 6) {
      this.lastFlagAt = this.count;
      if (this.inFrame) {
        const n = this.bits.length - 7;
        if (n >= 8 * 17 && n % 8 === 0) {
          const f = new Uint8Array(n / 8);
          for (let i = 0; i < n; i++) if (this.bits[i]) f[i >> 3] |= 1 << (i & 7);
          if (fcsOk(f)) this.onFrame(f.subarray(0, f.length - 2));
        }
      }
      this.inFrame = true; this.bits = [];
    } else if (this.ones !== 5 && this.inFrame) {
      this.bits.push(0);
      if (this.bits.length > 8 * 2100) { this.inFrame = false; this.bits = []; }
    }
    this.ones = 0;
  }
  /** bits since the last flag */
  sinceFlag() { return this.count - this.lastFlagAt; }
  /** A frame is coming in: the channel is busy. */
  get receiving() { return this.inFrame && this.bits.length > 0; }
}

// ------------------------------------------------------------------ AFSK (1200 and 300 Bd)

/** the line bits as AFSK, continuous phase: level 1 the mark tone, 0 the space tone */
export function afskWave(line: ArrayLike<number>, s: SpeedSpec, level = 0.5, phase0 = 0): Float32Array {
  const sps = s.rate / s.baud, n = Math.round(line.length * sps), out = new Float32Array(n);
  let ph = phase0;
  for (let i = 0; i < n; i++) {
    const hz = line[Math.min(line.length - 1, Math.floor(i / sps))] ? s.mark! : s.space!;
    ph += (2 * Math.PI * hz) / s.rate;
    out[i] = level * Math.sin(ph);
  }
  return out;
}

/**
 * The bit clock: a phase that runs one bit per bit time; a bit is read when it wraps, and each transition in the
 * signal pulls it toward half a bit away (the middle of the bit as the receiver's filter sees it).
 */
class BitClock {
  private ph = 0;
  private prev = 0;
  constructor(private step: number, private sink: LineSink, private gain = 0.3) {}
  /** One sample in; a bit goes out each time the clock comes round. Changes of level pull the clock into step. */
  sample(v: number) {
    const s = v > 0 ? 1 : 0;
    if (s !== this.prev) { this.ph += (0.5 - this.ph) * this.gain; this.prev = s; }
    this.ph += this.step;
    if (this.ph >= 1) { this.ph -= 1; this.sink.bit(s); }
  }
}

/** AFSK receiver: each tone's strength over one bit (mixed down, a running sum), mark less space, the bit clock */
export class AfskDemod {
  private w: number;
  private mr: Float32Array; private mi: Float32Array; private sr: Float32Array; private si: Float32Array;
  private k = 0; private amr = 0; private ami = 0; private asr = 0; private asi = 0;
  private pm = 0; private ps = 0;
  private dm: number; private ds: number;
  private clock: BitClock;
  /** `sink` gets the line levels. */
  constructor(private s: SpeedSpec, sink: LineSink) {
    this.w = Math.max(2, Math.round(s.rate / s.baud));
    this.mr = new Float32Array(this.w); this.mi = new Float32Array(this.w); this.sr = new Float32Array(this.w); this.si = new Float32Array(this.w);
    this.dm = (2 * Math.PI * s.mark!) / s.rate; this.ds = (2 * Math.PI * s.space!) / s.rate;
    this.clock = new BitClock(s.baud / s.rate, sink);
  }
  /** Takes audio: compares the energy of the two tones over one bit. */
  push(x: ArrayLike<number>) {
    const w = this.w;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      const a = v * Math.cos(this.pm), b = -v * Math.sin(this.pm), c = v * Math.cos(this.ps), d = -v * Math.sin(this.ps);
      this.pm += this.dm; if (this.pm > 2 * Math.PI) this.pm -= 2 * Math.PI;
      this.ps += this.ds; if (this.ps > 2 * Math.PI) this.ps -= 2 * Math.PI;
      const j = this.k;
      this.amr += a - this.mr[j]; this.ami += b - this.mi[j]; this.asr += c - this.sr[j]; this.asi += d - this.si[j];
      this.mr[j] = a; this.mi[j] = b; this.sr[j] = c; this.si[j] = d;
      this.k = (j + 1) % w;
      this.clock.sample(this.amr * this.amr + this.ami * this.ami - (this.asr * this.asr + this.asi * this.asi));
    }
  }
}

// ------------------------------------------------------------------ G3RUH 9600

/** G3RUH's scrambler (1 + x^12 + x^17), as Direwolf: the NRZI line bits go through it */
export class Scrambler {
  private r = 0;
  /** One bit for sending. */
  scramble(b: number) { const x = (b ^ (this.r >> 16) ^ (this.r >> 11)) & 1; this.r = ((this.r << 1) | x) & 0x1ffff; return x; }
  /** One received bit; it comes right by itself after 17 bits. */
  descramble(b: number) { const x = (b ^ (this.r >> 16) ^ (this.r >> 11)) & 1; this.r = ((this.r << 1) | b) & 0x1ffff; return x; }
}

/** a windowed-sinc low-pass, `taps` long, cut off at `hz` */
export function lowPass(hz: number, rate: number, taps: number): Float32Array {
  const h = new Float32Array(taps), m = (taps - 1) / 2, fc = hz / rate;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const t = i - m, sinc = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
    h[i] = sinc * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1)));
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

/** the line bits as G3RUH: scrambled, ±1 a bit, filtered to the baud's band (48 kHz) */
export function g3ruhWave(line: ArrayLike<number>, level = 0.5, s = SPEED['9600'], scramble = true): Float32Array {
  const sps = s.rate / s.baud, n = Math.round(line.length * sps), sc = new Scrambler();
  const sq = new Float32Array(n);
  let bit = -1, v = 0;
  for (let i = 0; i < n; i++) {
    const k = Math.min(line.length - 1, Math.floor(i / sps));
    if (k !== bit) { bit = k; v = (scramble ? sc.scramble(line[k]) : line[k]) ? 1 : -1; }
    sq[i] = v;
  }
  const h = lowPass(0.6 * s.baud, s.rate, 41), m = (h.length - 1) >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = 0; j < h.length; j++) { const t = i + m - j; if (t >= 0 && t < n) acc += h[j] * sq[t]; }
    out[i] = level * acc;
  }
  return out;
}

/** G3RUH receiver: low-pass, the level's sign, the bit clock (the line still scrambled: IL2P is not) */
export class G3ruhDemod {
  private h: Float32Array;
  private buf: Float32Array;
  private k = 0;
  private clock: BitClock;
  /** `sink` gets the line levels, still scrambled. */
  constructor(sink: LineSink, s = SPEED['9600']) {
    this.h = lowPass(0.6 * s.baud, s.rate, 31);
    this.buf = new Float32Array(this.h.length);
    this.clock = new BitClock(s.baud / s.rate, sink, 0.25);
  }
  /** Takes audio: low-pass filter, then the sign. */
  push(x: ArrayLike<number>) {
    const h = this.h, L = h.length;
    for (let i = 0; i < x.length; i++) {
      this.buf[this.k] = x[i];
      this.k = (this.k + 1) % L;
      let acc = 0;
      for (let j = 0; j < L; j++) acc += h[j] * this.buf[(this.k + j) % L];
      this.clock.sample(acc);
    }
  }
}

// ------------------------------------------------------------------ the modem

/** The modem's settings. */
export interface ModemOptions {
  speed: PacketSpeed;
  /** flags before the first frame (the radio keying up), ms */
  txDelayMs?: number;
  /** p-persistence: a chance in 256 to send when the channel is clear, and the slot time */
  persist?: number;
  slotMs?: number;
  level?: number;
  /** how frames go out: plain AX.25, FX.25 (AX.25 inside, error correction around it) or IL2P. All three are heard. */
  fec?: PacketFec;
}
/** Error correction used when sending; all of them are received. */
export type PacketFec = 'none' | 'fx25' | 'il2p';
export const PACKET_FECS: PacketFec[] = ['none', 'fx25', 'il2p'];

/**
 * A packet modem on a stream of audio (push) that sends through `send` (it keys the radio, plays the audio and
 * keys down). Frames come out as 'frame' (Buffer, the AX.25 frame without its FCS). send(frame) queues one: it goes
 * out, with any others waiting, once the channel has been clear (no flags heard) and the persistence draw lets it.
 */
export class SoundModem extends EventEmitter {
  readonly spec: SpeedSpec;
  private rx: HdlcReceiver;
  private fx: Fx25Receiver;
  private il: Il2pReceiver;
  private recent = new Map<string, number>();
  /** frames FX.25 or IL2P put right */
  fixed = 0;
  private demod: { push(x: ArrayLike<number>): void };
  private queue: Uint8Array[] = [];
  private busyTx = false;
  private timer: NodeJS.Timeout | null = null;
  /** frames sent and heard */
  sent = 0; heard = 0;
  /** `out` plays the audio and keys the radio; `rand` is for tests. */
  constructor(private o: ModemOptions, private out: (wave: Float32Array, rate: number) => Promise<void>, private rand = Math.random) {
    super();
    this.spec = SPEED[o.speed];
    this.rx = new HdlcReceiver(f => this.got(f));
    this.fx = new Fx25Receiver((f, n) => { if (n) this.fixed++; this.got(f); });
    this.il = new Il2pReceiver(f => this.got(f));
    const ds = o.speed === '9600' ? new Scrambler() : null;
    const line: LineSink = { bit: raw => { this.il.bit(raw); const v = ds ? ds.descramble(raw) : raw; this.rx.bit(v); this.fx.bit(v); } };
    this.demod = o.speed === '9600' ? new G3ruhDemod(line) : new AfskDemod(this.spec, line);
  }
  /** a frame heard: once, though FX.25 and the plain receiver both read an FX.25 frame */
  private got(f: Uint8Array) {
    const key = Buffer.from(f).toString('base64'), now = Date.now();
    for (const [k, t] of this.recent) if (now - t > 1500) this.recent.delete(k);
    if (this.recent.has(key)) return;
    this.recent.set(key, now);
    this.heard++;
    this.emit('frame', Buffer.from(f));
  }
  /** The sample rate it works at. */
  get rate() { return this.spec.rate; }
  /** receive audio at the modem's rate (Int16 or ±1 floats) */
  push(x: Int16Array | Float32Array) {
    this.demod.push(x instanceof Int16Array ? Float32Array.from(x, v => v / 32768) : x);
  }
  /** something on the channel: flags heard in the last 0.1 s, or a frame coming in */
  get busy() { return this.rx.receiving || this.fx.receiving || this.il.receiving || this.rx.sinceFlag() < this.spec.baud / 10; }
  /** Queues a frame; it goes out when the channel is clear. */
  send(frame: Uint8Array) {
    this.queue.push(frame);
    this.kick();
  }
  /** the audio for these frames (with flags for the key-up delay) */
  wave(frames: Uint8Array[]): Float32Array {
    const pre = Math.max(2, Math.ceil((((this.o.txDelayMs ?? 300) / 1000) * this.spec.baud) / 8));
    const fec = this.o.fec ?? 'none';
    let line: Uint8Array;
    if (fec === 'il2p') {
      // IL2P: 0x55 while the radio keys up, each frame after a 0x55; high bit first, no NRZI, no G3RUH scrambling
      const bytes: number[] = new Array(pre).fill(0x55);
      for (const f of frames) { const b = il2pBytes(f); if (b) bytes.push(0x55, ...b); }
      bytes.push(0x55, 0x55);
      line = new Uint8Array(bytes.length * 8);
      bytes.forEach((v, i) => { for (let j = 0; j < 8; j++) line[i * 8 + j] = (v >> (7 - j)) & 1; });
      return this.o.speed === '9600' ? g3ruhWave(line, this.o.level ?? 0.5, SPEED['9600'], false) : afskWave(line, this.spec, this.o.level ?? 0.5);
    }
    if (fec === 'fx25') {
      const bits: number[] = [];
      for (let i = 0; i < pre; i++) bits.push(...FLAG);
      for (const f of frames) bits.push(...(fx25Bits(f) ?? [...stuffedBits(f), ...FLAG]));
      for (let i = 0; i < 3; i++) bits.push(...FLAG);
      line = new Nrzi().encode(bits);
    } else line = hdlcLine(frames, pre, 3);
    return this.o.speed === '9600' ? g3ruhWave(line, this.o.level ?? 0.5) : afskWave(line, this.spec, this.o.level ?? 0.5);
  }
  /** Waits for a clear channel (p-persistence), then sends everything that is queued in one transmission. */
  private kick() {
    if (this.timer || this.busyTx || !this.queue.length) return;
    const slot = this.o.slotMs ?? 100, p = this.o.persist ?? 63;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.busy || this.rand() * 256 > p) { this.kick(); return; }
      const frames = this.queue.splice(0);
      this.busyTx = true;
      this.out(this.wave(frames), this.spec.rate)
        .then(() => { this.sent += frames.length; }, e => this.emit('error', e))
        .finally(() => { this.busyTx = false; this.kick(); });
    }, slot);
  }
  /** Forgets what was not sent yet. */
  close() { if (this.timer) clearTimeout(this.timer); this.timer = null; this.queue = []; }
}

/** a whole-number rate down (48 kHz → 12 kHz for FT8 and the keyboard modes while 9600 Bd packet listens): low-pass, keep every n-th */
export class Decimator {
  private h: Float32Array;
  private buf: Float32Array;
  private k = 0;
  private phase = 0;
  /** Keeps one sample in `n`. */
  constructor(private n: number) {
    this.h = lowPass(0.42 / n, 1, 63);
    this.buf = new Float32Array(this.h.length);
  }
  /** Filters and thins the audio. */
  push(x: Int16Array): Int16Array {
    const out: number[] = [], h = this.h, L = h.length;
    for (let i = 0; i < x.length; i++) {
      this.buf[this.k] = x[i];
      this.k = (this.k + 1) % L;
      if (++this.phase < this.n) continue;
      this.phase = 0;
      let acc = 0;
      for (let j = 0; j < L; j++) acc += h[j] * this.buf[(this.k + j) % L];
      out.push(Math.max(-32768, Math.min(32767, Math.round(acc))));
    }
    return Int16Array.from(out);
  }
}
