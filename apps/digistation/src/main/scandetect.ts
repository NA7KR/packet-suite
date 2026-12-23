/**
 * File Name scandetect.ts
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
 * Part of : Main process – Mode scanner
 * Purpose : Exact detectors for packet, FT8 and FT4.
 *
 * The mode scanner's exact detectors: where the shape of a signal (scanner.ts) only says what it looks like, these
 * read something only that mode sends.
 *  - Packet (AX.25 over AFSK, 1200 Bd Bell 202 on 1200 / 2200 Hz, or 300 Bd HF packet with 200 Hz shift): the tones
 *    are read at every bit phase, NRZI decoded, HDLC flags found and bit stuffing removed, and a frame counts only
 *    if its FCS (CRC-16, as AX.25) is right. Then it names who sent it.
 *  - NAVTEX: our own receiver locks on to it (its phasing and FEC characters line up).
 *  - FT8 and FT4: their sync tones (Costas arrays), in the order only they send them, at any audio frequency: on a busy
 *    band the signals overlap, and their shapes together look like other modes.
 */
import { decodeFrame, callText } from './ax25';
import { NavtexDemodulator } from './navtex';

const RATE = 12000;

/** AX.25's FCS: CRC-16/X.25 over the frame; with the FCS itself included it leaves 0xF0B8 */
export function fcsOk(b: Uint8Array): boolean {
  let crc = 0xffff;
  for (const v of b) {
    crc ^= v;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  return crc === 0xf0b8;
}
/** AX.25's frame check (CRC-16, X.25). */
export function fcs(b: Uint8Array): number {
  let crc = 0xffff;
  for (const v of b) {
    crc ^= v;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  return (crc ^ 0xffff) & 0xffff;
}

/** the frames (without FCS) in a stream of received line bits: NRZI decoded, flags, bit stuffing, FCS checked */
export function hdlcFrames(line: ArrayLike<number>): Uint8Array[] {
  const out: Uint8Array[] = [];
  let ones = 0, inFrame = false, bits: number[] = [];
  for (let k = 1; k < line.length; k++) {
    const b = line[k] === line[k - 1] ? 1 : 0;    // NRZI: no change is a 1
    if (b) {
      ones++;
      if (ones > 6) { inFrame = false; bits = []; }   // abort / idle ones
      if (inFrame) bits.push(1);
      continue;
    }
    if (ones === 6) {
      // a flag: what came before it is a frame
      if (inFrame) {
        const n = bits.length - 7;   // less the flag's 0 and six ones
        if (n >= 8 * 17 && n % 8 === 0) {
          const f = new Uint8Array(n / 8);
          for (let i = 0; i < n; i++) if (bits[i]) f[i >> 3] |= 1 << (i & 7);
          if (fcsOk(f)) out.push(f.subarray(0, f.length - 2));
        }
      }
      inFrame = true; bits = [];
    } else if (ones === 5) {
      // a stuffed zero: dropped
    } else if (inFrame) bits.push(0);
    ones = 0;
  }
  return out;
}

/** AFSK: the line bits at every phase of the bit clock, each run through hdlcFrames; the frames found, once each */
export function afskFrames(x: ArrayLike<number>, markHz: number, spaceHz: number, baud: number, rate = RATE): Uint8Array[] {
  const sps = rate / baud, n = x.length, w = Math.max(1, Math.round(sps));
  // each tone's power over one bit (a running sum of the mixed signal)
  const d = new Float32Array(n);
  /** The level of one tone over the last bit, at every sample. */
  const tone = (hz: number) => {
    const p = new Float32Array(n), dw = (2 * Math.PI * hz) / rate;
    let re = 0, im = 0;
    const R = new Float32Array(n), I = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      R[i] = x[i] * Math.cos(dw * i); I[i] = -x[i] * Math.sin(dw * i);
      re += R[i]; im += I[i];
      if (i >= w) { re -= R[i - w]; im -= I[i - w]; }
      p[i] = re * re + im * im;
    }
    return p;
  };
  const m = tone(markHz), s = tone(spaceHz);
  for (let i = 0; i < n; i++) d[i] = m[i] - s[i];
  const seen = new Set<string>(), out: Uint8Array[] = [];
  const steps = Math.max(1, Math.round(sps / 8));
  for (let ph = 0; ph < sps; ph += steps) {
    const line: number[] = [];
    for (let t = ph + sps - 1; t < n; t += sps) line.push(d[Math.round(t)] > 0 ? 1 : 0);
    for (const f of hdlcFrames(line)) {
      const key = Buffer.from(f).toString('hex');
      if (!seen.has(key)) { seen.add(key); out.push(f); }
    }
  }
  return out;
}

/** Packet found: its speed and tones, and the frames that passed their check. */
export interface PacketHeard { baud: number; markHz: number; spaceHz: number; frames: string[] }

/** a frame's sender and addressee, as a monitor shows them: N0CALL>APRS (or the bytes' length, if not AX.25) */
export const frameName = (f: Uint8Array) => {
  const fr = decodeFrame(Buffer.from(f));
  return fr ? `${callText(fr.src)}>${callText(fr.dest)}` : `${f.length} bytes`;
};

/** packet in these 6 s: Bell 202 (1200 Bd on 1200 / 2200 Hz) or, around \`hfHz\`, 300 Bd HF packet (±100 Hz) */
export function packetHeard(x: ArrayLike<number>, hfHz: number[] = []): PacketHeard[] {
  const out: PacketHeard[] = [];
  const vhf = afskFrames(x, 1200, 2200, 1200);
  if (vhf.length) out.push({ baud: 1200, markHz: 1200, spaceHz: 2200, frames: vhf.map(frameName) });
  for (const hz of hfHz) {
    const f = afskFrames(x, hz - 100, hz + 100, 300);
    if (f.length) out.push({ baud: 300, markHz: hz - 100, spaceHz: hz + 100, frames: f.map(frameName) });
  }
  return out;
}

/** FT8 or FT4 found. */
export interface FtHeard { label: 'FT8' | 'FT4'; /** the middle of the signal, Hz */ hz: number; width: number; /** how far its sync tones stand above the tones beside them, dB */ db: number }

/** each mode's sync: the tones of its arrays and the symbols they start at; `need` arrays in a row make it sure */
const FT_SYNC = [
  { label: 'FT8' as const, nsps: 1920, nfft: 4096, tones: 8, spacing: 6.25, width: 50, need: 1, arrays: [{ at: 0, t: [3, 1, 4, 0, 6, 5, 2] }] },
  { label: 'FT4' as const, nsps: 576, nfft: 2048, tones: 4, spacing: 12000 / 576, width: 84, need: 3,
    arrays: [{ at: 0, t: [0, 1, 3, 2] }, { at: 33, t: [1, 0, 2, 3] }, { at: 66, t: [2, 3, 1, 0] }, { at: 99, t: [3, 2, 0, 1] }] },
];
/** the sync tones have to stand this far above the others on average: noise, in all the places looked at, doesn't */
const FT_MIN_DB = 9;

/**
 * FT8 and FT4 in these 6 s: every place in time and frequency where all the sync tones are each the strongest of the
 * mode's tones. FT8's three arrays are alike, 5.76 s apart, so one is enough (7 tones of 8); FT4's are short (4 of 4),
 * so three in a row are asked for.
 */
export function ftHeard(x: ArrayLike<number>): FtHeard[] {
  const out: FtHeard[] = [];
  for (const m of FT_SYNC) {
    const hop = m.nsps / 4, bin = RATE / m.nfft, steps = Math.floor((x.length - m.nsps) / hop) + 1;
    const lo = Math.round(150 / bin), hi = Math.round(3600 / bin), off = Array.from({ length: m.tones }, (_, k) => Math.round((k * m.spacing) / bin));
    const win = Float64Array.from({ length: m.nsps }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / m.nsps));
    const p: Float32Array[] = [];
    const re = new Float64Array(m.nfft), im = new Float64Array(m.nfft);
    for (let s = 0; s < steps; s++) {
      re.fill(0); im.fill(0);
      for (let i = 0; i < m.nsps; i++) re[i] = x[s * hop + i] * win[i];
      fft(re, im);
      const row = new Float32Array(hi + off[m.tones - 1] + 1);
      for (let k = lo; k < row.length; k++) row[k] = re[k] * re[k] + im[k] * im[k];
      p.push(row);
    }
    const hits: { k: number; db: number }[] = [];
    // the arrays looked for together: each run of `need` in a row
    for (let g = 0; g + m.need <= m.arrays.length; g++) {
      const first = m.arrays[g].at, syms = m.arrays.slice(g, g + m.need).flatMap(a => a.t.map((tone, i) => ({ s: (a.at - first + i) * 4, tone })));
      const last = syms[syms.length - 1].s;
      for (let s = 0; s + last < steps; s++) for (let k = lo; k < hi; k++) {
        let sum = 0, ok = true;
        for (const y of syms) {
          const row = p[s + y.s], v = row[k + off[y.tone]];
          let rest = 0;
          for (let t = 0; t < m.tones; t++) if (t !== y.tone) { const q = row[k + off[t]]; if (q >= v) { ok = false; break; } rest += q; }
          if (!ok) break;
          sum += 10 * Math.log10(v / (rest / (m.tones - 1) + 1e-30));
        }
        if (ok && sum / syms.length >= FT_MIN_DB) hits.push({ k, db: sum / syms.length });
      }
    }
    // one signal answers at several places beside each other: the best of them
    const kept: typeof hits = [];
    for (const h of hits.sort((a, b) => b.db - a.db)) if (!kept.some(q => Math.abs(q.k - h.k) * bin < m.width / 2)) kept.push(h);
    for (const h of kept) out.push({ label: m.label, hz: h.k * bin + ((m.tones - 1) * m.spacing) / 2, width: m.width, db: h.db });
  }
  return out;
}
/** An FFT in place; the length must be a power of two. */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2;
        const tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** NAVTEX / SITOR-B: our receiver, run over the 6 s at \`hz\`, locks on (its phasing and FEC characters line up) */
export function navtexLocks(x: ArrayLike<number>, hz: number): { locked: boolean; chars: number } {
  let chars = 0, locked = false;
  const d = new NavtexDemodulator({ mode: 'NAVTEX', centerHz: hz }, () => { chars++; });
  const f = Float32Array.from(x);
  for (let i = 0; i < f.length; i += 1200) { d.push(f.subarray(i, i + 1200)); locked ||= d.locked; }
  return { locked, chars };
}
