/**
 * File Name fit7plus.ts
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
 * Part of : Shared – 7PLUS
 * Purpose : Whether a file fits in 7PLUS, and how much there is to send.
 *
 * The limits are 7PLUS's own (255 parts of 512 lines of 62 bytes). Other programs could not read more.
 */

export const MAX_PARTS = 255;
export const MAX_LINES = 512;
const LINE_BYTES = 62;
/** a code line as it is sent, with its line end */
const LINE_CHARS = 70;

/** How many parts a file makes. */
export const partCount = (size: number, lines: number) => Math.max(1, Math.ceil(Math.ceil(size / LINE_BYTES) / lines));
/** The largest file that fits, in bytes, with this many lines per part. */
export const mostBytes = (lines: number) => MAX_PARTS * lines * LINE_BYTES;
/** The fewest lines per part that make a file fit; null when nothing does. */
export function linesToFit(size: number): number | null {
  const n = Math.ceil(Math.ceil(size / LINE_BYTES) / MAX_PARTS);
  return n <= MAX_LINES ? n : null;
}
/** About how many characters are sent for a file: the code, each part's first and last line, and `around` characters of head and foot. */
export const charsToSend = (size: number, lines: number, around = 0) =>
  Math.ceil(size / LINE_BYTES) * LINE_CHARS + LINE_CHARS + partCount(size, lines) * (2 * LINE_CHARS + around);

/** A time as people say it: 5 min, 3 hours, 2 days. */
export function roughTime(seconds: number): string {
  const m = seconds / 60, say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  return m < 1 ? 'under 1 min' : m < 90 ? `${Math.round(m)} min` : m < 48 * 60 ? say(Math.round(m / 60), 'hour') : say(Math.round(m / 1440), 'day');
}
/** What packet really carries, roughly, in characters a second (estimates: it depends on the path and on who else is on it). */
export const RATES = [{ name: '1200 baud', cps: 80 }, { name: '9600 baud', cps: 600 }] as const;
