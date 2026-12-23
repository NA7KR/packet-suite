/**
 * File Name olivia.ts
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
 * Purpose : Olivia and Contestia modem.
 *
 * Olivia MFSK (Pawel Jalocha, SP9VRC), written from the published draft specification.
 *
 *   tones      2^bps tones (8, 16, 32 …) spread over the bandwidth: spacing = bandwidth / tones,
 *              one symbol every 1 / spacing seconds (31.25 baud for 16/500)
 *   shaping    each symbol is a Hann-shaped burst two symbols long; neighbours overlap by half, so the
 *              amplitude stays constant; the phase of each burst is ±90° at random (a repeated tone is
 *              not a pure carrier)
 *   block      64 symbols carry `bps` characters: every character (7 bits) becomes a 64-element Walsh
 *              vector (6 bits pick the function, the 7th is its sign), scrambled with a 64-bit code
 *              (rotated by 13 bits for each next vector) and interleaved so that vector j's bit i
 *              rides in symbol i, bit position (i + j) mod bps. Symbol values go out Gray coded.
 *   receive    a Hann-weighted correlation of the last two symbol times against every tone, four times
 *              per symbol; soft bits go through the same steps backwards and a fast Hadamard transform
 *              picks each character. The scrambling code makes anything but a real Olivia signal (or
 *              block alignment) decode as noise, which is how the receiver finds the block start.
 *
 * Checked bit for bit against fldigi's encoder (src/include/jalocha/pj_mfsk.h): the same tone numbers
 * for every block. fldigi's Walsh vectors carry an extra sign, (−1)^popcount(k), copied here.
 *
 * Contestia (Nick Fedoseev, UT2UZ) is the same with smaller blocks: 32 symbols, 6-bit characters
 * (capitals, figures and a few signs; fldigi's table), its own 32-bit scrambling code rotated by 5 bits
 * per vector. Twice the characters a second of Olivia with the same tones, a little less sensitive.
 */

// ------------------------------------------------------------------ parameters

/** Tones and bandwidth, as people name them. */
export type OliviaPreset = '8/250' | '8/500' | '16/500' | '16/1000' | '32/1000';
/** tones / bandwidth (Hz), as they are named on the air and in ADIF (submode "OLIVIA 16/500") */
export const OLIVIA_PRESETS: OliviaPreset[] = ['8/250', '8/500', '16/500', '16/1000', '32/1000'];
export const OLIVIA_DEFAULT: OliviaPreset = '16/500';

/** One preset's numbers. */
export interface OliviaShape {
  tones: number;
  bw: number;
  /** bits per symbol = log2(tones), and the characters in a block */
  bps: number;
  /** tone spacing = symbol rate, Hz */
  spacing: number;
}

/** The same for Contestia. */
export type ContestiaPreset = '4/125' | '4/250' | '8/250' | '8/500' | '16/500' | '16/1000' | '32/1000';
export const CONTESTIA_PRESETS: ContestiaPreset[] = ['4/125', '4/250', '8/250', '8/500', '16/500', '16/1000', '32/1000'];
export const CONTESTIA_DEFAULT: ContestiaPreset = '8/250';

/** A preset's numbers; an unknown one gives the default. */
export function oliviaShape(p: string, contestia = false): OliviaShape {
  const list: string[] = contestia ? CONTESTIA_PRESETS : OLIVIA_PRESETS;
  const [t, b] = (list.includes(p) ? p : contestia ? CONTESTIA_DEFAULT : OLIVIA_DEFAULT).split('/').map(Number);
  return { tones: t, bw: b, bps: Math.log2(t), spacing: b / t };
}

/** Preset and centre frequency. */
export interface OliviaParams { preset: string; centerHz: number; /** Contestia instead of Olivia */ contestia?: boolean }

export const OLIVIA_BLOCK = 64;           // symbols in a block (Contestia: 32)
export const CONTESTIA_BLOCK = 32;
const blockLen = (contestia?: boolean) => (contestia ? CONTESTIA_BLOCK : OLIVIA_BLOCK);

// ------------------------------------------------------------------ coding

const CODE = 0xE257E6D0291574ECn;
const CODE_CONTESTIA = 0xEDB88320n;

/** the scrambling bits for vector j: bit i is code bit (13·j + i) mod 64 (Contestia: (5·j + i) mod 32) */
const SCRAMBLE = new Map<string, Uint8Array>();
/** The scrambling bits for character j of a block, kept once made. */
function scramble(j: number, contestia = false): Uint8Array {
  const key = `${contestia ? 'c' : 'o'}${j}`;
  let bits = SCRAMBLE.get(key);
  if (!bits) {
    const L = blockLen(contestia), code = contestia ? CODE_CONTESTIA : CODE, sh = contestia ? 5 : 13;
    bits = new Uint8Array(L);
    for (let i = 0; i < L; i++) bits[i] = Number((code >> BigInt((sh * j + i) % L)) & 1n);
    SCRAMBLE.set(key, bits);
  }
  return bits;
}

/** a character → Contestia's 6-bit code (fldigi's table): capitals, figures and signs; space 59, CR 60 */
export function contestiaCode(c: number): number {
  if (c >= 97 && c <= 122) c -= 32;
  if (c === 32) return 59;
  if (c === 13) return 60;
  if (c === 10 || c === 0) return 0;
  if (c === 8) return 61;
  if (c >= 33 && c <= 90) return c - 32;
  return 63 - 32;                                    // '?'
}
/** Contestia's code → a character (0 = nothing) */
export function contestiaChar(v: number): number {
  if (v === 0) return 0;
  if (v === 59) return 32;
  if (v === 60) return 13;
  if (v === 61) return 8;
  return v + 32;
}

const popParity = (x: number) => { x ^= x >> 4; x ^= x >> 2; x ^= x >> 1; return x & 1; };
const gray = (x: number) => x ^ (x >> 1);
const binary = (g: number) => { let x = g; for (let s = 1; s < 16; s <<= 1) x ^= x >> s; return x; };

/** Hadamard (natural order) of x.length values, in place: c[k] = Σ x[i]·(−1)^popcount(i&k) */
function fht(x: Float64Array) {
  const L = x.length;
  for (let len = 1; len < L; len <<= 1) {
    for (let i = 0; i < L; i += len << 1) {
      for (let k = i; k < i + len; k++) { const a = x[k], b = x[k + len]; x[k] = a + b; x[k + len] = a - b; }
    }
  }
}

/** `bps` characters (7-bit codes, Contestia 6-bit; missing ones are 0) → the 64 (32) tone numbers of a block. */
export function oliviaEncodeBlock(chars: ArrayLike<number>, bps: number, contestia = false): number[] {
  const L = blockLen(contestia);
  const value = new Array<number>(L).fill(0);
  for (let j = 0; j < bps; j++) {
    const c = (chars[j] ?? 0) & (2 * L - 1);
    // fldigi's Walsh vector k is (−1)^popcount(i & k) times (−1)^popcount(k): the sign flips with k's parity
    const k = c & (L - 1), neg = (c >= L ? 1 : 0) ^ popParity(k);
    const code = scramble(j, contestia);
    for (let i = 0; i < L; i++) {
      const wNeg = popParity(i & k) ^ neg;          // 1 where the Walsh value is −1
      value[i] |= (wNeg ^ code[i]) << ((i + j) % bps);
    }
  }
  return value.map(gray);
}

/**
 * Soft bits of the 64 symbols (`soft[i][b]` positive = bit b was a 1, magnitude = how sure) → characters.
 * `ratio[j]` is how far vector j's best Walsh match stands above the rest (about 2.5 for noise, much
 * more for a real character).
 */
export function oliviaDecodeBlock(soft: ArrayLike<ArrayLike<number>>, bps: number, contestia = false): { chars: number[]; ratio: number[] } {
  const L = blockLen(contestia);
  const chars: number[] = [], ratio: number[] = [];
  const x = new Float64Array(L);
  for (let j = 0; j < bps; j++) {
    const code = scramble(j, contestia);
    for (let i = 0; i < L; i++) {
      const s = soft[i][(i + j) % bps];
      x[i] = code[i] ? s : -s;                      // un-scramble, then bit 1 means a Walsh value of −1
    }
    fht(x);
    let best = 0, bestAbs = 0, sumSq = 0;
    for (let k = 0; k < L; k++) { const a = Math.abs(x[k]); sumSq += a * a; if (a > bestAbs) { bestAbs = a; best = k; } }
    const rest = Math.sqrt(Math.max(1e-12, (sumSq - bestAbs * bestAbs) / (L - 1)));
    ratio.push(bestAbs / rest);
    const v = best + ((x[best] < 0 ? 1 : 0) ^ popParity(best) ? L : 0);
    chars.push(contestia ? contestiaChar(v) : v);
  }
  return { chars, ratio };
}

/** Text → 7-bit codes: a new line is one LF, anything past 127 goes as "?".
 * Contestia: its 6-bit codes, a new line as CR (fldigi's receiver prints CR as a new line, LF not at all). */
export function oliviaChars(text: string, contestia = false): number[] {
  const out: number[] = [];
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    let c = ch.charCodeAt(0);
    if (c > 127) c = 63;
    if (c < 32 && c !== 10) continue;                // NUL is the filler; no other controls
    out.push(contestia ? contestiaCode(c === 10 ? 13 : c) : c);
  }
  return out;
}

// ------------------------------------------------------------------ transmit

/** Continuous Olivia audio, a block at a time. */
export class OliviaModulator {
  private shape: OliviaShape;
  private tail: Float32Array;
  private phaseSeed = 0x5EED1234;
  /** `tail` holds the half of the last symbol that overlaps the next. */
  constructor(private p: OliviaParams, private rate = 48000, private level = 0.5) {
    this.shape = oliviaShape(p.preset, p.contestia);
    this.tail = new Float32Array(this.symbolLen());
  }
  /** Symbols in a block: 64, Contestia 32. */
  private get L() { return blockLen(this.p.contestia); }

  /** Changes settings; a new preset drops the overlap. */
  set(p: Partial<OliviaParams> & { level?: number }) {
    if ((p.preset !== undefined && p.preset !== this.p.preset) || (p.contestia !== undefined && p.contestia !== !!this.p.contestia)) {
      if (p.preset !== undefined) this.p.preset = p.preset;
      if (p.contestia !== undefined) this.p.contestia = p.contestia;
      this.shape = oliviaShape(this.p.preset, this.p.contestia); this.tail = new Float32Array(this.symbolLen());
    }
    if (p.centerHz !== undefined) this.p.centerHz = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
  }

  /** Bits a symbol, which is also the characters in a block. */
  get bps() { return this.shape.bps; }
  /** samples in a symbol, and so the time between block edges is 64 × this */
  symbolLen() { return Math.round(this.rate / this.shape.spacing); }
  /** seconds one block lasts */
  get blockSeconds() { return (this.L * this.symbolLen()) / this.rate; }

  /** ±90° by chance, from a simple generator so tests repeat. */
  private coin() {
    this.phaseSeed = (Math.imul(this.phaseSeed, 1664525) + 1013904223) >>> 0;
    return this.phaseSeed >>> 31 ? Math.PI / 2 : -Math.PI / 2;
  }

  /** The 64 symbols of one block of characters (padded with NULs). Returns 64 symbol times of audio;
   * the last symbol's second half is kept for the next block (or `flush`). */
  block(chars: ArrayLike<number>): Float32Array {
    const { tones, spacing, bps } = this.shape;
    const n = this.symbolLen();
    const win = 2 * n;
    const L = this.L;
    const out = new Float32Array((L + 1) * n);
    out.set(this.tail, 0);
    const toneNo = oliviaEncodeBlock(chars, bps, this.p.contestia);
    const w = 2 * Math.PI / this.rate;
    for (let i = 0; i < L; i++) {
      const f = this.p.centerHz + (toneNo[i] - (tones - 1) / 2) * spacing;
      const ph = this.coin();
      const base = i * n;
      for (let s = 0; s < win; s++) {
        const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * (s + 0.5)) / win);
        out[base + s] += this.level * hann * Math.sin(w * f * s + ph);
      }
    }
    this.tail = out.slice(L * n, (L + 1) * n);
    return out.subarray(0, L * n);
  }

  /** the faded-out end of the last symbol, one symbol time */
  flush(): Float32Array {
    const t = this.tail;
    this.tail = new Float32Array(t.length);
    return t;
  }
}

// ------------------------------------------------------------------ receive

/** Receiver settings. */
export interface OliviaDemodOptions extends OliviaParams {
  /** 0..1: print only blocks at least this clear (0 = everything that holds the lock) */
  squelch?: number;
}

const HOPS = 4;                       // correlations per symbol time
const CLIP = 3;                       // soft bits are limited to ±this

/**
 * Mean best-to-rest ratio of a block's vectors. Noise alone gives about 2.9 ± 0.2 (never above 3.5 in
 * tests); a signal at −12 dB SNR (3 kHz) is above 5, at −14 dB about 4–6.
 */
interface Gates {
  lock: number;    // two blocks in a row at least this clear: lock (and no single vector far behind)
  gate: number;    // a block must be this clear to be printed
  drop: number;    // three blocks below this in a row: the signal has gone, look again
  floor: number;   // no vector of a locking block below this
  zero: number;    // the meter's zero
}
const OLIVIA_GATES: Gates = { lock: 3.9, gate: 3.6, drop: 3.4, floor: 2.9, zero: 2.6 };
/** Contestia: the same gates print nothing in 10 minutes of noise at any speed and copy 8/250 at −12 dB */
const CONTESTIA_GATES: Gates = { ...OLIVIA_GATES };

/** Sound card samples (12 kHz) in, characters out (callback). */
export class OliviaDemodulator {
  private o: Required<OliviaDemodOptions>;
  private shape!: OliviaShape;
  private L = OLIVIA_BLOCK;         // symbols in a block
  private hist = 1;                 // hops of soft bits kept
  private g: Gates = OLIVIA_GATES;
  private n = 0;                    // samples per symbol
  private win = 0;
  private hop = 0;
  private cosT: Float64Array[] = [];
  private sinT: Float64Array[] = [];
  private toneValue = new Uint16Array(0);
  private ring = new Float32Array(1);
  private lin = new Float64Array(1);
  private rpos = 0;
  private filled = 0;
  private sinceHop = 0;
  private soft: Float32Array[] = [];
  private h = -1;                   // index of the newest hop
  private locked = false;
  private start = 0;                // hop index of the next block's first symbol
  private weak = 0;
  private sinceTry = 0;
  /** a fresh lock is confirmed by a third block before anything is printed: a run of identical blocks
   * (NULs) also decodes when shifted by 13 symbols (Contestia 5), because the scrambling code is rotated by that per vector */
  private confirmed = false;
  private blocksSince = 0;
  private pending: Array<[string, number]> = [];
  private lastCr = false;
  quality = 0;

  /** `onChar` gets each character with its quality. */
  constructor(o: OliviaDemodOptions, private onChar: (ch: string, quality: number) => void, private rate = 12000) {
    this.o = { squelch: 0, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) } as Required<OliviaDemodOptions>;
    this.setup();
  }

  /** Whether the block timing has been found. */
  get isLocked() { return this.locked; }
  /** The settings in use (a copy). */
  get params(): Required<OliviaDemodOptions> { return { ...this.o }; }

  /** Changes settings; a new preset or frequency starts the receiver over. */
  set(p: Partial<OliviaDemodOptions>) {
    const retune = (p.preset !== undefined && p.preset !== this.o.preset) || (p.centerHz !== undefined && p.centerHz !== this.o.centerHz)
      || (p.contestia !== undefined && p.contestia !== !!this.o.contestia);
    Object.assign(this.o, Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)));
    if (retune) this.setup();
  }

  /** Sets up buffers, window and tones for the preset. */
  private setup() {
    const sh = this.shape = oliviaShape(this.o.preset, this.o.contestia);
    this.L = blockLen(this.o.contestia);
    this.hist = HOPS * (this.L * 3 + 16);
    this.g = this.o.contestia ? CONTESTIA_GATES : OLIVIA_GATES;
    this.n = Math.round(this.rate / sh.spacing);
    this.win = 2 * this.n;
    this.hop = this.n / HOPS;
    this.cosT = []; this.sinT = [];
    const w = 2 * Math.PI / this.rate;
    const hann = new Float64Array(this.win);
    for (let s = 0; s < this.win; s++) hann[s] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (s + 0.5)) / this.win);
    for (let t = 0; t < sh.tones; t++) {
      const f = this.o.centerHz + (t - (sh.tones - 1) / 2) * sh.spacing;
      const c = new Float64Array(this.win), s2 = new Float64Array(this.win);
      for (let s = 0; s < this.win; s++) { c[s] = hann[s] * Math.cos(w * f * s); s2[s] = hann[s] * Math.sin(w * f * s); }
      this.cosT.push(c); this.sinT.push(s2);
    }
    this.toneValue = new Uint16Array(sh.tones);
    for (let t = 0; t < sh.tones; t++) this.toneValue[t] = binary(t);
    this.ring = new Float32Array(this.win);
    this.lin = new Float64Array(this.win);
    this.rpos = this.filled = this.sinceHop = 0;
    this.soft = Array.from({ length: this.hist }, () => new Float32Array(sh.bps));
    this.h = -1;
    this.locked = false; this.weak = 0; this.sinceTry = 0; this.lastCr = false;
    this.confirmed = false; this.blocksSince = 0; this.pending = [];
    this.start = 0;
    this.quality = 0;
  }

  /** Takes audio; four times a symbol the tones are measured. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    for (let k = 0; k < samples.length; k++) {
      this.ring[this.rpos] = samples[k] * scale;
      this.rpos = (this.rpos + 1) % this.win;
      if (this.filled < this.win) { this.filled++; continue; }
      if (++this.sinceHop < this.hop) continue;
      this.sinceHop = 0;
      this.step();
    }
  }

  /** one correlation: the last two symbol times against every tone → soft bits for this hop */
  private step() {
    const { tones, bps } = this.shape;
    const W = this.win;
    for (let i = 0, p = this.rpos; i < W; i++, p = (p + 1) % W) this.lin[i] = this.ring[p];
    let sum = 0;
    const mag = new Float64Array(tones);
    for (let t = 0; t < tones; t++) {
      const c = this.cosT[t], s = this.sinT[t];
      let re = 0, im = 0;
      for (let i = 0; i < W; i++) { const x = this.lin[i]; re += x * c[i]; im += x * s[i]; }
      mag[t] = Math.hypot(re, im);
      sum += mag[t];
    }
    const mean = sum / tones + 1e-12;
    const max1 = new Float64Array(bps), max0 = new Float64Array(bps);
    for (let t = 0; t < tones; t++) {
      const v = this.toneValue[t], m = mag[t];
      for (let b = 0; b < bps; b++) { if ((v >> b) & 1) { if (m > max1[b]) max1[b] = m; } else if (m > max0[b]) max0[b] = m; }
    }
    this.h++;
    const slot = this.soft[this.h % this.hist];
    // clipped, so a few strong symbols of a block that is only partly on the air (or off by a few symbols)
    // cannot look like a clear block
    for (let b = 0; b < bps; b++) slot[b] = Math.max(-CLIP, Math.min(CLIP, (max1[b] - max0[b]) / mean));

    if (!this.locked) {
      if (++this.sinceTry >= 8 * HOPS) { this.sinceTry = 0; this.acquire(); }
    }
    if (this.locked) this.blocks();
  }

  /** Decodes the block that starts at this place, with its mean and worst quality. */
  private block(start: number) {
    const rows: Float32Array[] = [];
    for (let i = 0; i < this.L; i++) rows.push(this.soft[(start + HOPS * i) % this.hist]);
    const r = oliviaDecodeBlock(rows, this.shape.bps, this.o.contestia);
    return { ...r, mean: r.ratio.reduce((a, b) => a + b, 0) / r.ratio.length, min: Math.min(...r.ratio) };
  }

  /** clear enough, with every vector pulling its weight (a shifted copy of an idle block has one that doesn't) */
  private good(b: { mean: number; min: number }) { return b.mean >= this.g.lock && b.min >= Math.max(this.g.floor, 0.4 * b.mean); }

  /** every block start in the last 64 symbols (4 timings each), as a pair of blocks: the best pair locks */
  private acquire() {
    const L = this.L;
    const span = HOPS * L;                                     // hops in a block
    const newest = this.h;
    const lastStart = newest - (span + HOPS * (L - 1));      // the newest start whose second block is complete
    if (lastStart - span + 1 < 0) return;                                // not two blocks heard yet
    let bestS = -1, bestScore = 0;
    for (let s = lastStart; s > lastStart - span; s--) {
      const a = this.block(s);
      if (!this.good(a)) continue;
      const b = this.block(s + span);
      if (!this.good(b)) continue;
      const score = Math.min(a.mean, b.mean);
      if (score > bestScore) { bestScore = score; bestS = s; }
    }
    if (bestS >= 0 && bestScore >= this.g.lock) {
      this.locked = true;
      this.start = bestS;
      this.weak = 0;
      this.confirmed = false; this.blocksSince = 0; this.pending = [];
    }
  }

  /** decode every block that is complete, following the timing a hop either way */
  private blocks() {
    const L = this.L, g = this.g;
    const span = HOPS * L;
    while (this.locked && this.h >= this.start + HOPS * (L - 1)) {
      let use = this.block(this.start);
      for (const d of [-1, 1]) {
        if (this.start + d < this.h - this.hist + 1 || this.start + d + HOPS * (L - 1) > this.h) continue;
        const alt = this.block(this.start + d);
        if (alt.mean > use.mean * 1.08) { use = alt; this.start += d; }
      }
      const q = Math.max(0, Math.min(1, (use.mean - g.zero) / 4));
      this.quality = this.quality * 0.5 + q * 0.5;
      this.weak = use.mean < g.drop ? this.weak + 1 : 0;
      const show = use.mean >= g.gate && q >= this.o.squelch * 0.4;
      if (this.confirmed) {
        if (show) for (const c of use.chars) this.emit(c, q);
      } else {
        if (show) for (const c of use.chars) this.pending.push([String.fromCharCode(c), q]);
        // the pair and one more: the third block decides whether this was a real lock
        if (++this.blocksSince >= 3) {
          if (use.mean >= g.drop) {
            this.confirmed = true;
            for (const [c, qq] of this.pending) this.emit(c.charCodeAt(0), qq);
          } else {
            this.locked = false; this.sinceTry = 0; this.quality = 0;
          }
          this.pending = [];
          if (!this.locked) break;
        }
      }
      this.start += span;
      if (this.weak >= 3) { this.locked = false; this.sinceTry = 0; this.quality = 0; break; }
    }
  }

  /** Prints a character; CR, LF and CR LF all become one new line. */
  private emit(c: number, q: number) {
    if (c === 13) { this.lastCr = true; this.onChar('\n', q); return; }
    const afterCr = this.lastCr;
    this.lastCr = false;
    if (c === 10) { if (!afterCr) this.onChar('\n', q); return; }
    if (c >= 32 && c < 127) this.onChar(String.fromCharCode(c), q);
  }
}
