/**
 * File Name partlist.ts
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
 * Purpose : Which parts of a 7PLUS file to send, as the user types them: "1-2, 5".
 */

/** The parts in "1-2, 5" or "3-" (3 to the last), in order and each once; all of them when empty. An error says what is wrong. */
export function parsePartList(text: string, total: number): number[] {
  const want = new Set<number>();
  for (const bit of text.replace(/\s*-\s*/g, '-').split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d{1,5})(?:(-)(\d{1,5})?)?$/.exec(bit);
    if (!m) throw new Error(`"${bit}" is not a part. Write for example 1-2 or 3,5.`);
    const from = Number(m[1]), to = m[3] ? Number(m[3]) : m[2] ? Math.max(from, total) : from;
    if (from < 1 || to < from) throw new Error(`"${bit}" is not a part. Write for example 1-2 or 3,5.`);
    if (to > total) throw new Error(`There is no part ${to}: the file makes ${total} part${total === 1 ? '' : 's'}.`);
    for (let i = from; i <= to; i++) want.add(i);
  }
  return want.size ? [...want].sort((a, b) => a - b) : Array.from({ length: total }, (_, i) => i + 1);
}

/** Part numbers the short way, as parsePartList reads them: 1-3, 5. */
export function partListText(parts: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const from = parts[i];
    while (parts[i + 1] === parts[i] + 1) i++;
    out.push(from === parts[i] ? String(from) : `${from}-${parts[i]}`);
  }
  return out.join(', ');
}
