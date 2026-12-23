/**
 * File Name mt63.ts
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
 * Purpose : MT63 modem.
 *
 * MT63 (Pawel Jalocha SP9VRC's 64-carrier keyboard mode), written out from fldigi's src/mt63/mt63base.cxx,
 * dsp.cxx, symbol.dat, mt63intl.dat and mt63.cxx (GPL) so it works with fldigi:
 *
 *  - 64 carriers spaced bandwidth / 64 apart (MT63-500: 7.8 Hz, 1000: 15.6 Hz, 2000: 31.3 Hz), differential
 *    BPSK, 5, 10 or 20 symbols a second; each character (7 bits) is one of 128 Walsh codes 64 bits long,
 *    one bit per carrier, spread over 32 (short) or 64 (long interleave) symbols;
 *  - fldigi's modem runs at 8 kHz: the signal is made at a lower rate as complex baseband (an FFT of 512 with
 *    a special symbol shape), then filtered up to 8 kHz. We run the same at 8 kHz and resample to
 *    48 kHz (transmit) and from 12 kHz (receive);
 *  - a transmission: NULs to fill the interleaver, the text, NULs while waiting, NULs that push the last
 *    text through the other side's deinterleaver, then a "jam" symbol (random phases) that drops the
 *    other side's lock at once. Text is 7-bit ASCII (fldigi's default, no 8-bit escape).
 *
 * Receive: fldigi's time/frequency synchroniser (four FFTs per symbol, the carriers' phase steps
 * correlated over 16 symbols), differential demodulation of 80 carriers (8 either side spare: the FEC
 * finds which 64 are the signal) and the Walsh decoder, which also gives the signal-to-noise figure.
 */

// ---------------------------------------------------------------------------------------------
// speeds

export const MT63_SPEEDS = ['MT63-500S', 'MT63-500L', 'MT63-1KS', 'MT63-1KL', 'MT63-2KS', 'MT63-2KL'] as const;
/** A mode by name. */
export type Mt63Speed = typeof MT63_SPEEDS[number];
export const MT63_DEFAULT: Mt63Speed = 'MT63-1KL';
export function isMt63Speed(s: unknown): s is Mt63Speed { return MT63_SPEEDS.includes(s as Mt63Speed); }

const SYMBOL_LEN = 512;      // FFT length and symbol shape length
const SYMBOL_SEPAR = 200;    // samples between symbols on a carrier (at the decimated rate)
const CARR_SEPAR = 4;        // carriers are 4 FFT bins apart
const CARRIERS = 64;
const MASK = SYMBOL_LEN - 1;
const RATE = 8000;

/** bandwidth (Hz), long interleave and one symbol (ms) of a speed */
export function mt63Shape(speed: string): { bw: 500 | 1000 | 2000; long: boolean; symbolMs: number } {
  const bw = speed.startsWith('MT63-500') ? 500 : speed.startsWith('MT63-2K') ? 2000 : 1000;
  // decimated rate = bw × 2: 200 samples there are one symbol
  return { bw, long: speed.endsWith('L'), symbolMs: (SYMBOL_SEPAR * 1000) / (2 * bw) };
}
/** fldigi's default place for MT63: the lowest carrier at 500 Hz */
export function mt63DefaultHz(speed: string) { return 500 + mt63Shape(speed).bw / 2; }
/** The mode's name for people: "MT63-1000 long". */
export function mt63Name(s: string) {
  const m = /^MT63-(500|1K|2K)([SL])$/.exec(s);
  return m ? `MT63-${m[1] === '500' ? '500' : m[1] === '1K' ? '1000' : '2000'} ${m[2] === 'L' ? 'long' : 'short'}` : s;
}

// ---------------------------------------------------------------------------------------------
// fldigi's tables (symbol.dat, mt63intl.dat)

/** fldigi's symbol shape (symbol.dat), which is symmetric: the first half and the middle */
const SHAPE_HALF = [
  0, .00000665, .00002657, .00005975, .00010613, .00016562, .0002381, .00032341, .00042134, .00053162, .00065389, .00078773,
  .00093261, .00108789, .00125283, .00142653, .00160798, .00179599, .00198926, .00218628, .00238542, .00258487, .00278264, .00297662,
  .00316452, .00334394, .00351232, .00366701, .00380526, .00392424, .00402109, .00409288, .00413671, .00414969, .00412898, .00407182,
  .00397555, .00383764, .00365574, .00342767, .00315145, .00282534, .00244787, .00201781, .00153424, .00099653, .00040435, -.00024231,
  -.00094314, -.00169753, -.00250453, -.00336293, -.00427118, -.00522749, -.00622977, -.00727569, -.00836272, -.00948809, -.01064886, -.01184193,
  -.01306405, -.01431189, -.01558198, -.01687083, -.01817486, -.01949051, -.02081416, -.02214223, -.02347113, -.02479733, -.02611728, -.02742752,
  -.02872457, -.03000504, -.03126551, -.03250262, -.03371298, -.0348932, -.03603988, -.03714954, -.03821868, -.03924367, -.04022079, -.0411462,
  -.04201589, -.0428257, -.04357126, -.04424801, -.04485118, -.04537575, -.04581648, -.04616787, -.04642421, -.04657955, -.04662769, -.04656225,
  -.04637665, -.04606414, -.04561786, -.04503082, -.04429599, -.04340631, -.04235475, -.04113436, -.03973834, -.03816006, -.03639316, -.03443155,
  -.03226956, -.02990192, -.02732385, -.02453112, -.02152012, -.01828789, -.01483216, -.01115146, -.00724508, -.00311317, .00124328, .00582236,
  .01062127, .01563627, .02086273, .02629504, .03192674, .03775043, .04375787, .04993995, .05628681, .0627878, .06943159, .07620621,
  .08309914, .09009732, .0971873, .10435526, .11158715, .1188687, .1261856, .13352351, .14086819, .14820561, .15552198, .16280389,
  .17003841, .17721311, .1843162, .19133661, .19826401, .20508896, .21180289, .21839823, .22486845, .23120806, .2374127, .24347919,
  .24940549, .25519079, .26083547, .26634116, .27171067, .27694807, .28205857, .2870486, .29192571, .29669855, .30137684, .3059713,
  .31049362, .31495636, .31937292, .32375741, .32812465, .33249001, .33686936, .34127898, .34573545, .35025554, .35485613, .35955412,
  .36436627, .36930915, .37439902, .3796517, .3850825, .39070609, .39653642, .40258662, .4088689, .41539446, .42217341, .4292147,
  .43652603, .44411383, .45198311, .46013753, .46857925, .47730896, .48632585, .49562756, .50521021, .5150684, .5251952, .5355822,
  .5462195, .55709582, .56819849, .57951351, .59102568, .6027186, .61457478, .62657574, .6387021, .65093366, .66324951, .67562817,
  .68804763, .70048553, .71291922, .7253259, .73768272, .74996688, .76215572, .77422687, .78615828, .79792836, .80951602, .82090079,
  .83206287, .84298315, .85364335, .86402598, .87411443, .88389296, .89334677, .90246195, .91122553, .91962547, .92765062, .93529073,
  .94253642, .94937916, .95581122, .96182562, .96741616, .97257728, .9773041, .98159233, .98543825, .98883864, .99179079, .99429241,
  .99634163, .99793696, .99907728, .99976178, .99999,
];
const SHAPE = new Float64Array(SYMBOL_LEN);
/** the whole symbol shape (for tests) */
export const MT63_SHAPE: Readonly<Float64Array> = SHAPE;
for (let i = 0; i <= 256; i++) { SHAPE[i] = SHAPE_HALF[i]; if (i > 0 && i < 256) SHAPE[SYMBOL_LEN - i] = SHAPE_HALF[i]; }

const SHORT_INTLV = Array.from({ length: 64 }, (_, i) => 4 + (i & 3));
const LONG_INTLV = Array.from({ length: 64 }, (_, i) => (i + 1) & 63);

// ---------------------------------------------------------------------------------------------
// fldigi's dsp.cxx pieces

/** fldigi's radix-2 FFT (dsp_r2FFT): input in bit-reversed order, twiddles e^(+j2πk/N) used conjugated */
class Fft {
  readonly bitRev = new Int32Array(SYMBOL_LEN);
  readonly twR = new Float64Array(SYMBOL_LEN);
  readonly twI = new Float64Array(SYMBOL_LEN);
  /** Tables for the one size used here, 512. */
  constructor() {
    const N = SYMBOL_LEN;
    for (let i = 0; i < N; i++) { this.twR[i] = Math.cos((2 * Math.PI * i) / N); this.twI[i] = Math.sin((2 * Math.PI * i) / N); }
    for (let i = 0; i < N; i++) {
      let r = 0;
      for (let mask = N >> 1, rm = 1; mask; mask >>= 1, rm <<= 1) if (i & mask) r |= rm;
      this.bitRev[i] = r;
    }
  }
  /** The transform in place at offset `o`. The input must already be in bit-reversed order. */
  core(re: Float64Array, im: Float64Array, o = 0) {
    const N = SYMBOL_LEN, half = N >> 1;
    for (let b = o; b < o + N; b += 2) {
      const r1 = re[b + 1], i1 = im[b + 1];
      re[b + 1] = re[b] - r1; im[b + 1] = im[b] - i1;
      re[b] += r1; im[b] += i1;
    }
    for (let groups = half >> 1, ghs = 2; groups; groups >>= 1, ghs <<= 1) {
      let bf = o;
      for (let g = 0; g < groups; g++, bf += ghs) {
        for (let t = 0; t < half; t += groups, bf++) {
          const wr = this.twR[t], wi = this.twI[t];
          const x1r = re[bf + ghs], x1i = im[bf + ghs];
          const xr = x1r * wr + x1i * wi, xi = -x1r * wi + x1i * wr;
          re[bf + ghs] = re[bf] - xr; im[bf + ghs] = im[bf] - xi;
          re[bf] += xr; im[bf] += xi;
        }
      }
    }
  }
}
export const MT63_FFT = new Fft();
const FFT = MT63_FFT;

/** Walsh transform in place: 64 carriers to 64 codes (receive). */
function walsh(d: Float64Array) {
  for (let step = 1; step < d.length; step *= 2)
    for (let p = 0; p < d.length; p += 2 * step)
      for (let q = p; q - p < step; q++) { const a = d[q], b = d[q + step]; d[q] = a + b; d[q + step] = b - a; }
}
/** The inverse: a code to 64 carriers (transmit). */
function walshInv(d: Float64Array) {
  for (let step = d.length >> 1; step; step >>= 1)
    for (let p = 0; p < d.length; p += 2 * step)
      for (let q = p; q - p < step; q++) { const a = d[q], b = d[q + step]; d[q] = a - b; d[q + step] = a + b; }
}

const blackman3 = (ph: number) => 0.35875 + 0.48829 * Math.cos(ph) + 0.14128 * Math.cos(2 * ph) + 0.01168 * Math.cos(3 * ph);
/** the I and Q FIR shapes of fldigi's band filter (dspWinFirI, WinFirQ) */
function bandShapes(lo: number, hi: number, len: number) {
  const I = new Float64Array(len), Q = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    const t = i + 1 - len / 2, w = blackman3((2 * Math.PI * t) / len);
    I[i] = ((t === 0 ? hi - lo : (Math.sin(hi * t) - Math.sin(lo * t)) / t) * w) / Math.PI;
    Q[i] = (-(t === 0 ? 0 : (-Math.cos(hi * t) + Math.cos(lo * t)) / t) * w) / Math.PI;
  }
  return { I, Q };
}
/** fldigi's filter edges: 1.5 × the bandwidth round the centre, inside 100 … 4000 Hz, as radians at 8 kHz */
function omegas(freq: number, bw: number) {
  const hbw = (1.5 * bw) / 2;
  return { lo: (Math.max(100, freq - hbw) * Math.PI) / 4000, hi: (Math.min(4000, freq + hbw) * Math.PI) / 4000 };
}
/** a two-stage low-pass integrator (dspLowPass2); its state is [mid, out] at st[k], st[k + 1] */
function lp2(inp: number, st: Float64Array, k: number, w1: number, w2: number, w5: number) {
  const sum = st[k] + st[k + 1], diff = st[k] - st[k + 1];
  st[k] += w2 * inp - w1 * sum;
  st[k + 1] += w5 * diff;
}

/** real 8 kHz audio → complex, band-filtered and decimated (dspQuadrSplit) */
class QuadrSplit {
  private tap: number[] = [];
  constructor(private I: Float64Array, private Q: Float64Array, private rate: number) {}
  /** Real audio to complex baseband at the lower rate; what is left over waits for the next call. */
  process(x: ArrayLike<number>, outR: number[], outI: number[]) {
    for (let i = 0; i < x.length; i++) this.tap.push(x[i]);
    const len = this.I.length, l = this.tap.length - len;
    let i = 0;
    for (; i < l; i += this.rate) {
      let sr = 0, si = 0;
      for (let t = 0; t < len; t++) { const v = this.tap[i + t]; sr += v * this.I[t]; si += v * this.Q[t]; }
      outR.push(sr); outI.push(si);
    }
    this.tap.splice(0, i);
  }
}
/** complex baseband → real 8 kHz audio, interpolated and filtered (dspQuadrComb) */
class QuadrComb {
  private tap: Float64Array;
  private ptr = 0;
  constructor(private I: Float64Array, private Q: Float64Array, private rate: number) { this.tap = new Float64Array(I.length); }
  /** Complex baseband to real audio, `rate` samples for each. */
  process(re: ArrayLike<number>, im: ArrayLike<number>, out: number[]) {
    const len = this.I.length;
    for (let i = 0; i < re.length; i++) {
      const a = re[i], b = im[i];
      for (let r = 0, t = this.ptr; r < len; r++, t = t + 1 === len ? 0 : t + 1) this.tap[t] += a * this.I[r] + b * this.Q[r];
      for (let r = 0; r < this.rate; r++) { out.push(this.tap[this.ptr]); this.tap[this.ptr] = 0; this.ptr = this.ptr + 1 === len ? 0 : this.ptr + 1; }
    }
  }
}
/** overlap-add of windowed IFFT blocks (dspCmpxOverlapWindow): each block of 512 gives 100 samples */
class OverlapWindow {
  private bR = new Float64Array(SYMBOL_LEN);
  private bI = new Float64Array(SYMBOL_LEN);
  constructor(private dist: number) {}
  /** Adds one shaped symbol to what overlaps from the last one, and puts out what is finished. */
  block(re: Float64Array, im: Float64Array, o: number, outR: number[], outI: number[]) {
    const L = SYMBOL_LEN, D = this.dist;
    let i = 0;
    for (; i < D; i++) { outR.push(this.bR[i] + re[o + i] * SHAPE[i]); outI.push(this.bI[i] + im[o + i] * SHAPE[i]); }
    for (; i < L - D; i++) { this.bR[i - D] = this.bR[i] + re[o + i] * SHAPE[i]; this.bI[i - D] = this.bI[i] + im[o + i] * SHAPE[i]; }
    for (; i < L; i++) { this.bR[i - D] = re[o + i] * SHAPE[i]; this.bI[i - D] = im[o + i] * SHAPE[i]; }
  }
  /** Puts out what overlaps, with no new symbol. */
  silence(slides: number, outR: number[], outI: number[]) {
    const D = this.dist;
    for (let s = 0; s < slides; s++) {
      for (let i = 0; i < D; i++) { outR.push(this.bR[i]); outI.push(this.bI[i]); }
      // fldigi moves the buffer down and leaves its top as it was
      this.bR.copyWithin(0, D); this.bI.copyWithin(0, D);
    }
  }
}

/** a small repeatable random source (fldigi uses rand() for the interleaver fill and the jam) */
export function mt63Random(seed = 12345) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 16; }

// ---------------------------------------------------------------------------------------------
// character coder

/** MT63encoder: a 7-bit character → a Walsh code of 64 bits, interleaved over 32 or 64 symbols */
export class Mt63Encoder {
  readonly out = new Uint8Array(CARRIERS);
  private pipe: Uint8Array;
  private patt = new Int32Array(CARRIERS);
  private ptr = 0;
  private size: number;
  private w = new Float64Array(CARRIERS);
  /** Without `rnd` the interleaver starts empty, with it filled with random bits as fldigi does. */
  constructor(intlv: number, pattern: number[], rnd: (() => number) | null) {
    this.size = intlv * CARRIERS;
    this.pipe = new Uint8Array(this.size);
    if (rnd) for (let i = 0; i < this.size; i++) this.pipe[i] = rnd() & 1;
    for (let p = 0, i = 0; i < CARRIERS; i++) { this.patt[i] = p * CARRIERS; p += pattern[i]; if (p >= intlv) p -= intlv; }
  }
  /** One character: its Walsh code goes into the interleaver, and `out` gets this symbol's 64 bits. */
  process(code: number) {
    code &= 2 * CARRIERS - 1;
    const w = this.w;
    w.fill(0);
    if (code < CARRIERS) w[code] = 1; else w[code - CARRIERS] = -1;
    walshInv(w);
    for (let i = 0; i < CARRIERS; i++) this.pipe[this.ptr + i] = w[i] < 0 ? 1 : 0;
    for (let i = 0; i < CARRIERS; i++) {
      let k = this.ptr + this.patt[i];
      if (k >= this.size) k -= this.size;
      this.out[i] = this.pipe[k + i];
    }
    this.ptr += CARRIERS;
    if (this.ptr >= this.size) this.ptr -= this.size;
  }
}

/** MT63decoder: deinterleave, Walsh-decode at 17 carrier offsets, keep the offset with the best signal-to-noise */
export class Mt63Decoder {
  output = 0;
  snr = 0;
  /** this character's own signal-to-noise (not averaged) */
  charSnr = 0;
  carrOfs = 0;
  private scanLen: number;
  private scanSize: number;
  private w1: number;
  private w2: number;
  private w5: number;
  private decodePipe: Int32Array;
  private snrPipe: Float64Array;
  private decodePtr = 0;
  private patt = new Int32Array(CARRIERS);
  private pipe: Float64Array;
  private ptr = 0;
  private size: number;
  private w = new Float64Array(CARRIERS);
  private snrLp: Float64Array;
  /**
   * `margin` carriers more on each side are decoded too, to find the right frequency offset; `integ` is the averaging
   * in symbols.
   */
  constructor(intlv: number, pattern: number[], margin: number, integ: number) {
    this.scanLen = 2 * margin + 1;
    this.scanSize = CARRIERS + 2 * margin;
    this.w1 = 1 / integ; this.w2 = 2 / integ; this.w5 = 5 / integ;
    this.decodePipe = new Int32Array((integ >> 1) * this.scanLen);
    this.snrPipe = new Float64Array(this.decodePipe.length);
    for (let p = 0, i = 0; i < CARRIERS; i++) { this.patt[i] = p * this.scanSize; p += pattern[i]; if (p >= intlv) p -= intlv; }
    this.size = (intlv + 1) * this.scanSize;
    this.pipe = new Float64Array(this.size);
    this.snrLp = new Float64Array(2 * this.scanLen);
  }
  /** One symbol's carriers: decodes a character at every offset and picks the best one. */
  process(data: Float64Array) {
    const S = this.scanSize, w = this.w;
    this.pipe.set(data.subarray(0, S), this.ptr);
    for (let s = 0; s < this.scanLen; s++) {
      for (let i = 0; i < CARRIERS; i++) {
        let k = this.ptr - S - this.patt[i];
        if (k < 0) k += this.size;
        if ((s & 1) && (i & 1)) { k += S; if (k >= this.size) k -= this.size; }
        w[i] = this.pipe[k + s + i];
      }
      walsh(w);
      let min = w[0], minPos = 0, max = w[0], maxPos = 0;
      for (let i = 1; i < CARRIERS; i++) { if (w[i] < min) { min = w[i]; minPos = i; } if (w[i] > max) { max = w[i]; maxPos = i; } }
      let code: number, sig: number;
      if (Math.abs(max) > Math.abs(min)) { code = maxPos + CARRIERS; sig = Math.abs(max); w[maxPos] = 0; } else { code = minPos; sig = Math.abs(min); w[minPos] = 0; }
      let pw = 0;
      for (let i = 0; i < CARRIERS; i++) pw += w[i] * w[i];
      const noise = Math.sqrt(pw / CARRIERS);
      const snr = noise > 0 ? sig / noise : 0;
      lp2(snr, this.snrLp, 2 * s, this.w1, this.w2, this.w5);
      this.snrPipe[this.decodePtr + s] = snr;
      this.decodePipe[this.decodePtr + s] = code;
    }
    this.ptr += S;
    if (this.ptr >= this.size) this.ptr = 0;
    this.decodePtr += this.scanLen;
    if (this.decodePtr >= this.decodePipe.length) this.decodePtr = 0;
    let max = this.snrLp[1], maxPos = 0;
    for (let s = 1; s < this.scanLen; s++) if (this.snrLp[2 * s + 1] > max) { max = this.snrLp[2 * s + 1]; maxPos = s; }
    this.output = this.decodePipe[this.decodePtr + maxPos];
    this.charSnr = this.snrPipe[this.decodePtr + maxPos];
    this.snr = max;
    this.carrOfs = maxPos - ((this.scanLen - 1) >> 1);
  }
}

// ---------------------------------------------------------------------------------------------
// transmitter and receiver at 8 kHz

/** the first carrier's FFT bin, the band filter's length and the decimation of a bandwidth */
export function mt63Layout(freq: number, bw: number) {
  switch (bw) {
    case 500: return { first: Math.floor(((freq - bw / 2) * 256) / 500 + 0.5), aliasLen: 128, decim: 8 };
    case 2000: return { first: Math.floor(((freq - bw / 2) * 64) / 500 + 0.5), aliasLen: 64, decim: 2 };
    default: return { first: Math.floor(((freq - bw / 2) * 128) / 500 + 0.5), aliasLen: 64, decim: 4 };
  }
}

/** MT63tx: each call gives one symbol of 8 kHz audio (not yet scaled to full level) */
export class Mt63Tx {
  readonly interleave: number;
  private first: number;
  private enc: Mt63Encoder;
  private vect = new Int32Array(CARRIERS);
  private corr = new Int32Array(CARRIERS);
  private win = new OverlapWindow(SYMBOL_SEPAR / 2);
  private comb: QuadrComb;
  private wbR = new Float64Array(2 * SYMBOL_LEN);
  private wbI = new Float64Array(2 * SYMBOL_LEN);
  private readonly ampl = 4 / CARRIERS;
  /** The carriers' starting phases are spread, so the peaks stay low. */
  constructor(freq: number, bw: number, long: boolean, private rnd: () => number = mt63Random()) {
    const l = mt63Layout(freq, bw);
    this.first = l.first;
    this.interleave = long ? 64 : 32;
    this.enc = new Mt63Encoder(this.interleave, long ? LONG_INTLV : SHORT_INTLV, rnd);
    const o = omegas(freq, bw), sh = bandShapes(o.lo, o.hi, l.aliasLen);
    this.comb = new QuadrComb(sh.I, sh.Q, l.decim);
    for (let step = 0, p = 0, i = 0; i < CARRIERS; i++) { this.vect[i] = p; step += 1; p = (p + step) & MASK; }
    const incr = (SYMBOL_SEPAR * CARR_SEPAR) & MASK;
    for (let p = (SYMBOL_SEPAR * this.first) & MASK, i = 0; i < CARRIERS; i++) { this.corr[i] = p; p = (p + incr) & MASK; }
  }
  /** the encoder's 64 bits for the last character (for tests) */
  get bits() { return this.enc.out; }
  /** each carrier's phase as an index into the FFT twiddles (for tests) */
  get phases() { return this.vect; }
  /** One character, one symbol: each carrier's phase turns by 0° or 180°. */
  char(ch: number): number[] {
    this.enc.process(ch);
    for (let i = 0; i < CARRIERS; i++) this.vect[i] = (this.vect[i] + this.corr[i] + (this.enc.out[i] ? 0 : SYMBOL_LEN / 2)) & MASK;
    return this.symbol();
  }
  /** The last symbol: random turns of ±90°, which no receiver takes for data. */
  jam(): number[] {
    for (let i = 0; i < CARRIERS; i++) this.vect[i] = (this.vect[i] + this.corr[i] + (this.rnd() & 0x100 ? SYMBOL_LEN / 4 : (3 * SYMBOL_LEN) / 4)) & MASK;
    return this.symbol();
  }
  /** Lets the last symbol fade out. */
  silence(): number[] {
    const r: number[] = [], i: number[] = [], out: number[] = [];
    this.win.silence(2, r, i);
    this.comb.process(r, i, out);
    return out;
  }
  /** The carriers as audio at 8 kHz; odd ones are half a symbol later. */
  private symbol(): number[] {
    const R = this.wbR, I = this.wbI, L = SYMBOL_LEN;
    R.fill(0); I.fill(0);
    for (let i = 0, c = this.first; i < CARRIERS; i++, c += CARR_SEPAR) {
      const r = FFT.bitRev[c & MASK] + L * (i & 1);
      R[r] = this.ampl * FFT.twR[this.vect[i]];
      I[r] = -this.ampl * FFT.twI[this.vect[i]];
    }
    FFT.core(R, I, 0); FFT.core(R, I, L);
    for (let i = 0; i < 2 * L; i++) I[i] = -I[i];
    const tr: number[] = [], ti: number[] = [], out: number[] = [];
    this.win.block(R, I, 0, tr, ti);
    this.win.block(R, I, L, tr, ti);
    this.comb.process(tr, ti, out);
    return out;
  }
}

/** MT63rx: 8 kHz audio in, characters out (one per symbol, NUL when idle) */
export class Mt63Rx {
  locked = false;
  conf = 0;
  /** called with each decoded character code as it comes out */
  onSymbol: ((code: number) => void) | null = null;
  freqOfs = 0;
  readonly decoder: Mt63Decoder;
  private first: number;
  private decim: number;
  private split: QuadrSplit;
  private integ: number;
  private procDelay: number;
  private syncStep = SYMBOL_SEPAR / 4;
  private lineR: Float64Array;
  private lineI: Float64Array;
  private lineLen: number;
  private lineDelay: number;
  private inpPtr: number;
  private inpLen = 0;
  private syncProcPtr = 0;
  private dataProcPtr: number;
  private scanFirst: number;
  private scanLen: number;
  private fbR = new Float64Array(SYMBOL_LEN);
  private fbI = new Float64Array(SYMBOL_LEN);
  private fb2R = new Float64Array(SYMBOL_LEN);
  private fb2I = new Float64Array(SYMBOL_LEN);
  private syncPipeR: Float64Array[];
  private syncPipeI: Float64Array[];
  private syncPtr = 0;
  private symbPtr = 0;
  private phCorrR: Float64Array;
  private phCorrI: Float64Array;
  private corrR: Float64Array[];     // [mid, out] pairs per bin
  private corrI: Float64Array[];
  private pow: Float64Array;
  private normR: Float64Array[];
  private normI: Float64Array[];
  private w1: number; private w2: number; private w5: number;
  private w1p: number; private w2p: number; private w5p: number;
  private fitLen: number;
  private averR: Float64Array[];
  private averI: Float64Array[];
  private fitR: Float64Array;
  private fitI: Float64Array;
  private symbFitPos: number;
  private freqPipe: Float64Array;
  private symbPipeR: Float64Array;
  private symbPipeI: Float64Array;
  private trackPtr = 0;
  private averFreq = 0;
  private averSymbR = 0;
  private averSymbI = 0;
  private lockThres: number;
  private holdThres: number;
  private freqDev = 0;
  private symbShift = 0;
  private dScanLen: number;
  private dScanFirst: number;
  private refR: Float64Array;
  private refI: Float64Array;
  private vecR: Float64Array;
  private vecI: Float64Array;
  private dPipeR: Float64Array[];
  private dPipeI: Float64Array[];
  private dPipePtr = 0;
  private dPwr: Float64Array;
  private dw1: number; private dw2: number; private dw5: number;
  private phase: Float64Array;
  private out: number[] = [];

  /** `integ` is how many symbols the timing search averages over. */
  constructor(freq: number, bw: number, long: boolean, integ = 16) {
    const l = mt63Layout(freq, bw);
    this.first = l.first; this.decim = l.decim;
    const o = omegas(freq, bw), sh = bandShapes(o.lo, o.hi, l.aliasLen);
    this.split = new QuadrSplit(sh.I, sh.Q, l.decim);
    this.integ = integ;
    const scanMargin = 8;
    this.procDelay = integ * SYMBOL_SEPAR;
    this.lineDelay = this.procDelay + SYMBOL_LEN + SYMBOL_SEPAR;
    this.lineR = new Float64Array(4 * this.lineDelay); this.lineI = new Float64Array(4 * this.lineDelay);
    this.lineLen = this.lineDelay; this.inpPtr = this.lineDelay;
    this.scanFirst = this.first - scanMargin * CARR_SEPAR;
    if (this.scanFirst < 0) this.scanFirst += SYMBOL_LEN;
    this.scanLen = (CARRIERS + 2 * scanMargin) * CARR_SEPAR;
    const four = (n: number) => Array.from({ length: 4 }, () => new Float64Array(n));
    this.syncPipeR = four(this.scanLen); this.syncPipeI = four(this.scanLen);
    this.phCorrR = new Float64Array(this.scanLen); this.phCorrI = new Float64Array(this.scanLen);
    for (let c = (this.scanFirst * SYMBOL_SEPAR) & MASK, i = 0; i < this.scanLen; i++) {
      const tr = FFT.twR[c], ti = FFT.twI[c];
      this.phCorrR[i] = tr * tr - ti * ti; this.phCorrI[i] = 2 * tr * ti;
      c = (c + SYMBOL_SEPAR) & MASK;
    }
    this.corrR = four(2 * this.scanLen); this.corrI = four(2 * this.scanLen);
    this.w1 = 1 / integ; this.w2 = 2 / integ; this.w5 = 5 / integ;
    this.pow = new Float64Array(2 * this.scanLen);
    this.w1p = 1 / (4 * integ); this.w2p = 2 / (4 * integ); this.w5p = 5 / (4 * integ);
    this.normR = four(this.scanLen); this.normI = four(this.scanLen);
    this.fitLen = 2 * scanMargin * CARR_SEPAR;
    this.averR = four(this.fitLen); this.averI = four(this.fitLen);
    this.fitR = new Float64Array(this.fitLen); this.fitI = new Float64Array(this.fitLen);
    this.symbPipeR = new Float64Array(integ); this.symbPipeI = new Float64Array(integ); this.freqPipe = new Float64Array(integ);
    this.symbFitPos = scanMargin * CARR_SEPAR;
    this.holdThres = 1.5 * Math.sqrt(1 / (integ * CARRIERS));
    this.lockThres = 1.5 * this.holdThres;
    this.dataProcPtr = -this.procDelay;
    const dMargin = 8;
    this.dScanLen = CARRIERS + 2 * dMargin;
    this.dScanFirst = this.first - dMargin * CARR_SEPAR;
    this.refR = new Float64Array(this.dScanLen); this.refI = new Float64Array(this.dScanLen);
    this.vecR = new Float64Array(this.dScanLen); this.vecI = new Float64Array(this.dScanLen);
    this.dPipeR = Array.from({ length: integ >> 1 }, () => new Float64Array(this.dScanLen));
    this.dPipeI = Array.from({ length: integ >> 1 }, () => new Float64Array(this.dScanLen));
    this.dPwr = new Float64Array(2 * this.dScanLen);
    this.dw1 = 1 / integ; this.dw2 = 2 / integ; this.dw5 = 5 / integ;
    this.phase = new Float64Array(this.dScanLen);
    this.decoder = new Mt63Decoder(long ? 64 : 32, long ? LONG_INTLV : SHORT_INTLV, dMargin, integ);
  }

  /** the measured offset of the signal from where we listen, Hz */
  get totalFreqOffset() { return ((this.freqOfs + CARR_SEPAR * this.decoder.carrOfs) * (RATE / this.decim)) / SYMBOL_LEN; }

  /** 8 kHz audio in; returns the decoded character codes (one per symbol) */
  process(x: ArrayLike<number>): number[] {
    this.out = [];
    const r: number[] = [], i: number[] = [];
    this.split.process(x, r, i);
    this.lineIn(r, i);
    while (this.syncProcPtr + SYMBOL_LEN < this.inpLen) {
      this.sync(this.inpPtr + this.syncProcPtr);
      if (this.syncPtr === this.symbPtr) {
        const s1 = this.syncProcPtr - this.procDelay + (Math.trunc(this.symbShift) - this.symbPtr * this.syncStep);
        this.data(this.inpPtr + s1, this.inpPtr + s1 + SYMBOL_SEPAR / 2, this.freqOfs, s1 - this.dataProcPtr);
        this.dataProcPtr = s1;
      }
      this.syncProcPtr += this.syncStep;
    }
    this.syncProcPtr -= this.inpLen;
    this.dataProcPtr -= this.inpLen;
    return this.out;
  }

  /** dspDelayLine: keep lineDelay samples of history before the newest batch */
  private lineIn(r: number[], i: number[]) {
    const n = r.length;
    if (this.lineLen + n > this.lineR.length) {
      const keep = this.lineDelay, from = this.lineLen - keep;
      if (keep + n > this.lineR.length) {
        const R = new Float64Array(2 * (keep + n)), I = new Float64Array(2 * (keep + n));
        R.set(this.lineR.subarray(from, this.lineLen)); I.set(this.lineI.subarray(from, this.lineLen));
        this.lineR = R; this.lineI = I;
      } else {
        this.lineR.copyWithin(0, from, this.lineLen); this.lineI.copyWithin(0, from, this.lineLen);
      }
      this.lineLen = keep;
    }
    this.lineR.set(r, this.lineLen); this.lineI.set(i, this.lineLen);
    this.inpPtr = this.lineLen; this.inpLen = n; this.lineLen += n;
  }

  /** Looks for the signal in time and frequency, from how steadily each carrier's phase turns by 0° or 180°. */
  private sync(base: number) {
    const L = SYMBOL_LEN, fbR = this.fbR, fbI = this.fbI;
    this.syncPtr = (this.syncPtr + 1) & 3;
    for (let i = 0; i < L; i++) { const r = FFT.bitRev[i]; fbR[r] = this.lineR[base + i] * SHAPE[i]; fbI[r] = this.lineI[base + i] * SHAPE[i]; }
    FFT.core(fbR, fbI);
    const prR = this.syncPipeR[this.syncPtr], prI = this.syncPipeI[this.syncPtr];
    const cR = this.corrR[this.syncPtr], cI = this.corrI[this.syncPtr];
    for (let i = 0; i < this.scanLen; i++) {
      const k = (this.scanFirst + i) & MASK;
      const I = fbR[k], Q = fbI[k], P = I * I + Q * Q, A = Math.sqrt(P);
      const dI = P > 0 ? (I * I - Q * Q) / A : 0, dQ = P > 0 ? (2 * I * Q) / A : 0;
      lp2(P, this.pow, 2 * i, this.w1p, this.w2p, this.w5p);
      const pI = prR[i] * this.phCorrR[i] - prI[i] * this.phCorrI[i];
      const pQ = prR[i] * this.phCorrI[i] + prI[i] * this.phCorrR[i];
      lp2(dQ * pQ + dI * pI, cR, 2 * i, this.w1, this.w2, this.w5);
      lp2(dQ * pI - dI * pQ, cI, 2 * i, this.w1, this.w2, this.w5);
      prR[i] = dI; prI[i] = dQ;
    }
    if (this.syncPtr !== (this.symbPtr ^ 2)) return;

    for (let s = 0; s < 4; s++) for (let i = 0; i < this.scanLen; i++) {
      const p = this.pow[2 * i + 1];
      this.normR[s][i] = p > 0 ? this.corrR[s][2 * i + 1] / p : 0;
      this.normI[s][i] = p > 0 ? this.corrI[s][2 * i + 1] / p : 0;
    }
    for (let s = 0; s < 4; s++) {
      const s2 = (s + 2) & 3;
      for (let k = 0; k < 2 * CARR_SEPAR; k++) this.correlSum(s, k, s2, k + CARR_SEPAR, k);
    }
    const ampl = (r: number, i: number) => Math.sqrt(r * r + i * i);
    for (let i = 0; i < this.fitLen; i++) {
      this.fitR[i] = ampl(this.averR[0][i], this.averI[0][i]) - ampl(this.averR[2][i], this.averI[2][i]);
      this.fitI[i] = ampl(this.averR[1][i], this.averI[1][i]) - ampl(this.averR[3][i], this.averI[3][i]);
    }
    let P = 0, j = 2;
    for (let i = 2; i < this.fitLen - 2; i++) { const pw = this.fitR[i] ** 2 + this.fitI[i] ** 2; if (i === 2 || pw > P) { P = pw; j = i; } }
    let k = Math.trunc((j - this.symbFitPos) / CARR_SEPAR);
    if (k > 1) j -= (k - 1) * CARR_SEPAR; else if (k < -1) j -= (k + 1) * CARR_SEPAR;
    this.symbFitPos = j;
    const fR = (n: number) => this.fitR[n] ?? 0, fI = (n: number) => this.fitI[n] ?? 0;
    let stR = 0, stI = 0, freqOfs = 0;
    if (P > 0) {
      const I = fR(j) + 0.5 * (fR(j - 1) + fR(j + 1)), Q = fI(j) + 0.5 * (fI(j - 1) + fI(j + 1));
      stR = I; stI = Q;
      let symbShift = (Math.atan2(Q, I) / (2 * Math.PI)) * 4;
      if (symbShift < 0) symbShift += 4;
      const sp = (n: number) => I * fR(n) + Q * fI(n);
      const pI = sp(j) + 0.7 * sp(j - 1) + 0.7 * sp(j + 1);
      const pQ = 0.7 * sp(j + 1) - 0.7 * sp(j - 1) + 0.5 * sp(j + 2) - 0.5 * sp(j - 2);
      freqOfs = j + Math.atan2(pQ, pI) / ((2 * Math.PI) / 8);
      const ii = Math.floor(freqOfs + 0.5), s = Math.floor(symbShift), s2 = (s + 1) & 3;
      const w0 = s + 1 - symbShift, w1 = symbShift - s, A = (0.5 * SYMBOL_LEN) / SYMBOL_SEPAR;
      const aR = (q: number) => this.averR[q & 3][ii] ?? 0, aI = (q: number) => this.averI[q & 3][ii] ?? 0;
      const cr = w0 * aR(s) + w1 * aR(s2), ci = w0 * aI(s) + w1 * aI(s2);
      const F0 = ii + (Math.atan2(ci, cr) / (2 * Math.PI)) * A - freqOfs, Fl = F0 - A, Fu = F0 + A;
      if (Math.abs(Fl) < Math.abs(F0)) freqOfs += Math.abs(Fu) < Math.abs(Fl) ? Fu : Fl;
      else freqOfs += Math.abs(Fu) < Math.abs(F0) ? Fu : F0;
    }
    if (this.locked) {
      // flip the symbol time if it does not agree with the average
      if (stR * this.averSymbR + stI * this.averSymbI < 0) { stR = -stR; stI = -stI; freqOfs -= CARR_SEPAR; }
      let A = 2 * CARR_SEPAR;
      k = Math.floor((freqOfs - this.averFreq) / A + 0.5);
      freqOfs -= k * A;
      A = (0.5 * SYMBOL_LEN) / SYMBOL_SEPAR;
      const F0 = freqOfs - this.averFreq, Fl = F0 - A, Fu = F0 + A;
      if (Math.abs(Fl) < Math.abs(F0)) freqOfs += Math.abs(Fu) < Math.abs(Fl) ? A : -A;
      else freqOfs += Math.abs(Fu) < Math.abs(F0) ? A : 0;
    } else {
      // flip the symbol time if it does not agree with the previous one
      if (stR * this.symbPipeR[this.trackPtr] + stI * this.symbPipeI[this.trackPtr] < 0) { stR = -stR; stI = -stI; freqOfs -= CARR_SEPAR; }
      const A = 2 * CARR_SEPAR;
      k = Math.floor(freqOfs / A + 0.5);
      freqOfs -= k * A;
      const F0 = freqOfs - this.freqPipe[this.trackPtr], Fl = F0 - A, Fu = F0 + A;
      if (Math.abs(Fl) < Math.abs(F0)) freqOfs += Math.abs(Fu) < Math.abs(Fl) ? A : -A;
      else freqOfs += Math.abs(Fu) < Math.abs(F0) ? A : 0;
    }
    this.trackPtr = (this.trackPtr + 1) % this.integ;
    this.symbPipeR[this.trackPtr] = stR; this.symbPipeI[this.trackPtr] = stI;
    this.freqPipe[this.trackPtr] = freqOfs;
    const as = selFitAverCmpx(this.symbPipeR, this.symbPipeI, 3.0, 4);
    this.averSymbR = as.r; this.averSymbI = as.i;
    const af = selFitAver(this.freqPipe, 2.5, 4);
    this.averFreq = af.aver; this.freqDev = af.rms;
    const conf = Math.sqrt(as.r * as.r + as.i * as.i);
    this.freqOfs = this.averFreq;
    if (conf > 0) {
      const ph = Math.atan2(as.i, as.r) / (2 * Math.PI);
      let sh = ph * SYMBOL_SEPAR; if (sh < 0) sh += SYMBOL_SEPAR;
      let sp = Math.floor(ph * 4); if (sp < 0) sp += 4;
      this.symbPtr = sp; this.symbShift = sh;
    }
    if (this.locked) { if (conf < this.holdThres || this.freqDev > 0.25) this.locked = false; }
    else if (conf > this.lockThres && this.freqDev < 0.125) this.locked = true;
    this.conf = conf * 0.5;
  }

  /** DoCorrelSum: the sum over the carrier positions, sliding (fldigi's signs kept as they are) */
  private correlSum(s1: number, o1: number, s2: number, o2: number, oa: number) {
    const c1R = this.normR[s1], c1I = this.normI[s1], c2R = this.normR[s2], c2I = this.normI[s2];
    const aR = this.averR[s1], aI = this.averI[s1];
    const s = 2 * CARR_SEPAR, d = CARRIERS * CARR_SEPAR;
    let sr = 0, si = 0;
    for (let i = 0; i < d; i += s) { sr += c1R[o1 + i] + c2R[o2 + i]; si += c1I[o1 + i] + c2I[o2 + i]; }
    aR[oa] = sr / CARRIERS; aI[oa] = si / CARRIERS;
    for (let i = 0; i < this.fitLen - s;) {
      sr -= c1R[o1 + i] + c2R[o2 + i]; si -= c1I[o1 + i] + c2I[o2 + i];
      sr += c1R[o1 + i + d]; si -= c1I[o1 + i + d];
      sr += c2R[o2 + i + d]; si -= c2I[o2 + i + d];
      i += s;
      aR[oa + i] = sr / CARRIERS; aI[oa + i] = si / CARRIERS;
    }
  }

  /** Reads one symbol at the time and frequency found, and gives it to the decoder. */
  private data(even: number, odd: number, freqOfs: number, timeDist: number) {
    const L = SYMBOL_LEN, lR = this.lineR, lI = this.lineI;
    const P0 = (-2 * Math.PI * freqOfs) / L, fr = Math.cos(P0), fi = Math.sin(P0);
    let phr = 1, phi = 0;
    for (let i = 0; i < L; i++) {
      const r = FFT.bitRev[i], w = SHAPE[i];
      this.fbR[r] = (lR[even + i] * phr - lI[even + i] * phi) * w; this.fbI[r] = (lR[even + i] * phi + lI[even + i] * phr) * w;
      this.fb2R[r] = (lR[odd + i] * phr - lI[odd + i] * phi) * w; this.fb2I[r] = (lR[odd + i] * phi + lI[odd + i] * phr) * w;
      const nr = phr * fr - phi * fi; phi = phr * fi + phi * fr; phr = nr;
    }
    FFT.core(this.fbR, this.fbI); FFT.core(this.fb2R, this.fb2I);
    const incr = (timeDist * CARR_SEPAR) & MASK;
    let p = (timeDist * this.dScanFirst) & MASK;
    for (let c = this.dScanFirst & MASK, i = 0; i < this.dScanLen; i++) {
      const bR = i & 1 ? this.fb2R : this.fbR, bI = i & 1 ? this.fb2I : this.fbI;
      const tr = FFT.twR[p], ti = FFT.twI[p];
      const dr = this.refR[i] * tr - this.refI[i] * ti, di = this.refR[i] * ti + this.refI[i] * tr;
      const xr = bR[c], xi = bI[c];
      this.vecR[i] = xr * dr + xi * di; this.vecI[i] = xi * dr - xr * di;
      lp2(xr * xr + xi * xi, this.dPwr, 2 * i, this.dw1, this.dw2, this.dw5);
      this.refR[i] = xr; this.refI[i] = xi;
      c = (c + CARR_SEPAR) & MASK;
      p = (p + incr) & MASK;
    }
    const P1 = (-timeDist * 2 * Math.PI * freqOfs) / L, gr = Math.cos(P1), gi = Math.sin(P1);
    const qR = this.dPipeR[this.dPipePtr], qI = this.dPipeI[this.dPipePtr];
    for (let i = 0; i < this.dScanLen; i++) {
      const tr = this.vecR[i] * gr - this.vecI[i] * gi, ti = this.vecR[i] * gi + this.vecI[i] * gr;
      this.vecR[i] = qR[i]; this.vecI[i] = qI[i];
      qR[i] = tr; qI[i] = ti;
    }
    this.dPipePtr = (this.dPipePtr + 1) % this.dPipeR.length;
    for (let i = 0; i < this.dScanLen; i++) {
      const pw = this.dPwr[2 * i + 1];
      this.phase[i] = pw > 0 ? Math.max(-1, Math.min(1, this.vecR[i] / pw)) : 0;
    }
    this.decoder.process(this.phase);
    this.out.push(this.decoder.output);
    this.onSymbol?.(this.decoder.output);
  }
}

/** dspSelFitAver (real): the average, leaving out points far from it, 4 rounds */
function selFitAver(d: Float64Array, thr: number, loops: number) {
  const n = d.length;
  let sum = 0, err = 0;
  for (let i = 0; i < n; i++) { sum += d[i]; err += d[i] * d[i]; }
  let lev = sum / n;
  err = err / n - lev * lev;
  for (let l = 0; l < loops; l++) {
    const t = thr * thr * err;
    let s = 0, e = 0, inc = 0;
    for (let i = 0; i < n; i++) { const df = (d[i] - lev) ** 2; if (df <= t) { s += d[i]; e += df; inc++; } }
    if (!inc) break;
    s /= inc;
    const dl = s - lev;
    e = Math.abs(e / inc - dl * dl);
    lev += dl; err = e;
  }
  return { aver: lev, rms: Math.sqrt(Math.max(0, err)) };
}
/** dspSelFitAver (complex) */
function selFitAverCmpx(dr: Float64Array, di: Float64Array, thr: number, loops: number) {
  const n = dr.length;
  let sr = 0, si = 0, err = 0;
  for (let i = 0; i < n; i++) { sr += dr[i]; si += di[i]; err += dr[i] * dr[i] + di[i] * di[i]; }
  let lr = sr / n, li = si / n;
  err = err / n - (lr * lr + li * li);
  for (let l = 0; l < loops; l++) {
    const t = 0.5 * thr * thr * err;
    let ar = 0, ai = 0, e = 0, inc = 0;
    for (let i = 0; i < n; i++) { const df = (dr[i] - lr) ** 2 + (di[i] - li) ** 2; if (df <= t) { ar += dr[i]; ai += di[i]; e += df; inc++; } }
    if (!inc) break;
    ar /= inc; ai /= inc;
    const xr = ar - lr, xi = ai - li;
    e = Math.abs(e / inc - (xr * xr + xi * xi));
    lr += xr; li += xi; err = e;
  }
  return { r: lr, i: li };
}

// ---------------------------------------------------------------------------------------------
// rate conversion (8 kHz ↔ the sound card)

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** rational resampler L/M with a windowed-sinc low-pass (polyphase) */
export class Resampler {
  private h: Float64Array;
  private hist: Float64Array;
  private hp = 0;
  private nIn = 0;       // inputs seen
  private t = 0;         // next output time on the up-sampled clock
  /** Resampling by L / M with a windowed-sinc filter of K taps a phase. */
  constructor(private L: number, private M: number, cutoffHz: number, inRate: number, private K = 24) {
    const up = inRate * L, n = L * K, fc = cutoffHz / up;
    this.h = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const x = i - (n - 1) / 2;
      const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
      this.h[i] = sinc * blackman3((2 * Math.PI * x) / n) * L;
    }
    this.hist = new Float64Array(K);
  }
  /** Resamples a piece; pieces join without a gap. */
  process(x: ArrayLike<number>, scale = 1): number[] {
    const out: number[] = [], L = this.L, K = this.K;
    for (let n = 0; n < x.length; n++) {
      this.hist[this.hp] = x[n] * scale;
      this.hp = (this.hp + 1) % K;
      const j = this.nIn++;
      while (this.t <= j * L) {
        const j0 = Math.floor(this.t / L), ph = this.t - j0 * L;
        let y = 0;
        for (let m = 0; m < K; m++) {
          const idx = (((this.hp - 1 - (j - j0) - m) % K) + K) % K;
          y += this.hist[idx] * this.h[ph + m * L];
        }
        out.push(y);
        this.t += this.M;
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// what the keyboard engine uses

/** Mode and centre frequency. */
export interface Mt63Params { speed: string; centerHz: number }

/** the transmitter at the sound card's rate: preamble, text, idle, postamble (each returns its audio) */
export class Mt63Modulator {
  private tx: Mt63Tx;
  private up: Resampler;
  private max = 0;
  private shape: ReturnType<typeof mt63Shape>;
  /** The modem runs at 8 kHz; its audio is brought up to `rate`. */
  constructor(p: Mt63Params, readonly rate: number, private level = 0.5) {
    this.shape = mt63Shape(p.speed);
    this.tx = new Mt63Tx(p.centerHz, this.shape.bw, this.shape.long);
    const g = gcd(rate, RATE);
    this.up = new Resampler(rate / g, RATE / g, 3900, RATE, 16);
  }
  /** one symbol, ms */
  get symbolMs() { return this.shape.symbolMs; }
  /** Changes the level. Another mode or frequency needs a new modulator. */
  set(p: { level?: number }) { if (p.level !== undefined) this.level = p.level; }
  /** fldigi scales each symbol by the largest sample so far */
  private emit(blocks: number[][]): Float32Array {
    const all: number[] = [];
    for (const b of blocks) {
      for (const v of b) if (Math.abs(v) > this.max) this.max = Math.abs(v);
      const g = this.max > 0 ? this.level / this.max : 0;
      for (const v of b) all.push(v * g);
    }
    return Float32Array.from(this.up.process(all));
  }
  /** the start: NULs that fill the other side's deinterleaver (as fldigi) */
  preamble(): Float32Array { const b: number[][] = []; for (let i = 0; i < this.tx.interleave; i++) b.push(this.tx.char(0)); return this.emit(b); }
  /** text (a new line goes out as CR LF; past 7 bits a dot, as fldigi) */
  text(t: string): Float32Array {
    const b: number[][] = [];
    for (const ch of t) {
      if (ch === '\n') { b.push(this.tx.char(13)); b.push(this.tx.char(10)); continue; }
      const c = ch.charCodeAt(0);
      b.push(this.tx.char(c < 128 ? c : 46));
    }
    return this.emit(b);
  }
  /** nothing to send: a NUL (prints nothing) */
  idle(): Float32Array { return this.emit([this.tx.char(0)]); }
  /** the end: NULs that push the last text through, the jam symbol, and the filters' tail */
  postamble(): Float32Array {
    const b: number[][] = [];
    for (let i = 1; i < this.tx.interleave; i++) b.push(this.tx.char(0));
    b.push(this.tx.jam());
    b.push(this.tx.silence());
    const w = this.emit(b);
    const fade = Math.min(w.length, Math.round(this.rate * 0.005));
    for (let i = 0; i < fade; i++) w[w.length - 1 - i] *= i / fade;
    return w;
  }
}

/** Receiver settings. */
export interface Mt63DemodOptions extends Mt63Params { squelch?: number }

const RATE_IN = 12000;

/** the receiver at 12 kHz */
export class Mt63Demodulator {
  private rx!: Mt63Rx;
  private down!: Resampler;
  private speed = '';
  private center = 0;
  private squelch = 0;
  quality = 0;
  /** the FEC's signal-to-noise, dB (fldigi shows the same) */
  snrDb = 0;
  heard = false;
  constructor(o: Mt63DemodOptions, private onChar: (ch: string, quality: number) => void) { this.set(o); }
  /** Changes settings; a new mode or frequency starts the receiver over. */
  set(o: Partial<Mt63DemodOptions>) {
    if (o.squelch !== undefined) this.squelch = o.squelch;
    const speed = o.speed ?? this.speed, center = o.centerHz ?? this.center;
    if (speed !== this.speed || center !== this.center) { this.speed = speed; this.center = center; this.reset(); }
  }
  /** start afresh (another speed or place, or after we transmitted) */
  reset() {
    const s = mt63Shape(this.speed || MT63_DEFAULT);
    this.rx = new Mt63Rx(this.center || mt63DefaultHz(this.speed || MT63_DEFAULT), s.bw, s.long, 16);
    this.down = new Resampler(2, 3, 3700, RATE_IN, 24);
    this.quality = 0; this.heard = false;
  }
  /**
   * Before we transmit (the receiver gets no more audio): run silence through so the last characters still in
   * its pipes come out, as fldigi does (rx_flush). About 40 symbols: its look-back, smoothing and decoder.
   */
  flush() {
    const n = Math.round((mt63Shape(this.speed || MT63_DEFAULT).symbolMs * 40 * RATE_IN) / 1000);
    const z = new Float32Array(1200);
    for (let i = 0; i < n; i += z.length) this.push(z);
  }
  /** How far the signal is from the frequency set. */
  get offsetHz() { return this.rx.totalFreqOffset; }
  /** Whether a signal has been found. */
  get locked() { return this.rx.locked; }
  /** Takes audio at 12 kHz and prints the characters that are good enough. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    const rx = this.rx, dec = rx.decoder;
    // one character per symbol; each is judged with the figures as they stand after it
    rx.onSymbol = (c) => {
      const snr = dec.snr;
      this.snrDb = 10 * Math.log10(Math.max(snr, 0.001));
      // fldigi prints whatever comes out above its squelch; noise alone keeps the FEC's figure near 3,
      // so no lock is needed (the lock drops at the jam while the last characters are still coming out)
      this.quality = Math.max(0, Math.min(1, (snr - Q_FLOOR) / Q_SPAN));
      // characters made partly of the sender's random interleaver fill (its first symbols) or of noise
      // have a weak Walsh peak of their own: leave them out
      if (this.quality < this.squelch || dec.charSnr < CHAR_MIN || this.quality === 0) return;
      if (c === 10) { this.heard = true; this.onChar('\n', this.quality); }
      else if (c >= 32 && c < 127) { this.heard = true; this.onChar(String.fromCharCode(c), this.quality); }
    };
    rx.process(this.down.process(samples, scale));
  }
}
/** the FEC's signal-to-noise for noise alone and the span up to a clean signal (quality 0 … 1) */
const Q_FLOOR = 3;
const Q_SPAN = 7;
/** a character's own Walsh signal-to-noise below which it is not printed (fill and noise: 2 … 5) */
const CHAR_MIN = 6.5;
