/**
 * File Name hell.ts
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
 * Part of : Main process – Keyboard modes
 * Purpose : Feld Hell modem and its variants.
 *
 * Feld Hell and its variants, as fldigi sends them (written out from fldigi's src/feld/feld.cxx and its 7x7
 * font, GPL).
 *
 * The text is painted, not coded: each character is a few columns of 14 dots, sent from the bottom dot up.
 *  - Feld Hell: the carrier on or off, 17.5 columns a second (245 dots a second), the edges shaped over 4 ms;
 *    Slow Hell the same 8 times slower; Hell X5 and X9 5 and 9 times faster, keyed hard.
 *  - FSK Hell (FSK Hell-245) and FSK Hell-105: two tones 122.5 or 55 Hz apart, 17.5 columns a second, a dot
 *    that is set on the lower one; Hell 80: 300 Hz apart, 35 columns a second.
 * A character starts and ends with an empty column; a space is three more. A transmission starts and ends with
 * three dots, as fldigi does.
 *
 * The receiver only measures each dot and hands over columns of 14: the screen paints them and the operator
 * reads the picture. No timing is recovered (none is sent): a station whose clock runs a little fast or slow
 * prints sloping, which is why the screen paints every column twice, one above the other.
 */

export const HELL_COLUMN = 14;
export const HELL_COLUMN_RATE = 17.5;
export const HELL_DOT_RATE = HELL_COLUMN * HELL_COLUMN_RATE;     // 245 dots a second
/** Feld Hell: about 1.2 × the dot rate, as fldigi filters it */
export const HELL_BW = 295;

export const HELL_MODES = ['FELDHELL', 'SLOWHELL', 'HELLX5', 'HELLX9', 'FSKH245', 'FSKH105', 'HELL80'] as const;
/** A Hell mode by its name. */
export type HellMode = typeof HELL_MODES[number];
export const HELL_DEFAULT: HellMode = 'FELDHELL';
export function isHellMode(m: unknown): m is HellMode { return HELL_MODES.includes(m as HellMode); }

/** One mode's numbers. */
export interface HellShape {
  colRate: number; dotRate: number;
  /** two tones (shift apart, Hz), not the carrier on and off */
  fsk: boolean; shift: number;
  /** keyed hard (Hell X5, X9), not shaped */
  hard: boolean;
  /** fldigi's receive filter, Hz */
  filterHz: number;
  /** how wide the signal is on the waterfall, Hz */
  width: number;
}
/** fldigi's figures: column rates, and filters 1.2 × the dot rate (on/off) or 4 × the shift (FSK), to 5 Hz */
export function hellShape(mode: string): HellShape {
  const m = isHellMode(mode) ? mode : HELL_DEFAULT;
  const colRate = { FELDHELL: 17.5, SLOWHELL: 2.1875, HELLX5: 87.5, HELLX9: 157.5, FSKH245: 17.5, FSKH105: 17.5, HELL80: 35 }[m];
  const dotRate = colRate * HELL_COLUMN;
  const shift = m === 'FSKH245' ? 122.5 : m === 'FSKH105' ? 55 : m === 'HELL80' ? 300 : 0;
  const fsk = shift > 0;
  const filterHz = 5 * Math.round((fsk ? 4 * shift : 1.2 * dotRate) / 5);
  return { colRate, dotRate, fsk, shift, hard: m === 'HELLX5' || m === 'HELLX9', filterHz, width: fsk ? shift + dotRate : filterHz };
}
/** as fldigi names them */
export function hellName(mode: string): string {
  return ({ FELDHELL: 'Feld Hell', SLOWHELL: 'Slow Hell', HELLX5: 'Feld Hell X5', HELLX9: 'Feld Hell X9', FSKH245: 'FSK Hell-245', FSKH105: 'FSK Hell-105', HELL80: 'Hell 80' } as Record<string, string>)[mode] ?? 'Feld Hell';
}

/** fldigi's "7x7" Feld Hell font: for ' ' … '~', 14 rows top first, the left column in bit 15 */
const FONT: readonly (readonly number[])[] = [
  [0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000],  // " "
  [0x0000, 0x0000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x0000, 0x0000, 0x8000, 0x8000, 0x0000, 0x0000],  // "!"
  [0x0000, 0x0000, 0xA000, 0xA000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000],  // "\""
  [0x0000, 0x0000, 0x5000, 0x5000, 0xF800, 0xF800, 0x5000, 0x5000, 0xF800, 0xF800, 0x5000, 0x5000, 0x0000, 0x0000],  // "#"
  [0x0000, 0x2000, 0x7800, 0x7800, 0xA000, 0xA000, 0x7000, 0x7000, 0x2800, 0x2800, 0xF000, 0xF000, 0x2000, 0x0000],  // "$"
  [0x0000, 0x0000, 0xC800, 0xC800, 0x1000, 0x1000, 0x2000, 0x2000, 0x4000, 0x4000, 0x9800, 0x9800, 0x0000, 0x0000],  // "%"
  [0x0000, 0x0000, 0x4000, 0x4000, 0xE000, 0xE000, 0x6800, 0x6800, 0x9000, 0x9000, 0x7800, 0x7800, 0x0000, 0x0000],  // "&"
  [0x0000, 0x0000, 0xC000, 0xC000, 0x4000, 0x4000, 0x8000, 0x8000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000],  // "'"
  [0x0000, 0x0000, 0x6000, 0x6000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x6000, 0x6000, 0x0000, 0x0000],  // "("
  [0x0000, 0x0000, 0xC000, 0xC000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0xC000, 0xC000, 0x0000, 0x0000],  // ")"
  [0x0000, 0x0000, 0xA800, 0xA800, 0x7000, 0x7000, 0xF800, 0xF800, 0x7000, 0x7000, 0xA800, 0xA800, 0x0000, 0x0000],  // "*"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x2000, 0x2000, 0xF800, 0xF800, 0x2000, 0x2000, 0x0000, 0x0000, 0x0000, 0x0000],  // "+"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0xC000, 0xC000, 0x4000, 0x4000, 0x8000, 0x8000, 0x0000],  // ","
  [0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0xF800, 0xF800, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000],  // "-"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0xC000, 0xC000, 0xC000, 0x0000, 0x0000],  // "."
  [0x0000, 0x0000, 0x0800, 0x0800, 0x1000, 0x1000, 0x2000, 0x2000, 0x4000, 0x4000, 0x8000, 0x8000, 0x0000, 0x0000],  // "/"
  [0x0000, 0x0000, 0x7000, 0x7000, 0x9800, 0x9800, 0xA800, 0xA800, 0xC800, 0xC800, 0x7000, 0x7000, 0x0000, 0x0000],  // "0"
  [0x0000, 0x0000, 0x6000, 0x6000, 0xA000, 0xA000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x0000, 0x0000],  // "1"
  [0x0000, 0x0000, 0xE000, 0xE000, 0x1000, 0x1000, 0x2000, 0x2000, 0x4000, 0x4000, 0xF800, 0xF800, 0x0000, 0x0000],  // "2"
  [0x0000, 0x0000, 0xF000, 0xF000, 0x0800, 0x0800, 0x3000, 0x3000, 0x0800, 0x0800, 0xF000, 0xF000, 0x0000, 0x0000],  // "3"
  [0x0000, 0x0000, 0x9000, 0x9000, 0x9000, 0x9000, 0xF800, 0xF800, 0x1000, 0x1000, 0x1000, 0x1000, 0x0000, 0x0000],  // "4"
  [0x0000, 0x0000, 0xF800, 0xF800, 0x8000, 0x8000, 0xF000, 0xF000, 0x0800, 0x0800, 0xF000, 0xF000, 0x0000, 0x0000],  // "5"
  [0x0000, 0x0000, 0x7000, 0x7000, 0x8000, 0x8000, 0xF000, 0xF000, 0x8800, 0x8800, 0x7000, 0x7000, 0x0000, 0x0000],  // "6"
  [0x0000, 0x0000, 0xF800, 0xF800, 0x0800, 0x0800, 0x1000, 0x1000, 0x2000, 0x2000, 0x4000, 0x4000, 0x0000, 0x0000],  // "7"
  [0x0000, 0x0000, 0x7000, 0x7000, 0x8800, 0x8800, 0x7000, 0x7000, 0x8800, 0x8800, 0x7000, 0x7000, 0x0000, 0x0000],  // "8"
  [0x0000, 0x0000, 0x7000, 0x7000, 0x8800, 0x8800, 0x7800, 0x7800, 0x0800, 0x0800, 0x7000, 0x7000, 0x0000, 0x0000],  // "9"
  [0x0000, 0x0000, 0x0000, 0x0000, 0xC000, 0xC000, 0x0000, 0x0000, 0xC000, 0xC000, 0x0000, 0x0000, 0x0000, 0x0000],  // ":"
  [0x0000, 0x0000, 0x0000, 0xC000, 0xC000, 0x0000, 0x0000, 0xC000, 0xC000, 0x4000, 0x4000, 0x8000, 0x8000, 0x0000],  // ";"
  [0x0000, 0x0000, 0x0800, 0x0800, 0x3000, 0x3000, 0xC000, 0xC000, 0x3000, 0x3000, 0x0800, 0x0800, 0x0000, 0x0000],  // "<"
  [0x0000, 0x0000, 0x0000, 0x0000, 0xF800, 0xF800, 0x0000, 0x0000, 0xF800, 0xF800, 0x0000, 0x0000, 0x0000, 0x0000],  // "="
  [0x0000, 0x0000, 0x8000, 0x8000, 0x6000, 0x6000, 0x1800, 0x1800, 0x6000, 0x6000, 0x8000, 0x8000, 0x0000, 0x0000],  // ">"
  [0x0000, 0x0000, 0xE000, 0xE000, 0x1000, 0x1000, 0x2000, 0x2000, 0x0000, 0x0000, 0x2000, 0x2000, 0x0000, 0x0000],  // "?"
  [0x0000, 0x0000, 0x7000, 0x7000, 0x8800, 0x8800, 0xB000, 0xB000, 0x8000, 0x8000, 0x7800, 0x7800, 0x0000, 0x0000],  // "@"
  [0x0000, 0x0000, 0x7000, 0x7000, 0x8800, 0x8800, 0xF800, 0xF800, 0x8800, 0x8800, 0x8800, 0x8800, 0x0000, 0x0000],  // "A"
  [0x0000, 0x0000, 0xF000, 0xF000, 0x4800, 0x4800, 0x7000, 0x7000, 0x4800, 0x4800, 0xF000, 0xF000, 0x0000, 0x0000],  // "B"
  [0x0000, 0x0000, 0x7800, 0x7800, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x7800, 0x7800, 0x0000, 0x0000],  // "C"
  [0x0000, 0x0000, 0xF000, 0xF000, 0x4800, 0x4800, 0x4800, 0x4800, 0x4800, 0x4800, 0xF000, 0xF000, 0x0000, 0x0000],  // "D"
  [0x0000, 0x0000, 0xF800, 0xF800, 0x8000, 0x8000, 0xE000, 0xE000, 0x8000, 0x8000, 0xF800, 0xF800, 0x0000, 0x0000],  // "E"
  [0x0000, 0x0000, 0xF800, 0xF800, 0x8000, 0x8000, 0xE000, 0xE000, 0x8000, 0x8000, 0x8000, 0x8000, 0x0000, 0x0000],  // "F"
  [0x0000, 0x0000, 0x7800, 0x7800, 0x8000, 0x8000, 0x9800, 0x9800, 0x8800, 0x8800, 0x7800, 0x7800, 0x0000, 0x0000],  // "G"
  [0x0000, 0x0000, 0x8800, 0x8800, 0x8800, 0x8800, 0xF800, 0xF800, 0x8800, 0x8800, 0x8800, 0x8800, 0x0000, 0x0000],  // "H"
  [0x0000, 0x0000, 0xE000, 0xE000, 0x4000, 0x4000, 0x4000, 0x4000, 0x4000, 0x4000, 0xE000, 0xE000, 0x0000, 0x0000],  // "I"
  [0x0000, 0x0000, 0x0800, 0x0800, 0x0800, 0x0800, 0x0800, 0x0800, 0x8800, 0x8800, 0x7000, 0x7000, 0x0000, 0x0000],  // "J"
  [0x0000, 0x0000, 0x8800, 0x8800, 0x9000, 0x9000, 0xE000, 0xE000, 0x9000, 0x9000, 0x8800, 0x8800, 0x0000, 0x0000],  // "K"
  [0x0000, 0x0000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0xF800, 0xF800, 0x0000, 0x0000],  // "L"
  [0x0000, 0x0000, 0x8800, 0x8800, 0xD800, 0xD800, 0xA800, 0xA800, 0x8800, 0x8800, 0x8800, 0x8800, 0x0000, 0x0000],  // "M"
  [0x0000, 0x0000, 0x8800, 0x8800, 0xC800, 0xC800, 0xA800, 0xA800, 0x9800, 0x9800, 0x8800, 0x8800, 0x0000, 0x0000],  // "N"
  [0x0000, 0x0000, 0x7000, 0x7000, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x7000, 0x7000, 0x0000, 0x0000],  // "O"
  [0x0000, 0x0000, 0xF000, 0xF000, 0x8800, 0x8800, 0xF000, 0xF000, 0x8000, 0x8000, 0x8000, 0x8000, 0x0000, 0x0000],  // "P"
  [0x0000, 0x0000, 0x7000, 0x7000, 0x8800, 0x8800, 0x8800, 0x8800, 0xA800, 0xA800, 0x7000, 0x7000, 0x1000, 0x1000],  // "Q"
  [0x0000, 0x0000, 0xF000, 0xF000, 0x8800, 0x8800, 0xF000, 0xF000, 0x9000, 0x9000, 0x8800, 0x8800, 0x0000, 0x0000],  // "R"
  [0x0000, 0x0000, 0x7800, 0x7800, 0x8000, 0x8000, 0x7000, 0x7000, 0x0800, 0x0800, 0xF000, 0xF000, 0x0000, 0x0000],  // "S"
  [0x0000, 0x0000, 0xF800, 0xF800, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x0000, 0x0000],  // "T"
  [0x0000, 0x0000, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x7000, 0x7000, 0x0000, 0x0000],  // "U"
  [0x0000, 0x0000, 0x8800, 0x8800, 0x9000, 0x9000, 0xA000, 0xA000, 0xC000, 0xC000, 0x8000, 0x8000, 0x0000, 0x0000],  // "V"
  [0x0000, 0x0000, 0x8800, 0x8800, 0x8800, 0x8800, 0xA800, 0xA800, 0xA800, 0xA800, 0x5000, 0x5000, 0x0000, 0x0000],  // "W"
  [0x0000, 0x0000, 0x8800, 0x8800, 0x5000, 0x5000, 0x2000, 0x2000, 0x5000, 0x5000, 0x8800, 0x8800, 0x0000, 0x0000],  // "X"
  [0x0000, 0x0000, 0x8800, 0x8800, 0x5000, 0x5000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x0000, 0x0000],  // "Y"
  [0x0000, 0x0000, 0xF800, 0xF800, 0x1000, 0x1000, 0x2000, 0x2000, 0x4000, 0x4000, 0xF800, 0xF800, 0x0000, 0x0000],  // "Z"
  [0x0000, 0x0000, 0xE000, 0xE000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0x8000, 0xE000, 0xE000, 0x0000, 0x0000],  // "["
  [0x0000, 0x0000, 0x8000, 0x8000, 0x4000, 0x4000, 0x2000, 0x2000, 0x1000, 0x1000, 0x0800, 0x0800, 0x0000, 0x0000],  // "\\"
  [0x0000, 0x0000, 0xE000, 0xE000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0xE000, 0xE000, 0x0000, 0x0000],  // "]"
  [0x0000, 0x0000, 0x2000, 0x2000, 0x5000, 0x5000, 0x8800, 0x8800, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000],  // "^"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0xF800, 0xF800, 0x0000, 0x0000],  // "_"
  [0x0000, 0x0000, 0xC000, 0xC000, 0x8000, 0x8000, 0x4000, 0x4000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000],  // "`"
  [0x0000, 0x0000, 0x0000, 0x0000, 0xE000, 0xE000, 0x1000, 0x1000, 0xF000, 0xF000, 0x7000, 0x7000, 0x0000, 0x0000],  // "a"
  [0x0000, 0x0000, 0x8000, 0x8000, 0x8000, 0xF000, 0xF000, 0x8800, 0x8800, 0x8800, 0xF000, 0xF000, 0x0000, 0x0000],  // "b"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x7000, 0x7000, 0x8000, 0x8000, 0x8000, 0x8000, 0x7000, 0x7000, 0x0000, 0x0000],  // "c"
  [0x0000, 0x0000, 0x0800, 0x0800, 0x7800, 0x7800, 0x8800, 0x8800, 0x8800, 0x8800, 0x7800, 0x7800, 0x0000, 0x0000],  // "d"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x7000, 0x7000, 0xF800, 0xF800, 0x8000, 0x8000, 0x7800, 0x7800, 0x0000, 0x0000],  // "e"
  [0x0000, 0x0000, 0x3800, 0x3800, 0x4000, 0x4000, 0xE000, 0xE000, 0x4000, 0x4000, 0xE000, 0xE000, 0x0000, 0x0000],  // "f"
  [0x0000, 0x0000, 0x0000, 0x7800, 0x7800, 0x8800, 0x8800, 0x7800, 0x7800, 0x0800, 0x0800, 0x7000, 0x7000, 0x0000],  // "g"
  [0x0000, 0x0000, 0x8000, 0x8000, 0xF000, 0xF000, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x0000, 0x0000],  // "h"
  [0x4000, 0x4000, 0x0000, 0x0000, 0xC000, 0xC000, 0x4000, 0x4000, 0x4000, 0x4000, 0xE000, 0xE000, 0x0000, 0x0000],  // "i"
  [0x1000, 0x1000, 0x0000, 0x0000, 0x3000, 0x3000, 0x1000, 0x1000, 0x1000, 0x1000, 0x9000, 0x9000, 0x6000, 0x6000],  // "j"
  [0x0000, 0x0000, 0x9000, 0x9000, 0xA000, 0xA000, 0xC000, 0xC000, 0xA000, 0xA000, 0x9000, 0x9000, 0x0000, 0x0000],  // "k"
  [0x0000, 0x0000, 0xE000, 0xE000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0x2000, 0xF800, 0xF800, 0x0000, 0x0000],  // "l"
  [0x0000, 0x0000, 0x0000, 0x0000, 0xD000, 0xD000, 0xA800, 0xA800, 0xA800, 0x8800, 0x8800, 0x8800, 0x0000, 0x0000],  // "m"
  [0x0000, 0x0000, 0x0000, 0x0000, 0xB000, 0xB000, 0xC800, 0xC800, 0x8800, 0x8800, 0x8800, 0x8800, 0x0000, 0x0000],  // "n"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x7000, 0x7000, 0x8800, 0x8800, 0x8800, 0x8800, 0x7000, 0x7000, 0x0000, 0x0000],  // "o"
  [0x0000, 0x0000, 0x0000, 0x0000, 0xF000, 0xF000, 0x8800, 0x8800, 0xC800, 0xC800, 0xB000, 0xB000, 0x8000, 0x8000],  // "p"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x7800, 0x7800, 0x8800, 0x8800, 0x9800, 0x9800, 0x6800, 0x6800, 0x0800, 0x0800],  // "q"
  [0x0000, 0x0000, 0x0000, 0x0000, 0xD800, 0xD800, 0x6000, 0x6000, 0x4000, 0x4000, 0xE000, 0xE000, 0x0000, 0x0000],  // "r"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x7800, 0x7800, 0xC000, 0xC000, 0x3800, 0x3800, 0xF000, 0xF000, 0x0000, 0x0000],  // "s"
  [0x0000, 0x0000, 0x4000, 0x4000, 0xE000, 0xE000, 0x4000, 0x4000, 0x4000, 0x4000, 0x3000, 0x3000, 0x0000, 0x0000],  // "t"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x8800, 0x7000, 0x7000, 0x0000, 0x0000],  // "u"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x8800, 0x8800, 0x8800, 0x8800, 0x5000, 0x5000, 0x2000, 0x2000, 0x0000, 0x0000],  // "v"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x8800, 0x8800, 0x8800, 0xA800, 0xA800, 0xA800, 0x5000, 0x5000, 0x0000, 0x0000],  // "w"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x8800, 0x8800, 0x7000, 0x7000, 0x7000, 0x7000, 0x8800, 0x8800, 0x0000, 0x0000],  // "x"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x8800, 0x8800, 0x4800, 0x4800, 0x3000, 0x3000, 0x2000, 0x2000, 0x4000, 0x4000],  // "y"
  [0x0000, 0x0000, 0x0000, 0x0000, 0xF800, 0xF800, 0x1000, 0x1000, 0x6000, 0x6000, 0xF800, 0xF800, 0x0000, 0x0000],  // "z"
  [0x0000, 0x0000, 0x6000, 0x6000, 0x4000, 0x4000, 0xC000, 0xC000, 0x4000, 0x4000, 0x6000, 0x6000, 0x0000, 0x0000],  // "{"
  [0x0000, 0x0000, 0x8000, 0x8000, 0x8000, 0x8000, 0x0000, 0x0000, 0x8000, 0x8000, 0x8000, 0x8000, 0x0000, 0x0000],  // "|"
  [0x0000, 0x0000, 0xC000, 0xC000, 0x4000, 0x4000, 0x6000, 0x6000, 0x4000, 0x4000, 0xC000, 0xC000, 0x0000, 0x0000],  // "}"
  [0x0000, 0x0000, 0x0000, 0x0000, 0x2000, 0x2000, 0x5000, 0x5000, 0x8800, 0x8800, 0x0000, 0x0000, 0x0000, 0x0000],  // "~"
];

/** a character's columns (14 bits each, bit 0 = the bottom dot), without the empty columns around it */
export function hellGlyph(ch: string): number[] {
  const c = ch.charCodeAt(0);
  if (c < 32 || c > 126) return hellGlyph('?');
  const rows = FONT[c - 32];
  let used = 0;
  for (const r of rows) used |= r;
  const cols: number[] = [];
  for (let col = 0; col < 16; col++) {
    const mask = 1 << (15 - col);
    let bits = 0;
    for (let row = 0; row < 14; row++) if (rows[13 - row] & mask) bits |= 1 << row;
    // fldigi stops at the first empty column with nothing to its right
    if (bits === 0 && (used & (mask - 1)) === 0) break;
    cols.push(bits);
  }
  return cols;
}

/** the columns fldigi sends for a character: an empty one, the glyph (a space: three empty), an empty one */
export function hellColumns(ch: string): number[] {
  if (ch === ' ') return [0, 0, 0, 0, 0];
  return [0, ...hellGlyph(ch), 0];
}

/** Mode and centre frequency. */
export interface HellParams { centerHz: number; mode?: string }

/** Text to painted columns to audio. */
export class HellModulator {
  private center: number;
  private shape: HellShape;
  private phase = 0;
  private counter = 0;           // fldigi's txcounter: a dot ends when it passes 1
  private prev = 0;
  /** `rate` is the output sample rate. */
  constructor(p: HellParams, readonly rate: number, private level = 0.5) {
    this.center = p.centerHz;
    this.shape = hellShape(p.mode ?? HELL_DEFAULT);
  }
  /** Changes frequency or level; a new mode needs a new modulator. */
  set(p: Partial<HellParams> & { level?: number }) {
    if (p.centerHz !== undefined) this.center = p.centerHz;
    if (p.level !== undefined) this.level = p.level;
  }

  /** fldigi's send_symbol: one dot, the current bit and the one above it in the column */
  private dot(cur: number, next: number, out: number[]) {
    const s = this.shape, inc = s.dotRate / this.rate;
    const f = s.fsk ? this.center + (cur ? -1 : 1) * (s.shift / 2) : this.center;
    const w = (2 * Math.PI * f) / this.rate;
    for (let i = 0; ; i++) {
      let a = 1;
      if (!s.fsk) {
        if (s.hard) a = cur;
        else {
          // fldigi's OnShape / OffShape: a raised cosine over its first 32 samples at 8 kHz (4 ms); a dot that
          // starts the carrier rises over them, the last dot before a gap falls over them and is then silent
          const j = (i * 8000) / this.rate;
          if (this.prev === 0 && cur === 1) a = j < 32 ? 0.5 * (1 - Math.cos((Math.PI * j) / 33)) : 1;
          else if (cur === 1 && next === 0) a = j < 32 ? 0.5 * (1 - Math.cos((Math.PI * (31 - j)) / 33)) : 0;
          else a = cur;
        }
      }
      out.push(this.level * a * Math.sin(this.phase));
      this.phase += w;
      if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
      this.counter += inc;
      if (this.counter < 1) continue;
      this.counter -= 1;
      break;
    }
    this.prev = cur;
  }

  /** Columns of 14 dots to audio, from the bottom dot up. */
  private columns(cols: number[]): Float32Array {
    const out: number[] = [];
    for (const col of cols) {
      for (let i = 0; i < HELL_COLUMN; i++) {
        // fldigi takes the next bit from the same column: above the top dot it is always 0
        this.dot((col >> i) & 1, i < HELL_COLUMN - 1 ? (col >> (i + 1)) & 1 : 0, out);
      }
    }
    return Float32Array.from(out);
  }

  /** text, painted (a new line is sent as a space: Hell has no lines) */
  text(t: string): Float32Array {
    const cols: number[] = [];
    for (const ch of t) cols.push(...hellColumns(ch === '\n' || ch === '\r' || ch === '\t' ? ' ' : ch));
    return this.columns(cols);
  }
  /** the start and the end of a transmission: three dots, as fldigi sends */
  preamble(): Float32Array { return this.text('...'); }
  /** The end of a transmission: three dots. */
  postamble(): Float32Array { return this.text('... '); }
  /** nothing to send: one empty column (the carrier off; FSK: the upper tone) */
  idle(): Float32Array { return this.columns([0]); }
}

/** Receiver settings. */
export interface HellDemodOptions extends HellParams { squelch?: number }

const RATE_IN = 12000;

/**
 * Receive: mix the signal down and filter it (two moving averages, as wide as fldigi's filter), then at each dot:
 *  - on/off modes: the strongest the carrier was during the dot, scaled against the strongest lately (as fldigi)
 *    and the quiet level;
 *  - FSK modes: the average frequency during the dot, the lower tone dark (as fldigi).
 * Columns of 14 dots (0 … 255, the bottom dot first) go to the screen, which paints them.
 */
export class HellDemodulator {
  private shape: HellShape = hellShape(HELL_DEFAULT);
  private modeName: HellMode = HELL_DEFAULT;
  private center = 1000;
  private squelch = 0;
  private ph = 0;
  private len = 1;
  private ri = new Float64Array(1); private ii = new Float64Array(1); private ri2 = new Float64Array(1); private ii2 = new Float64Array(1);
  private k = 0; private sr = 0; private si = 0; private sr2 = 0; private si2 = 0;
  private count = 0;
  private dot = 0;
  private peakHold = 1e-6;
  private floor = -1;
  // FSK: the frequency over the dot, and how much of the power is in the filter
  private pr = 0; private pi = 0;
  private fsum = 0; private fn = 0;
  private pin = 0; private ptot = 0;
  private inBand = 0; private total = 0;
  private col = new Uint8Array(HELL_COLUMN);
  private row = 0;
  quality = 0;
  ratio = 0;
  /** the receiver's measure of the signal-to-noise, dB (reads low: see measure) */
  snrDb = -99;
  /** `onColumn` gets every column of 14 pixels, painted by the screen. */
  constructor(o: HellDemodOptions, private onColumn: (col: Uint8Array, quality: number) => void) {
    this.set({ mode: HELL_DEFAULT, ...o });
    if (this.len === 1) this.init();
  }
  /** Changes settings; a new mode starts the receiver over. */
  set(o: Partial<HellDemodOptions>) {
    if (o.squelch !== undefined) this.squelch = o.squelch;
    if (o.centerHz !== undefined) this.center = o.centerHz;
    if (o.mode !== undefined && (isHellMode(o.mode) ? o.mode : HELL_DEFAULT) !== this.modeName) {
      this.modeName = isHellMode(o.mode) ? o.mode : HELL_DEFAULT;
      this.init();
    }
  }
  /** Sets up the filters for the mode. */
  private init() {
    this.shape = hellShape(this.modeName);
    const L = this.len = Math.max(2, Math.round(RATE_IN / this.shape.filterHz));
    this.ri = new Float64Array(L); this.ii = new Float64Array(L); this.ri2 = new Float64Array(L); this.ii2 = new Float64Array(L);
    this.k = 0; this.sr = this.si = this.sr2 = this.si2 = 0;
    this.count = this.dot = 0; this.peakHold = 1e-6; this.floor = -1;
    this.pr = this.pi = this.fsum = this.fn = this.pin = this.ptot = this.inBand = this.total = 0;
    this.row = 0; this.quality = this.ratio = 0;
  }
  /** Takes audio at 12 kHz: mixes it down, filters it and measures each dot. */
  push(samples: Int16Array | Float32Array) {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    const inc = (2 * Math.PI * this.center) / RATE_IN, L = this.len, s = this.shape;
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i] * scale;
      const zr = x * Math.cos(this.ph), zi = -x * Math.sin(this.ph);
      this.ph += inc;
      if (this.ph > 2 * Math.PI) this.ph -= 2 * Math.PI;
      // two moving averages one after the other: a smooth low-pass as wide as fldigi's filter
      const j = this.k;
      this.sr += zr - this.ri[j]; this.si += zi - this.ii[j]; this.ri[j] = zr; this.ii[j] = zi;
      const ar = this.sr / L, ai = this.si / L;
      this.sr2 += ar - this.ri2[j]; this.si2 += ai - this.ii2[j]; this.ri2[j] = ar; this.ii2[j] = ai;
      this.k = (j + 1) % L;
      const br = this.sr2 / L, bi = this.si2 / L;
      this.pin += br * br + bi * bi; this.ptot += x * x;
      if (s.fsk) {
        // the frequency: how far the filtered signal turns from one sample to the next
        this.fsum += (Math.atan2(bi * this.pr - br * this.pi, br * this.pr + bi * this.pi) * RATE_IN) / (2 * Math.PI);
        this.fn++;
        this.pr = br; this.pi = bi;
      } else {
        const m = Math.hypot(br, bi);
        if (m > this.dot) this.dot = m;
      }
      this.count += s.dotRate / RATE_IN;
      if (this.count < 1) continue;
      this.count -= 1;
      if (s.fsk) this.fskPixel(); else { this.pixel(this.dot); this.dot = 0; }
    }
  }
  /** on/off: the dot's peak strength, as fldigi takes it (an average blurs the edges of the dots) */
  private pixel(x: number) {
    // fldigi's figures are per dot at Feld Hell's 245 a second: the same times at the other speeds
    const t = HELL_DOT_RATE / this.shape.dotRate;
    // start the strongest and the quiet level from the first dot, so the meter starts low
    if (this.floor < 0) { this.floor = x; this.peakHold = Math.max(x, 1e-9); }
    if (x > this.peakHold) this.peakHold = x; else this.peakHold *= Math.max(0.5, 1 - (0.02 / HELL_COLUMN) * t);
    // the noise floor: follows the quiet dots down quickly and creeps up slowly
    this.floor = x < this.floor ? this.floor + (x - this.floor) * Math.min(1, 0.2 * t) : this.floor + (x - this.floor) * Math.min(1, 0.002 * t);
    const v = Math.max(0, Math.min(255, Math.round((255 * (x - this.floor)) / Math.max(1e-9, this.peakHold - this.floor))));
    this.measure();
    this.put(v);
  }
  /** FSK: the dot's average frequency, the lower tone dark; quality from how much of the power is in the filter */
  private fskPixel() {
    const s = this.shape;
    const f = this.fn ? this.fsum / this.fn : 0;
    this.fsum = this.fn = 0;
    const v = Math.max(0, Math.min(255, Math.round(255 * 0.5 * (1 - f / (s.shift / 2)))));
    this.measure();
    this.put(v);
  }
  /**
   * How much of the power is inside the receive filter (FSK: over two columns or a quarter of a second; on/off:
   * eight columns or a second): noise alone
   * puts the filter's share of it there (about 2 / 3L of the 6 kHz), a signal nearly all of its own. That gives
   * a measure of the signal-to-noise. It reads low (FSK about 4 dB under the SNR in 3 kHz; on/off modes, whose
   * carrier is off for most dots, about 12 dB under); noise alone reads -24 dB or less. Quality: about 0.25 at
   * -6 dB SNR (3 kHz), where the picture is still mostly readable, and 1 from about +3 dB.
   */
  private measure() {
    // on/off: longer, so a space (five columns with the carrier off) does not count as no signal
    const a = this.shape.fsk ? 1 / Math.max(2 * HELL_COLUMN, 0.25 * this.shape.dotRate) : 1 / Math.max(8 * HELL_COLUMN, this.shape.dotRate);
    this.inBand += (this.pin - this.inBand) * a; this.total += (this.ptot - this.total) * a;
    this.pin = this.ptot = 0;
    const L = this.len, share = (2 * L * L + 1) / (3 * L * L * L), r = this.total > 0 ? this.inBand / this.total : share;
    // frac = (S·0.9 + N·share) / (S + N), N over 6 kHz: S / N, and in 3 kHz twice that
    this.ratio = Math.max(0, (r - share) / Math.max(1e-6, 0.9 - r)) * 2;
    this.snrDb = 10 * Math.log10(this.ratio + 1e-12);
    this.quality = Math.max(0, Math.min(1, (this.snrDb + (this.shape.fsk ? 12 : 21)) / 10));
  }
  /** One pixel; a full column goes out, blank when the signal is below the squelch. */
  private put(v: number) {
    this.col[this.row++] = v;
    if (this.row < HELL_COLUMN) return;
    this.row = 0;
    if (this.squelch > 0 && this.quality < this.squelch) { this.onColumn(new Uint8Array(HELL_COLUMN), this.quality); return; }
    this.onColumn(Uint8Array.from(this.col), this.quality);
  }
}
