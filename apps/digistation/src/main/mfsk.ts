/**
 * File Name mfsk.ts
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
 * Purpose : MFSK modem.
 *
 * MFSK16 and MFSK32, written out from fldigi's src/mfsk/mfsk.cxx (GPL) so they work with fldigi:
 *
 *  - 16 tones one baud apart (MFSK16: 15.625 baud, about 234 Hz wide; MFSK32: 31.25 baud, 469 Hz),
 *    each symbol 4 bits sent as one tone, Gray coded, the phase running on from tone to tone;
 *  - the text in MFSK varicode, through the K = 7 convolutional code and fldigi's interleaver (4 × 4,
 *    10 deep), as THOR;
 *  - a transmission: 35 zero bits (the lowest tone), CR STX CR, the text (idle: a NUL and 33 bits),
 *    CR EOT CR, a 1 and 107 zero bits.
 *
 * Receive (12 kHz audio): sliding DFTs one symbol long at 5 points per tone over the 16 tones and 3 more
 * each side. The tones are where the signal is, not steps between tones, so the receiver has to find
 * them: it keeps the average energy of every bin and follows the 16 that hold the most (AFC, to a fifth
 * of a tone; within 3 tones of where the waterfall was clicked). Soft bits as fldigi makes them: every
 * tone votes for the bits of its Gray code, weighted by its strength.
 */
import { ConvEncoder, Interleaver, SoftViterbi, VariDecoder, variBits } from './mfskcore';

/** MFSK64L and MFSK128L: MFSK64 and MFSK128 with fldigi's long interleaver (400 and 800 deep) and preamble (2500 and 5000 bits) */
export const MFSK_SPEEDS = ['MFSK4', 'MFSK8', 'MFSK11', 'MFSK16', 'MFSK22', 'MFSK31', 'MFSK32', 'MFSK64', 'MFSK128', 'MFSK64L', 'MFSK128L'] as const;
/** A mode by name. */
export type MfskSpeed = typeof MFSK_SPEEDS[number];
export const MFSK_DEFAULT: MfskSpeed = 'MFSK16';

/** One mode's numbers: fldigi's sample rate and symbol length, tones, bits a symbol, interleaver depth and preamble. */
export interface MfskShape { rate: number; symlen: number; baud: number; spacing: number; bw: number; tones: number; bits: number; depth: number; preamble: number }

/** fldigi's sample rate, symbol length, tones, bits per symbol, interleaver depth and preamble (bits) */
const RAW: Record<MfskSpeed, [number, number, number, number, number, number]> = {
  MFSK4: [8000, 2048, 32, 5, 5, 107], MFSK8: [8000, 1024, 32, 5, 5, 107], MFSK11: [11025, 1024, 16, 4, 10, 107],
  MFSK16: [8000, 512, 16, 4, 10, 107], MFSK22: [11025, 512, 16, 4, 10, 107], MFSK31: [8000, 256, 8, 3, 10, 107],
  MFSK32: [8000, 256, 16, 4, 10, 107], MFSK64: [8000, 128, 16, 4, 10, 180], MFSK128: [8000, 64, 16, 4, 20, 214],
  // the long-interleave ones: the same tones, 40 times deeper (MFSK64L: about 25 s from the air to the screen)
  MFSK64L: [8000, 128, 16, 4, 400, 2500], MFSK128L: [8000, 64, 16, 4, 800, 5000],
};

export function isMfskSpeed(s: unknown): s is MfskSpeed { return MFSK_SPEEDS.includes(s as MfskSpeed); }

/** bw: from the lowest tone to the highest, as fldigi gives it (tones − 1 spacings) */
export function mfskShape(speed: string): MfskShape {
  const [rate, symlen, tones, bits, depth, preamble] = RAW[isMfskSpeed(speed) ? speed : MFSK_DEFAULT];
  const baud = rate / symlen;
  return { rate, symlen, baud, spacing: baud, bw: (tones - 1) * baud, tones, bits, depth, preamble };
}

const gray = (x: number) => x ^ (x >> 1);
const ungray = (g: number) => { let x = g; x ^= x >> 4; x ^= x >> 2; x ^= x >> 1; return x; };
const CHAR_STX = 2, CHAR_EOT = 4;

/** Mode and centre frequency. */
export interface MfskParams { speed: string; centerHz: number }

/** Text to audio. */
export class MfskModulator {
  private shape: MfskShape;
  private center: number;
  private enc = new ConvEncoder();
  private inlv: Interleaver;
  private phase = 0;
  private bitsIn = 0;
  private reg = 0;
  private due = 0;
  private out: number[] = [];
  /** `rate` is the output sample rate. */
  constructor(p: MfskParams, readonly rate: number, private level = 0.5) {
    this.shape = mfskShape(p.speed);
    this.center = p.centerHz;
    this.inlv = new Interleaver(this.shape.bits, this.shape.depth, true);
  }
  /** Symbols a second. */
  get baud() { return this.shape.baud; }
  /** Changes frequency or level; a new speed needs a new modulator. */
  set(p: Partial<MfskParams> & { level?: number }) {
    if (p.centerHz !== undefined) this.center = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
  }
  /** Hands over the audio made so far. */
  private take(): Float32Array { const w = Float32Array.from(this.out); this.out = []; return w; }

  /** One tone, Gray coded. `due` carries the fraction of a sample, so the speed stays exact. */
  private symbol(sym: number) {
    const s = this.shape;
    const f = this.center - s.bw / 2 + gray(sym & (s.tones - 1)) * s.spacing;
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
  /** One bit of text through the code and the interleaver; a symbol goes out when it is full. */
  private bit(b: number, send = true) {
    const data = this.enc.encode(b);
    for (let i = 0; i < 2; i++) {
      this.reg = (this.reg << 1) | ((data >> i) & 1);
      if (++this.bitsIn === this.shape.bits) {
        const sym = this.inlv.bits(this.reg);
        if (send) this.symbol(sym);
        this.bitsIn = 0;
        this.reg = 0;
      }
    }
  }
  /** One character in MFSK varicode. */
  private char(c: number) { for (const b of variBits(c)) this.bit(b); }

  /** the start of a transmission: zero bits (the receiver's sync), then CR STX CR */
  preamble(): Float32Array {
    // fldigi fills its interleaver with coded zeros first (and sends none of it)
    for (let k = 0; k < this.shape.preamble; k++) this.bit(0, false);
    for (let i = 0; i < Math.floor(this.shape.preamble / 3); i++) this.bit(0);
    this.char(13); this.char(CHAR_STX); this.char(13);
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
  /** nothing to send: fldigi's idle, a NUL, a 1 and 32 zero bits (the receiver prints nothing) */
  idle(): Float32Array {
    this.char(0);
    this.bit(1);
    for (let i = 0; i < 32; i++) this.bit(0);
    return this.take();
  }
  /** the end: CR EOT CR, a 1 and zero bits that push the last text through the other side, then a fade */
  postamble(): Float32Array {
    this.char(13); this.char(CHAR_EOT); this.char(13);
    this.bit(1);
    for (let i = 0; i < this.shape.preamble; i++) this.bit(0);
    const w = this.take();
    const fade = Math.min(w.length, Math.round(this.rate * 0.01));
    for (let i = 0; i < fade; i++) w[w.length - 1 - i] *= i / fade;
    return w;
  }
}

/** Receiver settings. */
export interface MfskDemodOptions extends MfskParams { squelch?: number }

const RATE_IN = 12000;
const PATHS = 5;
const EXTRA = 3;            // tones searched beyond each side of the signal

/** Audio at 12 kHz to text; see "Receive" at the top of this file. */
export class MfskDemodulator {
  private shape!: MfskShape;
  private speedName: MfskSpeed = MFSK_DEFAULT;
  private center = 1500;
  private squelch = 0;
  private N = 0;
  private symExact = 0;
  private bins = 0;
  private nb = 0;
  private cosT!: Float64Array;
  private sinT!: Float64Array;
  private re!: Float64Array;
  private im!: Float64Array;
  private zre!: Float64Array;
  private zim!: Float64Array;
  private ph!: Float64Array;
  private phInc!: Float64Array;
  private n = 0;
  private pipe!: Float32Array;   // N vectors of nb magnitudes (the newest is enough here)
  private pp = 0;
  private clock = 0;
  private energy!: Float64Array; // average energy of each bin (AFC)
  private held!: Float64Array;   // magnitudes averaged over a few symbols (the preamble's steady tone)
  private at = 0;                // the bin of tone 0 (AFC)
  ratio = 0;
  private nSym = 0;
  private zeroRun = 0;
  private steady = 0;
  private afcFrom = 16;
  private locked = false;        // a preamble has put the tones in place: the AFC only follows drift
  private guard = 0;             // symbols after a preamble while a steady tone inside the tones is data
  private lastTop = -9;
  private inTx = false;
  private quiet = 0;
  private inlv = new Interleaver(4, 10, false);
  // two decoders, one for each way the coded bits can pair up (needed when a symbol holds an odd number
  // of bits, as fldigi: the one that fits better prints)
  private vit = [new SoftViterbi(), new SoftViterbi()];
  private fit = [0, 0];
  private pair: number[] = [];
  private nIn = 0;
  private vari = new VariDecoder();
  quality = 0;
  heard = false;
  /** the audio frequency the receiver has settled on (the middle of the tones), Hz */
  get centerHz() { return this.center + ((this.at - EXTRA * PATHS) / PATHS) * this.shape.spacing; }

  constructor(o: MfskDemodOptions, private onChar: (ch: string, quality: number) => void) { this.set(o); }

  /** Changes settings; a new speed or frequency starts the receiver over. */
  set(o: Partial<MfskDemodOptions>) {
    if (o.squelch !== undefined) this.squelch = o.squelch;
    const speed = o.speed ?? this.speedName;
    const center = o.centerHz ?? this.center;
    if (speed !== this.speedName || center !== this.center || !this.shape) {
      this.speedName = isMfskSpeed(speed) ? speed : MFSK_DEFAULT;
      this.center = center;
      this.init();
    }
  }

  /** Sets up the sliding DFTs, interleaver and decoders for the mode. */
  private init() {
    const s = this.shape = mfskShape(this.speedName);
    this.symExact = (RATE_IN * s.symlen) / s.rate;
    const N = this.N = Math.round(this.symExact);
    const binHz = RATE_IN / N;
    this.bins = s.tones + 2 * EXTRA;
    this.inlv = new Interleaver(s.bits, s.depth, false);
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
    // bin b, path p is EXTRA tones below tone 0, plus b tones and p fifths: index b·PATHS + p
    const f0 = this.center - s.bw / 2 - EXTRA * s.spacing;
    for (let p = 0; p < PATHS; p++) this.phInc[p] = (2 * Math.PI * (f0 + (p / PATHS) * binHz)) / RATE_IN;
    this.pipe = new Float32Array(this.nb);
    this.energy = new Float64Array(this.nb);
    this.held = new Float64Array(this.nb);
    this.at = EXTRA * PATHS;
    this.acc = new Float64Array(N);
    this.since = this.off = 0;
    this.n = 0;
    this.clock = N;
    this.ratio = this.nSym = this.zeroRun = this.quiet = this.steady = 0;
    this.lastTop = -9;
    this.afcFrom = 16;
    this.guard = 0;
    this.locked = false;
    this.inTx = false;
    this.flushDecoder();
    this.waitStx = 0;
    this.sinceFill = 1e9;
    this.quality = 0;
    this.heard = false;
  }

  /** Takes audio: updates every bin with each sample, and decides a symbol at each symbol's end. */
  push(samples: Int16Array | Float32Array) {
    const N = this.N, P = PATHS, bins = this.bins;
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let si = 0; si < samples.length; si++) {
      const x = samples[si] * scale;
      const zoff = this.n * P;
      let peak = 0;
      for (let p = 0; p < P; p++) {
        const a = this.ph[p];
        const zr = x * Math.cos(a), zi = -x * Math.sin(a);
        this.ph[p] = a + this.phInc[p] > 2 * Math.PI ? a + this.phInc[p] - 2 * Math.PI : a + this.phInc[p];
        const dr = zr - this.zre[zoff + p], di = zi - this.zim[zoff + p];
        this.zre[zoff + p] = zr; this.zim[zoff + p] = zi;
        for (let b = 0; b < bins; b++) {
          const m = (b * this.n) % N;
          const c = this.cosT[m], s = this.sinT[m];
          const idx = b * P + p;
          this.re[idx] += dr * c + di * s;
          this.im[idx] += di * c - dr * s;
          const v = Math.hypot(this.re[idx], this.im[idx]);
          this.pipe[idx] = v;
          if (v > peak) peak = v;
        }
      }
      const k = (this.since + this.off) % N;
      this.acc[k] += 0.4 * (peak - this.acc[k]);
      this.since++;
      if (--this.clock <= 0) {
        this.clock += this.symExact;
        this.decide();
        this.since = 0;
      }
      this.n = (this.n + 1) % N;
    }
  }

  /** One symbol: follows the tones (AFC) and makes soft bits for the decoder. */
  private decide() {
    const P = PATHS, nb = this.nb;
    // AFC: the energy of every bin, averaged over many symbols; the 16 tones are where it is highest
    this.nSym++;
    const a = 1 / Math.min(this.nSym, 48);
    for (let i = 0; i < nb; i++) this.energy[i] += a * (this.pipe[i] * this.pipe[i] - this.energy[i]);
    // the long modes: from the preamble until the STX is out of the interleaver (MFSK128L: some 20 s) nearly
    // everything is on the lowest tone, which tells the AFC nothing: the tones stay where the preamble put them
    const hold = this.locked && !this.inTx && this.shape.preamble > 1000;
    if (this.nSym >= this.afcFrom && !hold) {
      const sum = (o: number) => { let t = 0; for (let k = 0; k < this.shape.tones; k++) t += this.energy[o + k * P]; return t; };
      let best = this.at, bestSum = sum(this.at);
      const cur = bestSum;
      // locked: within two fifths of a tone (early in a transmission the data has not used every tone yet,
      // so a grid a few tones off can hold as much energy as the right one)
      const lo = this.locked ? Math.max(0, this.at - 2) : 0, hi = this.locked ? this.at + 2 : nb;
      for (let o = lo; o <= hi && o + (this.shape.tones - 1) * P < nb; o++) { const v = sum(o); if (v > bestSum) { bestSum = v; best = o; } }
      if (best !== this.at && bestSum > cur * 1.03) this.at = best;
    }
    // the preamble is one steady tone, the lowest: outside a transmission, a tone that stays put for
    // 4 symbols is taken as tone 0 (the energy average alone cannot tell where a single tone belongs)
    // on the spectrum averaged over the last few symbols: a held tone stands out of noise, changing data does not
    // (noise alone: the peak reaches 2.6 times the average for a symbol, and never 2.2 for 3 symbols running)
    let top = 0, topAt = 0, all = 0;
    for (let i = 0; i < nb; i++) {
      const v = this.held[i] += 0.4 * (this.pipe[i] - this.held[i]);
      all += v; if (v > top) { top = v; topAt = i; }
    }
    this.steady = Math.abs(topAt - this.lastTop) <= 1 && top > 2.4 * (all / nb) && top > 1e-3 ? this.steady + 1 : 0;
    this.lastTop = topAt;
    // until the STX is through the deinterleaver and the decoder (MFSK128: over 80 symbols), the data can
    // hold one tone for 4 symbols too: then a steady tone among the tones is not the preamble
    if (this.guard > 0) this.guard--;
    const inside = topAt >= this.at - 2 && topAt <= this.at + (this.shape.tones - 1) * P + 2;
    // (the long modes: the lowest tone holds for 4 symbols again and again until the STX is out: no moving
    // the tones to it, even by a bin, while the guard runs)
    const long = this.shape.preamble > 1000;
    if (this.steady >= 4 && !this.inTx && !(this.guard > 0 && inside && (long || Math.abs(topAt - this.at) > 2))) {
      this.at = Math.max(0, Math.min(nb - 1 - (this.shape.tones - 1) * P, topAt));
      // the long modes: the rest of the preamble (a sixth of its bits in symbols) and the whole interleaver
      this.guard = this.shape.preamble > 1000 ? this.shape.depth * this.shape.bits + this.shape.preamble / 6 + 60 : this.shape.depth * (this.shape.bits - 1) + 60;
      this.locked = true;
      // start the average afresh, and leave the tones where they are until the data has run a while
      this.energy.fill(0);
      this.nSym = 0;
      this.afcFrom = 40;
    }
    const m = new Float64Array(this.shape.tones);
    let sum = 0, max = 0, hard = 0;
    for (let t = 0; t < this.shape.tones; t++) {
      m[t] = this.pipe[this.at + t * P];
      sum += m[t];
      if (m[t] > max) { max = m[t]; hard = t; }
    }
    const rest = Math.max(1e-10, (sum - max) / (this.shape.tones - 1));
    // signal to noise: the strongest tone against the rest, averaged. Noise alone stays under 2.4 (0.15
    // here); 3.3 (0.5, the default squelch) is about where copy ends: MFSK16 at −13 dB, MFSK32 at −10
    // (digital silence: no signal at all)
    this.ratio += ((sum < 1e-6 ? 1 : max / rest) - this.ratio) / Math.max(1, Math.min(this.nSym, 16));
    this.quality = Math.max(0, Math.min(1, (this.ratio - 2) / 2.6));
    // digital silence leaves only rounding residue in the DFTs: no signal, not full-strength soft bits
    const burst = sum < 1e-6 || max / Math.max(1e-10, sum / this.shape.tones) < 1.2;
    this.quiet = this.quality < 0.2 ? this.quiet + 1 : 0;
    // (the long modes are for fades: a transmission ends after 3 s of nothing, not 40 symbols)
    if (this.quiet > (this.shape.preamble > 1000 ? 3 * this.shape.baud : 40)) { this.inTx = false; this.locked = false; }

    // the preamble is the lowest tone, over and over: start afresh (not in the middle of a transmission,
    // where fldigi's idle can do the same)
    this.zeroRun = hard === 0 && !burst ? this.zeroRun + 1 : 0;
    // the deinterleaver as the sender's: full of coded zeros (MFSK128's is deeper than what is left of the
    // preamble by now, so starting it empty prints junk)
    // Once started, not again until the STX has come or a whole interleaver's length has gone by: in the long
    // modes (MFSK64L: 1600 symbols) the data runs on the lowest tone for 8 symbols now and then while the
    // preamble's zeros are still coming out of the sender's interleaver, and starting afresh would lose it.
    this.sinceFill++;
    // (the long modes' preamble is hundreds of symbols on the lowest tone: within an interleaver's length of
    // starting, they wait for 32 in a row)
    const fresh = this.sinceFill > this.shape.depth * this.shape.bits + 100;
    if (this.zeroRun === (this.shape.preamble > 1000 && !fresh ? 32 : 8) && !this.inTx && (this.waitStx === 0 || fresh)) {
      this.flushDecoder(); this.inlv.fill(0); this.waitStx = 8; this.locked = true; this.sinceFill = 0;
    }

    // fldigi's soft bits: every tone votes for its Gray code's bits; the strongest tone twice
    const nbit = this.shape.bits;
    const b = new Array<number>(nbit).fill(0);
    for (let t = 0; t < this.shape.tones; t++) {
      const j = ungray(t), w = t === hard ? 2 * m[t] : m[t];
      for (let k = 0; k < nbit; k++) b[k] += j & (1 << (nbit - 1 - k)) ? w : -w;
    }
    const punct = burst || (this.squelch > 0 && this.quality < this.squelch);
    const sy = b.map(v => (punct ? 128 : Math.max(0, Math.min(255, Math.round(128 + (v / Math.max(sum, 1e-10)) * 256)))));
    this.inlv.symbols(sy);
    for (const v of sy) this.pairUp(v);
    this.timing(burst);
  }

  /** Empties interleaver and decoders, so a new signal starts clean. */
  private flushDecoder() {
    this.inlv.flush();
    for (const v of this.vit) v.reset();
    this.fit = [0, 0];
    this.pair = [];
    this.nIn = 0;
    this.ended = false;
    this.vari.reset();
  }
  private waitStx = 0;
  private sinceFill = 1e9;

  /**
   * Soft bits go into the decoder in pairs. Where an odd number of bits a symbol leaves open which two belong
   * together, both ways are decoded and the better one counts.
   */
  private pairUp(v: number) {
    this.pair.push(v);
    if (this.pair.length > 2) this.pair.shift();
    const k = this.nIn++ & 1;          // 1: a pair that starts on an even bit, 0: on an odd one
    if (this.pair.length < 2) return;
    const odd = this.shape.bits & 1;
    if (!odd && !k) return;              // an even number of bits per symbol: pairs never straddle
    const [a, b] = this.pair;
    const dec = this.vit[k];
    const bit = dec.decode(a, b);
    this.fit[k] += (dec.cost - this.fit[k]) / 50;
    if (bit < 0) return;
    if (odd && this.fit[k] > this.fit[k ^ 1]) return;
    const ch = this.vari.bit(bit);
    if (ch === null || ch < 0) return;
    this.char(ch);
  }

  /** as THOR: CR STX CR … CR EOT CR frame a transmission; it prints as a new line and the text */
  private char(c: number) {
    if (c === 2) this.inTx = true;
    if (c === 4) this.inTx = false;
    if (this.waitStx > 0) { this.waitStx = c === 2 ? 0 : this.waitStx - 1; return; }
    if (this.squelch > 0 && this.quality < this.squelch) return;
    if (c === 0) return;
    if (c === 2) { this.pendCr = false; this.ended = false; return; }
    if (c === 4) { this.pendCr = false; this.afterEot = true; this.ended = true; return; }
    // after the end of a transmission, nothing until the next one: its STX, or a clear signal (the decoder
    // draining into silence or noise makes stray characters)
    if (this.ended) {
      if (c === 13 && this.afterEot) { this.afterEot = false; return; }   // the CR after EOT
      if (this.quality < 0.3) return;
      this.ended = false;
    }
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
    if (c < 32 || c === 127) return;
    this.out(String.fromCharCode(c));
  }
  private pendCr = false;
  private afterEot = false;
  private ended = false;
  /** Hands a character on, with the quality. */
  private out(ch: string) { this.heard = true; this.onChar(ch, this.quality); }

  /** symbol timing as THOR's: move the decisions to where the strongest bin peaks within the symbol */
  private acc = new Float64Array(1);
  private since = 0;
  private off = 0;
  /** Moves the symbol clock towards where the tones change. */
  private timing(burst: boolean) {
    const N = this.N;
    // a held tone (the preamble) has no tone changes to time from
    // just after a preamble the signal is there for sure: follow it before the quality has built up
    if (burst || (this.quality < 0.3 && this.guard === 0) || this.steady > 0) return;
    let best = -1, at = 0;
    for (let i = 0; i < N; i++) if (this.acc[i] > best) { best = this.acc[i]; at = i; }
    let e = ((at - this.off) % N + N) % N;
    if (e > N / 2) e -= N;
    // the long modes: most of what is on the air is the preamble's and postamble's zeros coming through the
    // interleaver, with few tone changes to time from, so small steps only (a big jump on noise puts every
    // symbol after it off)
    const slow = this.shape.preamble > 1000 && this.locked;
    const d = slow ? Math.max(-1, Math.min(1, Math.round(0.2 * e))) : Math.round(Math.abs(e) > N / 8 ? 0.8 * e : 0.2 * e);
    if (!d) return;
    this.clock += d;
    this.off = ((this.off + d) % N + N) % N;
  }
}
