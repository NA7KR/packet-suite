/**
 * File Name scanclip.ts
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
 * Purpose : Saves and lists recordings of signals.
 *
 * Clips of signals the mode scanner heard: 6 s of just that signal (a band-pass
 * around it) saved as a WAV, a picture of it (a spectrogram, as a PNG) and what
 * the scanner measured (JSON), in the data folder's "Scan clips" folder. Only
 * when the user asks, the picture and the measurements go to an AI of their
 * choice, which is asked what the signal is; the answer is kept with the clip.
 */
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { wavBytes } from './ft8';
import { wefaxPng } from './wefax';
import type { Detection, ScanClip } from '../shared/types';

/** the scanner's audio: 12 kHz */
export const CLIP_RATE = 12000;

/** a windowed-sinc band-pass, lo … hi Hz */
export function bandPass(x: ArrayLike<number>, lo: number, hi: number, rate = CLIP_RATE, taps = 511): Float32Array {
  const h = new Float64Array(taps), m = (taps - 1) / 2;
  const f1 = Math.max(0, lo) / rate, f2 = Math.min(rate / 2, hi) / rate;
  for (let i = 0; i < taps; i++) {
    const n = i - m;
    const ideal = n === 0 ? 2 * (f2 - f1) : (Math.sin(2 * Math.PI * f2 * n) - Math.sin(2 * Math.PI * f1 * n)) / (Math.PI * n);
    h[i] = ideal * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1)));
  }
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let s = 0;
    const k0 = Math.max(0, i + m - (x.length - 1)), k1 = Math.min(taps - 1, i + m);
    for (let k = k0; k <= k1; k++) s += h[k] * x[i + m - k];
    y[i] = s;
  }
  return y;
}

/** the band a clip keeps: the signal and 50 Hz either side (at least 100 Hz wide) */
export function clipBand(hz: number, width = 0): { lo: number; hi: number } {
  const half = Math.max(50, width / 2) + 50;
  return { lo: Math.max(50, hz - half), hi: Math.min(CLIP_RATE / 2 - 50, hz + half) };
}

/** 16-bit samples, the loudest at 90 % */
export function toInt16(y: Float32Array): Int16Array {
  let peak = 0;
  for (const v of y) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0 ? (0.9 * 32767) / peak : 0, out = new Int16Array(y.length);
  for (let i = 0; i < y.length; i++) out[i] = Math.round(y[i] * g);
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

/** A picture's data: one row of levels for each step in time. */
export interface Spectrogram { rows: Uint8Array[]; width: number; loHz: number; hiHz: number; rowMs: number; binHz: number }

/**
 * A picture of the signal: frequency left to right (loHz … hiHz), time top to bottom (rowMs a row),
 * white the loudest, 60 dB down black. The FFT is long enough for about 200 points across the band.
 */
export function spectrogram(x: ArrayLike<number>, hz: number, width = 0, rate = CLIP_RATE): Spectrogram {
  const span = Math.max(200, 2.5 * width), lo = Math.max(0, hz - span / 2), hi = Math.min(rate / 2, hz + span / 2);
  let n = 256;
  while (n < 8192 && rate / n > (hi - lo) / 200) n *= 2;
  const binHz = rate / n, b0 = Math.floor(lo / binHz), b1 = Math.ceil(hi / binHz), cols = b1 - b0 + 1;
  const hop = Math.round(rate * 0.02), win = new Float64Array(n);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  const db: Float64Array[] = [];
  let top = -Infinity;
  for (let s = 0; s + n <= x.length; s += hop) {
    const re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = x[s + i] * win[i];
    fft(re, im);
    const row = new Float64Array(cols);
    for (let c = 0; c < cols; c++) { const k = b0 + c; row[c] = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-20); top = Math.max(top, row[c]); }
    db.push(row);
  }
  const rows = db.map(r => Uint8Array.from(r, v => Math.max(0, Math.min(255, Math.round(((v - (top - 60)) / 60) * 255)))));
  return { rows, width: cols, loHz: b0 * binHz, hiHz: b1 * binHz, rowMs: 20, binHz };
}

const z = (n: number) => String(n).padStart(2, '0');
const stamp = (t: Date) => `${t.getUTCFullYear()}${z(t.getUTCMonth() + 1)}${z(t.getUTCDate())}_${z(t.getUTCHours())}${z(t.getUTCMinutes())}${z(t.getUTCSeconds())}Z`;

/** save a clip of one signal from the scanner's last 6 s: WAV, PNG and JSON in folder */
export function saveClip(folder: string, x: Float32Array, d: Detection, now = new Date()): ScanClip {
  const { lo, hi } = clipBand(d.hz, d.width);
  const y = bandPass(x, lo, hi);
  const sp = spectrogram(x, d.hz, d.width);
  fs.mkdirSync(folder, { recursive: true });
  const id = `${stamp(now)}_${Math.round(d.hz)}Hz`;
  fs.writeFileSync(path.join(folder, `${id}.wav`), wavBytes(toInt16(y), CLIP_RATE));
  fs.writeFileSync(path.join(folder, `${id}.png`), wefaxPng(sp.rows, sp.width, b => deflateSync(b)));
  const clip: ScanClip = {
    id, at: now.getTime(), hz: Math.round(d.hz), width: Math.round(d.width ?? 0), label: d.label,
    ...(d.measured ? { measured: d.measured } : {}), ...(d.snrDb !== undefined ? { snrDb: Math.round(d.snrDb) } : {}),
    seconds: Math.round(x.length / CLIP_RATE), bandHz: [Math.round(lo), Math.round(hi)],
    picture: { loHz: Math.round(sp.loHz), hiHz: Math.round(sp.hiHz), rowMs: sp.rowMs },
  };
  writeClip(folder, clip);
  return clip;
}

export const writeClip = (folder: string, c: ScanClip) => fs.writeFileSync(path.join(folder, `${c.id}.json`), JSON.stringify(c, null, 2));

/** What was measured for a clip. The id becomes a file name, so it may hold only safe characters. */
export function readClip(folder: string, id: string): ScanClip | null {
  if (!/^[\w.-]+$/.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(folder, `${id}.json`), 'utf8')) as ScanClip; } catch { return null; }
}

/** the clips in the folder, newest first */
export function listClips(folder: string, max = 200): ScanClip[] {
  let names: string[] = [];
  try { names = fs.readdirSync(folder).filter(n => n.endsWith('.json')); } catch { return []; }
  return names.map(n => readClip(folder, n.slice(0, -5))).filter((c): c is ScanClip => !!c)
    .sort((a, b) => b.at - a.at).slice(0, max);
}

/** what the AI is asked, with the picture */
export function askText(c: ScanClip): string {
  const p = c.picture;
  return [
    'This is a spectrogram of one signal heard in the audio of an amateur radio (HF SSB) receiver.',
    `Frequency runs left to right from ${p.loHz} to ${p.hiHz} Hz (audio), time top to bottom, ${p.rowMs} ms a row, ${c.seconds} s in all; white is loud, black is 60 dB down.`,
    `DigiStation's mode scanner found it at ${c.hz} Hz, about ${c.width} Hz wide${c.snrDb !== undefined ? `, ${c.snrDb} dB above the noise` : ''}, and said: "${c.label}".`,
    ...(c.measured ? [`It measured: ${c.measured}.`] : []),
    'What mode or kind of signal is this most likely (a digital mode, CW, voice, a carrier, interference, …)?',
    'Answer with the most likely mode on the first line, then one or two short sentences on why, and other possibilities. Say so if you cannot tell.',
  ].join('\n');
}
