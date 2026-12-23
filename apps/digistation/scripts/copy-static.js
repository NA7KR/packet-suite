/**
 * File Name copy-static.js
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
 * Part of : Scripts – Build
 * Purpose : Copies pages, styles and data into the build.
 *
 * Copies the renderer's static files (HTML, CSS, icons) into dist/renderer.
 */
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'src', 'renderer');
// The renderer (ES modules) builds to dist/web, apart from the main process's CommonJS in dist/.
const dst = path.join(__dirname, '..', 'dist', 'web', 'renderer');
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) {
  if (/\.(html|css|svg|png|ico|webmanifest)$/i.test(f) || /\.worklet\.js$/i.test(f) || f === 'sw.js') {
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
  }
}

// Country flags for the DX cluster window (flag-icons, MIT: see flags/LICENSE).
const flagsSrc = path.join(src, 'flags'), flagsDst = path.join(dst, 'flags');
fs.mkdirSync(flagsDst, { recursive: true });
for (const f of fs.readdirSync(flagsSrc)) fs.copyFileSync(path.join(flagsSrc, f), path.join(flagsDst, f));

// AD1C's country file for the DX cluster window's country lookup.
const ctyDst = path.join(__dirname, '..', 'dist', 'main', 'dxc');
fs.mkdirSync(ctyDst, { recursive: true });
fs.copyFileSync(path.join(__dirname, '..', 'src', 'main', 'dxc', 'cty.dat'), path.join(ctyDst, 'cty.dat'));
// WSJT-X's grid.dat (NJ0A, GPL-3): grid square to US state for the FT8 decode list.
fs.copyFileSync(path.join(__dirname, '..', 'src', 'main', 'dxc', 'grid.dat'), path.join(ctyDst, 'grid.dat'));
// ZIP code to US county (Census Bureau, made by make-counties.js), for the decode list's C column.
const dataDst = path.join(__dirname, '..', 'dist', 'main', 'data');
fs.mkdirSync(dataDst, { recursive: true });
fs.copyFileSync(path.join(__dirname, '..', 'src', 'main', 'data', 'counties.dat'), path.join(dataDst, 'counties.dat'));
