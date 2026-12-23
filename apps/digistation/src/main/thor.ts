/**
 * File Name thor.ts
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
 * Purpose : THOR modem.
 *
 * THOR (fldigi's IFK+ keyboard mode), written out from fldigi's src/thor/thor.cxx (GPL) so it works
 * with fldigi:
 *
 *  - 18 tones; each symbol is 2 + (a 4-bit number) tones above the last one, round the 18, so the
 *    receiver only needs the difference between two tones: it does not care where the signal is
 *    within a few tones, and drift does not matter;
 *  - the text in MFSK varicode, through the K = 7 convolutional code and fldigi's interleaver (4 × 4,
 *    10 deep; Micro 4 deep); the fast modes 25x4, 50x1, 50x2 and 100 use fldigi's K = 15 code and a
 *    50-deep interleaver;
 *  - a transmission: 16 symbols of 0 and a NUL, then CR STX CR, the text, CR EOT CR and 4 NULs (the
 *    fast modes: 40; Micro: CR only, no STX and EOT).
 *
 * Receive (12 kHz audio): sliding DFTs one symbol long, at 5 points per tone spacing ("paths"), over
 * the 18 tones and 9 more on each side; at each symbol the strongest bin is the tone, its difference
 * to the last one the 4 bits; the timing follows where the last tone's bin peaked, as fldigi does.
 */
import { ConvEncoder, Interleaver, SoftViterbi, VariDecoder, variBits } from './mfskcore';

export const THOR_SPEEDS = ['THOR-M', 'THOR4', 'THOR5', 'THOR8', 'THOR11', 'THOR16', 'THOR22', 'THOR25X4', 'THOR50X1', 'THOR50X2', 'THOR100'] as const;
/** The THOR modes. */
export type ThorSpeed = typeof THOR_SPEEDS[number];
export const THOR_DEFAULT: ThorSpeed = 'THOR16';
export const THOR_TONES = 18;

/** A THOR mode's rate, tones, bandwidth and error correction. */
export interface ThorShape { rate: number; symlen: number; spaced: number; baud: number; spacing: number; bw: number; depth: number; flush: number; k15: boolean; micro: boolean }

/** fldigi's sample rate, symbol length, tone spacing (in tone widths), interleaver depth and flush (NULs) */
const RAW: Record<ThorSpeed, [number, number, number, number, number]> = {
  'THOR-M': [8000, 4000, 1, 4, 4], THOR4: [8000, 2048, 2, 10, 4], THOR5: [11025, 2048, 2, 10, 4], THOR8: [8000, 1024, 2, 10, 4],
  THOR11: [11025, 1024, 1, 10, 4], THOR16: [8000, 512, 1, 10, 4], THOR22: [11025, 512, 1, 10, 4],
  THOR25X4: [8000, 320, 4, 50, 40], THOR50X1: [8000, 160, 1, 50, 40], THOR50X2: [8000, 160, 2, 50, 40], THOR100: [8000, 80, 1, 50, 40],
};
/** fldigi's K = 15 code (thor.h), for the fast modes */
export const THOR_K15 = 15, THOR_K15_POLY1 = 0o44735, THOR_K15_POLY2 = 0o63057;

/** what the screen calls a speed: "THOR16", "THOR Micro", "THOR 25x4" */
export function thorName(s: string) { return s === 'THOR-M' ? 'THOR Micro' : s.includes('X') ? `THOR ${s.slice(4).replace('X', 'x')}` : s; }

export function isThorSpeed(s: unknown): s is ThorSpeed { return THOR_SPEEDS.includes(s as ThorSpeed); }

/** The numbers for a mode; the default for one it does not know. */
export function thorShape(speed: string): ThorShape {
  const sp = isThorSpeed(speed) ? speed : THOR_DEFAULT;
  const [rate, symlen, spaced, depth, flush] = RAW[sp];
  const baud = rate / symlen;
  return { rate, symlen, spaced, baud, spacing: baud * spaced, bw: THOR_TONES * baud * spaced, depth, flush, k15: depth === 50, micro: sp === 'THOR-M' };
}

const CHAR_STX = 2, CHAR_EOT = 4;

/** Mode and centre frequency. */
export interface ThorParams { speed: string; centerHz: number }

/** Text to audio. */
export class ThorModulator {
  private shape: ThorShape;
  private center: number;
  private enc: ConvEncoder;
  private inlv: Interleaver;
  private prevTone = 0;
  private phase = 0;
  private bitsIn = 0;
  private reg = 0;
  private due = 0;           // fractional samples owed to the symbol clock
  private out: number[] = [];
  /** `rate` is the audio's sample rate, `level` its amplitude. */
  constructor(p: ThorParams, readonly rate: number, private level = 0.5) {
    this.shape = thorShape(p.speed);
    this.center = p.centerHz;
    this.enc = this.shape.k15 ? new ConvEncoder(THOR_K15, THOR_K15_POLY1, THOR_K15_POLY2) : new ConvEncoder();
    this.inlv = new Interleaver(4, this.shape.depth, true);
  }
  /** Symbols a second. */
  get baud() { return this.shape.baud; }
  /** Changes frequency or level, from the next symbol on. */
  set(p: Partial<ThorParams> & { level?: number }) {
    if (p.centerHz !== undefined) this.center = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
  }
  /** Gives the audio made so far. */
  private take(): Float32Array { const w = Float32Array.from(this.out); this.out = []; return w; }

  /** Adds one tone; its phase runs on from the last. */
  private tone(t: number) {
    const s = this.shape;
    const f = this.center - s.bw / 2 + (t + 0.5) * s.spacing;
    const inc = (2 * Math.PI * f) / this.rate;
    this.due += (this.rate * s.symlen) / s.rate;
    const n = Math.floor(this.due);
    this.due -= n;
    for (let i = 0; i < n; i++) {
      this.out.push(this.level * Math.cos(this.phase));
      this.phase += inc;
      if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
    }
  }
  /** Adds a symbol: IFK+, the tone moves up by the symbol + 2. */
  private symbol(sym: number) {
    this.prevTone = (this.prevTone + 2 + sym) % THOR_TONES;
    this.tone(this.prevTone);
  }
  /** A character through varicode, error correction and interleaver. */
  private char(c: number) {
    for (const b of variBits(c)) {
      const data = this.enc.encode(b);
      for (let i = 0; i < 2; i++) {
        this.reg = (this.reg << 1) | ((data >> i) & 1);
        if (++this.bitsIn === 4) {
          this.symbol(this.inlv.bits(this.reg));
          this.bitsIn = 0;
          this.reg = 0;
        }
      }
    }
  }

  /** the start of a transmission: the receiver's sync, then CR STX CR */
  preamble(): Float32Array {
    // fldigi fills its interleaver with coded zeros first (and sends none of it)
    const data = this.enc.encode(0);
    for (let k = 0; k < 1400; k++) for (let i = 0; i < 2; i++) {
      this.reg = (this.reg << 1) | ((data >> i) & 1);
      if (++this.bitsIn === 4) { this.inlv.bits(this.reg); this.bitsIn = 0; this.reg = 0; }
    }
    for (let j = 0; j < 16; j++) this.symbol(0);
    this.char(0);
    this.char(13);
    if (!this.shape.micro) { this.char(CHAR_STX); this.char(13); }
    return this.take();
  }
  /** text (a new line goes out as CR LF) */
  text(t: string): Float32Array {
    for (const ch of t) {
      if (ch === '\n') { this.char(13); this.char(10); continue; }
      const c = ch.charCodeAt(0);
      this.char(c < 256 ? c : 63);
    }
    return this.take();
  }
  /** nothing to send: NULs (the receiver prints nothing) */
  idle(chars = 1): Float32Array { for (let i = 0; i < chars; i++) this.char(0); return this.take(); }
  /** the end: CR EOT CR and NULs that push the last text through the other side's decoder, then a fade */
  postamble(): Float32Array {
    this.char(13);
    if (!this.shape.micro) { this.char(CHAR_EOT); this.char(13); }
    // NULs (11 bits, 5½ symbols each) that cover the receiver's whole delay, the interleaver (3 × depth
    // symbols) and the decoder's look-back, so the last text is decoded from what we sent, not from what
    // follows (fldigi sends 4, 40 in the fast modes; more print nothing on either side)
    const delay = 3 * this.shape.depth + (this.shape.k15 ? 90 : 23) + 8;
    for (let i = 0; i < Math.max(this.shape.flush + 4, Math.ceil(delay / 5.5)); i++) this.char(0);
    const w = this.take();
    const fade = Math.min(w.length, Math.round(this.rate * 0.01));
    for (let i = 0; i < fade; i++) w[w.length - 1 - i] *= i / fade;
    return w;
  }
}

/** Receiver settings. */
export interface ThorDemodOptions extends ThorParams { squelch?: number }

const RATE_IN = 12000;
const PATHS = 5;
const EXTRA = 9;            // tones searched beyond each side of the signal

/** Audio to text; see the top of this file. */
export class ThorDemodulator {
  private shape!: ThorShape;
  private center = 1500;
  private squelch = 0;
  private N = 0;             // DFT length (samples, one symbol)
  private symExact = 0;      // one symbol in samples at 12 kHz, exactly
  private klo = 0;
  private bins = 0;          // tone bins searched
  private nb = 0;            // bins × paths
  private cosT!: Float64Array;
  private sinT!: Float64Array;
  private re!: Float64Array;
  private im!: Float64Array;
  private zre!: Float64Array;   // per path, the last N mixed samples
  private zim!: Float64Array;
  private ph!: Float64Array;
  private phInc!: Float64Array;
  private n = 0;             // sample count mod N
  private pipe!: Float32Array;  // 2N vectors of nb magnitudes
  private pp = 0;
  private clock = 0;
  private prev1 = 0;
  private prev2 = 0;
  private sig = 0;
  private noise = 0;
  private metric = 0;
  private nSym = 0;
  private lastC = 0;
  private lastMag = 0;
  private nowMag = 0;
  private lastDoppler = 0;
  private prevRawDoppler = 0;
  private inlv = new Interleaver(4, 10, false);
  private vit = new SoftViterbi();
  private vitK15 = false;
  private pair: number[] = [];
  private vari = new VariDecoder();
  quality = 0;
  heard = false;

  constructor(o: ThorDemodOptions, private onChar: (ch: string, quality: number) => void) {
    this.set(o);
  }

  /** Changes settings; a new mode or frequency starts the receiver over. */
  set(o: Partial<ThorDemodOptions>) {
    if (o.squelch !== undefined) this.squelch = o.squelch;
    const speed = o.speed ?? this.speedName;
    const center = o.centerHz ?? this.center;
    if (speed !== this.speedName || center !== this.center || !this.shape) {
      this.speedName = isThorSpeed(speed) ? speed : THOR_DEFAULT;
      this.center = center;
      this.init();
    }
  }
  private speedName: ThorSpeed = THOR_DEFAULT;

  /** Sets up the filters, tables and decoder for the mode. */
  private init() {
    const s = this.shape = thorShape(this.speedName);
    this.symExact = (RATE_IN * s.symlen) / s.rate;
    const N = this.N = Math.round(this.symExact);
    const binHz = RATE_IN / N;
    // tones searched each side: 9, fewer where that would go below 100 Hz (the wide fast modes)
    const extra = Math.max(2, Math.min(EXTRA, Math.floor((this.center - s.bw / 2 - 100) / s.spacing)));
    this.klo = -extra * s.spaced;
    this.bins = (THOR_TONES + 2 * extra) * s.spaced;
    this.inlv = new Interleaver(4, s.depth, false);
    if (s.k15 !== this.vitK15) { this.vit = s.k15 ? new SoftViterbi(THOR_K15, THOR_K15_POLY1, THOR_K15_POLY2, 15 * 12) : new SoftViterbi(); this.vitK15 = s.k15; }
    this.nb = this.bins * PATHS;
    this.cosT = new Float64Array(N);
    this.sinT = new Float64Array(N);
    for (let m = 0; m < N; m++) { this.cosT[m] = Math.cos((2 * Math.PI * m) / N); this.sinT[m] = Math.sin((2 * Math.PI * m) / N); }
    this.re = new Float64Array(this.nb);
    this.im = new Float64Array(this.nb);
    this.zre = new Float64Array(N * PATHS);
    this.zim = new Float64Array(N * PATHS);
    this.ph = new Float64Array(PATHS);
    this.phInc = new Float64Array(PATHS);
    // tone 0 sits on bin 0 of path 0; each path is a fifth of a bin higher
    const f0 = this.center - s.bw / 2 + s.spacing / 2;
    for (let p = 0; p < PATHS; p++) this.phInc[p] = (2 * Math.PI * (f0 + (p / PATHS) * binHz)) / RATE_IN;
    this.pipe = new Float32Array(2 * N * this.nb);
    this.acc = new Float64Array(N);
    this.since = 0;
    this.off = 0;
    this.pp = 0;
    this.n = 0;
    this.clock = N;
    this.prev1 = this.prev2 = 0;
    this.sig = this.noise = this.metric = this.nSym = 0;
    this.lastC = this.lastMag = this.nowMag = this.lastDoppler = this.prevRawDoppler = 0;
    this.inlv.flush();
    this.vit.reset();
    this.pair = [];
    this.vari.reset();
    this.quality = 0;
    this.heard = false;
  }

  /** Takes audio: a sliding DFT of every tone, and a decision once a symbol. */
  push(samples: Int16Array | Float32Array) {
    const N = this.N, P = PATHS, nb = this.nb, bins = this.bins, klo = this.klo;
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let si = 0; si < samples.length; si++) {
      const x = samples[si] * scale;
      const zoff = this.n * P;
      const base = this.pp * nb;
      let peak = 0;
      for (let p = 0; p < P; p++) {
        const a = this.ph[p];
        const zr = x * Math.cos(a), zi = -x * Math.sin(a);
        this.ph[p] = a + this.phInc[p] > 2 * Math.PI ? a + this.phInc[p] - 2 * Math.PI : a + this.phInc[p];
        const dr = zr - this.zre[zoff + p], di = zi - this.zim[zoff + p];
        this.zre[zoff + p] = zr; this.zim[zoff + p] = zi;
        // X_k += (z - z_old) · e^(-j2πkn/N); the reference phase moves with n, the magnitude does not
        for (let b = 0; b < bins; b++) {
          let m = ((klo + b) * this.n) % N;
          if (m < 0) m += N;
          const c = this.cosT[m], s = this.sinT[m];
          const idx = b * P + p;
          this.re[idx] += dr * c + di * s;
          this.im[idx] += di * c - dr * s;
          const v = Math.hypot(this.re[idx], this.im[idx]);
          this.pipe[base + idx] = v;
          if (v > peak) peak = v;
        }
      }
      // how peaked the spectrum is at this point of the symbol (see timing())
      const k = (this.since + this.off) % N;
      this.acc[k] += 0.4 * (peak - this.acc[k]);
      this.since++;
      if (--this.clock <= 0) {
        this.clock += this.symExact;
        this.decide();
        this.since = 0;
      }
      this.n = (this.n + 1) % N;
      this.pp = (this.pp + 1) % (2 * N);
    }
  }

  /** A bin's magnitude `age` samples ago. */
  private mag(age: number, i: number) {
    const N2 = 2 * this.N;
    return this.pipe[(((this.pp - age) % N2 + N2) % N2) * this.nb + i];
  }

  /** Picks the symbol's tone. */
  private decide() {
    const nb = this.nb, P = PATHS;
    let avg = 0;
    for (let i = 1; i < nb - 1; i++) avg += this.mag(0, i);
    // digital silence leaves only rounding residue in the DFTs: that is no signal (see burst)
    const silent = avg / (nb - 2) < 1e-6;
    avg = Math.max(1e-10, avg / (nb - 2));
    // the strongest bin, but not the last tone again (IFK+ never repeats a tone)
    let max = 0, cur = 0;
    for (let i = 1; i < nb - 1; i++) {
      if (Math.abs(i - this.prev1) < P) continue;
      const m = this.mag(0, i);
      if (m > max) { max = m; cur = i; }
    }
    const burst = silent || max / avg < 1.2;
    // signal to noise: this tone now, against the same bin a symbol ago (another tone then)
    const s = this.mag(0, cur), n = (THOR_TONES - 1) * this.mag(this.N, cur);
    // averages that settle fast at first, then as fldigi's (sig: 4 up, 20 down; noise: 64)
    this.nSym = Math.min(64, this.nSym + 1);
    this.sig += (s - this.sig) / Math.min(this.nSym, s > this.sig ? 4 : 20);
    this.noise += (n - this.noise) / this.nSym;
    const s2n = this.noise > 0 ? 20 * Math.log10(this.sig / this.noise) : 0;
    this.metric = Math.max(0, Math.min(100, 6 * (s2n + 18.4)));
    this.quality = this.metric / 100;

    this.quietRun = burst ? this.quietRun + 1 : 0;
    this.softSymbol(cur, burst, silent);
    this.timing(burst);
    this.prev2 = this.prev1;
    this.prev1 = cur;
  }

  /** The step from the last tone as four soft bits, for the interleaver. */
  private softSymbol(cur: number, burst: boolean, silent = false) {
    const P = PATHS, sp = this.shape.spaced;
    const diff = cur - this.prev1;
    let c = Math.floor(diff / P / sp + 0.5);
    const outOfRange = c < -16 || c === 0 || c === 1 || c > 17;
    c -= 2;
    if (c < 0) c += THOR_TONES;
    // the preamble is a run of 0 symbols, which data almost never has: start afresh at its end
    this.zeros = c === 0 && !outOfRange ? this.zeros + 1 : 0;
    if (this.zeros >= 4) { this.flush(); return; }
    // how close the step is to a whole number of tones: 1 when exact, ½ half-way
    let raw = diff % (P * sp);
    let doppler: number;
    if (raw === 0) doppler = 1;
    else {
      if (-this.prevRawDoppler === raw) { raw = 0; this.lastDoppler = 1; }
      const a = Math.abs(raw), w = P * sp;
      doppler = a <= w / 2 ? 1 - a / w : a / w;
    }
    this.prevRawDoppler = raw;
    let nextMag = 127;
    // a step out of range: this symbol is lost, and either it or the last one was wrong
    if (outOfRange) { this.lastMag /= 2; this.nowMag = 0; nextMag /= 2; }
    if (this.squelch > 0 && this.quality < this.squelch) this.nowMag = 0;
    if (burst) { this.nowMag /= 16; nextMag /= 16; }
    if (silent) { this.nowMag = 0; nextMag = 0; }   // nothing there: no say in the decoding at all
    this.lastMag *= this.lastDoppler;
    let one: number, zero: number;
    if (this.lastMag <= 0) { one = zero = 128; }
    else if (this.lastMag > 127) { one = 255; zero = 0; }
    else { one = Math.round(this.lastMag + 128); zero = Math.round(127 - this.lastMag); }
    // the last symbol is decoded now that this one shows whether it was right
    let lc = this.lastC;
    const sy = [0, 0, 0, 0];
    for (let k = 3; k >= 0; k--) { sy[k] = (lc & 1) ? one : zero; lc >>= 1; }
    this.inlv.symbols(sy);
    for (const v of sy) this.pairUp(v);
    this.lastC = c;
    this.lastMag = this.nowMag;
    this.nowMag = nextMag;
    this.lastDoppler = doppler;
  }

  private zeros = 0;
  /**
   * Symbols with no signal in a row. A bit leaves the decoder half its look-back (in symbols) after the
   * symbol it was sent in, and the interleaver spreads each symbol's bits over 3 × depth more: past the
   * look-back plus one depth into the silence, too much of what comes out was never received (the end of
   * the sender's flush, cut off: fldigi's Micro sends 4 NULs), so it is not printed.
   */
  private quietRun = 0;
  /** Symbols between hearing a character and decoding it. */
  private get delaySymbols() { return this.shape.depth + Math.floor(this.vit.delay / 2); }

  /** a transmission starts: empty the interleaver and the decoder, so nothing from before prints */
  private flush() {
    this.inlv.flush();
    this.vit.reset();
    this.pair = [];
    this.vari.reset();
    this.lastMag = 0;
    // what comes out while the decoder fills up again is noise: print from the sender's STX on
    this.waitStx = 24;
  }
  /** after a preamble: characters still to drop unless STX comes first */
  private waitStx = 0;

  /** Two soft bits make one for the Viterbi decoder; its bits make characters. */
  private pairUp(v: number) {
    this.pair.push(v);
    if (this.pair.length < 2) return;
    const [a, b] = this.pair;
    this.pair = [];
    const bit = this.vit.decode(a, b);
    if (bit < 0) return;
    const ch = this.vari.bit(bit);
    if (ch === null || ch < 0) return;
    this.char(ch);
  }

  /**
   * A received character to the screen. fldigi frames a transmission with CR STX CR … CR EOT CR: the CR
   * before STX and the CRs around EOT are dropped, so a transmission prints as a new line and the text.
   * A CR waits for the next character (CR LF is one new line), NULs (idle) print nothing.
   */
  private char(c: number) {
    if (this.quietRun > this.delaySymbols) return;
    if (this.waitStx > 0) {
      // Micro has no STX: its CR starts the text
      if (this.shape.micro && c === 13) { this.waitStx = 0; this.pendCr = true; return; }
      this.waitStx = c === 2 ? 0 : this.waitStx - 1;
      return;
    }
    if (this.squelch > 0 && this.quality < this.squelch) return;
    if (c === 0) return;
    if (c === 2) { this.pendCr = false; return; }
    if (c === 4) { this.pendCr = false; this.afterEot = true; return; }
    if (c === 13) {
      if (this.afterEot) { this.afterEot = false; return; }
      if (this.pendCr) this.out('\n');
      this.pendCr = true;
      return;
    }
    this.afterEot = false;
    if (c === 10) { this.pendCr = false; this.out('\n'); return; }
    if (this.pendCr) { this.pendCr = false; this.out('\n'); }
    if (c === 9) { this.out(' '); return; }
    if (c < 32 || c === 127) return;            // other control characters print nothing
    this.out(String.fromCharCode(c));
  }
  private pendCr = false;
  private afterEot = false;
  /** Passes a character on. */
  private out(ch: string) { this.heard = true; this.onChar(ch, this.quality); }

  /**
   * Symbol timing. A window lined up with a symbol has all its energy in one bin; one that straddles two
   * symbols splits it. So for each point of the symbol we average how high the strongest bin is, over
   * many symbols, and move the clock so the decisions fall where it is highest. (fldigi follows the last
   * tone's bin instead; that can settle half a symbol off on the preamble, where every step is the same.)
   */
  private acc = new Float64Array(1);
  private since = 0;
  private off = 0;
  /** Moves the decisions to the middle of the symbols. */
  private timing(burst: boolean) {
    const N = this.N;
    if (burst || this.quality < 0.15) return;
    let best = -1, at = 0;
    for (let i = 0; i < N; i++) if (this.acc[i] > best) { best = this.acc[i]; at = i; }
    // the peak this many samples after the last decision: the decisions should move by that much
    let e = ((at - this.off) % N + N) % N;
    if (e > N / 2) e -= N;
    const d = Math.round(Math.abs(e) > N / 8 ? 0.8 * e : 0.2 * e);
    if (!d) return;
    this.clock += d;
    this.off = ((this.off + d) % N + N) % N;
  }
}
