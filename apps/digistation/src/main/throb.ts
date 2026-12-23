/**
 * File Name throb.ts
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
 * Purpose : Throb and ThrobX modem.
 *
 * Throb and ThrobX, written out from fldigi's src/throb/throb.cxx (GPL; Dave Freese W1HKJ, ThrobX by Joe Veldhuis
 * KD8ATU, from gmfsk by Tomi Manninen OH2BNS) so they work with fldigi:
 *
 *  - Throb: 9 tones (8 Hz apart for Throb 1 and 2, 16 Hz for Throb 4); each character is one symbol, a pair of
 *    tones or a single one, from fldigi's table of 45 (capitals, figures, a few signs; ? @ - and new line
 *    after a shift symbol). ThrobX: 11 tones (7.8125 or 15.625 Hz apart), 55 characters, always a pair; its
 *    idle and space symbols swap places every time one of them is sent;
 *  - a symbol is 8192, 4096 or 2048 samples at 8 kHz (about 1, 2 or 4 symbols a second), shaped by fldigi's
 *    pulse (rising and falling over a fifth of the symbol; Throb 4: a raised cosine), the tones starting
 *    afresh each symbol;
 *  - a transmission: 4 idles, the text (idles while nothing is typed), one idle. No error correction.
 *
 * Receive (12 kHz audio): mixed down to the signal's centre and brought to 375 samples a second; each tone
 * correlated with the transmit pulse over one symbol at every sample. The two strongest are the character
 * (one, in Throb, when it is more than twice the next). The timing follows where the strongest tones peak
 * within the symbol, the AFC follows the phase turn of the strongest tone, as fldigi does.
 */

export const THROB_SPEEDS = ['THROB1', 'THROB2', 'THROB4', 'THROBX1', 'THROBX2', 'THROBX4'] as const;
/** The Throb modes. */
export type ThrobSpeed = typeof THROB_SPEEDS[number];
export const THROB_DEFAULT: ThrobSpeed = 'THROB2';
export function isThrobSpeed(s: unknown): s is ThrobSpeed { return THROB_SPEEDS.includes(s as ThrobSpeed); }

/** what the screen calls a speed: "Throb 2", "ThrobX 1" */
export function throbName(s: string) { return s.startsWith('THROBX') ? `ThrobX ${s.slice(6)}` : `Throb ${s.slice(5)}`; }

const RATE = 8000;
const NAR = [-32, -24, -16, -8, 0, 8, 16, 24, 32];
const WID = [-64, -48, -32, -16, 0, 16, 32, 48, 64];
const XNAR = [-39.0625, -31.25, -23.4375, -15.625, -7.8125, 0, 7.8125, 15.625, 23.4375, 31.25, 39.0625];
const XWID = [-78.125, -62.5, -46.875, -31.25, -15.625, 0, 15.625, 31.25, 46.875, 62.5, 78.125];

/** A mode's symbol length, tones and bandwidth; `x` is ThrobX, `full` a plain raised-cosine pulse, else one with a flat top. */
export interface ThrobShape { symlen: number; tones: readonly number[]; x: boolean; full: boolean; baud: number; spacing: number; bw: number }

/** The numbers for a mode; the default for one it does not know. */
export function throbShape(speed: string): ThrobShape {
  const s = isThrobSpeed(speed) ? speed : THROB_DEFAULT;
  const x = s.startsWith('THROBX');
  const n = Number(s.slice(x ? 6 : 5));
  const symlen = n === 1 ? 8192 : n === 2 ? 4096 : 2048;
  const tones = x ? (n === 4 ? XWID : XNAR) : (n === 4 ? WID : NAR);
  const spacing = tones[1] - tones[0];
  return { symlen, tones, x, full: n === 4, baud: RATE / symlen, spacing, bw: tones[tones.length - 1] - tones[0] + spacing };
}

/** fldigi's tone pairs (1-based) and characters; Throb: index 0 idle, 5 shift, 44 space */
const PAIRS: ReadonlyArray<readonly [number, number]> = [
  [5, 5], [4, 5], [1, 2], [1, 3], [1, 4], [4, 6], [1, 5], [1, 6], [1, 7], [3, 7], [1, 8], [2, 3], [2, 4], [2, 8], [2, 5],
  [5, 6], [2, 6], [2, 9], [3, 4], [3, 5], [1, 9], [3, 6], [8, 9], [3, 8], [3, 3], [2, 2], [1, 1], [3, 9], [4, 7], [4, 8],
  [4, 9], [5, 7], [5, 8], [5, 9], [6, 7], [6, 8], [6, 9], [7, 8], [7, 9], [8, 8], [7, 7], [6, 6], [4, 4], [9, 9], [2, 7],
];
const CHARS = '\0ABCD\0FGHIJKLMNOPQRSTUVWXYZ1234567890,.\'/)(E ';
/** ThrobX: index 0 idle and 1 space at first (they swap), 54 new line (fldigi: "completely nonstandard") */
const XPAIRS: ReadonlyArray<readonly [number, number]> = [
  [6, 11], [1, 6], [2, 6], [2, 5], [2, 7], [2, 8], [5, 6], [2, 9], [2, 10], [4, 8], [4, 6], [2, 11], [3, 4], [3, 5], [3, 6],
  [6, 9], [6, 10], [3, 7], [3, 8], [3, 9], [6, 8], [6, 7], [3, 10], [3, 11], [4, 5], [4, 7], [4, 9], [4, 10], [1, 2], [1, 3],
  [1, 4], [1, 5], [1, 7], [1, 8], [1, 9], [1, 10], [2, 3], [2, 4], [4, 11], [5, 7], [5, 8], [5, 9], [5, 10], [5, 11], [7, 8],
  [7, 9], [7, 10], [7, 11], [8, 9], [8, 10], [8, 11], [9, 10], [9, 11], [10, 11], [1, 11],
];
const XCHARS = '\0 ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890,.\'/)(#"+-;:?!@=\n';
const SHIFT = 5, SPACE = 44;

/** fldigi's pulses: rising and falling over a fifth of the symbol (Throb 1, 2), or a raised cosine (Throb 4); x in 0..1 */
function pulse(full: boolean, x: number) {
  if (full) return 0.5 * (1 - Math.cos(2 * Math.PI * x));
  if (x < 0.2) return 0.5 * (1 - Math.cos((Math.PI * x) / 0.2));
  if (x >= 0.8) return 0.5 * (1 + Math.cos((Math.PI * (x - 0.8)) / 0.2));
  return 1;
}

/** Mode and centre frequency. */
export interface ThrobParams { speed: string; centerHz: number }

/** Text to audio. */
export class ThrobModulator {
  private shape: ThrobShape;
  private center: number;
  private idleSym = 0;
  private spaceSym: number;
  private pulseTab: Float64Array;
  private out: Float32Array[] = [];
  /** Works out the pulse for this sample rate. */
  constructor(p: ThrobParams, readonly rate: number, private level = 0.5) {
    this.shape = throbShape(p.speed);
    this.center = p.centerHz;
    this.spaceSym = this.shape.x ? 1 : SPACE;
    // fldigi's pulse at its own 8 kHz, index i; at other rates, the same shape over the same time
    const n = Math.round((this.shape.symlen * rate) / RATE);
    this.pulseTab = new Float64Array(n);
    const L = this.shape.symlen, a = Math.floor(L / 5), b = Math.floor((L * 4) / 5);   // C's integer len/5, len*4/5
    for (let i = 0; i < n; i++) {
      // fldigi's mk_semi_pulse / mk_full_pulse at the 8 kHz index
      const j = (i * RATE) / rate;
      if (this.shape.full) this.pulseTab[i] = 0.5 * (1 - Math.cos((2 * Math.PI * j) / L));
      else if (j < a) this.pulseTab[i] = 0.5 * (1 - Math.cos((Math.PI * j) / (L / 5)));
      else if (j < b) this.pulseTab[i] = 1;
      else this.pulseTab[i] = 0.5 * (1 + Math.cos((Math.PI * (j - b)) / (L / 5)));
    }
  }
  /** Symbols a second. */
  get baud() { return this.shape.baud; }
  /** Changes frequency or level, from the next symbol on. */
  set(p: Partial<ThrobParams> & { level?: number }) {
    if (p.centerHz !== undefined) this.center = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
  }
  /** Gives the audio made so far. */
  private take(): Float32Array {
    const n = this.out.reduce((a, b) => a + b.length, 0), w = new Float32Array(n);
    let k = 0; for (const a of this.out) { w.set(a, k); k += a.length; }
    this.out = [];
    return w;
  }
  /** ThrobX: idle and space swap after either is sent (fldigi's flip_syms) */
  private flip() { if (this.shape.x) [this.idleSym, this.spaceSym] = [this.spaceSym, this.idleSym]; }

  /** Adds one symbol: a pulse of two tones. */
  private send(sym: number) {
    const pair = (this.shape.x ? XPAIRS : PAIRS)[sym];
    if (!pair) return;
    const f1 = this.center + this.shape.tones[pair[0] - 1], f2 = this.center + this.shape.tones[pair[1] - 1];
    const w1 = (2 * Math.PI * f1) / this.rate, w2 = (2 * Math.PI * f2) / this.rate;
    const n = this.pulseTab.length, a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = (this.level * this.pulseTab[i] * (Math.sin(w1 * i) + Math.sin(w2 * i))) / 2;
    this.out.push(a);
  }
  /** Adds one idle symbol. */
  private idleOne() { this.send(this.idleSym); this.flip(); }

  /** the start of a transmission: 4 idles (fldigi's preamble) */
  preamble(): Float32Array { for (let i = 0; i < 4; i++) this.idleOne(); return this.take(); }
  /** nothing typed: an idle */
  idle(): Float32Array { this.idleOne(); return this.take(); }
  /** text: capitals; what Throb cannot send goes as a space, as fldigi does */
  text(t: string): Float32Array {
    for (const raw of t) {
      if (raw === '\r') continue;
      if (!this.shape.x) {
        // after a shift: ? @ - and new line (fldigi's receiver shows "-" as "=": it is the same symbol)
        const shifted: Record<string, number> = { '?': 20, '@': 13, '-': 9, '=': 9, '\n': 0 };
        if (raw in shifted) { this.send(SHIFT); this.send(shifted[raw]); continue; }
      }
      const c = raw.toUpperCase();
      const set = this.shape.x ? XCHARS : CHARS;
      let sym = -1;
      for (let i = 0; i < set.length; i++) if (set[i] === c && c !== '\0') sym = i;
      if (sym === -1 || c === ' ' || (!this.shape.x && sym === SHIFT) || (this.shape.x && sym <= 1)) {
        this.send(this.spaceSym); this.flip();
        continue;
      }
      this.send(sym);
    }
    return this.take();
  }
  /** the end: one idle (fldigi), and one more so the last character is clear of the key-up */
  postamble(): Float32Array { this.send(this.idleSym); this.send(this.idleSym); return this.take(); }
}

/** Receiver settings. */
export interface ThrobDemodOptions extends ThrobParams { squelch?: number }

const RATE_IN = 12000;
/** below this quality nothing prints, whatever the squelch (noise alone stays under it) */
const FLOOR = 0.15;
/** the symbols around a character, their middle signal to noise (dB) at least this */
const GATE_DB = 4.5;
const D1 = 8, D2 = 4;            // 12000 → 1500 → 375 samples a second
const FS = RATE_IN / D1 / D2;

/** A low-pass filter of `n` taps (Blackman window); `cutoff` as a share of the sample rate. */
function lowpass(n: number, cutoff: number): Float64Array {
  const h = new Float64Array(n), m = (n - 1) / 2;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - m;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    h[i] = sinc * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1)));
    sum += h[i];
  }
  for (let i = 0; i < n; i++) h[i] /= sum;
  return h;
}
const FIR1 = lowpass(97, 160 / RATE_IN);
const FIR2 = lowpass(129, 115 / (RATE_IN / D1));

/**
 * 12 kHz audio in, characters out. `quality` 0..1 from fldigi's signal to noise (the two tones against the
 * rest, over 16 symbols); `snrDb` that in dB as fldigi shows it; `offsetHz` how far the AFC has moved.
 */
export class ThrobDemodulator {
  private shape!: ThrobShape;
  private speedName: ThrobSpeed = THROB_DEFAULT;
  private center = 1500;
  private squelch = 0;
  private afc = 0;
  private ph = 0;
  // the two decimation stages
  private b1r = new Float64Array(FIR1.length); private b1i = new Float64Array(FIR1.length); private p1 = 0; private c1 = 0;
  private b2r = new Float64Array(FIR2.length); private b2i = new Float64Array(FIR2.length); private p2 = 0; private c2 = 0;
  // the last symbol of baseband at 375 a second
  private L = 0;
  private rr!: Float64Array; private ri!: Float64Array; private rp = 0;
  private refR!: Float64Array[]; private refI!: Float64Array[];
  private acc!: Float64Array;    // how strong the best tones are at each point of the symbol
  private n = 0;                 // samples since start, mod L
  private off = 0;               // where in the symbol we decide
  private filled = 0;
  private syms = 0;
  private wait = 0;
  private held: { t1: number; t2: number; r: number; afc: number }[] = [];
  private clear = false;
  private locked = false;
  private goodRun = 0;
  private peak = 0;              // the strongest tone lately (falls away over some symbols)
  private lastAbs: number | null = null;   // the last tuning the preamble search found              // samples to the next decision              // symbols decided since the start
  private lastZ: [number, number][] = [];
  private ratios: number[] = [];
  private shift = false;
  private lastChar = '\0';
  quality = 0;
  snrDb = 0;
  heard = false;

  constructor(o: ThrobDemodOptions, private onChar: (ch: string, quality: number) => void) { this.set(o); }

  /** How far the AFC has moved from the set frequency. */
  get offsetHz() { return this.afc; }

  /** Changes settings; a new mode or frequency starts the receiver over. */
  set(o: Partial<ThrobDemodOptions>) {
    if (o.squelch !== undefined) this.squelch = o.squelch;
    const speed = o.speed ?? this.speedName, center = o.centerHz ?? this.center;
    if (speed !== this.speedName || center !== this.center || !this.shape) {
      this.speedName = isThrobSpeed(speed) ? speed : THROB_DEFAULT;
      this.center = center;
      this.init();
    }
  }
  /** start afresh (after we have sent) */
  reset() { this.init(); }

  /** Sets up the reference tones and buffers for the mode. */
  private init() {
    const s = this.shape = throbShape(this.speedName);
    const L = this.L = Math.round((s.symlen * FS) / RATE);
    this.rr = new Float64Array(L); this.ri = new Float64Array(L); this.rp = 0;
    this.refR = []; this.refI = [];
    for (const f of s.tones) {
      const r = new Float64Array(L), im = new Float64Array(L);
      for (let k = 0; k < L; k++) {
        const p = pulse(s.full, k / L), a = (-2 * Math.PI * f * k) / FS;
        r[k] = p * Math.cos(a); im[k] = p * Math.sin(a);
      }
      this.refR.push(r); this.refI.push(im);
    }
    this.acc = new Float64Array(L);
    this.n = this.off = this.filled = this.syms = 0;
    this.wait = L;
    this.afc = 0;
    this.lastZ = s.tones.map(() => [0, 0]);
    this.ratios = [];
    this.held = [];
    this.clear = false;
    this.locked = false;
    this.goodRun = 0;
    this.peak = 0;
    this.lastAbs = null;
    this.shift = false;
    this.lastChar = '\0';
    this.quality = this.snrDb = 0;
    this.heard = false;
  }

  /** Takes audio, mixed down to 0 Hz and thinned. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let si = 0; si < samples.length; si++) {
      const x = samples[si] * scale;
      // mix the signal's centre down to 0 Hz
      const zr = x * Math.cos(this.ph), zi = -x * Math.sin(this.ph);
      this.ph += (2 * Math.PI * (this.center + this.afc)) / RATE_IN;
      if (this.ph > 2 * Math.PI) this.ph -= 2 * Math.PI;
      this.b1r[this.p1] = zr; this.b1i[this.p1] = zi; this.p1 = (this.p1 + 1) % FIR1.length;
      if (++this.c1 < D1) continue;
      this.c1 = 0;
      let ar = 0, ai = 0;
      for (let k = 0, p = this.p1; k < FIR1.length; k++, p = (p + 1) % FIR1.length) { ar += FIR1[k] * this.b1r[p]; ai += FIR1[k] * this.b1i[p]; }
      this.b2r[this.p2] = ar; this.b2i[this.p2] = ai; this.p2 = (this.p2 + 1) % FIR2.length;
      if (++this.c2 < D2) continue;
      this.c2 = 0;
      let br = 0, bi = 0;
      for (let k = 0, p = this.p2; k < FIR2.length; k++, p = (p + 1) % FIR2.length) { br += FIR2[k] * this.b2r[p]; bi += FIR2[k] * this.b2i[p]; }
      this.sample(br, bi);
    }
  }

  /** one baseband sample at 375 a second */
  private sample(xr: number, xi: number) {
    const L = this.L, T = this.shape.tones.length;
    this.rr[this.rp] = xr; this.ri[this.rp] = xi; this.rp = (this.rp + 1) % L;
    if (this.filled < L) { this.filled++; this.n = (this.n + 1) % L; return; }
    // each tone against the pulse over the last symbol (the oldest sample first)
    const mags = new Float64Array(T), zs: [number, number][] = [];
    for (let t = 0; t < T; t++) {
      const fr = this.refR[t], fi = this.refI[t];
      let sr = 0, s_i = 0;
      for (let k = 0, p = this.rp; k < L; k++, p = (p + 1) % L) {
        const a = this.rr[p], b = this.ri[p];
        sr += a * fr[k] - b * fi[k]; s_i += a * fi[k] + b * fr[k];
      }
      mags[t] = Math.hypot(sr, s_i);
      zs.push([sr, s_i]);
    }
    let t1 = 0; for (let t = 1; t < T; t++) if (mags[t] > mags[t1]) t1 = t;
    let t2 = t1 === 0 ? 1 : 0; for (let t = 0; t < T; t++) if (t !== t1 && mags[t] > mags[t2]) t2 = t;
    // timing: how strong the best tones are here, at this point of the symbol, averaged over symbols
    const k = this.n;
    this.acc[k] += Math.max(0.3, 1 / (this.syms + 1)) * (mags[t1] + mags[t2] - this.acc[k]);
    if (--this.wait <= 0) { this.off = k; this.decide(mags, zs, t1, t2); }
    this.lastZ = zs;
    this.n = (this.n + 1) % L;
  }

  /** One symbol: AFC, then the character for the two strongest tones. */
  private decide(mags: Float64Array, zs: [number, number][], max1: number, max2: number) {
    const L = this.L, T = this.shape.tones.length, x = this.shape.x;
    // the AFC, as fldigi: how fast the strongest tone's correlation turns from one sample to the next. It runs on
    // any symbol whose strongest tone stands clear of the rest (noise alone seldom does), pulling hard until
    // the copy is good, so a signal tuned a few Hz off is found
    let rest = 0; for (let t = 0; t < T; t++) if (t !== max1 && t !== max2) rest += mags[t] / (T - 2);
    const acquired = this.preambleTone(mags[max1]);
    if (this.locked && mags[max1] > 1e-4 && mags[max1] > 4 * rest) {
      const [ar, ai] = this.lastZ[max1], [br, bi] = zs[max1];
      const turn = Math.atan2(bi * ar - br * ai, br * ar + bi * ai);
      const err = (turn * FS) / (2 * Math.PI) - this.shape.tones[max1];
      const lim = this.shape.spacing * 1.5;
      this.afc = Math.max(-lim, Math.min(lim, this.afc + err / (T - 1)));
    } else if (acquired !== null) {
      const lim = this.shape.spacing * 1.5;
      this.afc = Math.max(-lim, Math.min(lim, this.afc + acquired));
    }
    let tone1 = max1, tone2 = max2;
    if (!x && mags[max1] > mags[max2] * 2) tone2 = tone1;   // a single tone (Throb only)
    if (tone1 > tone2) [tone1, tone2] = [tone2, tone1];
    // signal to noise as fldigi: the tones sent against the others, over 16 symbols
    let sig = 0, noise = 0;
    for (let t = 0; t < T; t++) {
      if (t === tone1 || t === tone2) sig += mags[t] / 2;
      else noise += mags[t] / (T - 2);
    }
    if (tone1 === tone2) sig *= 2;
    // a symbol far weaker than the signal was (its fading tail, or silence) counts as no signal
    this.peak = Math.max(mags[max1], this.peak * 0.9);
    this.ratios.push(mags[max1] < 0.05 * this.peak ? 1 : sig / (noise + 1e-9));
    if (this.ratios.length > 16) this.ratios.shift();
    const ratio = this.ratios.reduce((a, b) => a + b, 0) / this.ratios.length;
    this.snrDb = Math.max(0, 10 * Math.log10(ratio) - 3);
    // quality from the last 4 symbols, so it rises and falls with the signal: on noise alone the two strongest
    // tones stand 2 to 4 dB above the rest, a signal that copies from about 5 dB
    const last = this.ratios.slice(-4), short = 10 * Math.log10(last.reduce((a, b) => a + b, 0) / last.length + 1e-12);
    this.quality = Math.max(0, Math.min(1, (short - 4) / 6));
    // locked on from the first good copy until 16 symbols with no signal
    if (this.quality >= 0.5) { if (++this.goodRun >= 6) this.locked = true; } else this.goodRun = 0;
    if (this.ratios.length >= 16 && this.snrDb < 1) this.locked = false;
    // each character waits two symbols: it prints when most of the symbols around it (one before, two after)
    // are clear, so the end of a transmission leaves no stray characters
    this.held.push({ t1: tone1, t2: tone2, r: this.ratios[this.ratios.length - 1], afc: this.afc });
    if (this.held.length > 4) this.held.shift();
    if (this.held.length >= 3) {
      const h = this.held[this.held.length - 3];
      const rs = this.held.map(e => e.r).sort((a, b) => a - b);
      // and not while the AFC is still pulling in (the tones then fall between the receiver's)
      const moved = Math.abs(this.held[this.held.length - 1].afc - this.held[0].afc);
      this.clear = 10 * Math.log10((rs[rs.length >> 1] + rs[(rs.length - 1) >> 1]) / 2 + 1e-12) >= GATE_DB && moved < this.shape.spacing / 8;
      this.decode(h.t1, h.t2);
    }
    // move the decisions towards where the tones peak within the symbol
    let best = 0; for (let i = 1; i < L; i++) if (this.acc[i] > this.acc[best]) best = i;
    let e = ((best - this.off) % L + L) % L;
    if (e >= L / 2) e -= L;
    // the first symbols (the preamble): straight to the peak; then follow it gently
    const d = Math.round(this.syms < 4 ? e : Math.abs(e) > L / 8 ? 0.6 * e : 0.3 * e);
    this.syms++;
    this.off = ((this.off + d) % L + L) % L;
    // the next decision one symbol on, moved by the correction (so a symbol is never decided twice)
    this.wait = L + d;
  }

  /**
   * Both preambles have a tone at the centre (Throb: idles of that tone alone; ThrobX: idles and spaces that
   * alternate, each a pair with it). Until locked on, the receiver looks for that tone up to 3/4 of a tone
   * spacing either side, where the tones are too close for the correlation to tell how far off it is tuned;
   * two symbols in a row that agree give the tuning error straight away.
   */
  private preambleTone(strongest: number): number | null {
    if (this.locked) return null;
    const L = this.L, s = this.shape.spacing, steps = 12;
    let best = 0, bestF = 0, bestJ = 0;
    for (let j = -steps; j <= steps; j++) {
      const f = (0.75 * s * j) / steps;
      let zr = 0, zi = 0;
      for (let k = 0, p = this.rp; k < L; k++, p = (p + 1) % L) {
        const w = pulse(this.shape.full, k / L), a = (-2 * Math.PI * f * k) / FS, c = Math.cos(a), sn = Math.sin(a);
        zr += w * (this.rr[p] * c - this.ri[p] * sn); zi += w * (this.rr[p] * sn + this.ri[p] * c);
      }
      const m = Math.hypot(zr, zi);
      if (m > best) { best = m; bestF = f; bestJ = j; }
    }
    // a peak at the edge of the search is a neighbouring tone, not the centre one; and a centre tone is about
    // as strong as the strongest of the tones (weaker, it is only the skirt of another)
    if (Math.abs(bestJ) >= steps || best < 0.7 * strongest) { this.lastAbs = null; return null; }
    const abs = this.afc + bestF, prev = this.lastAbs;
    this.lastAbs = abs;
    if (best < 1e-4 || prev === null || Math.abs(abs - prev) > s / 8) return null;
    return bestF;
  }

  /** fldigi's decodechar */
  private decode(tone1: number, tone2: number) {
    if (!this.shape.x) {
      if (this.shift) {
        this.shift = false;
        const s = tone1 === 0 && tone2 === 8 ? '?' : tone1 === 1 && tone2 === 7 ? '@' : tone1 === 2 && tone2 === 6 ? '-' : tone1 === 4 && tone2 === 4 ? '\n' : '';
        if (s) this.show(s);
        return;
      }
      if (tone1 === 3 && tone2 === 5) { this.shift = true; return; }
      const i = PAIRS.findIndex(([a, b]) => a === tone1 + 1 && b === tone2 + 1);
      if (i >= 0 && CHARS[i] !== '\0') this.show(CHARS[i]);
      return;
    }
    const i = XPAIRS.findIndex(([a, b]) => a === tone1 + 1 && b === tone2 + 1);
    if (i < 0) return;
    if (i <= 1) {
      // idle and space (they swap): one space after a character, nothing more
      if (this.lastChar !== '\0' && this.lastChar !== ' ') { this.show(' '); this.lastChar = ' '; }
      else this.lastChar = '\0';
      return;
    }
    this.show(XCHARS[i]);
    this.lastChar = XCHARS[i];
  }

  /** Passes a character on when the signal is good enough. */
  private show(c: string) {
    if (!this.clear || this.quality < Math.max(FLOOR, this.squelch)) return;
    this.heard = true;
    this.onChar(c, this.quality);
  }
}
