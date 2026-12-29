/**
 * File Name ports.ts
 * NA7KR Packet Suite - Common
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
 * Part of : Tests
 * Purpose : Gives every test ports that no other test uses, also when all apps are tested at the same time.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Below what Linux (32768 and up) and Windows (49152 and up) give to outgoing connections by themselves. */
const FIRST = 20_000, BLOCKS = 1200, SIZE = 10;
const DAY = 86_400_000;
const DIR = path.join(os.tmpdir(), `na7kr-test-ports-${process.getuid?.() ?? 'win'}`);

/**
 * The first of ten ports in a row for the caller alone. They are held by a file, which goes when the program ends. One
 * that was killed leaves its file behind: that block is not used again for a day.
 */
export function testPorts(): number {
  fs.mkdirSync(DIR, { recursive: true });
  const start = Math.floor(Math.random() * BLOCKS);
  for (let i = 0; i < BLOCKS; i++) {
    const port = FIRST + ((start + i) % BLOCKS) * SIZE;
    const file = path.join(DIR, String(port));
    try {
      if (Date.now() - fs.statSync(file).mtimeMs < DAY) continue;
      fs.rmSync(file, { force: true });
    } catch { /* not there: free */ }
    // "wx" fails when another test made it just now
    try { fs.writeFileSync(file, String(process.pid), { flag: 'wx' }); } catch { continue; }
    process.once('exit', () => fs.rmSync(file, { force: true }));
    return port;
  }
  throw new Error(`no free test ports: empty ${DIR}`);
}
