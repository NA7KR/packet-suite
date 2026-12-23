/**
 * File Name make-icon.js
 * NA7KR Packet Suite - Chat-NG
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
 * Part of : Scripts
 * Purpose : Draws the app's icon without any picture program.
 */
// Draws the app icon as build/icon.png (512x512) with no image libraries: pixels are computed and written with zlib.
// usage: node scripts/make-icon.js [globe|diamond|hex|bubble]
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const kind = process.argv[2] || 'globe';
const S = 512, px = Buffer.alloc(S * S * 4), SS = 3, R = 110, M = 24;
const top = [0x1e, 0x29, 0x3b], bot = [0x0b, 0x11, 0x20];
const accent = kind === 'globe' ? [0xfb, 0xbf, 0x24] : kind === 'hex' ? [0x34, 0xd3, 0x99] : kind === 'bubble' ? [0xa7, 0x8b, 0xfa] : [0x22, 0xd3, 0xee];
/** Is this point inside the square with round corners? */
const inTile = (x, y) => {
  const cx = Math.min(Math.max(x, M + R), S - M - R), cy = Math.min(Math.max(y, M + R), S - M - R);
  return (x - cx) ** 2 + (y - cy) ** 2 <= R * R && x >= M && x <= S - M && y >= M && y <= S - M;
};
const C = S / 2, G = 150, W = 16;
/** Is this point part of the sign on the tile? */
function mark(x, y) {
  const dx = x - C, dy = y - C, r = Math.hypot(dx, dy);
  if (kind === 'globe') {
    if (Math.abs(r - G) < W) return true;                       // rim
    if (r < G && Math.abs(dy) < W * 0.7) return true;          // equator
    if (r < G && Math.abs(dx) < W * 0.7) return true;          // meridian
    if (r < G) {                                                 // two curved meridians
      const ex = G * 0.55 * Math.sqrt(Math.max(0, 1 - (dy / G) ** 2));
      if (Math.abs(Math.abs(dx) - ex) < W * 0.6) return true;
    }
    return false;
  }
  if (kind === 'bubble') {                                       // a speech bubble with three dots
    const bx = 150, by = 105, rr = 40, ww = 18;
    const qx = Math.min(Math.max(dx, -bx + rr), bx - rr), qy = Math.min(Math.max(dy + 20, -by + rr), by - rr);
    const d = Math.hypot(dx - qx, dy + 20 - qy);
    if (Math.abs(d - rr) < ww / 2 + 0.5 && (Math.abs(dx) > bx - rr || Math.abs(dy + 20) > by - rr ? true : false)) return true;
    if (Math.abs(dx) <= bx - rr && Math.abs(Math.abs(dy + 20) - by) < ww / 2) return true;
    if (Math.abs(dy + 20) <= by - rr && Math.abs(Math.abs(dx) - bx) < ww / 2) return true;
    if (dy > by - 20 && dy < by + 50 && dx > -90 && dx < -40 && Math.abs((dx + 90) - (dy - (by - 20)) * 0.7) < ww) return true; // tail
    for (const cx of [-70, 0, 70]) if (Math.hypot(dx - cx, dy + 20) < 22) return true;
    return false;
  }
  if (kind === 'hex') {                                          // hexagon outline, a hub and three linked nodes
    const hd = Math.max(Math.abs(dx) * 0.866 + Math.abs(dy) * 0.5, Math.abs(dy));
    if (Math.abs(hd - 165) < 16) return true;
    if (r < 26) return true;
    for (const a of [-Math.PI / 2, Math.PI / 6, 5 * Math.PI / 6]) {
      const nx = Math.cos(a) * 92, ny = Math.sin(a) * 92;
      if (Math.hypot(dx - nx, dy - ny) < 24) return true;
      const t = Math.max(0, Math.min(1, (dx * nx + dy * ny) / (92 * 92)));
      if (Math.hypot(dx - nx * t, dy - ny * t) < 7) return true;
    }
    return false;
  }
  const d = Math.abs(dx) + Math.abs(dy);                         // diamond outline + core
  return Math.abs(d - 170) < 22 || d < 70;
}
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  let a = 0, m = 0;
  for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
    const X = x + (sx + 0.5) / SS, Y = y + (sy + 0.5) / SS;
    if (inTile(X, Y)) { a++; if (mark(X, Y)) m++; }
  }
  const n = SS * SS, t = y / S, i = (y * S + x) * 4;
  const base = top.map((c, k) => c + (bot[k] - c) * t);
  const f = a ? m / a : 0;
  for (let k = 0; k < 3; k++) px[i + k] = Math.round(base[k] + (accent[k] - base[k]) * f);
  px[i + 3] = Math.round((a / n) * 255);
}
/** A PNG file from RGBA pixels: header, compressed rows, end, each with its checksum. */
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const T = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const out = path.join(__dirname, '..', 'build', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png(S, S, px));
console.log('wrote', out);
