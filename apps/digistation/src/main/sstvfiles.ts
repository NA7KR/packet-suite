/**
 * File Name sstvfiles.ts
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
 * Purpose : The saved SSTV pictures: names and list.
 *
 * The SSTV pictures saved in the data folder's SSTV folder: their file names (time, mode and, when DigiStation
 * knows it from the radio, the dial frequency) and the list the picture gallery shows.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { SstvPic } from '../shared/types';

const z = (n: number) => String(n).padStart(2, '0');

/** the dial frequency for a file name: 14230kHz, 7171.5kHz, 145500kHz */
export function khzText(hz: number): string {
  const k = Math.round(hz / 100) / 10;
  return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}kHz`;
}

/** sstv_20261214_183501_M1_14230kHz.png (local time; no frequency when the radio isn't connected) */
export function sstvFileName(t: Date, modeId: string, dialHz?: number): string {
  const id = modeId.replace(/[^\w.-]+/g, '-');
  const f = dialHz && dialHz > 0 ? `_${khzText(dialHz)}` : '';
  return `sstv_${t.getFullYear()}${z(t.getMonth() + 1)}${z(t.getDate())}_${z(t.getHours())}${z(t.getMinutes())}${z(t.getSeconds())}_${id}${f}.png`;
}

const NAME = /^sstv_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)_([\w.-]+?)(?:_(\d+(?:\.\d)?)kHz)?\.png$/;

/** what a picture's file name says: when, the mode, the dial frequency (older pictures have none) */
export function parseSstvName(name: string, mtimeMs = 0): SstvPic | null {
  const m = NAME.exec(name);
  if (!m) return null;
  const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return { name, at: Number.isFinite(at) ? at : mtimeMs, mode: m[7], ...(m[8] ? { dialHz: Math.round(parseFloat(m[8]) * 1000) } : {}) };
}

/** the saved pictures, newest first */
export function listSstv(folder: string, max = 500): SstvPic[] {
  let names: string[] = [];
  try { names = fs.readdirSync(folder).filter(n => n.toLowerCase().endsWith('.png')); } catch { return []; }
  return names.map(n => {
    let mt = 0;
    try { mt = fs.statSync(path.join(folder, n)).mtimeMs; } catch { /* gone */ }
    return parseSstvName(n, mt) ?? { name: n, at: mt, mode: '' };
  }).sort((a, b) => b.at - a.at).slice(0, max);
}

/** one picture as a data: URL; only a plain .png file name in that folder */
export function readSstv(folder: string, name: string): string {
  if (!/^[\w.-]+\.png$/i.test(name)) throw new Error('No such picture');
  const b = fs.readFileSync(path.join(folder, name));
  return `data:image/png;base64,${b.toString('base64')}`;
}

/** delete one picture (the gallery's Delete, after the user says yes) */
export function deleteSstv(folder: string, name: string): void {
  if (!/^[\w.-]+\.png$/i.test(name)) throw new Error('No such picture');
  fs.unlinkSync(path.join(folder, name));
}
