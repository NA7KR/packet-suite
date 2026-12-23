/**
 * File Name safefile.ts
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
 * Part of : Main process – Files and settings
 * Purpose : Saves a file in one step, also when a virus scanner holds it.
 */
import fs from 'node:fs';
import path from 'node:path';

/** What Windows says when another program has the file open. */
const HELD = ['EPERM', 'EACCES', 'EBUSY'];

/**
 * Writes the text beside the file, then renames it, so that the file is never half written.
 * On Windows a virus scanner may hold a file that was just written: that passes in a moment, so it tries again for 0.2 s,
 * and then writes the file itself. Throws only if that fails too (a full disk, no permission).
 */
export function saveFile(file: string, text: string, mode?: number) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp', opt = mode === undefined ? {} : { mode };
  for (let i = 0; i < 10; i++) {
    try { fs.writeFileSync(tmp, text, opt); fs.renameSync(tmp, file); return; } catch (e) {
      if (!HELD.includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  fs.writeFileSync(file, text, opt);
  try { fs.unlinkSync(tmp); } catch { /* still held: written over the next time */ }
}
