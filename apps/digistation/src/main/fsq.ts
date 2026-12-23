/**
 * File Name fsq.ts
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
 * Purpose : FSQ modem.
 *
 * FSQ (Fast Simple QSO, FSQCALL), as fldigi sends and receives it: written out from fldigi's src/fsq/fsq.cxx,
 * fsq_varicode.cxx and include/crc8.h (GPL).
 *
 *  - 33 tones 3 FFT bins apart (12000 / 4096 · 3 = 8.79 Hz), 290 Hz wide. Incremental frequency keying: each
 *    symbol moves the tone up by (nibble + 1) tones, wrapping round the 33, so no tone is ever sent twice in a
 *    row and the receiver needs no timing: it only looks for the tone to change.
 *  - FSQ 1.5, 2, 3, 4.5 (fldigi's default) and 6 baud: 8192, 6144, 4096, 3072 or 2048 samples a symbol at 12 kHz.
 *  - A varicode of one or two nibbles a character (lower case and space take one).
 *  - A transmission: " " " \n" (the start), the sender's call, ':' and the CRC-8 of the call as two hex digits,
 *    the text, then "  \b  " (the end), as fldigi sends in directed mode (FSQCALL).
 *
 * The receiver is fldigi's: a 4096-point FFT (Blackman window) every 256 samples over 144 bins around the
 * centre, each bin averaged over the last 4 FFTs; a tone counts once it has been the strongest 3 FFTs running
 * (fldigi's "hits") and differs from the last one. Its signal-to-noise is fldigi's s2n (3 strongest bins against
 * the 3 weakest), and the squelch opens on it or at the start of a transmission.
 * The "call:crc" header is checked, and printed as "call: " when it is right.
 * Not done: fldigi's automatic replies to directed commands (? * # and so on) and FSQ pictures.
 */

export const FSQ_SPEEDS = ['FSQ-1.5', 'FSQ-2', 'FSQ-3', 'FSQ-4.5', 'FSQ-6'] as const;
/** A speed in baud, by name. */
export type FsqSpeed = typeof FSQ_SPEEDS[number];
export const FSQ_DEFAULT: FsqSpeed = 'FSQ-4.5';
export function isFsqSpeed(s: unknown): s is FsqSpeed { return FSQ_SPEEDS.includes(s as FsqSpeed); }
export function fsqName(s: string) { return s.replace('FSQ-', 'FSQ '); }

const SR = 12000;
const FFTSIZE = 4096;
const NUMBINS = 144;
const SHIFT_SIZE = FFTSIZE / 16;
const SPACING = 3;
const MOVAVG = 4;          // fldigi's fsq_movavg default
const HITS = 3;            // fldigi's fsqhits default
/** 33 tones, 3 bins apart: fldigi's bandwidth */
export const FSQ_BW = (33 * SPACING * SR) / FFTSIZE;

export function fsqSymlen(speed: string): number {
  return ({ 'FSQ-1.5': 8192, 'FSQ-2': 6144, 'FSQ-3': 4096, 'FSQ-4.5': 3072, 'FSQ-6': 2048 } as Record<string, number>)[speed] ?? 3072;
}
export function fsqBaud(speed: string) { return SR / fsqSymlen(speed); }

// ---------------------------------------------------------------- varicode (fldigi's fsq_varicode.cxx)

/** fldigi's fsq_varicode[ch] = [first symbol, second symbol (only sent when > 28)], for 0 … 255 */
const VARICODE: [number, number][] = (() => {
  const t: [number, number][] = Array.from({ length: 256 }, () => [0, 0] as [number, number]);
  const rows: [number, number][] = [
    [27, 31], [0, 0], [28, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0],
    [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0],
    [0, 0], [11, 30], [12, 30], [13, 30], [14, 30], [15, 30], [16, 30], [17, 30],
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
  t[163] = [14, 31]; t[176] = [12, 31]; t[177] = [10, 31]; t[215] = [13, 31]; t[247] = [11, 31];
  return t;
})();

/** fldigi's wsq_varidecode: [prev nibble · 32 + nibble] → character, -1 none */
const VARIDECODE: Int16Array = (() => {
  const d = new Int16Array(29 * 32).fill(-1);
  const first = [32, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 46, 10, 64, 126, 61];
  first.forEach((c, i) => { d[i] = c; });
  // rows 1 … 28: columns 29, 30, 31
  const tail: [number, number, number][] = [
    [65, 49, 91], [66, 50, 92], [67, 51, 93], [68, 52, 94], [69, 53, 95], [70, 54, 123], [71, 55, 124], [72, 56, 125],
    [73, 57, 96], [74, 48, 177], [75, 33, 247], [76, 34, 176], [77, 35, 215], [78, 36, 163], [79, 37, -1], [80, 38, -1],
    [81, 39, -1], [82, 40, -1], [83, 41, -1], [84, 42, -1], [85, 43, -1], [86, 45, -1], [87, 47, -1], [88, 58, -1],
    [89, 59, -1], [90, 60, -1], [44, 62, 8], [63, 0, 127],
  ];
  tail.forEach((r, i) => { d[(i + 1) * 32 + 29] = r[0]; d[(i + 1) * 32 + 30] = r[1]; d[(i + 1) * 32 + 31] = r[2]; });
  return d;
})();

/** the symbols fldigi sends for a character (one or two) */
export function fsqSymbols(ch: number): number[] {
  const [a, b] = VARICODE[ch & 0xff];
  return b > 28 ? [a, b] : [a];
}

/** fldigi's valid_char: what is printed */
function validChar(ch: number) { return ch === 10 || ch === 163 || ch === 176 || ch === 177 || ch === 215 || ch === 247 || (ch > 31 && ch < 128); }

// ---------------------------------------------------------------- CRC-8 (fldigi's crc8.h: polynomial 7, start 0)

const CRC_TABLE = (() => {
  const t = new Uint8Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = ((c << 1) ^ (c & 0x80 ? 0x07 : 0)) & 0xff; t[i] = c; }
  return t;
})();
/** two lower-case hex digits, as fldigi's CRC8::sval */
export function fsqCrc(s: string): string {
  let v = 0;
  for (const ch of s) v = CRC_TABLE[(v ^ ch.charCodeAt(0)) & 0xff];
  return v.toString(16).padStart(2, '0');
}

const CALL_RE = /[A-Za-z0-9]?[A-Za-z/]+[0-9]+[A-Za-z0-9/]+/;
/** fldigi's valid_callsign, without its own call: allcall, cqcqcq, or something like a call */
export function fsqValidCall(s: string): boolean {
  if (s.length < 3 || s.length > 20) return false;
  if (s === 'allcall' || s === 'cqcqcq') return true;
  if (s.includes('Heard')) return false;
  return CALL_RE.test(s);
}

/** fldigi's frequencies: the lowest tone's bin, a multiple of 3, from the centre */
function baseBin(centerHz: number) {
  const b = Math.ceil(((centerHz - FSQ_BW / 2) * FFTSIZE) / SR);
  return b - (b % SPACING);
}

// ---------------------------------------------------------------- transmit

/** Speed, centre frequency, and the call that starts each transmission. */
export interface FsqParams { speed: string; centerHz: number; mycall?: string }

/** Text to audio. */
export class FsqModulator {
  private speed: string;
  private center: number;
  private mycall: string;
  private prevtone = 0;
  private phase = 0;
  private out: number[] = [];
  /** `rate` is the output sample rate; an unknown speed gives the default. */
  constructor(p: FsqParams, readonly rate: number, private level = 0.5) {
    this.speed = isFsqSpeed(p.speed) ? p.speed : FSQ_DEFAULT;
    this.center = p.centerHz;
    this.mycall = (p.mycall ?? '').trim();
  }
  /** Symbols a second. */
  get baud() { return fsqBaud(this.speed); }
  /** Changes frequency, level or call; a new speed needs a new modulator. */
  set(p: Partial<FsqParams> & { level?: number }) {
    if (p.centerHz !== undefined) this.center = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
    if (p.mycall !== undefined) this.mycall = p.mycall.trim();
  }
  /** Hands over the audio made so far. */
  private take(): Float32Array { const w = Float32Array.from(this.out); this.out = []; return w; }
  /** fldigi's send_tone: cos(phase), the phase going down */
  private tone(tone: number) {
    const freq = ((baseBin(this.center) + tone * SPACING) * SR) / FFTSIZE;
    const inc = (2 * Math.PI * freq) / this.rate;
    const n = Math.round((fsqSymlen(this.speed) * this.rate) / SR);
    for (let i = 0; i < n; i++) {
      this.out.push(this.level * Math.cos(this.phase));
      this.phase -= inc;
      if (this.phase < 0) this.phase += 2 * Math.PI;
    }
    this.prevtone = tone;
  }
  /** fldigi's send_symbol: up (symbol + 1) tones from the last */
  private symbol(sym: number) { this.tone((this.prevtone + sym + 1) % 33); }
  /** One character as one or two symbols; 0 is the idle. */
  private char(ch: number) {
    if (!ch) { this.symbol(28); this.symbol(30); return; }
    for (const s of fsqSymbols(ch)) this.symbol(s);
  }
  /** A string; characters beyond 8 bits are left out. */
  private string(s: string) { for (const c of s) { const code = c.charCodeAt(0); if (code < 256) this.char(code); } }

  /** the start: " " + " \n", the call, ':' and its CRC (fldigi's send_bot in directed mode) */
  preamble(): Float32Array { this.string('  \n' + this.mycall + ':' + fsqCrc(this.mycall)); return this.take(); }
  /** nothing typed: fldigi's idle (symbols 28 and 30, which print nothing) */
  idle(): Float32Array { this.char(0); return this.take(); }
  /** text: as it is (FSQ has lower case); characters it cannot send are dropped, CR is not sent */
  text(t: string): Float32Array {
    for (const c of t) {
      const code = c.charCodeAt(0);
      if (c === '\r' || code > 255 || (code !== 10 && code < 32) || VARICODE[code][0] + VARICODE[code][1] === 0 && c !== ' ') continue;
      this.char(code);
    }
    return this.take();
  }
  /** the end: "  \b  " (fldigi's EOT in directed mode), then a moment of silence */
  postamble(): Float32Array {
    this.string('  \b  ');
    const n = Math.round((64 * this.rate) / SR);
    for (let i = 0; i < n; i++) this.out.push(0);
    return this.take();
  }
}

// ---------------------------------------------------------------- receive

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

/** fldigi's Cmovavg: the average of the last n values (summed afresh each time: a running sum of values a
 *  million million times apart, as a clean signal gives, goes wrong) */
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
  const w = new Float64Array(FFTSIZE);
  for (let i = 0; i < FFTSIZE; i++) { const x = i / FFTSIZE; w[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * x) + 0.08 * Math.cos(4 * Math.PI * x); }
  return w;
})();

/** Receiver settings. */
export interface FsqDemodOptions { speed: string; centerHz: number; squelch?: number; mycall?: string }

/** Audio at 12 kHz to text; see "The receiver" at the top of this file. */
export class FsqDemodulator {
  private center = 1500;
  private squelch = 0;
  private mycall = '';
  private stream = new Float64Array(FFTSIZE + SHIFT_SIZE);
  private bkptr = 0;
  private re = new Float64Array(FFTSIZE); private im = new Float64Array(FFTSIZE);
  private binfilt: MovAvg[] = Array.from({ length: NUMBINS }, () => new MovAvg(MOVAVG));
  private tones = new Float64Array(NUMBINS);
  private snfilt = new MovAvg(64);
  private peak = 0; private prevPeak = 0; private lastPeak = 0; private peakCounter = 0;
  private prevSymbol = 0; private prevNibble = 0;
  private chOpen = false;
  private last3 = [0, 0, 0];
  // the header after the start of a transmission
  private head: string | null = null;
  private afterEot = false;
  /** the first characters of a signal, held until it is clear whether they are the start of a transmission
   *  (the receiver's first tone step is from nothing, so they are junk) */
  private pre: string | null = '';
  /** spaces held until something follows them (the end of a transmission is two spaces, then BS) */
  private spaces = 0;
  /** fldigi's s2n, dB, and metric 0 … 100 */
  s2n = -50;
  metric = 0;
  quality = 0;
  /** the last station heard with a right CRC */
  heard = '';
  constructor(o: FsqDemodOptions, private onChar: (ch: string, quality: number) => void) { this.set(o); }
  /** Changes settings while running. */
  set(o: Partial<FsqDemodOptions>) {
    if (o.centerHz !== undefined) this.center = o.centerHz;
    if (o.squelch !== undefined) this.squelch = o.squelch;
    if (o.mycall !== undefined) this.mycall = o.mycall.trim();
    // the speed only changes the sender's symbol length: the receiver looks for tone changes, whatever the speed
  }
  /** Forgets the signal heard so far. */
  reset() {
    this.stream.fill(0); this.bkptr = 0;
    for (const b of this.binfilt) b.reset();
    this.snfilt.reset();
    this.peak = this.prevPeak = this.lastPeak = this.peakCounter = 0;
    this.prevSymbol = this.prevNibble = 0;
    this.chOpen = false; this.head = null; this.afterEot = false; this.last3 = [0, 0, 0]; this.pre = ''; this.spaces = 0;
  }
  /** Whether text is printed: inside a transmission whose start was read, or above the squelch. */
  private open() { return this.chOpen || this.quality >= this.squelch; }

  /** Takes audio; every SHIFT_SIZE samples the spectrum is made again. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let k = 0; k < samples.length; k++) {
      this.stream[FFTSIZE + this.bkptr++] = samples[k] * scale;
      if (this.bkptr < SHIFT_SIZE) continue;
      this.bkptr = 0;
      this.stream.copyWithin(0, SHIFT_SIZE);
      for (let i = 0; i < FFTSIZE; i++) { this.re[i] = this.stream[i] * BLACKMAN[i]; this.im[i] = this.re[i]; }
      fft(this.re, this.im);
      this.processTones();
    }
  }

  /** Finds the strongest tone. It counts as a new symbol once it has stayed for some spectra. */
  private processTones() {
    let max = 0, min = 3.0e8, minbin = NUMBINS / 2;
    this.peak = NUMBINS / 2;
    const firstbin = Math.trunc((this.center * FFTSIZE) / SR - NUMBINS / 2);
    for (let i = 0; i < NUMBINS; i++) {
      const j = i + firstbin, val = this.re[j] * this.re[j] + this.im[j] * this.im[j];
      const t = (this.tones[i] = this.binfilt[i].run(val));
      if (t > max) { max = t; this.peak = i; }
      if (t < min) { min = t; minbin = i; }
    }
    const tn = this.tones, at = (i: number) => tn[(i + NUMBINS) % NUMBINS];
    const sigval = at(this.peak - 1) + at(this.peak) + at(this.peak + 1);
    let lo = at(minbin - 1) + at(minbin) + at(minbin + 1);
    // fldigi: 1e-10 when nothing; here also never under 10^-12 of the signal (a clean signal in silence)
    lo = Math.max(lo, 1e-10, sigval * 1e-12);
    this.s2n = 10 * Math.log10(this.snfilt.run(sigval / lo)) - 34.0 + Math.trunc(MOVAVG / 4);
    this.metric = Math.max(0, Math.min(100, this.s2n <= 0 ? 2 * (25 + this.s2n) : 50 * (1 + this.s2n / 45)));
    // the screen's quality (and squelch): fldigi's metric reads about 13 on noise alone (at most about 22), 25 at
    // -13 dB SNR (3 kHz), 31 at -10 and 50 at 0 dB, so 0.5 is about -13 dB and noise stays under 0.35
    this.quality = Math.max(0, Math.min(1, (this.metric - 15) / 20));
    if (this.quality < this.squelch && this.chOpen) this.chOpen = false;
    // the same tone the strongest HITS times running, and not the last one
    this.peakCounter = this.peak === this.prevPeak ? this.peakCounter + 1 : 0;
    if (this.peakCounter >= HITS && this.peak !== this.lastPeak && this.open()) {
      this.symbol(this.peak);
      this.peakCounter = 0;
      this.lastPeak = this.peak;
    }
    this.prevPeak = this.peak;
  }

  /** A tone change gives a nibble; one or two of them give a character. */
  private symbol(sym: number) {
    const d = sym - this.prevSymbol;
    if (d < -99 || d > 99) { this.prevSymbol = sym; return; }
    const nibble = NIBBLES[d + 99];
    if (nibble >= 0) {
      let ch = -1;
      if (this.prevNibble < 29 && nibble < 29) ch = VARIDECODE[this.prevNibble];
      else if (this.prevNibble < 29 && nibble > 28 && nibble < 32) ch = VARIDECODE[this.prevNibble * 32 + nibble];
      if (ch > 0) this.char(ch);
      this.prevNibble = nibble;
    }
    this.prevSymbol = sym;
  }

  /** One character: watches for a transmission's start, its header (call and checksum) and its end. */
  private char(ch: number) {
    this.last3 = [this.last3[1], this.last3[2], ch];
    const [a, b, c] = this.last3;
    const eot = a === 32 && b === 32 && c === 8;
    // the start: space, new line (fldigi); or, among the first characters of a signal, any new line (a weak
    // signal can put a junk character between the two)
    const bot = !eot && c === 10 && (b === 32 || this.pre !== null);
    if (bot) {
      // the start of a transmission: open the squelch for it, and read the header
      this.chOpen = true;
      this.pre = null;
      this.spaces = 0;
      this.out('\n');
      this.head = '';
      this.afterEot = false;
      return;
    }
    if (eot) {
      if (this.head !== null) { this.out(this.head); this.head = null; }
      this.out('\n');
      this.afterEot = true;
      this.chOpen = false;
      this.pre = '';
      this.spaces = 0;
      return;
    }
    if (!validChar(ch)) return;
    const s = String.fromCharCode(ch);
    if (this.afterEot && s === ' ') return;
    this.afterEot = false;
    if (this.head !== null) {
      this.head += s;
      const h = this.header(this.head);
      if (h !== undefined) { this.out(h); this.head = null; }
      else if (this.head.length > 26) { this.out(this.head); this.head = null; }
      return;
    }
    if (this.pre !== null) {
      // the first characters of a signal: junk from the receiver's first tone step, or a start whose new line
      // was lost: look for the header in them
      this.pre += s;
      const h = this.header(this.pre);
      if (h !== undefined) { this.out('\n' + h); this.pre = null; }
      else if (this.pre.length >= 26 || (!this.pre.includes(':') && this.pre.length >= 12)) { const p = this.pre; this.pre = null; this.out(p); }
      return;
    }
    if (s === ' ') { this.spaces++; return; }
    if (this.spaces) { this.out(' '.repeat(this.spaces)); this.spaces = 0; }
    this.out(s);
  }
  /**
   * The header in what was received since the start: "call:" and the CRC of the call as two hex digits. Returns
   * the text with it as "call: " (and what came before the call dropped when that is junk at the start), the
   * text as it is when the CRC is wrong, or undefined while it is not complete yet.
   */
  private header(buf: string): string | undefined {
    const p = buf.indexOf(':');
    if (p < 0 || buf.length < p + 3) return undefined;
    const crc = buf.slice(p + 1, p + 3), rest = buf.slice(p + 3);
    // fldigi: the call is the characters before ':' whose CRC is the one sent
    let call = '';
    for (let i = 1; i <= Math.min(p, 20); i++) {
      const sub = buf.slice(p - i, p);
      if (sub[0] <= ' ' || sub[0] > 'z') break;
      if (fsqCrc(sub) === crc && fsqValidCall(sub)) { call = sub; break; }
    }
    if (!call) return buf;
    if (call.toLowerCase() !== this.mycall.toLowerCase()) this.heard = call;
    return call + ': ' + rest.replace(/^ +/, '');
  }
  /** Hands text on, character by character. */
  private out(s: string) { for (const c of s) this.onChar(c, this.quality); }
}
