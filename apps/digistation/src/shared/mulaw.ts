/**
 * File Name mulaw.ts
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
 * Purpose : Packs speech for a phone.
 *
 * Speech to and from a phone (remote.ts, phone.html): G.711 mu-law, one byte a sample.
 */

/** 16-bit audio to 8 bits (G.711 µ-law). */
export function toMulaw(s: Int16Array): Uint8Array {
  const o = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const neg = s[i] < 0 ? 0x80 : 0, v = Math.min(32635, Math.abs(s[i])) + 132, e = 31 - Math.clz32(v) - 7;
    o[i] = ~(neg | (e << 4) | ((v >> (e + 3)) & 15));
  }
  return o;
}

/** And back. */
export function fromMulaw(b: Uint8Array): Int16Array {
  const o = new Int16Array(b.length);
  for (let i = 0; i < b.length; i++) {
    const u = ~b[i] & 255, v = ((((u & 15) << 3) + 132) << ((u >> 4) & 7)) - 132;
    o[i] = u & 0x80 ? -v : v;
  }
  return o;
}
