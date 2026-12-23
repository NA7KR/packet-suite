/**
 * File Name waterfall.ts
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
 * Part of : Shared
 * Purpose : The waterfall's sums: rows, range, palettes.
 *
 * Everything about the waterfall that is not drawing: how a row of levels is packed (made in main/ft8.ts, drawn in
 * renderer/waterfall.ts), which frequency is where when only a part is shown, gain and zero as in WSJT-X's Wide Graph,
 * flattening, and reading WSJT-X's palette files (.pal) and settings file (.ini).
 *
 * The file formats and the gain formula are from WSJT-X's sources (WFPalette.cpp, plotter.cpp, widegraph.cpp).
 */
import { WSJTX_PALETTES } from './wsjtxpalettes.js';

// ---------------------------------------------------------------- a row

/** The waterfall covers 0 .. WF_MAX_HZ */
export const WF_MAX_HZ = 3200;
/** One column is one FFT bin (4096 samples at 12 kHz): column c is centred on c * WF_BIN_HZ */
export const WF_BIN_HZ = 12000 / 4096;
export const WF_COLS = Math.floor(WF_MAX_HZ / WF_BIN_HZ) + 1;
/** A level is a byte: (dB over the row's noise floor + WF_BELOW_DB) * WF_PER_DB, so -20 to +43 dB */
export const WF_BELOW_DB = 20, WF_PER_DB = 4;
/** The byte of a level on the noise floor */
export const WF_FLOOR = WF_BELOW_DB * WF_PER_DB;

// ---------------------------------------------------------------- what is shown

/** How one waterfall is shown. FT8 and the keyboard modes each have their own, kept on each device. */
export interface WfView {
  /** 'digistation', 'wsjtx:<name>' or 'own:<name>' */
  palette: string;
  /** contrast and brightness, -50 to 50, on WSJT-X's scale */
  gain: number;
  zero: number;
  /** rows averaged for one line: more is slower, smoother and shows a longer time */
  avg: number;
  /** take out the slope of the receiver's noise */
  flatten: boolean;
  /** the range shown, Hz */
  lo: number;
  hi: number;
  /** height in CSS pixels; 0: as the screen's layout has it */
  height: number;
}

/** Which screen a waterfall is on. */
export type WfKind = 'ft8' | 'keyboard';
export const WF_MIN_SPAN = 200, WF_MAX_AVG = 10, WF_MIN_HEIGHT = 60, WF_MAX_HEIGHT = 600;

/** The view of a fresh install. Flatten is off in the keyboard modes: it would thin out a wide signal such as MT63 or OFDM. */
export const wfDefaults = (kind: WfKind): WfView =>
  ({ palette: 'digistation', gain: 0, zero: 0, avg: 1, flatten: kind === 'ft8', lo: 0, hi: WF_MAX_HZ, height: 0 });

/** A number inside its limits, or `or` when it is no number. */
const within = (v: unknown, min: number, max: number, or: number) => typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : or;

/** A range that can be shown: inside the waterfall and at least WF_MIN_SPAN wide. */
export function cleanRange(lo: unknown, hi: unknown): { lo: number; hi: number } {
  let a = within(lo, 0, WF_MAX_HZ, 0), b = within(hi, 0, WF_MAX_HZ, WF_MAX_HZ);
  if (a > b) [a, b] = [b, a];
  if (b - a < WF_MIN_SPAN) { b = Math.min(WF_MAX_HZ, a + WF_MIN_SPAN); a = Math.min(a, b - WF_MIN_SPAN); }
  return { lo: a, hi: b };
}

/** A saved view made safe: what is missing or wrong gets its default. */
export function cleanView(raw: unknown, kind: WfKind): WfView {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof WfView, unknown>>, d = wfDefaults(kind);
  return {
    palette: typeof r.palette === 'string' ? r.palette : d.palette,
    gain: within(r.gain, -50, 50, d.gain), zero: within(r.zero, -50, 50, d.zero), avg: within(r.avg, 1, WF_MAX_AVG, d.avg),
    flatten: typeof r.flatten === 'boolean' ? r.flatten : d.flatten,
    ...cleanRange(r.lo, r.hi),
    height: r.height ? within(r.height, WF_MIN_HEIGHT, WF_MAX_HEIGHT, 0) : 0,
  };
}

// ---------------------------------------------------------------- frequency and place

/** Where a frequency is, 0 (left edge) to 1 (right edge); outside that it is not in the picture. */
export const hzToX = (hz: number, v: { lo: number; hi: number }) => (hz - v.lo) / (v.hi - v.lo);
/** The frequency at a place, 0 (left edge) to 1 (right edge). */
export const xToHz = (x: number, v: { lo: number; hi: number }) => v.lo + Math.min(1, Math.max(0, x)) * (v.hi - v.lo);

/** The frequencies to write under the waterfall: round numbers, at least `gapPx` apart. */
export function axisTicks(v: { lo: number; hi: number }, widthPx: number, gapPx = 48): number[] {
  const need = ((v.hi - v.lo) * gapPx) / Math.max(1, widthPx);
  const step = [10, 20, 50, 100, 200, 500, 1000].find(s => s >= need) ?? 2000;
  const out: number[] = [];
  for (let f = Math.ceil(v.lo / step) * step; f <= v.hi; f += step) out.push(f);
  return out;
}

/** For each pixel of a line, the part of the row it shows, in columns: from and to (fractions, bin centres on whole numbers). */
export function pixelColumns(v: { lo: number; hi: number }, width: number): Float32Array {
  const out = new Float32Array(width + 1);
  for (let x = 0; x <= width; x++) out[x] = xToHz(x / width, v) / WF_BIN_HZ;
  return out;
}

/**
 * A row stretched or squeezed to the pixels of a line. Several bins in one pixel: the strongest, so that a thin signal stays
 * visible. Less than a bin per pixel: a straight line between the two nearest, so that a zoomed picture is smooth.
 */
export function rowToPixels(row: ArrayLike<number>, edges: Float32Array, out: Float32Array) {
  const last = row.length - 1;
  for (let x = 0; x < out.length; x++) {
    const a = edges[x], b = edges[x + 1], first = Math.ceil(a), end = Math.ceil(b);
    if (b - a >= 1) {
      let m = -Infinity;
      for (let c = Math.min(last, first); c < end && c <= last; c++) if (row[c] > m) m = row[c];
      out[x] = m;
    } else {
      const mid = Math.min(last, (a + b) / 2), c = Math.floor(mid), t = mid - c;
      out[x] = row[c] + ((row[Math.min(last, c + 1)] - row[c]) * t);
    }
  }
}

// ---------------------------------------------------------------- level to colour

/**
 * A level's palette step, 0 to 255 after rounding and cutting off, is level * mul + add. WSJT-X: 10 * 10^(0.015 * gain) * dB + zero; here 9 in place of 10, from 3 dB under
 * the noise floor, so that gain 0 and zero 0 look as DigiStation's waterfall always did.
 */
export function levelScale(gain: number, zero: number): { mul: number; add: number } {
  const f = 9 * Math.pow(10, 0.015 * gain);
  return { mul: f / WF_PER_DB, add: (3 - WF_BELOW_DB) * f + zero };
}

/** Points of the noise's slope, and how far flattening may lift a quiet part: past the edge of the filter there is nothing to show */
const SLOPE_POINTS = 24, MAX_LIFT = 12 * WF_PER_DB;

/** The noise level along a row: the 40 % point of each part, evened out with its neighbours. */
export function noiseSlope(row: ArrayLike<number>): Float32Array {
  const n = row.length / SLOPE_POINTS, raw = new Float32Array(SLOPE_POINTS), out = new Float32Array(SLOPE_POINTS);
  for (let p = 0; p < SLOPE_POINTS; p++) {
    const part: number[] = [];
    for (let c = Math.floor(p * n); c < Math.floor((p + 1) * n); c++) part.push(row[c]);
    part.sort((a, b) => a - b);
    raw[p] = part[Math.floor(part.length * 0.4)] ?? WF_FLOOR;
  }
  for (let p = 0; p < SLOPE_POINTS; p++) {
    const a = raw[Math.max(0, p - 1)], b = raw[p], c = raw[Math.min(SLOPE_POINTS - 1, p + 1)];
    out[p] = (a + 2 * b + c) / 4;
  }
  return out;
}

/** What to add to each column to bring its noise to the noise floor. */
export function flattenBy(slope: ArrayLike<number>, cols: number, out: Float32Array) {
  const n = cols / slope.length, last = slope.length - 1;
  for (let c = 0; c < cols; c++) {
    const at = Math.min(last, Math.max(0, (c + 0.5) / n - 0.5)), p = Math.floor(at);
    const level = slope[p] + (slope[Math.min(last, p + 1)] - slope[p]) * (at - p);
    out[c] = Math.min(MAX_LIFT, WF_FLOOR - level);
  }
}

// ---------------------------------------------------------------- palettes

/** One colour, 0-255 each. */
export type Rgb = [number, number, number];
/** A palette the user imported. */
export interface OwnPalette { name: string; colours: Rgb[] }
export const MAX_OWN_PALETTES = 50;
const MAX_NAME = 40, MAX_PAL_BYTES = 16384, MAX_LINES = 255;

/** DigiStation's own: dark blue, cyan, yellow, red */
const DIGISTATION: Uint8ClampedArray = (() => {
  const stops: [number, number, number, number][] = [[0, 8, 12, 28], [70, 20, 50, 130], [140, 6, 182, 212], [200, 253, 224, 71], [255, 239, 68, 68]];
  const out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const k = Math.max(1, stops.findIndex(s => s[0] >= i)), a = stops[k - 1], b = stops[k], t = (i - a[0]) / (b[0] - a[0]);
    for (let c = 1; c < 4; c++) out[i * 3 + c - 1] = a[c] + (b[c] - a[c]) * t;
  }
  return out;
})();

/** The 256 steps of a palette, R G B after each other, between its colours in a straight line as WSJT-X does it. */
export function paletteTable(colours: Rgb[]): Uint8ClampedArray {
  // as WSJT-X: one colour goes from black to it
  const c = colours.length < 2 ? [[0, 0, 0] as Rgb, colours[0] ?? [255, 255, 255]] : colours;
  const out = new Uint8ClampedArray(256 * 3), gap = 256 / (c.length - 1);
  for (let i = 0; i < 256; i++) {
    const p = Math.min(c.length - 2, Math.floor(i / gap)), t = (i - p * gap) / gap;
    for (let k = 0; k < 3; k++) out[i * 3 + k] = c[p][k] + (c[p + 1][k] - c[p][k]) * t;
  }
  return out;
}

/** The table of a palette by its id; one that is gone (deleted) gives DigiStation's. */
export function paletteOf(id: string, own: OwnPalette[]): Uint8ClampedArray {
  const [kind, name] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
  const mine = kind === 'own' ? own.find(p => p.name === name) : undefined;
  if (mine) return paletteTable(mine.colours);
  if (kind === 'wsjtx' && Object.hasOwn(WSJTX_PALETTES, name)) {
    return paletteTable(WSJTX_PALETTES[name].split(' ').map(h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)) as Rgb));
  }
  return DIGISTATION;
}

/** The names of WSJT-X's palettes, in its order. */
export const wsjtxPaletteNames = () => Object.keys(WSJTX_PALETTES);

/**
 * Reads a WSJT-X palette file: one colour a line, "red;green;blue", 0-255, from quiet to strong, spaces allowed, at most 255
 * lines. Empty lines are left out (WSJT-X refuses them). Throws what is wrong, with the line.
 */
export function parsePal(text: string): Rgb[] {
  if (text.length > MAX_PAL_BYTES) throw new Error('This file is too large for a palette.');
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/), out: Rgb[] = [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const parts = line.split(';'), at = `Line ${i + 1}`;
    if (parts.length !== 3) throw new Error(`${at} is not a colour: it should be red;green;blue, for example 0;128;255.`);
    if (!parts.every(p => /^\s*\d{1,3}\s*$/.test(p) && Number(p) <= 255)) throw new Error(`${at}: red, green and blue must be whole numbers from 0 to 255.`);
    if (out.length >= MAX_LINES) throw new Error(`Too many colours: a palette has at most ${MAX_LINES}.`);
    out.push(parts.map(Number) as Rgb);
  });
  if (!out.length) throw new Error('This file has no colours.');
  return out;
}

/** A palette's name, from its file's name. A name that went through here comes out the same again. */
export function paletteName(file: string): string {
  const bare = (s: string) => s.replace(/(\s*\.pal)*\s*$/i, '');
  return bare(bare(file.replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f]/g, '').trim()).slice(0, MAX_NAME)) || 'Palette';
}

/** The user's palettes as they may be saved: whatever a page sent, only what is right is kept, each name once. */
export function cleanPalettes(raw: unknown): OwnPalette[] {
  const out: OwnPalette[] = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    if (out.length >= MAX_OWN_PALETTES) break;
    if (!p || typeof p.name !== 'string' || !Array.isArray(p.colours) || !p.colours.length || p.colours.length > MAX_LINES) continue;
    const name = paletteName(p.name), good = (c: unknown) => Array.isArray(c) && c.length === 3 && c.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
    if (!p.colours.every(good) || out.some(o => o.name === name)) continue;
    out.push({ name, colours: p.colours.map((c: Rgb) => [c[0], c[1], c[2]] as Rgb) });
  }
  return out;
}

// ---------------------------------------------------------------- WSJT-X's settings

/** The time between two rows, s: the audio comes in blocks of 0.1 s, and a row is made at the first one after 2048 samples */
export const WF_ROW_S = 0.2;
/** WSJT-X: one FFT bin of its Wide Graph, Hz, and the time between two of its rows, s */
const WSJTX_BIN_HZ = 1500 / 2048, WSJTX_ROW_S = 3456 / 12000;

/**
 * The Wide Graph's settings from WSJT-X's WSJT-X.ini: only its group [WideGraph], and of that only plain numbers and the palette's
 * name. `skipped` says what could not be taken over. Throws if there is no such group.
 */
export function parseWsjtxIni(text: string): { view: Partial<WfView>; skipped: string[] } {
  const got: Record<string, string> = {};
  let inside = false, found = false;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const group = /^\s*\[(.*)\]\s*$/.exec(line);
    if (group) { inside = group[1] === 'WideGraph'; found ||= inside; continue; }
    const kv = inside ? /^\s*(\w+)\s*=\s*(.*?)\s*$/.exec(line) : null;
    if (kv) got[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1');
  }
  if (!found) throw new Error('No Wide Graph settings in this file. Choose WSJT-X.ini, or a palette file (.pal).');
  const int = (k: string) => /^-?\d{1,6}$/.test(got[k] ?? '') ? Number(got[k]) : undefined;
  const view: Partial<WfView> = {}, skipped: string[] = [];
  const gain = int('PlotGain'), zero = int('PlotZero'), avg = int('WaterfallAvg'), start = int('StartFreq'), bins = int('BinsPerPixel'), width = int('PlotWidth');
  if (gain !== undefined) view.gain = within(gain, -50, 50, 0);
  if (zero !== undefined) view.zero = within(zero, -50, 50, 0);
  if (avg !== undefined) view.avg = within((avg * WSJTX_ROW_S) / WF_ROW_S, 1, WF_MAX_AVG, 1);
  if (/^(true|false)$/.test(got.Flatten ?? '')) view.flatten = got.Flatten === 'true';
  if (start !== undefined && bins && width) Object.assign(view, cleanRange(start, start + bins * width * WSJTX_BIN_HZ));
  const pal = got.WaterfallPalette;
  if (pal && Object.hasOwn(WSJTX_PALETTES, pal)) view.palette = `wsjtx:${pal}`;
  else if (pal) skipped.push('its user-defined palette (in WSJT-X: Wide Graph, Adjust, Export; then import the .pal file here)');
  return { view, skipped };
}
