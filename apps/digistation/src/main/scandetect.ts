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

/**
 * The mode scanner's exact detectors: where the shape of a signal (scanner.ts) only says what it looks like, these
 * read something only that mode sends.
 *  - Packet (AX.25 over AFSK, 1200 Bd Bell 202 on 1200 / 2200 Hz, or 300 Bd HF packet with 200 Hz shift): the tones
 *    are read at every bit phase, NRZI decoded, HDLC flags found and bit stuffing removed, and a frame counts only
 *    if its FCS (CRC-16, as AX.25) is right. Then it names who sent it.
 *  - NAVTEX: our own receiver locks on to it (its phasing and FEC characters line up).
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

/** NAVTEX / SITOR-B: our receiver, run over the 6 s at \`hz\`, locks on (its phasing and FEC characters line up) */
export function navtexLocks(x: ArrayLike<number>, hz: number): { locked: boolean; chars: number } {
  let chars = 0, locked = false;
  const d = new NavtexDemodulator({ mode: 'NAVTEX', centerHz: hz }, () => { chars++; });
  const f = Float32Array.from(x);
  for (let i = 0; i < f.length; i += 1200) { d.push(f.subarray(i, i + 1200)); locked ||= d.locked; }
  return { locked, chars };
}
