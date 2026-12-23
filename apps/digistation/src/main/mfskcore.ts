/**
 * File Name mfskcore.ts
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
 * Purpose : What THOR, MFSK and others share: varicode, error correction, interleaver.
 *
 * The parts THOR and MFSK share, written out from fldigi (GPL, w1hkj/fldigi src/mfsk, src/thor,
 * src/viterbi) so the signals are the same:
 *
 *  - the IZ8BLY MFSK varicode: 256 characters, each code starts with 1 and ends with 00, no code
 *    contains 00 inside, so "100" followed by a 1 ends a character;
 *  - the rate-1/2 convolutional code, K = 7, polynomials 0x6D and 0x4F ("NASA"): two bits out per
 *    bit in, the 0x6D one first;
 *  - a soft-decision Viterbi decoder for it (soft bits 0 … 255, 128 = nothing known);
 *  - fldigi's diagonal interleaver: size × size bits, depth blocks deep, so a burst of noise is spread
 *    over many decoded bits.
 */

/** the MFSK varicode, by character code: the bits are the number written in binary */
export const MFSK_VARICODE: readonly number[] = [
  0x75C, 0x760, 0x768, 0x76C, 0x770, 0x774, 0x778, 0x77C, 0x0A8, 0x780, 0x7A0, 0x7A8, 0x7AC, 0x0AC, 0x7B0, 0x7B4,
  0x7B8, 0x7BC, 0x7C0, 0x7D0, 0x7D4, 0x7D8, 0x7DC, 0x7E0, 0x7E8, 0x7EC, 0x7F0, 0x7F4, 0x7F8, 0x7FC, 0x800, 0xA00,
  0x004, 0x1C0, 0x1FC, 0x2D8, 0x2A8, 0x2A0, 0x200, 0x1BC, 0x1F4, 0x1F0, 0x2B4, 0x1E0, 0x0A0, 0x1D8, 0x1D4, 0x1E8,
  0x0E0, 0x0F0, 0x140, 0x154, 0x174, 0x160, 0x16C, 0x1A0, 0x180, 0x1AC, 0x1EC, 0x1F8, 0x2C0, 0x1DC, 0x2BC, 0x1D0,
  0x280, 0x0BC, 0x100, 0x0D4, 0x0DC, 0x0B8, 0x0F8, 0x150, 0x158, 0x0C0, 0x1B4, 0x17C, 0x0F4, 0x0E8, 0x0FC, 0x0D0,
  0x0EC, 0x1B0, 0x0D8, 0x0B4, 0x0B0, 0x15C, 0x1A8, 0x168, 0x170, 0x178, 0x1B8, 0x2E8, 0x2D0, 0x2EC, 0x2D4, 0x2B0,
  0x2AC, 0x014, 0x060, 0x038, 0x034, 0x008, 0x050, 0x058, 0x030, 0x018, 0x080, 0x070, 0x02C, 0x040, 0x01C, 0x010,
  0x054, 0x078, 0x020, 0x028, 0x00C, 0x03C, 0x06C, 0x068, 0x074, 0x05C, 0x07C, 0x2DC, 0x2B8, 0x2E0, 0x2F0, 0xA80,
  0xAA0, 0xAA8, 0xAAC, 0xAB0, 0xAB4, 0xAB8, 0xABC, 0xAC0, 0xAD0, 0xAD4, 0xAD8, 0xADC, 0xAE0, 0xAE8, 0xAEC, 0xAF0,
  0xAF4, 0xAF8, 0xAFC, 0xB00, 0xB40, 0xB50, 0xB54, 0xB58, 0xB5C, 0xB60, 0xB68, 0xB6C, 0xB70, 0xB74, 0xB78, 0xB7C,
  0x2F4, 0x2F8, 0x2FC, 0x300, 0x340, 0x350, 0x354, 0x358, 0x35C, 0x360, 0x368, 0x36C, 0x370, 0x374, 0x378, 0x37C,
  0x380, 0x3A0, 0x3A8, 0x3AC, 0x3B0, 0x3B4, 0x3B8, 0x3BC, 0x3C0, 0x3D0, 0x3D4, 0x3D8, 0x3DC, 0x3E0, 0x3E8, 0x3EC,
  0x3F0, 0x3F4, 0x3F8, 0x3FC, 0x400, 0x500, 0x540, 0x550, 0x554, 0x558, 0x55C, 0x560, 0x568, 0x56C, 0x570, 0x574,
  0x578, 0x57C, 0x580, 0x5A0, 0x5A8, 0x5AC, 0x5B0, 0x5B4, 0x5B8, 0x5BC, 0x5C0, 0x5D0, 0x5D4, 0x5D8, 0x5DC, 0x5E0,
  0x5E8, 0x5EC, 0x5F0, 0x5F4, 0x5F8, 0x5FC, 0x600, 0x680, 0x6A0, 0x6A8, 0x6AC, 0x6B0, 0x6B4, 0x6B8, 0x6BC, 0x6C0,
  0x6D0, 0x6D4, 0x6D8, 0x6DC, 0x6E0, 0x6E8, 0x6EC, 0x6F0, 0x6F4, 0x6F8, 0x6FC, 0x700, 0x740, 0x750, 0x754, 0x758,
];

const VARI_DECODE = new Map<number, number>(MFSK_VARICODE.map((v, c) => [v, c]));

/** the bits of a character's code, first sent first */
export function variBits(c: number): number[] {
  const v = MFSK_VARICODE[c & 0xff];
  const out: number[] = [];
  for (let b = 31 - Math.clz32(v); b >= 0; b--) out.push((v >> b) & 1);
  return out;
}

/** decoded bits to characters (-1 for a code that is not in the table) */
export class VariDecoder {
  private sh = 1;
  /** a code overflowed: the cut can fall inside a code, so the code that ends at the next real "001" is dropped */
  private lost = false;
  /** add a bit; returns a character code when one ends, else null */
  bit(b: number): number | null {
    this.sh = ((this.sh << 1) | (b ? 1 : 0)) >>> 0;
    if ((this.sh & 7) === 1) {
      const code = this.sh >>> 1;
      this.sh = 1;
      if (this.lost) { this.lost = false; return -1; }
      return VARI_DECODE.get(code) ?? -1;
    }
    // longer than any code (a run of 1s, or fldigi's idle: a 1 and 32 zeros): drop it, as fldigi's 32-bit
    // register does when the bits shift out; the next 1 then ends an empty code, which prints nothing
    // (the register keeps its last two bits, so only two real zeros and a 1 end a code, even across the cut;
    // the rest of a code cut in two, such as the 100 at the end of a NUL, would otherwise read as a character)
    if (this.sh > 0x7fffffff >>> 8) { this.sh = 4 | (this.sh & 3); this.lost = true; }
    return null;
  }
  /** Starts at the next character's beginning. */
  reset() { this.sh = 1; this.lost = false; }
}

const parity = (x: number) => { x ^= x >> 16; x ^= x >> 8; x ^= x >> 4; x ^= x >> 2; x ^= x >> 1; return x & 1; };

export const NASA_K = 7;
export const NASA_POLY1 = 0x6d;
export const NASA_POLY2 = 0x4f;

/** fldigi's encoder: output = parity(reg & poly1) | parity(reg & poly2) << 1, the newest bit in bit 0 */
export class ConvEncoder {
  private reg = 0;
  private out: Uint8Array;
  private mask: number;
  /** Tabulates both output bits for every state of the register. */
  constructor(readonly k = NASA_K, poly1 = NASA_POLY1, poly2 = NASA_POLY2) {
    this.mask = (1 << k) - 1;
    this.out = new Uint8Array(1 << k);
    for (let i = 0; i < this.out.length; i++) this.out[i] = parity(i & poly1) | (parity(i & poly2) << 1);
  }
  /** one bit in, two out: bit 0 is sent first */
  encode(bit: number): number {
    this.reg = ((this.reg << 1) | (bit ? 1 : 0)) & this.mask;
    return this.out[this.reg];
  }
  /** The table: bit 0 is the first polynomial's output, bit 1 the second's. */
  table() { return this.out; }
}

/**
 * Soft-decision Viterbi decoder for a rate-1/2 code (K up to about 9). Takes symbol pairs (0 … 255
 * each, 128 for an erasure) and gives one decoded bit per pair, delay pairs late. quality() is how
 * well the best path fits the symbols lately (0 … 1).
 */
export class SoftViterbi {
  private states: number;
  private metric: Float64Array;
  private next: Float64Array;
  private surv: Uint8Array[];       // per step: the bit that left each state's predecessor
  private pos = 0;
  private filled = 0;
  private out: Uint8Array;
  private fit = 0.5;
  /** the best path's cost for the last pair (0 perfect … 510 all wrong): which of two pairings fits */
  cost = 0;
  /** `delay` is how many bits back a decision is made. */
  constructor(readonly k = NASA_K, poly1 = NASA_POLY1, poly2 = NASA_POLY2, readonly delay = 45) {
    this.states = 1 << (k - 1);
    this.out = new ConvEncoder(k, poly1, poly2).table();
    this.metric = new Float64Array(this.states);
    this.next = new Float64Array(this.states);
    this.surv = Array.from({ length: delay }, () => new Uint8Array(this.states));
    this.reset();
  }
  /** Forgets every path. */
  reset() {
    this.metric.fill(0);
    this.filled = 0;
    this.pos = 0;
  }
  /** a pair of soft symbols (first sent first); returns the bit decided delay pairs ago, or -1 while filling */
  decode(s0: number, s1: number): number {
    const S = this.states, half = S >> 1;
    // cost of each 2-bit output: how far the symbols are from it
    const c = [s0 + s1, (255 - s0) + s1, s0 + (255 - s1), (255 - s0) + (255 - s1)];
    // a pair that says nothing (128 is 'don't know', but costs 256 / 255 / 255 / 254 above, leaning to 11):
    // every output the same, and a 0 bit a hair cheaper, so silence after a transmission decodes as zeros
    // (nothing printed) instead of a made-up path
    const unknown = s0 === 128 && s1 === 128;
    if (unknown) c.fill(255);
    const one = unknown ? 0.5 : 0;
    const sv = this.surv[this.pos];
    let best = Infinity, bestS = 0;
    for (let ns = 0; ns < S; ns++) {
      // ns = ((ps << 1) | bit) & (S-1): the predecessors are ps = ns >> 1 and ns >> 1 | half
      const bit = ns & 1;
      const p0 = ns >> 1, p1 = p0 | half;
      const m0 = this.metric[p0] + c[this.out[(p0 << 1) | bit]] + bit * one;
      const m1 = this.metric[p1] + c[this.out[(p1 << 1) | bit]] + bit * one;
      const m = m0 <= m1 ? m0 : m1;
      sv[ns] = m0 <= m1 ? 0 : 1;           // which predecessor (its top bit)
      this.next[ns] = m;
      if (m < best) { best = m; bestS = ns; }
    }
    // keep the numbers small
    this.cost = best;
    for (let i = 0; i < S; i++) this.metric[i] = this.next[i] - best;
    this.pos = (this.pos + 1) % this.delay;
    if (this.filled < this.delay) { this.filled++; if (this.filled < this.delay) return -1; }
    // trace back from the best state to the step delay ago
    let s = bestS;
    let p = (this.pos - 1 + this.delay) % this.delay;
    for (let i = 0; i < this.delay - 1; i++) {
      s = (s >> 1) | (this.surv[p][s] ? half : 0);
      p = (p - 1 + this.delay) % this.delay;
    }
    return s & 1;
  }
  /** feed the fit of a decided pair, from the caller's re-encoding (0 … 1) */
  noteFit(f: number) { this.fit += 0.05 * (f - this.fit); }
  /** How well the soft bits fit the code. */
  get quality() { return this.fit; }
  /** The code's output table. */
  decided() { return this.out; }
}

/** fldigi's interleaver: size symbols at a time, depth blocks of size × size */
export class Interleaver {
  private table: Uint8Array;
  /** `forward` interleaves (transmit), otherwise it undoes that (receive). */
  constructor(readonly size: number, readonly depth: number, readonly forward: boolean) {
    this.table = new Uint8Array(size * size * depth);
    this.flush();
  }
  /** Empties it: zeros for sending, "nothing known" (128) for receiving. */
  flush() { this.table.fill(this.forward ? 0 : 128); }
  /** fill with this soft value (0: the coded zeros fldigi's transmitter starts with) */
  fill(v: number) { this.table.fill(v); }
  /** A cell's place in the table. */
  private at(k: number, i: number, j: number) { return this.size * this.size * k + this.size * i + j; }
  /** size symbols in, size out (in place) */
  symbols(sy: number[] | Uint8Array) {
    const n = this.size, t = this.table;
    for (let k = 0; k < this.depth; k++) {
      for (let i = 0; i < n; i++) for (let j = 0; j < n - 1; j++) t[this.at(k, i, j)] = t[this.at(k, i, j + 1)];
      for (let i = 0; i < n; i++) t[this.at(k, i, n - 1)] = sy[i];
      for (let i = 0; i < n; i++) sy[i] = t[this.forward ? this.at(k, i, n - i - 1) : this.at(k, i, i)];
    }
  }
  /** size bits of a number (the top one first) in, out */
  bits(v: number): number {
    const sy: number[] = [];
    for (let i = 0; i < this.size; i++) sy.push((v >> (this.size - i - 1)) & 1);
    this.symbols(sy);
    let o = 0;
    for (let i = 0; i < this.size; i++) o = (o << 1) | sy[i];
    return o;
  }
}
