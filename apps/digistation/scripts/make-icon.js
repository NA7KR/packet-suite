/**
 * File Name make-icon.js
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
 * Purpose : Draws the app icon.
 *
 * Draws the app icon (rounded tile with a packet "wave") as a 512x512 PNG.
 * No image libraries needed: pixels are computed directly and written with zlib.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 512;
const px = Buffer.alloc(S * S * 4);
const SS = 3; // supersampling

const top = [0x5f, 0xd0, 0xff], bot = [0x1a, 0x7f, 0xd6];
const R = 110, M = 24;

/** Whether a point is inside the rounded square. */
function inTile(x, y) {
  const x0 = M, y0 = M, x1 = S - M, y1 = S - M;
  const cx = Math.min(Math.max(x, x0 + R), x1 - R);
  const cy = Math.min(Math.max(y, y0 + R), y1 - R);
  return (x - cx) ** 2 + (y - cy) ** 2 <= R * R && x >= x0 && x <= x1 && y >= y0 && y <= y1;
}
// wave: a damped sine across the tile
const wave = x => {
  const t = (x - 96) / 320;
  return 270 - Math.sin(t * Math.PI * 3) * 92 * (1 - 0.45 * t);
};
const pts = [];
for (let x = 110; x <= 396; x += 0.5) pts.push([x, wave(x)]);
/** How far a point is from the wave. */
function waveDist(x, y) {
  let best = Infinity;
  for (const [px_, py] of pts) {
    if (Math.abs(px_ - x) > 40) continue;
    const d = (px_ - x) ** 2 + (py - y) ** 2;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}
const DOT = [412, wave(412)];
function onWave(x, y) { return waveDist(x, y) < 18; }
function onDot(x, y) { return (x - DOT[0]) ** 2 + (y - DOT[1]) ** 2 < 30 ** 2; }

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    let a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      if (inTile(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS)) a++;
    }
    const n = SS * SS, t = y / S, i = (y * S + x) * 4;
    const base = top.map((c, k) => c + (bot[k] - c) * t);
    const cx = x + 0.5, cy = y + 0.5;
    const dW = 18 - waveDist(cx, cy);
    const dD = 30 - Math.hypot(cx - DOT[0], cy - DOT[1]);
    const wf = a ? Math.min(1, Math.max(0, Math.max(dW, dD) + 0.5)) : 0;
    const col = base.map(c => c + (255 - c) * wf);
    px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2]; px[i + 3] = Math.round((a / n) * 255);
  }
}

/** The pixels as a PNG file. */
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  /** One PNG chunk with its length and check sum. */
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const out = png(S, S, px);
const root = path.join(__dirname, '..');
fs.mkdirSync(path.join(root, 'build'), { recursive: true });
fs.writeFileSync(path.join(root, 'build', 'icon.png'), out);
fs.writeFileSync(path.join(root, 'src', 'renderer', 'icon.png'), out);
console.log('icon written', out.length, 'bytes');
