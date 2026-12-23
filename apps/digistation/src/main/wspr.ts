/**
 * File Name wspr.ts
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
 * Part of : Main process – FT8 and WSJT-X modes
 * Purpose : Encodes WSPR.
 *
 * WSPR encoder: message → 162 channel symbols (0–3), and the 4-FSK waveform.
 * Port of WSJT-X lib/wsprd/wsprsim_utils.c (type 1 messages: "CALL GRID4 dBm")
 * and the K=32, rate 1/2 convolutional code with the Layland-Lushbaugh
 * polynomials used by WSPR.
 */

const PR3 = [
  1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1,
  0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 1,
  0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 1, 1,
  0, 1, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0,
  0, 0,
];
const POLY1 = 0xf2d05351, POLY2 = 0xe4613c47;

const callCode = (ch: string) => (ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 48 : ch === ' ' ? 36 : ch.charCodeAt(0) - 55);
const locCode = (ch: string) => (ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 48 : ch.charCodeAt(0) - 65);

/** The callsign as a 28-bit number. */
function packCall(call: string): number {
  // the digit must land in the third position: "K1ABC" → " K1ABC"
  let c6: string;
  if (/\d/.test(call[2] ?? '')) c6 = call.padEnd(6, ' ');
  else if (/\d/.test(call[1] ?? '')) c6 = (' ' + call).padEnd(6, ' ');
  else throw new Error(`WSPR can't send callsign ${call}`);
  const c = [...c6].map(callCode);
  let n = c[0];
  n = n * 36 + c[1];
  n = n * 10 + c[2];
  n = n * 27 + c[3] - 10;
  n = n * 27 + c[4] - 10;
  n = n * 27 + c[5] - 10;
  return n;
}

/** 1 when an odd number of bits is set. */
function parity(x: number): number {
  x ^= x >>> 16;
  x ^= x >>> 8;
  x ^= x >>> 4;
  x ^= x >>> 2;
  x ^= x >>> 1;
  return x & 1;
}

/** "K1ABC FN42 37" → 162 symbols 0..3. Standard (type 1) messages only. */
export function wsprSymbols(message: string): number[] {
  const w = message.trim().toUpperCase().split(/\s+/);
  if (w.length !== 3 || !/^[A-R]{2}\d{2}$/.test(w[1]) || !/^\d{1,2}$/.test(w[2]) || w[0].length > 6) {
    throw new Error('WSPR messages are "CALL GRID dBm", e.g. "NA7KR CN84 37"');
  }
  const power = Number(w[2]);
  const n = packCall(w[0]);
  const g = [...w[1]].map(locCode);
  let m = (179 - 10 * g[0] - g[2]) * 180 + 10 * g[1] + g[3];
  m = m * 128 + power + 64;

  const data = [
    (n >>> 20) & 0xff, (n >>> 12) & 0xff, (n >>> 4) & 0xff,
    ((n & 0x0f) << 4) | ((m >>> 18) & 0x0f), (m >>> 10) & 0xff, (m >>> 2) & 0xff, (m & 0x03) << 6, 0, 0, 0, 0,
  ];
  const bits: number[] = [];
  let state = 0;
  for (const byte of data) {
    for (let i = 7; i >= 0; i--) {
      state = ((state << 1) | ((byte >> i) & 1)) >>> 0;
      bits.push(parity((state & POLY1) >>> 0), parity((state & POLY2) >>> 0));
    }
  }
  // bit-reversal interleave over 162 positions
  const inter = new Array<number>(162);
  for (let p = 0, i = 0; p < 162; i++) {
    let j = 0;
    for (let b = 0; b < 8; b++) if (i & (1 << b)) j |= 1 << (7 - b);
    if (j < 162) inter[j] = bits[p++];
  }
  return inter.map((b, i) => 2 * b + PR3[i]);
}

/** Continuous-phase 4-FSK, 1.4648 baud and spacing, centred on f0 (WSJT-X: tones at f0 + (s - 1.5) × spacing). */
export function wsprWave(symbols: number[], f0: number, rate = 48000, amplitude = 0.5): Float32Array {
  const baud = 12000 / 8192;
  const nsps = Math.round(rate / baud);
  const out = new Float32Array(symbols.length * nsps);
  let phi = 0;
  for (let s = 0; s < symbols.length; s++) {
    const dphi = (2 * Math.PI * (f0 + (symbols[s] - 1.5) * baud)) / rate;
    for (let k = 0; k < nsps; k++) {
      out[s * nsps + k] = amplitude * Math.sin(phi);
      phi = (phi + dphi) % (2 * Math.PI);
    }
  }
  const ramp = Math.round(nsps / 8);
  for (let i = 0; i < ramp; i++) {
    const gn = (1 - Math.cos((Math.PI * i) / ramp)) / 2;
    out[i] *= gn;
    out[out.length - 1 - i] *= gn;
  }
  return out;
}
