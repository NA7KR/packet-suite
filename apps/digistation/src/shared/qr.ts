/**
 * File Name qr.ts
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
 * Part of : Shared – Used by main process and user interface
 * Purpose : Makes a QR code.
 *
 * A QR code (ISO 18004) for a short text: bytes, error correction M, versions 1 to 6 (up to 106 characters).
 */

// per version: data bytes in all, error correction bytes a block, blocks, where the alignment pattern is
const V = [[16, 10, 1, 0], [28, 16, 1, 18], [44, 26, 1, 22], [64, 18, 2, 26], [86, 24, 2, 30], [108, 16, 4, 34]];

const EXP: number[] = [], LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const mul = (a: number, b: number) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

/** The Reed-Solomon check bytes. */
function ecc(data: number[], n: number): number[] {
  let g = [1];
  for (let i = 0; i < n; i++) { const t = [...g, 0]; g.forEach((c, k) => { t[k + 1] ^= mul(c, EXP[i]); }); g = t; }
  const r = [...data, ...Array<number>(n).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = r[i]; if (f) g.forEach((c, k) => { r[i + k] ^= mul(c, f); }); }
  return r.slice(data.length);
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0, r => r % 2 === 0, (_r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Rows of modules, true = dark (without the quiet edge of 4 around it). */
export function qr(text: string, mask?: number): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  const v = V.findIndex(x => bytes.length <= x[0] - 2);
  if (v < 0) throw new Error('Too long for a QR code');
  const [total, ecLen, blocks, align] = V[v], size = 21 + 4 * v;

  // the data: "bytes", how many, the bytes, an end mark, and filling
  const bits: number[] = [];
  const put = (x: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((x >> i) & 1); };
  put(4, 4); put(bytes.length, 8); bytes.forEach(b => put(b, 8)); put(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let i = 0; data.length < total; i++) data.push(i % 2 ? 0x11 : 0xec);
  const each = total / blocks, parts = Array.from({ length: blocks }, (_x, i) => data.slice(i * each, (i + 1) * each)), ec = parts.map(p => ecc(p, ecLen));
  const out: number[] = [];
  for (let i = 0; i < each; i++) for (const p of parts) out.push(p[i]);
  for (let i = 0; i < ecLen; i++) for (const e of ec) out.push(e[i]);

  // the fixed patterns
  const m: (boolean | null)[][] = Array.from({ length: size }, () => Array<boolean | null>(size).fill(null));
  /** Draws one of the three corner squares. */
  const finder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      if (m[r0 + r]?.[c0 + c] === undefined) continue;
      const d = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      m[r0 + r][c0 + c] = d !== 2 && d !== 4;
    }
  };
  finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
  if (align) for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) m[align + r][align + c] = Math.max(Math.abs(r), Math.abs(c)) !== 1;
  for (let i = 8; i < size - 8; i++) m[6][i] = m[i][6] = i % 2 === 0;
  m[size - 8][8] = true;
  /** Writes the format bits, twice. */
  const format = (bitsOf: number) => {
    for (let i = 0; i < 15; i++) {
      const b = ((bitsOf >> i) & 1) === 1;
      if (i < 6) m[i][8] = b; else if (i < 8) m[i + 1][8] = b; else m[size - 15 + i][8] = b;
      if (i < 8) m[8][size - 1 - i] = b; else if (i < 9) m[8][15 - i] = b; else m[8][14 - i] = b;
    }
  };
  format(0); // keeps the places free

  const free = m.map(r => r.map(x => x === null));
  const stream = out.flatMap(b => [7, 6, 5, 4, 3, 2, 1, 0].map(i => (b >> i) & 1));
  let n = 0;
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) for (const c of [right, right - 1]) { const r = up ? size - 1 - i : i; if (free[r][c]) m[r][c] = stream[n++] === 1; }
  }
  const plain = m.map(r => r.map(x => x === true));

  /** The code with this mask. */
  const made = (k: number) => {
    let f = k << 10;                                  // error correction M is 00
    for (let i = 4; i >= 0; i--) if (f & (1 << (i + 10))) f ^= 0x537 << i;
    const g = plain.map((row, r) => row.map((x, c) => (free[r][c] && MASKS[k](r, c) ? !x : x)));
    g.forEach((row, r) => { m[r] = row; });
    format(((k << 10) | f) ^ 0x5412);
    return m.map(r => r.map(x => x === true));
  };
  if (mask !== undefined) return made(mask);
  return MASKS.map((_f, k) => made(k)).map(g => ({ g, p: penalty(g) })).sort((a, b) => a.p - b.p)[0].g;
}

/** How hard this mask is to read; the lowest wins. */
function penalty(g: boolean[][]): number {
  const n = g.length, t = g.map((_r, c) => g.map(r => r[c]));
  let p = 0;
  for (const rows of [g, t]) for (const row of rows) {
    for (let i = 0, run = 1; i < n; i++, run++) if (row[i] !== row[i + 1]) { if (run >= 5) p += run - 2; run = 0; }
    const s = row.map(x => (x ? '1' : '0')).join('');
    for (let i = 0; i + 11 <= n; i++) { const w = s.slice(i, i + 11); if (w === '10111010000' || w === '00001011101') p += 40; }
  }
  for (let r = 0; r + 1 < n; r++) for (let c = 0; c + 1 < n; c++) if (g[r][c] === g[r][c + 1] && g[r][c] === g[r + 1][c] && g[r][c] === g[r + 1][c + 1]) p += 3;
  return p + 10 * Math.floor(Math.abs((g.flat().filter(Boolean).length * 100) / (n * n) - 50) / 5);
}
