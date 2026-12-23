/**
 * File Name ifkp.ts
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
 * Purpose : IFKP modem.
 *
 * IFKP (Incremental Frequency Keyed Push-to-talk), as fldigi sends and receives it: written out from fldigi's
 * src/ifkp/ifkp.cxx and ifkp_varicode.cxx (GPL).
 *
 *  - 33 tones 3 FFT bins apart at fldigi's 16 kHz (16000 / 4096 · 3 = 11.72 Hz), 387 Hz wide. Incremental
 *    frequency keying, as FSQ: each symbol moves the tone up by (nibble + 1) tones, wrapping round the 33, so the
 *    receiver needs no timing, only the tone changing.
 *  - IFKP 0.5, 1.0 (fldigi's default) and 2.0: 8192, 4096 or 2048 samples a symbol at 16 kHz (1.95, 3.9 or
 *    7.8 baud).
 *  - A varicode of one or two nibbles a character (lower case and space take one).
 *  - A transmission: two idle symbols, the text (idles while waiting), one idle symbol. There is no header; the
 *    receiver lists the station after "de " as heard, as fldigi does.
 *
 * The receiver is fldigi's: a spectrum of 4096 samples at 16 kHz (here: 3072 at our 12 kHz, the same 3.9 Hz bins)
 * every 16 ms with a Blackman window over 151 bins around the centre, each bin averaged over the last 4 spectra
 * (3 at IFKP 2.0); a tone counts once it has been the strongest 4 spectra running and differs from the last one.
 * Its signal-to-noise is fldigi's s2n (3 strongest bins against the weakest 3 side by side), and the squelch acts
 * on it. Not done: fldigi's band-pass filter before the spectrum (the spectrum's own bins do that work here), and
 * IFKP pictures and avatars.
 */

export const IFKP_SPEEDS = ['IFKP-0.5', 'IFKP-1.0', 'IFKP-2.0'] as const;
/** A speed by name. */
export type IfkpSpeed = typeof IFKP_SPEEDS[number];
export const IFKP_DEFAULT: IfkpSpeed = 'IFKP-1.0';
export function isIfkpSpeed(s: unknown): s is IfkpSpeed { return IFKP_SPEEDS.includes(s as IfkpSpeed); }
export function ifkpName(s: string) { return s.replace('IFKP-', 'IFKP '); }

/** fldigi's IFKP sample rate, symbol length and bins */
const SR = 16000;
const SYMLEN = 4096;
const SPACING = 3;
const NUMBINS = 151;
const HITS = 4;
/** fldigi's metric on noise alone (measured): the screen's quality is (metric - this) / 20 */
const METRIC_FLOOR = 13;
/** 33 tones, 3 bins apart: fldigi's bandwidth */
export const IFKP_BW = (33 * SPACING * SR) / SYMLEN;

export function ifkpSymlen(speed: string): number {
  return speed === 'IFKP-0.5' ? 2 * SYMLEN : speed === 'IFKP-2.0' ? SYMLEN / 2 : SYMLEN;
}
export function ifkpBaud(speed: string) { return SR / ifkpSymlen(speed); }

// ---------------------------------------------------------------- varicode (fldigi's ifkp_varicode.cxx)

/** fldigi's ifkp_varicode[ch] = [first symbol, second symbol (only sent when > 28)], for 0 … 255 */
const VARICODE: [number, number][] = (() => {
  const t: [number, number][] = Array.from({ length: 256 }, () => [0, 0] as [number, number]);
  const rows: [number, number][] = [
    [27, 31], [0, 0], [28, 30], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0],
    [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0],
    [28, 0], [11, 30], [12, 30], [13, 30], [14, 30], [15, 30], [16, 30], [17, 30],
    [18, 30], [19, 30], [20, 30], [21, 30], [27, 29], [22, 30], [27, 0], [23, 30],
    [10, 30], [1, 30], [2, 30], [3, 30], [4, 30], [5, 30], [6, 30], [7, 30],
    [8, 30], [9, 30], [24, 30], [25, 30], [26, 30], [0, 31], [27, 30], [28, 29],
    [0, 29], [1, 29], [2, 29], [3, 29], [4, 29], [5, 29], [6, 29], [7, 29],
    [8, 29], [9, 29], [10, 29], [11, 29], [12, 29], [13, 29], [14, 29], [15, 29],
    [16, 29], [17, 29], [18, 29], [19, 29], [20, 29], [21, 29], [22, 29], [23, 29],
    [24, 29], [25, 29], [26, 29], [1, 31], [2, 31], [3, 31], [4, 31], [5, 31],
    [9, 31], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0], [7, 0],
    [8, 0], [9, 0], [10, 0], [11, 0], [12, 0], [13, 0], [14, 0], [15, 0],
    [16, 0], [17, 0], [18, 0], [19, 0], [20, 0], [21, 0], [22, 0], [23, 0],
    [24, 0], [25, 0], [26, 0], [6, 31], [7, 31], [8, 31], [0, 30], [28, 31],
  ];
  // rows start at character 8 (BS); 0 … 7 are all [0, 0]
  rows.forEach((r, i) => { t[8 + i] = r; });
  t[163] = [14, 31]; t[176] = [12, 31]; t[177] = [10, 31]; t[215] = [13, 31]; t[247] = [11, 31]; t[248] = [12, 31];
  return t;
})();

/** fldigi's ifkp_varidecode: [prev nibble · 32 + nibble] → character, -1 none */
const VARIDECODE: Int16Array = (() => {
  const d = new Int16Array(29 * 32).fill(-1);
  const first = [0, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 46, 32, 64, 126, 61];
  first.forEach((c, i) => { d[i] = c; });
  // rows 1 … 28: columns 29, 30, 31
  const tail: [number, number, number][] = [
    [65, 49, 91], [66, 50, 92], [67, 51, 93], [68, 52, 94], [69, 53, 95], [70, 54, 123], [71, 55, 124], [72, 56, 125],
    [73, 57, 96], [74, 48, 177], [75, 33, 247], [76, 34, 176], [77, 35, 215], [78, 36, 163], [79, 37, -1], [80, 38, -1],
    [81, 39, -1], [82, 40, -1], [83, 41, -1], [84, 42, -1], [85, 43, -1], [86, 45, -1], [87, 47, -1], [88, 58, -1],
    [89, 59, -1], [90, 60, -1], [44, 62, 8], [63, 10, 127],
  ];
  tail.forEach((r, i) => { d[(i + 1) * 32 + 29] = r[0]; d[(i + 1) * 32 + 30] = r[1]; d[(i + 1) * 32 + 31] = r[2]; });
  return d;
})();

/** the symbols fldigi sends for a character (one or two) */
export function ifkpSymbols(ch: number): number[] {
  const [a, b] = VARICODE[ch & 0xff];
  return b > 28 ? [a, b] : [a];
}

/** fldigi's valid_char: what is printed */
function validChar(ch: number) { return ch === 10 || ch === 163 || ch === 176 || ch === 177 || ch === 215 || ch === 247 || (ch > 31 && ch < 128); }

/** fldigi's lowest tone's bin, from the centre */
function baseBin(centerHz: number) { return Math.ceil(((centerHz - IFKP_BW / 2) * SYMLEN) / SR); }

// ---------------------------------------------------------------- transmit

/** Speed and centre frequency. */
export interface IfkpParams { speed: string; centerHz: number }

/** Text to audio. */
export class IfkpModulator {
  private speed: string;
  private center: number;
  private prevtone = 0;
  private phase = 0;
  private out: number[] = [];
  /** `rate` is the output sample rate; an unknown speed gives the default. */
  constructor(p: IfkpParams, readonly rate: number, private level = 0.5) {
    this.speed = isIfkpSpeed(p.speed) ? p.speed : IFKP_DEFAULT;
    this.center = p.centerHz;
  }
  /** Symbols a second. */
  get baud() { return ifkpBaud(this.speed); }
  /** Changes frequency or level; a new speed needs a new modulator. */
  set(p: Partial<IfkpParams> & { level?: number }) {
    if (p.centerHz !== undefined) this.center = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
  }
  /** Hands over the audio made so far. */
  private take(): Float32Array { const w = Float32Array.from(this.out); this.out = []; return w; }
  /** fldigi's send_tone: cos(phase), the phase going down */
  private tone(tone: number) {
    const freq = ((baseBin(this.center) + tone * SPACING) * SR) / SYMLEN;
    const inc = (2 * Math.PI * freq) / this.rate;
    const n = Math.round((ifkpSymlen(this.speed) * this.rate) / SR);
    for (let i = 0; i < n; i++) {
      this.out.push(this.level * Math.cos(this.phase));
      this.phase -= inc;
      if (this.phase < 0) this.phase += 2 * Math.PI;
    }
    this.prevtone = tone;
  }
  /** fldigi's send_symbol: up (symbol + 1) tones from the last */
  private symbol(sym: number) { this.tone((this.prevtone + sym + 1) % 33); }
  /** fldigi's send_char: 0 is the idle symbol */
  private char(ch: number) {
    if (ch <= 0) { this.symbol(0); return; }
    for (const s of ifkpSymbols(ch)) this.symbol(s);
  }

  /** the start: two idles (fldigi's send_bot) */
  preamble(): Float32Array { this.char(0); this.char(0); return this.take(); }
  /** nothing typed: fldigi's idle symbol, which prints nothing */
  idle(): Float32Array { this.char(0); return this.take(); }
  /** text: as it is (IFKP has lower case); characters it cannot send are dropped, CR is not sent */
  text(t: string): Float32Array {
    for (const c of t) {
      const code = c.charCodeAt(0);
      if (c === '\r' || code > 255 || (code !== 10 && code < 32) || VARICODE[code][0] + VARICODE[code][1] === 0) continue;
      this.char(code);
    }
    return this.take();
  }
  /** the end: one idle, which also lets the receiver print the last character */
  postamble(): Float32Array { this.char(0); return this.take(); }
}

// ---------------------------------------------------------------- receive

/** our input rate; the spectrum is 3072 samples at it, fldigi's 4096 at 16 kHz */
const RX_RATE = 12000;
const N = (SYMLEN * RX_RATE) / SR;      // 3072
const SHIFT = N / 16;                   // 192 (fldigi: 256 at 16 kHz)
const M = N / 3;                        // 1024

/** in-place radix-2 FFT of re/im (length a power of 2) */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** fldigi's Cmovavg: the average of the last n values (summed afresh each time) */
class MovAvg {
  private buf: Float64Array; private i = 0;
  constructor(n: number) { this.buf = new Float64Array(n); }
  /** Adds a value and gives the average of the last ones. */
  run(v: number) {
    this.buf[this.i] = v; this.i = (this.i + 1) % this.buf.length;
    let sum = 0; for (const x of this.buf) sum += x;
    return sum / this.buf.length;
  }
  /** Starts over at zero. */
  reset() { this.buf.fill(0); this.i = 0; }
}

/** fldigi's nibbles table: tone difference (-99 … 99 bins) → nibble, -1 for none */
const NIBBLES = (() => {
  const t = new Int8Array(199);
  for (let i = 0; i < 199; i++) {
    let n = Math.floor(0.5 + (i - 99) / 3.0);
    if (n < 0) n += 33;
    if (n > 32) n -= 33;
    t[i] = n - 1;
  }
  return t;
})();

const BLACKMAN = (() => {
  const w = new Float64Array(N);
  for (let i = 0; i < N; i++) { const x = i / N; w[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * x) + 0.08 * Math.cos(4 * Math.PI * x); }
  return w;
})();
const COS = Float64Array.from({ length: N }, (_, i) => Math.cos((2 * Math.PI * i) / N));
const SIN = Float64Array.from({ length: N }, (_, i) => -Math.sin((2 * Math.PI * i) / N));

const CALL_RE = /^[a-z0-9]?[a-z/]+[0-9]+[a-z0-9/]+$/;
const ALLOWED = ' 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ/';
/** no new tone for 2.5 symbols (counted in spectra) starts the decoder afresh: the first tone of a signal is a
 *  step from nothing */
const gapOf = (speed: string) => Math.ceil((2.5 * ifkpSymlen(speed)) / 256);

/** Receiver settings. */
export interface IfkpDemodOptions { speed: string; centerHz: number; squelch?: number }

/** Audio at 12 kHz to text; see "The receiver" at the top of this file. */
export class IfkpDemodulator {
  private center = 1500;
  private squelch = 0;
  private speed: string = IFKP_DEFAULT;
  private stream = new Float64Array(N + SHIFT);
  private bkptr = 0;
  private x = new Float64Array(N);
  private parts = Array.from({ length: 3 }, () => ({ re: new Float64Array(M), im: new Float64Array(M) }));
  private binfilt: MovAvg[] = Array.from({ length: NUMBINS }, () => new MovAvg(4));
  private tones = new Float64Array(NUMBINS);
  private snfilt = new MovAvg(64);
  private peak = 0; private prevPeak = 0; private lastPeak = 0; private peakCounter = 0;
  private prevSymbol = 0; private prevNibble = 0;
  private gap = gapOf(IFKP_DEFAULT);
  private since = this.gap + 1;
  private test = '';
  /** fldigi's s2n, dB, and metric 0 … 100 */
  s2n = -50;
  metric = 0;
  quality = 0;
  /** the last station heard after "de " */
  heard = '';
  constructor(o: IfkpDemodOptions, private onChar: (ch: string, quality: number) => void) { this.set(o); }
  /** Changes settings; a new speed changes the averaging and starts over. */
  set(o: Partial<IfkpDemodOptions>) {
    if (o.centerHz !== undefined) this.center = o.centerHz;
    if (o.squelch !== undefined) this.squelch = o.squelch;
    if (o.speed !== undefined && isIfkpSpeed(o.speed) && o.speed !== this.speed) {
      this.speed = o.speed;
      this.gap = gapOf(o.speed);
      // fldigi's restart: the bins averaged over 3 spectra at IFKP 2.0, 4 otherwise
      this.binfilt = Array.from({ length: NUMBINS }, () => new MovAvg(this.speed === 'IFKP-2.0' ? 3 : 4));
    }
  }
  /** Forgets the signal heard so far. */
  reset() {
    this.stream.fill(0); this.bkptr = 0;
    for (const b of this.binfilt) b.reset();
    this.snfilt.reset();
    this.peak = this.prevPeak = this.lastPeak = this.peakCounter = 0;
    this.prevSymbol = this.prevNibble = 0;
    this.since = this.gap + 1;
    this.test = '';
  }

  /** Takes audio; every SHIFT samples the spectrum is made again. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let k = 0; k < samples.length; k++) {
      this.stream[N + this.bkptr++] = samples[k] * scale;
      if (this.bkptr < SHIFT) continue;
      this.bkptr = 0;
      this.stream.copyWithin(0, SHIFT);
      this.processTones();
    }
  }

  /** the power in fldigi's bins firstbin … firstbin + 150: a 3072-point DFT as three 1024-point FFTs */
  private spectrum(firstbin: number, out: Float64Array) {
    for (let i = 0; i < N; i++) this.x[i] = this.stream[i] * BLACKMAN[i];
    for (let r = 0; r < 3; r++) {
      const { re, im } = this.parts[r];
      for (let m = 0; m < M; m++) { re[m] = this.x[3 * m + r]; im[m] = 0; }
      fft(re, im);
    }
    for (let i = 0; i < NUMBINS; i++) {
      const k = i + firstbin, km = ((k % M) + M) % M;
      let sr = 0, si = 0;
      for (let r = 0; r < 3; r++) {
        const { re, im } = this.parts[r];
        const w = (((r * k) % N) + N) % N;
        sr += re[km] * COS[w] - im[km] * SIN[w];
        si += re[km] * SIN[w] + im[km] * COS[w];
      }
      out[i] = sr * sr + si * si;
    }
  }

  private power = new Float64Array(NUMBINS);
  /** Finds the strongest tone, and takes it as a symbol once it has stayed long enough. */
  private processTones() {
    const firstbin = Math.trunc((this.center * SYMLEN) / SR - Math.trunc(NUMBINS / 2));
    this.spectrum(firstbin, this.power);
    let max = 0, min = 3.0e8;
    this.peak = Math.trunc(NUMBINS / 2);
    const mins = [1.0e8, 1.0e8, 1.0e8];
    for (let i = 0; i < NUMBINS; i++) {
      const t = (this.tones[i] = this.binfilt[i].run(this.power[i]));
      if (t > max) { max = t; this.peak = i; }
      // the weakest 3 bins side by side
      mins[2] = t;
      const sum = mins[0] + mins[1] + mins[2];
      mins[0] = mins[1]; mins[1] = mins[2];
      if (sum < min) min = sum;
    }
    const tn = this.tones, at = (i: number) => tn[Math.max(0, Math.min(NUMBINS - 1, i))];
    const sigval = at(this.peak - 1) + at(this.peak) + at(this.peak + 1);
    // fldigi: 1e-10 when nothing; here also never under 10^-12 of the signal (a clean signal in silence)
    min = Math.max(min, 1e-10, sigval * 1e-12);
    this.s2n = 10 * Math.log10(this.snfilt.run(sigval / min)) - 36.0;
    this.metric = Math.max(0, Math.min(100, this.s2n <= 0 ? 2 * (25 + this.s2n) : 50 * (1 + this.s2n / 45)));
    this.quality = Math.max(0, Math.min(1, (this.metric - METRIC_FLOOR) / 20));
    this.since++;
    this.peakCounter = this.peak === this.prevPeak ? this.peakCounter + 1 : 0;
    // (nothing at all, as in silence, is no tone)
    if (this.peakCounter >= HITS && this.peak !== this.lastPeak && this.quality >= this.squelch && sigval > 0) {
      this.symbol(this.peak);
      this.peakCounter = 0;
      this.lastPeak = this.peak;
    }
    this.prevPeak = this.peak;
  }

  /** A tone change gives a nibble; one or two of them give a character. */
  private symbol(sym: number) {
    // the first tone after a while: nothing to step from
    if (this.since > this.gap) { this.since = 0; this.prevSymbol = sym; this.prevNibble = 0; return; }
    this.since = 0;
    const d = sym - this.prevSymbol;
    if (d < -99 || d > 99) { this.prevSymbol = sym; return; }
    const nibble = NIBBLES[d + 99];
    if (nibble >= 0) {
      let ch = -1;
      if (this.prevNibble < 29 && nibble < 29) ch = VARIDECODE[this.prevNibble];
      else if (this.prevNibble < 29 && nibble > 28 && nibble < 32) ch = VARIDECODE[this.prevNibble * 32 + nibble];
      if (ch > 0 && validChar(ch)) { this.onChar(String.fromCharCode(ch), this.quality); this.callsign(ch); }
      this.prevNibble = nibble;
    }
    this.prevSymbol = sym;
  }

  /** fldigi's valid_callsign: the word after " de ", when it looks like a call */
  private callsign(ch: number) {
    let c = String.fromCharCode(ch);
    if (!ALLOWED.includes(c)) c = ' ';
    this.test += c.toLowerCase();
    if (this.test.length > 20) this.test = this.test.slice(1);
    let p1 = this.test.indexOf(' de ');
    if (p1 < 0) return;
    p1 += 4;
    while (p1 < this.test.length && this.test[p1] === ' ') p1++;
    if (p1 >= this.test.length) return;
    const p2 = this.test.lastIndexOf(' ');
    if (p2 > p1 && p2 - p1 < 21) {
      const word = this.test.slice(p1, p2);
      this.test = this.test.slice(p2);
      if (CALL_RE.test(word)) this.heard = word.toUpperCase();
    }
  }
}
