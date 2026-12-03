/**
 * File Name psk.ts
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
 * PSK31 and PSK63 (BPSK, G3PLX): Varicode characters, each followed by "00".
 *   bit 0       the carrier's phase reverses (180°) during the symbol
 *   bit 1       the phase stays as it is
 *   shaping     a reversal is a cosine-shaped dip of the amplitude through zero over one symbol,
 *               so the signal is about 2 × baud wide (≈ 60 Hz for PSK31)
 *   idle        reversals (zeros), so the other station's receiver keeps its timing
 *   preamble    reversals; postamble: steady carrier (ones), then a fade, as fldigi sends it
 * Receiving: mix the carrier down, filter, find the symbol timing from where the amplitude peaks,
 * read each symbol's phase against the one before (differential, so the absolute phase doesn't matter)
 * and keep the carrier in tune with an AFC from the squared phase change.
 */

// ---------------------------------------------------------------- Varicode

/** Varicode for ASCII 0..127 (as in G3PLX's PSK31 and fldigi). */
export const VARICODE = (
  '1010101011 1011011011 1011101101 1101110111 1011101011 1101011111 1011101111 1011111101 1011111111 11101111 ' +
  '11101 1101101111 1011011101 11111 1101110101 1110101011 1011110111 1011110101 1110101101 1110101111 ' +
  '1101011011 1101101011 1101101101 1101010111 1101111011 1101111101 1110110111 1101010101 1101011101 1110111011 ' +
  '1011111011 1101111111 1 111111111 101011111 111110101 111011011 1011010101 1010111011 101111111 ' +
  '11111011 11110111 101101111 111011111 1110101 110101 1010111 110101111 10110111 10111101 ' +
  '11101101 11111111 101110111 101011011 101101011 110101101 110101011 110110111 11110101 110111101 ' +
  '111101101 1010101 111010111 1010101111 1010111101 1111101 11101011 10101101 10110101 1110111 ' +
  '11011011 11111101 101010101 1111111 111111101 101111101 11010111 10111011 11011101 10101011 ' +
  '11010101 111011101 10101111 1101111 1101101 101010111 110110101 101011101 101110101 101111011 ' +
  '1010101101 111110111 111101111 111111011 1010111111 101101101 1011011111 1011 1011111 101111 ' +
  '101101 11 111101 1011011 101011 1101 111101011 10111111 11011 111011 ' +
  '1111 111 111111 110111111 10101 10111 101 110111 1111011 1101011 ' +
  '11011111 1011101 111010101 1010110111 110111011 1010110101 1011010111 1110110101'
).split(' ');

const DECODE = new Map<string, string>(VARICODE.map((c, i) => [c, String.fromCharCode(i)]));

/** Text to bits: each character's Varicode followed by "00". A new line goes as CR LF (as fldigi
 * sends it); characters past 127 go as "?". */
export function encodeVaricode(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.replace(/\r\n?|\n/g, '\r\n')) {
    let c = ch.charCodeAt(0);
    if (c > 127) c = 63;
    for (const b of VARICODE[c]) out.push(b === '1' ? 1 : 0);
    out.push(0, 0);
  }
  return out;
}

/** Bits in, characters out: a character ends where two zeros meet. */
export class VaricodeDecoder {
  private bits = '';
  private zeros = 0;
  /** false until a "00" gap has been seen: bits before it are the tail of something we missed */
  private synced = false;
  /** one received bit: the character it completes, or '' */
  push(bit: number): string {
    if (!this.synced) {
      this.zeros = bit ? 0 : this.zeros + 1;
      if (this.zeros >= 2) { this.synced = true; this.bits = ''; }
      return '';
    }
    if (bit) {
      this.bits += '1';
      this.zeros = 0;
      if (this.bits.length > 12) { this.bits = ''; this.zeros = 0; this.synced = false; }   // garbage: wait for the next gap
      return '';
    }
    this.zeros++;
    if (this.zeros === 1) { this.bits += '0'; return ''; }
    if (this.zeros > 2) return '';
    // "00": the code ends before these two zeros
    const code = this.bits.slice(0, -1);
    this.bits = '';
    if (!code) return '';
    const ch = DECODE.get(code);
    if (ch === undefined) return '';
    if (ch === '\n' || ch === '\t') return ch;
    if (ch === '\r') return '';
    return ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? '' : ch;
  }
  reset() { this.bits = ''; this.zeros = 0; this.synced = false; }
}

// ---------------------------------------------------------------- transmit

export type PskMode = 'PSK31' | 'PSK63';
export const PSK_BAUD: Record<PskMode, number> = { PSK31: 31.25, PSK63: 62.5 };

export interface PskParams { mode: PskMode; centerHz: number }

/** BPSK with cosine-shaped reversals, chunk by chunk with continuous carrier and timing. */
export class PskModulator {
  private phase = 0;
  private sign = 1;          // the carrier's current polarity
  private carry = 0;
  constructor(private p: PskParams, private rate = 48000, private level = 0.5) {}

  set(p: Partial<PskParams> & { level?: number }) {
    if (p.mode) this.p.mode = p.mode;
    if (p.centerHz !== undefined) this.p.centerHz = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
  }

  get baud() { return PSK_BAUD[this.p.mode]; }

  /** Audio for these bits (0 = reversal). */
  bits(bits: number[]): Float32Array {
    const spb = this.rate / this.baud;
    const lens = bits.map(() => { const exact = spb + this.carry; const n = Math.floor(exact); this.carry = exact - n; return n; });
    const out = new Float32Array(lens.reduce((a, b) => a + b, 0));
    const step = (2 * Math.PI * this.p.centerHz) / this.rate;
    let k = 0;
    bits.forEach((b, i) => {
      const n = lens[i];
      const from = this.sign, to = b ? this.sign : -this.sign;
      for (let j = 0; j < n; j++) {
        // amplitude goes from `from` to `to` along half a cosine: through zero at mid-symbol on a reversal
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (j + 0.5)) / n);
        const a = from * (1 - w) + to * w;
        out[k++] = this.level * a * Math.sin(this.phase);
        this.phase += step;
      }
      this.phase %= 2 * Math.PI;
      this.sign = to;
    });
    return out;
  }

  text(t: string) { return this.bits(encodeVaricode(t)); }
  /** reversals: preamble and the idle between typed characters */
  idle(symbols: number) { return this.bits(new Array(symbols).fill(0)); }
  /** steady carrier: postamble */
  carrier(symbols: number) { return this.bits(new Array(symbols).fill(1)); }

  /** Ramp the last few ms down to silence (key-up without a click). */
  static fadeOut(w: Float32Array, rate = 48000, ms = 20) {
    const n = Math.min(w.length, Math.round((rate * ms) / 1000));
    for (let i = 0; i < n; i++) w[w.length - n + i] *= 0.5 + 0.5 * Math.cos((Math.PI * (i + 1)) / n);
    return w;
  }
}

// ---------------------------------------------------------------- receive

export interface PskDemodOptions extends PskParams {
  /** 0..1: print only while the signal is at least this clear (0 = everything) */
  squelch?: number;
  /** keep the carrier in tune, ± this many Hz (0 = off) */
  afcHz?: number;
}

/** 24 filtered samples per symbol, whatever the speed. */
const SPS = 24;
/** baseband samples for the coarse frequency search: 0.68 s at PSK31, 0.34 s at PSK63 */
const SEARCH_N = 512;

/** Windowed-sinc low-pass, `n` taps, cutoff as a fraction of the sample rate. */
function lowpass(n: number, cutoff: number): Float64Array {
  const h = new Float64Array(n);
  const m = (n - 1) / 2;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - m;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const win = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1));   // Blackman
    h[i] = sinc * win;
    sum += h[i];
  }
  for (let i = 0; i < n; i++) h[i] /= sum;
  return h;
}

/**
 * Sound card samples (12 kHz) in, characters out (callback).
 * `quality` is how clean the last symbols' phase changes were (0 noise .. 1 perfect), for the meter;
 * `offsetHz` is how far the AFC has pulled from the set frequency.
 */
export class PskDemodulator {
  private o: Required<PskDemodOptions>;
  private decim = 16;
  private ncoPh = 0;
  private afc = 0;               // Hz added to the set frequency
  private accI = 0; private accQ = 0; private accN = 0;
  private fir: Float64Array = new Float64Array(1);
  private bufI: Float64Array = new Float64Array(1); private bufQ: Float64Array = new Float64Array(1);
  private bi = 0;
  private since = 0;             // filtered samples since the last symbol was read
  private period = SPS;          // filtered samples until the next one (SPS ± 1 while the timing moves)
  private mag = new Float64Array(SPS);   // average amplitude by position after the read point
  private prevI = 0; private prevQ = 0;
  private varicode = new VaricodeDecoder();
  private qual = 0;
  private outside = false;       // the last search put the carrier past the AFC range: print nothing
  // coarse search: recent baseband (before the filter), to find the signal's centre while not locked
  private ringI = new Float64Array(SEARCH_N); private ringQ = new Float64Array(SEARCH_N);
  private ringPos = 0; private ringFill = 0;
  private symbols = 0;
  quality = 0;

  constructor(o: PskDemodOptions, private onChar: (ch: string, quality: number) => void, private rate = 12000) {
    this.o = { squelch: 0, afcHz: 25, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) } as Required<PskDemodOptions>;
    this.setup();
  }

  get offsetHz() { return this.afc; }
  get params(): Required<PskDemodOptions> { return { ...this.o }; }

  set(p: Partial<PskDemodOptions>) {
    const retune = (p.mode !== undefined && p.mode !== this.o.mode) || (p.centerHz !== undefined && p.centerHz !== this.o.centerHz);
    Object.assign(this.o, Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)));
    if (retune) this.setup();
  }

  private setup() {
    const baud = PSK_BAUD[this.o.mode];
    this.decim = Math.round(this.rate / (baud * SPS));          // 16 for PSK31, 8 for PSK63
    // pass about ±1 baud around the carrier, over four symbols
    const fs = this.rate / this.decim;
    this.fir = lowpass(4 * SPS + 1, (1.0 * baud) / fs);
    this.bufI = new Float64Array(this.fir.length); this.bufQ = new Float64Array(this.fir.length);
    this.bi = 0; this.since = 0; this.period = SPS; this.accI = this.accQ = this.accN = 0;
    this.mag.fill(0);
    this.afc = 0;
    this.ringPos = this.ringFill = this.symbols = 0;
    this.prevI = this.prevQ = 0;
    this.outside = false;
    this.qual = this.quality = 0;
    this.varicode.reset();
  }

  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    const twoPi = 2 * Math.PI;
    for (let k = 0; k < samples.length; k++) {
      const x = samples[k] * scale;
      this.accI += x * Math.cos(this.ncoPh);
      this.accQ -= x * Math.sin(this.ncoPh);
      this.ncoPh += (twoPi * (this.o.centerHz + this.afc)) / this.rate;
      if (this.ncoPh > twoPi) this.ncoPh -= twoPi;
      if (++this.accN < this.decim) continue;
      this.filtered(this.accI / this.decim, this.accQ / this.decim);
      this.accI = this.accQ = this.accN = 0;
    }
  }

  private filtered(i0: number, q0: number) {
    this.ringI[this.ringPos] = i0; this.ringQ[this.ringPos] = q0;
    this.ringPos = (this.ringPos + 1) % SEARCH_N;
    if (this.ringFill < SEARCH_N) this.ringFill++;
    const n = this.fir.length;
    this.bufI[this.bi] = i0; this.bufQ[this.bi] = q0;
    this.bi = (this.bi + 1) % n;
    let I = 0, Q = 0;
    for (let j = 0, p = this.bi; j < n; j++, p = (p + 1) % n) { I += this.fir[j] * this.bufI[p]; Q += this.fir[j] * this.bufQ[p]; }

    // symbol timing: the amplitude is largest mid-symbol (reversals dip to zero at the edges), so
    // read where the average amplitude peaks. mag[j] is the average j samples after the read point.
    const j = this.since % SPS;
    this.mag[j] = this.mag[j] * 0.95 + Math.hypot(I, Q) * 0.05;
    if (++this.since < this.period) return;
    this.since = 0;
    this.symbol(I, Q);   // the read point is the sample just taken: offset period-1 ≡ "now"
    // where is the peak, relative to now? (-SPS/2 .. SPS/2)
    let best = 0;
    for (let k = 1; k < SPS; k++) if (this.mag[k] > this.mag[best]) best = k;
    const now = (this.period - 1) % SPS;
    const d = ((best - now + SPS + SPS / 2) % SPS) - SPS / 2;
    // move at most one sample per symbol, so noise doesn't make the timing jump
    const step = Math.sign(d);
    this.period = SPS + step;
    // keep mag[] relative to the new read point: offset k now means k - (now + 1) of the old one
    const shift = (now + 1) % SPS;
    if (shift) { const m = Float64Array.from(this.mag); for (let k = 0; k < SPS; k++) this.mag[k] = m[(k + shift) % SPS]; }
  }

  private symbol(I: number, Q: number) {
    // phase change since the last symbol: near 0 = bit 1, near 180° = bit 0
    const re = I * this.prevI + Q * this.prevQ;
    const im = Q * this.prevI - I * this.prevQ;
    this.prevI = I; this.prevQ = Q;
    const m = Math.hypot(re, im);
    if (m === 0) return;
    const bit = re > 0 ? 1 : 0;
    // squared phase change takes the data out: what is left is tuning error (and noise)
    const c2 = (re * re - im * im) / (m * m), s2 = (2 * re * im) / (m * m);
    // its cosine averages 1 for a clean signal and 0 for noise
    this.qual = this.qual * 0.9 + c2 * 0.1;
    this.quality = Math.max(0, this.qual);
    if (this.o.afcHz > 0 && this.qual > 0.3) {
      const err = Math.atan2(s2, c2) / 2;                               // radians per symbol
      const hz = err * PSK_BAUD[this.o.mode] / (2 * Math.PI);
      this.afc = Math.max(-this.o.afcHz, Math.min(this.o.afcHz, this.afc + hz * 0.1));
    }
    // look for the signal's centre near the set frequency: every 8 symbols while not locked, and every
    // 32 when locked, because half a baud off (15.6 Hz at PSK31) every symbol turns 180° more and the
    // squared phase looks perfectly clean: only the spectrum shows that the carrier is elsewhere
    if (this.o.afcHz > 0 && this.ringFill === SEARCH_N && ++this.symbols % (this.qual < 0.5 ? 8 : 32) === 0) this.search(this.qual >= 0.5);
    const ch = this.varicode.push(bit);
    // below 0.25 it is noise, or the first symbols before the filter and timing have settled
    if (ch && !this.outside && this.qual >= Math.max(0.25, this.o.squelch)) this.onChar(ch, this.qual);
  }

  /**
   * Coarse tuning, as fldigi's search: the PSK spectrum is symmetric about its carrier, so the
   * power-weighted centre of what is within ±(AFC range + baud) is the carrier. It moves the AFC only
   * when something clearly stands above the noise there.
   */
  private search(locked = false) {
    const baud = PSK_BAUD[this.o.mode];
    const fs = this.rate / this.decim;
    const df = fs / SEARCH_N;
    const reach = this.o.afcHz + baud;
    const kMax = Math.ceil(reach / df);
    const pow: number[] = [];
    for (let k = -kMax; k <= kMax; k++) {
      const w = (-2 * Math.PI * k) / SEARCH_N;
      let re = 0, im = 0;
      for (let n = 0; n < SEARCH_N; n++) {
        const p = (this.ringPos + n) % SEARCH_N;          // oldest first
        const c = Math.cos(w * n), s = Math.sin(w * n);
        re += this.ringI[p] * c - this.ringQ[p] * s;
        im += this.ringI[p] * s + this.ringQ[p] * c;
      }
      pow.push(re * re + im * im);
    }
    const sorted = [...pow].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length / 4)];
    const peak = sorted[sorted.length - 1];
    if (peak < 8 * floor) { this.outside = false; return; }   // nothing there
    // centre of the power above the floor, then again within ±baud of that (keeps a neighbour out)
    const centre = (lo: number, hi: number) => {
      let sw = 0, sf = 0;
      for (let i = 0; i < pow.length; i++) {
        const f = (i - kMax) * df;
        if (f < lo || f > hi) continue;
        const w = Math.max(0, pow[i] - floor);
        sw += w; sf += w * f;
      }
      return sw > 0 ? sf / sw : 0;
    };
    let c = centre(-reach, reach);
    c = centre(c - baud, c + baud);
    // locked: the phase loop is the fine tuning; move only for a real miss (a half-baud alias)
    if (Math.abs(c) < (locked ? baud / 4 : df / 2)) { this.outside = false; return; }
    const want = this.afc + c;
    this.afc = Math.max(-this.o.afcHz, Math.min(this.o.afcHz, want));
    // a signal further off than the AFC reaches can still look locked (an alias): keep it off the screen
    this.outside = Math.abs(want - this.afc) > baud / 4;
    this.ringFill = 0;                                     // what is in the ring was mixed with the old tuning
  }
}
