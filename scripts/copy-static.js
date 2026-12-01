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
// Copies the renderer's static files (HTML, CSS, icons) into dist/renderer.
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'src', 'renderer');
// The renderer (ES modules) builds to dist/web, apart from the main process's CommonJS in dist/.
const dst = path.join(__dirname, '..', 'dist', 'web', 'renderer');
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) {
  if (/\.(html|css|svg|png|ico)$/i.test(f) || /\.worklet\.js$/i.test(f)) {
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
  }
}
