/**
 * File Name paths.ts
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
 * Part of : Main process – Files
 * Purpose : Which files a window or a browser may name.
 *
 * A browser may name files in the data folder only: what it uploads goes there. DigiStation's own window may also name
 * files that the user chose in a file dialog since the start, and those of the 7PLUS list (the data folder can have been
 * another one when they came in).
 */
import fs from 'node:fs';
import path from 'node:path';
import { dirs } from './settings';

/** The real path of a file inside the data folder (links followed), or null for anything else. */
export function insideData(p: string): string | null {
  if (!p) return null;
  try {
    const root = fs.realpathSync(dirs.data());
    const real = fs.realpathSync(p);
    const rel = path.relative(root, real);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? real : null;
  } catch {
    return null;
  }
}

const chosen = new Set<string>();
/** The user chose these files in a dialog. */
export function choose(...files: string[]) { for (const f of files) chosen.add(path.resolve(f)); }

/** Refuses a file that the window can't know from a dialog, the data folder or `known`. */
export function checkFile(p: unknown, known: (string | undefined)[] = []): string {
  if (typeof p === 'string' && p && (chosen.has(path.resolve(p)) || known.includes(p) || insideData(p))) return p;
  throw new Error('File not available');
}
