/**
 * File Name mode.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Part of : Spots
 * Purpose : Which mode a spot is in.
 *
 * The mode of a spot: what the comment says (FT8, CW, SSB, …), otherwise the
 * part of the band plan the frequency is in (see bands.ts).
 */
import { BANDS, bandOf, freqIn } from './bands';

export const MODES = ['CW', 'SSB', 'FT8', 'FT4', 'RTTY', 'DIGI', 'FM', 'AM'] as const;
/** A mode, or '' when we cannot tell. */
export type Mode = typeof MODES[number] | '';

const WORDS: [RegExp, Mode][] = [
  [/\bFT8\b/i, 'FT8'],
  [/\bFT4\b/i, 'FT4'],
  [/\bCW\b/i, 'CW'],
  [/\b(SSB|USB|LSB)\b/i, 'SSB'],
  [/\b(RTTY|RY)\b/i, 'RTTY'],
  [/\b(PSK\d*|JT65|JT9|JS8|Q65|MSK144|FST4W?|OLIVIA|MFSK\d*|VARA|DIGI|DATA|SSTV|PACTOR|WSPR|FT2)\b/i, 'DIGI'],
  [/\bFM\b/i, 'FM'],
  [/\bAM\b/i, 'AM'],
];

/** The mode: a word in the comment wins, then the band plan. */
export function spotMode(freq: number, comment = ''): Mode {
  for (const [re, m] of WORDS) if (re.test(comment)) return m;
  const band = bandOf(freq);
  const b = band ? BANDS[band] : undefined;
  if (!b) return '';
  // the narrow digital windows first, then CW, data and SSB
  for (const [k, m] of [['ft8', 'FT8'], ['ft4', 'FT4'], ['cw', 'CW'], ['rtty', 'RTTY'], ['data', 'DIGI'], ['ssb', 'SSB']] as [string, Mode][]) {
    if (b[k] && freqIn(freq, b[k])) return m;
  }
  return '';
}
