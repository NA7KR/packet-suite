/**
 * File Name rtty.ts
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
 * Part of : Main process – Keyboard modes
 * Purpose : RTTY modem.
 *
 * RTTY: 5-bit Baudot (ITA2, US figures), start-stop framing, two-tone FSK through the sound card.
 *
 *   character   1 start bit (space), 5 data bits (least significant first, 1 = mark), 1.5 stop bits (mark)
 *   idle        LTRS characters ("diddles"), so the receiver stays in step
 *   options     as fldigi's: 7 or 8 data bits (plain ASCII, no shifts; idle is NUL), a parity bit after the data
 *               (even, odd, always 0 or always 1; not with 5 bits), and 1, 1.5 or 2 stop bits
 *   tones       mark and space `shift` Hz apart around `centerHz`. Normal: mark is the lower audio tone, as on
 *               LSB (the usual amateur way); "reverse" swaps them (USB, or an inverted station).
 *
 * Receiving: each tone is mixed down and summed over one bit (a matched filter for a rectangular bit),
 * the decision is (mark - space) / (mark + space), so fading doesn't move the threshold, and characters
 * are framed from the start bit's edge, each bit read over the middle of its time.
 */

// ---------------------------------------------------------------- Baudot

const LTRS = 31, FIGS = 27, SP = 4, CR = 8, LF = 2;
/** letters case, by code */
const LETTERS = '\0E\nA SIU\rDRJNFCKTZLWHYPQOBG\x0fMXV\x0e';
/** figures case, US teletype (as most amateur software): 5 BELL, 9 $, 11 ', 13 !, 17 ", 20 #, 26 &, 30 ; */
const FIGURES = '\x003\n- \x0787\r$4\',!:(5")2#6019?&\x0f./;\x0e';

const ENCODE = (() => {
  const m = new Map<string, { code: number; figs: boolean }>();
  for (let c = 0; c < 32; c++) {
    const l = LETTERS[c], f = FIGURES[c];
    if (c !== LTRS && c !== FIGS && l !== '\0') m.set(l, { code: c, figs: false });
    if (c !== LTRS && c !== FIGS && f !== '\0' && !m.has(f)) m.set(f, { code: c, figs: true });
  }
  // ITA2 figures that the US set lacks: send them on the same codes
  m.set('+', { code: 17, figs: true }); m.set('=', { code: 30, figs: true });
  return m;
})();

/** usos: unshift on space. */
export interface BaudotOptions { usos?: boolean }

/** Text to Baudot codes, with LTRS/FIGS shifts. `state` carries the shift between calls. */
export function encodeBaudot(text: string, state: { figs: boolean }, o: BaudotOptions = {}): number[] {
  const usos = o.usos !== false;
  const out: number[] = [];
  for (const ch0 of text.toUpperCase()) {
    if (ch0 === '\n') { out.push(CR, LF); continue; }
    if (ch0 === '\r') continue;
    const e = ENCODE.get(ch0 === '\t' ? ' ' : ch0);
    if (!e) continue;
    if (e.code === SP || e.code === CR || e.code === LF) {
      out.push(e.code);
      if (e.code === SP && usos) state.figs = false;   // the receiver unshifts on space
      continue;
    }
    if (e.figs !== state.figs) { out.push(e.figs ? FIGS : LTRS); state.figs = e.figs; }
    out.push(e.code);
  }
  return out;
}

/** Baudot codes to characters; it remembers letters or figures. */
export class BaudotDecoder {
  private figs = false;
  constructor(public usos = true) {}
  /** Back to letters. */
  reset() { this.figs = false; }
  /** One received code: the character, or '' for a shift or nothing. */
  decode(code: number): string {
    if (code === LTRS) { this.figs = false; return ''; }
    if (code === FIGS) { this.figs = true; return ''; }
    if (code === SP && this.usos) this.figs = false;
    const ch = (this.figs ? FIGURES : LETTERS)[code & 31];
    if (ch === '\0' || ch === '\x07') return '';
    return ch === '\r' ? '' : ch;          // CR LF prints as one new line
  }
}

// ---------------------------------------------------------------- framing options

export const RTTY_BITS_LIST = [5, 7, 8] as const;
export const RTTY_PARITIES = ['none', 'even', 'odd', 'zero', 'one'] as const;
/** The kinds of parity bit. */
export type RttyParity = typeof RTTY_PARITIES[number];
export const RTTY_STOPS = [1, 1.5, 2] as const;

/** fldigi's parity bit (rtty.cxx rttyparity()). Its names are fldigi's: "odd" sets the bit when the data has an
 *  odd number of ones (so the total is even), "even" the other way; copied as they are so the two work together. */
export function rttyParity(c: number, nbits: number, parity: RttyParity): number {
  c &= (1 << nbits) - 1;
  let ones = 0;
  for (let w = c; w; w >>= 1) ones += w & 1;
  return parity === 'odd' ? ones & 1 : parity === 'even' ? (ones & 1) ^ 1 : parity === 'one' ? 1 : 0;
}

/** the bits, parity and stop bits in use: 5 bits has no parity (as fldigi) */
export function framing(p: { bits?: number; parity?: RttyParity; stop?: number }) {
  const bits = p.bits === 7 || p.bits === 8 ? p.bits : 5;
  const parity: RttyParity = bits === 5 || !RTTY_PARITIES.includes(p.parity as RttyParity) ? 'none' : p.parity as RttyParity;
  const stop = p.stop === 1 || p.stop === 2 ? p.stop : 1.5;
  return { bits, parity, stop, length: 1 + bits + (parity === 'none' ? 0 : 1) + stop };
}

/** Text to codes: Baudot with its shifts for 5 bits; ASCII for 7 and 8 (a new line as CR LF, anything that does not fit as ?) */
export function encodeRtty(text: string, state: { figs: boolean }, o: BaudotOptions & { bits?: number } = {}): number[] {
  const bits = framing(o).bits;
  if (bits === 5) return encodeBaudot(text, state, o);
  const out: number[] = [];
  for (const ch of text) {
    if (ch === '\n') { out.push(13, 10); continue; }
    const c = ch.charCodeAt(0);
    out.push(c < (1 << bits) ? c : 63);
  }
  return out;
}
/** the idle character: LTRS for 5 bits, NUL for 7 and 8 (as fldigi) */
export const rttyIdle = (bits?: number) => (framing({ bits }).bits === 5 ? LTRS : 0);

// ---------------------------------------------------------------- transmit

/** Tones, speed and framing. */
export interface RttyParams {
  /** audio frequency halfway between the tones, Hz */
  centerHz: number;
  shift: number;
  baud: number;
  reverse?: boolean;
  /** 5 (Baudot, the default), 7 or 8 (ASCII) */
  bits?: number;
  /** parity bit after the data (7 and 8 bits only); default none */
  parity?: RttyParity;
  /** stop bits: 1, 1.5 (default) or 2 */
  stop?: number;
}

/** The two tones; `reverse` swaps them. */
export function tones(p: RttyParams): { mark: number; space: number } {
  const lo = p.centerHz - p.shift / 2, hi = p.centerHz + p.shift / 2;
  return p.reverse ? { mark: hi, space: lo } : { mark: lo, space: hi };
}

/** Continuous-phase FSK: Baudot codes in, audio out, chunk by chunk. */
export class RttyModulator {
  private phase = 0;
  private carry = 0;          // fractional samples, so long runs keep exact bit timing
  constructor(private p: RttyParams, private rate = 48000, private level = 0.5) {}

  /** Changes settings, from the next character on. */
  set(p: Partial<RttyParams> & { level?: number }) { Object.assign(this.p, p); if (p.level !== undefined) this.level = p.level; }

  /** Bits (1 = mark) of each code: start, the data bits, the parity bit if any, the stop bits; returned as
   *  [tone, bits-long] runs. */
  private runs(codes: number[]): [boolean, number][] {
    const f = framing(this.p);
    const r: [boolean, number][] = [];
    for (const c of codes) {
      r.push([false, 1]);
      for (let i = 0; i < f.bits; i++) r.push([((c >> i) & 1) === 1, 1]);
      if (f.parity !== 'none') r.push([rttyParity(c, f.bits, f.parity) === 1, 1]);
      r.push([true, f.stop]);
    }
    return r;
  }

  /** Audio for these codes (or `markMs` of steady mark when codes is empty). */
  wave(codes: number[], markMs = 0): Float32Array {
    const { mark, space } = tones(this.p);
    const runs: [boolean, number][] = codes.length ? this.runs(codes) : [[true, (markMs / 1000) * this.p.baud]];
    const spb = this.rate / this.p.baud;
    let total = 0;
    const lens = runs.map(([, bits]) => { const exact = bits * spb + this.carry; const n = Math.floor(exact); this.carry = exact - n; total += n; return n; });
    const out = new Float32Array(total);
    let k = 0;
    runs.forEach(([isMark, ], i) => {
      const step = (2 * Math.PI * (isMark ? mark : space)) / this.rate;
      for (let j = 0; j < lens[i]; j++) { out[k++] = this.level * Math.sin(this.phase); this.phase += step; }
      this.phase %= 2 * Math.PI;
    });
    return out;
  }

  /** Ramp the last few ms down to silence (key-up without a click). */
  static fadeOut(w: Float32Array, rate = 48000, ms = 8) {
    const n = Math.min(w.length, Math.round((rate * ms) / 1000));
    for (let i = 0; i < n; i++) w[w.length - n + i] *= 1 - (i + 1) / n;
    return w;
  }
}

// ---------------------------------------------------------------- receive

/** Receiver settings. */
export interface DemodOptions extends RttyParams {
  /** 0..1: print only characters whose bits were at least this clear (0 = everything) */
  squelch?: number;
  usos?: boolean;
}

/** Running sum over the last n values. */
class Boxcar {
  private buf: Float64Array;
  private i = 0;
  sum = 0;
  constructor(n: number) { this.buf = new Float64Array(Math.max(1, n)); }
  /** Adds a value; gives the sum of the last n. */
  push(v: number) { this.sum += v - this.buf[this.i]; this.buf[this.i] = v; this.i = (this.i + 1) % this.buf.length; return this.sum; }
}

/** The energy of one tone over the last bit. */
class ToneDetector {
  private ph = 0;
  private step: number;
  private i: Boxcar; private q: Boxcar;
  /** `n` is a bit's length in samples. */
  constructor(freq: number, n: number, rate: number) {
    this.step = (2 * Math.PI * freq) / rate;
    this.i = new Boxcar(n); this.q = new Boxcar(n);
  }
  /** One sample in, the energy out. */
  push(x: number): number {
    const I = this.i.push(x * Math.cos(this.ph)), Q = this.q.push(-x * Math.sin(this.ph));
    this.ph += this.step;
    if (this.ph > 2 * Math.PI) this.ph -= 2 * Math.PI;
    return I * I + Q * Q;
  }
}

/**
 * Sound card samples in, characters out (callback). Feed it 12 kHz audio as it comes.
 * `quality` is how clear the last characters' bits were (0 noise .. 1 perfect), for a tuning meter.
 */
/** a received 7- or 8-bit character: printable ones and new lines (CR LF prints as one) */
function asciiChar(c: number): string {
  if (c === 10) return '\n';
  if (c === 9) return ' ';
  if (c < 32 || c === 127 || (c >= 128 && c < 160)) return '';
  return String.fromCharCode(c);
}

/** Audio to text; see "Receiving" at the top of this file. */
export class RttyDemodulator {
  private o: Required<DemodOptions>;
  private mark!: ToneDetector; private space!: ToneDetector;
  private spb = 0;
  private dline: Float32Array = new Float32Array(1);   // recent decisions, to read a bit over its middle
  private n = 0;                                        // samples seen
  private state: 'wait-mark' | 'wait-start' | 'frame' = 'wait-mark';
  private markRun = 0;
  private edge = 0;            // sample index where the start bit's decision crossed zero
  private nextBit = 0;
  private bits: number[] = [];
  private clarity: number[] = [];
  private baudot: BaudotDecoder;
  quality = 0;

  /** `onChar` gets each character with its quality. */
  constructor(o: DemodOptions, private onChar: (ch: string, quality: number) => void, private rate = 12000) {
    this.o = { squelch: 0, usos: true, reverse: false, bits: 5, parity: 'none', stop: 1.5, ...o };
    this.baudot = new BaudotDecoder(this.o.usos);
    this.setup();
  }

  /** Changes settings; new tones or framing start the receiver over. */
  set(p: Partial<DemodOptions>) {
    const retune = ['centerHz', 'shift', 'baud', 'reverse', 'bits', 'parity', 'stop'].some(k => k in p && (p as any)[k] !== (this.o as any)[k]);
    Object.assign(this.o, p);
    this.baudot.usos = this.o.usos;
    if (retune) this.setup();
  }
  /** The settings in use (a copy). */
  get params(): Required<DemodOptions> { return { ...this.o }; }

  /** Sets up the tone detectors. */
  private setup() {
    this.spb = this.rate / this.o.baud;
    const n = Math.round(this.spb);
    const { mark, space } = tones(this.o);
    this.mark = new ToneDetector(mark, n, this.rate);
    this.space = new ToneDetector(space, n, this.rate);
    this.dline = new Float32Array(Math.ceil(this.spb * 12));
    this.state = 'wait-mark';
    this.markRun = 0;
    this.baudot.reset();
  }

  /** decision at absolute sample index i (must be recent) */
  private d(i: number) { return this.dline[i % this.dline.length]; }

  /** mean decision over the middle half of the bit whose filter output is best at sample `at` */
  private bitAt(at: number): number {
    const half = Math.max(1, Math.round(this.spb / 4));
    let s = 0;
    for (let i = at - half; i <= at + half; i++) s += this.d(i);
    return s / (2 * half + 1);
  }

  /** Takes audio; each sample gives a decision between mark (+1) and space (-1). */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let k = 0; k < samples.length; k++) {
      const x = samples[k] * scale;
      const m = Math.sqrt(this.mark.push(x)), s = Math.sqrt(this.space.push(x));
      const d = (m - s) / (m + s + 1e-9);
      const i = this.n++;
      this.dline[i % this.dline.length] = d;
      this.step(i, d);
    }
  }

  /** Follows the framing: mark, start bit, data bits, stop bit. */
  private step(i: number, d: number) {
    const spb = this.spb;
    switch (this.state) {
      case 'wait-mark':
        // need about half a bit of mark before a start bit can begin
        this.markRun = d > 0 ? this.markRun + 1 : 0;
        if (this.markRun > spb / 2) this.state = 'wait-start';
        break;
      case 'wait-start':
        if (d < 0) {
          // The filter is one bit long: its output crosses zero half a bit after the real edge,
          // and holds a whole bit (best) one bit after it. So bit k is best at edge + spb/2 + k·spb.
          this.edge = i;
          this.nextBit = 0;
          this.bits = [];
          this.clarity = [];
          this.state = 'frame';
        }
        break;
      case 'frame': {
        const at = Math.round(this.edge + spb / 2 + this.nextBit * spb);
        // read a bit once the middle half of it has been seen
        if (i < at + Math.round(spb / 4)) break;
        const v = this.bitAt(at);
        this.clarity.push(Math.abs(v));
        if (this.nextBit === 0 && v >= 0) { this.state = 'wait-start'; break; }   // a glitch, not a start bit
        const f = framing(this.o), nb = f.bits + (f.parity === 'none' ? 0 : 1);
        if (this.nextBit >= 1 && this.nextBit <= nb) this.bits.push(v > 0 ? 1 : 0);
        if (this.nextBit === nb + 1) {
          const q = this.clarity.reduce((a, b) => a + b, 0) / this.clarity.length;
          this.quality = this.quality * 0.7 + q * 0.3;
          if (v > 0) {
            const word = this.bits.reduce((c, b, j) => c | (b << j), 0);
            const code = word & ((1 << f.bits) - 1);
            // a wrong parity bit: the character is dropped (as fldigi)
            const parityOk = f.parity === 'none' || ((word >> f.bits) & 1) === rttyParity(code, f.bits, f.parity);
            const ch = !parityOk ? '' : f.bits === 5 ? this.baudot.decode(code) : asciiChar(code);
            if (ch && q >= this.o.squelch) this.onChar(ch, q);
            this.state = 'wait-start';      // the stop bit is mark: the next edge can come any time now
          } else {
            this.state = 'wait-mark';       // framing error: wait for mark again
            this.markRun = 0;
          }
          break;
        }
        this.nextBit++;
        break;
      }
    }
  }
}
