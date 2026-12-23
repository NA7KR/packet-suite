/**
 * File Name txmodes.ts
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
 * Purpose : Makes the transmit audio for the WSJT-X modes.
 *
 * Transmit audio for the WSJT-X modes.
 *
 * Tones come from WSJT-X's own encoders where it ships one (ft8code, jt65code,
 * jt9code, jt4code, q65code, msk144code); FT4 and WSPR are encoded here
 * (FT4 from ft8code's 77 message bits + CRC-14 + LDPC(174,91), WSPR fully).
 * Timing and tone spacing follow WSJT-X's MainWindow::transmit and Modulator.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DigiMode } from '../shared/types';
import { LDPC174_GEN } from './ldpc174';
import { wsprSymbols } from './wspr';

/** A transmission, ready to play. */
export interface TxAudio {
  samples: Float32Array;
  rate: number;
  /** when the audio starts, ms after the period begins */
  startMs: number;
  /** the message as the far end will decode it */
  decoded: string;
  /** encoder's message type (Standard msg, Free text …) */
  kind: string;
}

// ---------------------------------------------------------------- WSJT-X tools

/** The path of a WSJT-X program that lies next to jt9. */
function tool(jt9: string, name: string): string {
  const p = path.join(path.dirname(jt9), process.platform === 'win32' ? `${name}.exe` : name);
  if (!fs.existsSync(p)) throw new Error(`${name} not found next to jt9 (it comes with WSJT-X)`);
  return p;
}

/** Runs one of them with the message; gives its output. */
function runTool(exe: string, msg: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(exe, [msg], { windowsHide: true, timeout: 5000 }, (err, out) => {
      if (err && !out) reject(err); else resolve(String(out));
    });
  });
}

/** Numbers printed after a heading line (e.g. "Channel symbols"). */
function numbersAfter(text: string, heading: RegExp, count: number): number[] {
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex(l => heading.test(l));
  if (i < 0) throw new Error('encoder output not understood');
  const nums = lines.slice(i + 1).join(' ').trim().split(/\s+/).filter(Boolean).map(Number).slice(0, count);
  if (nums.length !== count || nums.some(n => !Number.isFinite(n))) throw new Error('encoder output not understood');
  return nums;
}

/** "Decoded" column and message type from a tool's table row. */
function decodedRow(text: string, msg: string): { decoded: string; kind: string } {
  const row = text.split(/\r?\n/).find(l => /^\s*1\.\s/.test(l)) ?? '';
  const cols = row.replace(/^\s*1\.\s+/, '').split(/\s{2,}/).map(s => s.trim()).filter(Boolean);
  return { decoded: cols[1] && !/^\d/.test(cols[1]) ? cols[1] : msg, kind: cols.slice(2).join(' ') };
}

// ---------------------------------------------------------------- FT4 (and the FT8 code)

/** CRC-14 of the 77 message bits as WSJT-X computes it (polynomial 0x2757, padded to 96 bits). */
export function crc14(bits77: number[]): number {
  const bits = [...bits77, ...new Array(96 - 77).fill(0)];
  let reg = 0;
  for (const b of bits) {
    const top = (reg >> 13) & 1;
    reg = ((reg << 1) | b) & 0x3fff;
    if (top) reg ^= 0x2757;
  }
  return reg;
}

const GEN = LDPC174_GEN.map(row => {
  const bits: number[] = [];
  for (let j = 0; j < 23; j++) {
    const v = parseInt(row[j], 16);
    for (let k = 3; k >= (j === 22 ? 1 : 0); k--) bits.push((v >> k) & 1);
  }
  return bits; // 91
});

/** 77 message bits → 174-bit codeword (91 = 77 + CRC-14, then 83 parity bits). */
export function encode174(bits77: number[]): number[] {
  const crc = crc14(bits77);
  const msg = [...bits77, ...Array.from({ length: 14 }, (_, i) => (crc >> (13 - i)) & 1)];
  const parity = GEN.map(row => row.reduce((s, g, j) => s ^ (g & msg[j]), 0));
  return [...msg, ...parity];
}

const RVEC = [0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 1, 1, 1, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0,
  1, 0, 0, 1, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 0, 0, 1, 0, 1,
  0, 1, 0, 1, 0, 1, 1, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 0, 1];
const COSTAS4 = [[0, 1, 3, 2], [1, 0, 2, 3], [2, 3, 1, 0], [3, 2, 0, 1]];

/** FT4 channel tones (103) from the 77 message bits — port of genft4. */
export function ft4Tones(bits77: number[]): number[] {
  const cw = encode174(bits77.map((b, i) => b ^ RVEC[i]));
  const data: number[] = [];
  for (let i = 0; i < 87; i++) {
    const is = cw[2 * i + 1] + 2 * cw[2 * i];
    data.push(is <= 1 ? is : is === 2 ? 3 : 2);
  }
  return [...COSTAS4[0], ...data.slice(0, 29), ...COSTAS4[1], ...data.slice(29, 58), ...COSTAS4[2], ...data.slice(58, 87), ...COSTAS4[3]];
}

/** The error function (Abramowitz and Stegun 7.1.26). */
function erf(x: number): number {
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
}

/** FT4 GFSK waveform (BT 1.0, one ramp symbol each end) — port of gen_ft4wave. */
export function ft4Wave(tones: number[], f0: number, rate: number, amplitude: number): Float32Array {
  const nsps = Math.round((576 * rate) / 12000);
  const c = Math.PI * Math.sqrt(2 / Math.log(2));
  const pulse = new Float64Array(3 * nsps);
  for (let i = 0; i < 3 * nsps; i++) {
    const t = (i - 1.5 * nsps) / nsps;
    pulse[i] = 0.5 * (erf(c * 1.0 * (t + 0.5)) - erf(c * 1.0 * (t - 0.5)));
  }
  const nsym = tones.length;
  const dphi = new Float64Array((nsym + 2) * nsps);
  const peak = (2 * Math.PI) / nsps;
  for (let j = 0; j < nsym; j++) for (let i = 0; i < 3 * nsps; i++) dphi[j * nsps + i] += peak * pulse[i] * tones[j];
  const ofs = (2 * Math.PI * f0) / rate;
  const out = new Float32Array((nsym + 2) * nsps);
  let phi = 0;
  for (let k = 0; k < out.length; k++) {
    out[k] = amplitude * Math.sin(phi);
    phi = (phi + dphi[k] + ofs) % (2 * Math.PI);
  }
  for (let i = 0; i < nsps; i++) {
    out[i] *= (1 - Math.cos((Math.PI * i) / nsps)) / 2;
    out[(nsym + 1) * nsps + i] *= (1 + Math.cos((Math.PI * i) / nsps)) / 2;
  }
  return out;
}

// ---------------------------------------------------------------- plain FSK (JT65, JT9, JT4, Q65, WSPR, MSK144)

/** Continuous-phase FSK: tone k at f0 + k × spacing, `nsps12` samples per symbol at 12 kHz. */
export function fskWave(tones: number[], f0: number, spacing: number, nsps12: number, rate: number, amplitude: number, totalSec?: number): Float32Array {
  const nsps = (nsps12 * rate) / 12000; // may be fractional (JT65, JT4)
  const frame = Math.round(tones.length * nsps);
  const n = totalSec ? Math.round(totalSec * rate) : frame;
  const out = new Float32Array(n);
  let phi = 0;
  for (let k = 0; k < n; k++) {
    const sym = tones[Math.floor((k % frame) / nsps)] ?? 0;
    out[k] = amplitude * Math.sin(phi);
    phi = (phi + (2 * Math.PI * (f0 + sym * spacing)) / rate) % (2 * Math.PI);
  }
  const ramp = Math.min(Math.round(rate * 0.01), Math.floor(n / 4));
  for (let i = 0; i < ramp; i++) {
    const g = (1 - Math.cos((Math.PI * i) / ramp)) / 2;
    out[i] *= g;
    out[n - 1 - i] *= g;
  }
  return out;
}

const JT65_SYNC = [1, 0, 0, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 1,
  0, 1, 1, 0, 1, 1, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1,
  1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1,
  1, 1, 1, 1, 1, 1];

export const Q65_NSPS: Record<number, number> = { 15: 1800, 30: 3600, 60: 7200, 120: 16000, 300: 41472 };
export const JT4_MULT: Record<string, number> = { A: 1, B: 2, C: 4, D: 9, E: 18, F: 36, G: 72 };

/** Modes we can transmit (FST4/FST4W need their own LDPC(240,…) encoders; not yet). */
export const TX_MODES: DigiMode[] = ['FT8', 'FT4', 'JT65', 'JT9', 'JT4', 'Q65', 'MSK144', 'WSPR'];

/** What to send, and how. */
export interface TxRequest {
  jt9: string;
  mode: DigiMode;
  period: number;
  submode?: string;
  msg: string;
  /** transmit audio frequency, Hz */
  f0: number;
  rate: number;
  amplitude: number;
}

/** Tones and waveform for one transmission. */
export async function makeTxAudio(r: TxRequest): Promise<TxAudio> {
  const msg = r.msg.trim().toUpperCase().replace(/\s+/g, ' ');
  const sub = r.submode ?? 'A';
  const amp = r.amplitude;
  switch (r.mode) {
    case 'FT4': {
      const out = await runTool(tool(r.jt9, 'ft8code'), msg);
      const lines = out.split(/\r?\n/);
      const i = lines.findIndex(l => /Source-encoded message, 77 bits/i.test(l));
      const bits = (lines[i + 1] ?? '').trim();
      if (i < 0 || !/^[01]{77}$/.test(bits)) throw new Error(`Can't encode "${msg}"`);
      const { decoded, kind } = decodedRow(out, msg);
      return { samples: ft4Wave(ft4Tones([...bits].map(Number)), r.f0, r.rate, amp), rate: r.rate, startMs: 300, decoded, kind };
    }
    case 'JT65': {
      const out = await runTool(tool(r.jt9, 'jt65code'), msg);
      const data = numbersAfter(out, /Information-carrying channel symbols/i, 63);
      let k = 0;
      const tones = JT65_SYNC.map(s => (s === 1 ? 0 : data[k++] + 2));
      const spacing = ({ A: 1, B: 2, C: 4 }[sub] ?? 1) * (11025 / 4096);
      const { decoded, kind } = decodedRow(out, msg);
      return { samples: fskWave(tones, r.f0, spacing, (4096 * 12000) / 11025, r.rate, amp), rate: r.rate, startMs: 1000, decoded, kind };
    }
    case 'JT9': {
      const out = await runTool(tool(r.jt9, 'jt9code'), msg);
      const tones = numbersAfter(out, /Channel symbols/i, 85);
      const { decoded, kind } = decodedRow(out, msg);
      return { samples: fskWave(tones, r.f0, 12000 / 6912, 6912, r.rate, amp), rate: r.rate, startMs: 1000, decoded, kind };
    }
    case 'JT4': {
      const out = await runTool(tool(r.jt9, 'jt4code'), msg);
      const tones = numbersAfter(out, /Channel symbols/i, 206);
      const { decoded, kind } = decodedRow(out, msg);
      return { samples: fskWave(tones, r.f0, (JT4_MULT[sub] ?? 1) * 4.375, (2520 * 12000) / 11025, r.rate, amp), rate: r.rate, startMs: 1000, decoded, kind };
    }
    case 'Q65': {
      const out = await runTool(tool(r.jt9, 'q65code'), msg);
      const tones = numbersAfter(out, /Channel symbols \(85/i, 85);
      const nsps = Q65_NSPS[r.period] ?? 7200;
      const spacing = (2 ** 'ABCDE'.indexOf(sub)) * (12000 / nsps);
      return { samples: fskWave(tones, r.f0, spacing, nsps, r.rate, amp), rate: r.rate, startMs: nsps <= 3600 ? 500 : 1000, decoded: msg, kind: 'Q65' };
    }
    case 'MSK144': {
      const out = await runTool(tool(r.jt9, 'msk144code'), msg);
      const lines = out.split(/\r?\n/);
      const i = lines.findIndex(l => /Channel symbols/i.test(l));
      const bits = lines.slice(i + 1).join('').replace(/[^01]/g, '');
      const tones = [...bits.slice(0, bits.length >= 144 ? 144 : 40)].map(Number);
      if (i < 0 || (tones.length !== 144 && tones.length !== 40)) throw new Error(`Can't encode "${msg}"`);
      const { decoded, kind } = decodedRow(out, msg);
      // 2000 baud MSK (tones 1000/2000 Hz), the frame repeated from 1 s to 0.5 s before the period ends
      return { samples: fskWave(tones, 1000, 1000, 6, r.rate, amp, r.period - 1.5), rate: r.rate, startMs: 1000, decoded, kind };
    }
    case 'WSPR': {
      const sym = wsprSymbols(msg);
      return { samples: fskWave(sym, r.f0 - 1.5 * (12000 / 8192), 12000 / 8192, 8192, r.rate, amp), rate: r.rate, startMs: 1000, decoded: msg, kind: 'WSPR' };
    }
    default:
      throw new Error(`Transmitting ${r.mode} isn't available yet`);
  }
}
