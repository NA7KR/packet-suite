/**
 * File Name bands.ts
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
 * Purpose : Band names, and reading a frequency that was typed.
 *
 * The amateur bands as logs name them, and reading a dial frequency someone typed.
 */

const BANDS: [string, number, number][] = [
  ['2190m', 0.1357, 0.1378], ['630m', 0.472, 0.479], ['160m', 1.8, 2.0], ['80m', 3.5, 4.0], ['60m', 5.06, 5.45],
  ['40m', 7.0, 7.3], ['30m', 10.1, 10.15], ['20m', 14.0, 14.35], ['17m', 18.068, 18.168], ['15m', 21.0, 21.45],
  ['12m', 24.89, 24.99], ['10m', 28.0, 29.7], ['6m', 50, 54], ['4m', 70, 71], ['2m', 144, 148], ['1.25m', 222, 225], ['70cm', 420, 450],
];

export const bandOf = (hz: number) => BANDS.find(([, lo, hi]) => hz / 1e6 >= lo && hz / 1e6 <= hi)?.[0] ?? '';

/** a dial frequency as typed, in MHz ("14.090", "14,090") or kHz ("14090"), in Hz; undefined when it is on no amateur band */
export function readDial(text: string): number | undefined {
  const v = Number(text.trim().replace(/\s*[mk]hz$/i, '').replace(',', '.'));
  if (!(v > 0)) return undefined;
  if (bandOf(v * 1e6)) return Math.round(v * 1e6);
  if (bandOf(v * 1e3)) return Math.round(v * 1e3);
  return v >= 902 && v <= 250_000 ? Math.round(v * 1e6) : undefined; // the microwave bands
}
