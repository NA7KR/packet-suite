/**
 * File Name format.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Part of : BBS session
 * Purpose : How message lists, message headers and dates look to a user.
 */
import type { Message } from '../db';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

export const ddmon = (t: number) => { const d = new Date(t); return `${p2(d.getUTCDate())}-${MON[d.getUTCMonth()]}`; };
export const hhmm = (t: number) => { const d = new Date(t); return `${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}`; };
export const fullDate = (t: number) => { const d = new Date(t); return `${p2(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${p2(d.getUTCFullYear() % 100)} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}Z`; };

/** First element of the @ address, as FBB shows it in listings. */
const shortAt = (at: string) => at.split('.')[0];

export const LIST_HEADER = 'Msg#   TSL   Size To     @BBS   From   Date   Subject';

/** One message in a list, in the columns of LIST_HEADER. Terminal programs read these columns, so keep their widths. */
export function listLine(m: Message): string {
  const ts = `${m.type}${m.status}`;
  return `${String(m.num).padEnd(6)} ${ts.padEnd(3)} ${String(m.size).padStart(6)} ${m.to_call.padEnd(6).slice(0, 6)} ${shortAt(m.at_bbs).padEnd(6).slice(0, 6)} ${m.from_call.padEnd(6).slice(0, 6)} ${ddmon(m.created).slice(0, 6)} ${m.subject}`.slice(0, 120);
}

/** The lines above a message when it is read. */
export function readHeader(m: Message): string[] {
  return [
    `From: ${m.from_call}`,
    `To  : ${m.to_call}${m.at_bbs ? ' @ ' + m.at_bbs : ''}`,
    `Type/Status: ${m.type}${m.status}`,
    `Date/Time  : ${fullDate(m.created)}`,
    `Bid        : ${m.bid}`,
    `Message #  : ${m.num}`,
    `Title      : ${m.subject}`,
    '',
  ];
}

/** A length of time in one or two units. */
export function fmtAge(ms: number) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h${p2(Math.floor((s % 3600) / 60))}`;
  return `${Math.floor(s / 86400)}d${p2(Math.floor((s % 86400) / 3600))}h`;
}
