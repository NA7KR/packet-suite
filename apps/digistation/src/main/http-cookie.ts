/**
 * File Name http-cookie.ts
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
 * Part of : Main process – Web and remote access
 * Purpose : Reads a cookie.
 */
/**
 * Read one cookie value from a Cookie header. A malformed percent-escape
 * (e.g. a bare "%") must not throw: decodeURIComponent would, so a bad value
 * is returned as-is instead. It then simply won't match a stored token.
 */
export function parseCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      const raw = v.join('=');
      try { return decodeURIComponent(raw); } catch { return raw; }
    }
  }
  return undefined;
}
