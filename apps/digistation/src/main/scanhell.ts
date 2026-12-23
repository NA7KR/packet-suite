/**
 * File Name scanhell.ts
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
 * Part of : Main process – Mode scanner
 * Purpose : Tells the Hell modes apart by their letters.
 *
 * Hell, told apart by its letters: fldigi's Hell font draws every row twice, so the pixels come in pairs down each
 * column. Read with our own receiver at the right mode and speed, nearly every lit pixel at an even row has its
 * partner lit (and at odd rows far fewer: the parity tells where a column starts); read at the wrong speed, or on
 * a signal that isn't Hell, the pixels are as likely to pair at either parity. That names the mode (the dot
 * rate: Feld Hell, Slow Hell, X5, X9; on/off or FSK) for sure. FSK Hell-245 and -105 differ only in the shift,
 * measured from the two tones' pixel levels.
 */
import { HellDemodulator, hellName, type HellMode } from './hell';

/** A Hell signal found, and what told so. */
export interface HellHeard {
  mode: HellMode;
  label: string;
  /** its middle (an FSK Hell signal may have been found at one of its tones) */
  hz: number;
  /** even-row pairs lit together, minus odd-row (0 none … 1) */
  pairing: number;
  /** the share of pixels lit */
  ink: number;
}

const RATE = 12000;
/** each mode tried, the widths (Hz) the scanner sees it as, and how many dot timings to read it at */
const TRY: { mode: HellMode; dotRate: number; lo: number; hi: number; timings: number }[] = [
  { mode: 'SLOWHELL', dotRate: 30.625, lo: 0, hi: 260, timings: 2 },
  { mode: 'FELDHELL', dotRate: 245, lo: 150, hi: 700, timings: 2 },
  { mode: 'FSKH245', dotRate: 245, lo: 80, hi: 700, timings: 2 },   // and FSK Hell-105 (the same dots, less shift)
  { mode: 'HELL80', dotRate: 490, lo: 80, hi: 1300, timings: 2 },
  { mode: 'HELLX5', dotRate: 1225, lo: 250, hi: 2400, timings: 4 },   // (in noise only its middle may show)
  { mode: 'HELLX9', dotRate: 2205, lo: 250, hi: 4000, timings: 4 },
];

/** the pixels our receiver reads, in this mode, the audio started `skip` samples late (the dot timing) */
function pixels(x: ArrayLike<number>, hz: number, mode: HellMode, skip: number): number[] {
  const px: number[] = [];
  const d = new HellDemodulator({ centerHz: hz, mode }, c => { for (const v of c) px.push(v); });
  const a = x instanceof Float32Array ? x.subarray(skip) : Float32Array.from(Array.prototype.slice.call(x, skip) as number[]);
  d.push(a);
  return px;
}

/** lit or not (halfway between the quiet and the bright pixels), and how the lit ones pair at each parity */
function pairing(px: number[]): { pairing: number; ink: number; levels: [number, number] } {
  if (px.length < 4 * 14) return { pairing: 0, ink: 0, levels: [0, 0] };
  const s = [...px].sort((p, q) => p - q);
  const lo = s[Math.floor(px.length * 0.2)], hi = s[Math.floor(px.length * 0.98)];
  if (hi - lo < 40) return { pairing: 0, ink: 0, levels: [lo, hi] };
  const th = (lo + hi) / 2, b = px.map(v => (v > th ? 1 : 0));
  const r = [0, 1].map(p => {
    let one = 0, both = 0;
    for (let i = p; i + 1 < b.length; i += 2) if (b[i] || b[i + 1]) { one++; if (b[i] && b[i + 1]) both++; }
    return one ? both / one : 0;
  });
  const lit = px.filter(v => v > th), dark = px.filter(v => v <= th);
  const mean = (v: number[]) => v.reduce((t, u) => t + u, 0) / Math.max(1, v.length);
  let ink = 0;
  for (const v of b) ink += v;
  return { pairing: Math.abs(r[0] - r[1]), ink: ink / b.length, levels: [mean(dark), mean(lit)] };
}

/**
 * Hell at `hz` (a signal about `width` Hz wide), if these 6 s (12 kHz) are Hell: the mode, sure. null if no mode's
 * pixels pair up. Only the modes that fit the width are tried; X5 and X9 at four dot timings (a dot read across
 * two halves blurs the pairs at their speeds), the others at two.
 */
export function hellHeard(x: ArrayLike<number>, hz: number, width: number): HellHeard | null {
  let best: { mode: HellMode; hz: number; pairing: number; ink: number; levels: [number, number] } | null = null;
  for (const { mode, dotRate, lo, hi, timings } of TRY) {
    if (width < lo || width >= hi) continue;
    const dot = RATE / dotRate;
    // FSK: in noise each tone may show as a signal of its own: tried there and at its partner's middle too
    const shift = mode === 'FSKH245' ? 122.5 : mode === 'HELL80' ? 300 : 0;
    for (const at of shift ? [hz, hz - shift / 2, hz + shift / 2] : [hz]) for (let k = 0; k < timings; k++) {
      const p = pairing(pixels(x, at, mode, Math.round((k * dot) / timings)));
      // Slow Hell: only 13 columns in 6 s, so it must pair more clearly
      if (mode === 'SLOWHELL' && (p.pairing < 0.45 || p.ink < 0.12)) continue;
      if (p.ink < 0.06 || p.ink > 0.6) continue;
      if (!best || p.pairing > best.pairing) best = { mode, hz: at, ...p };
    }
  }
  if (!best || best.pairing < 0.33) return null;
  let mode = best.mode;
  // FSK Hell-245 or -105: read with -245's receiver (122.5 Hz shift), -105's tones (55 Hz) sit nearer the middle
  if (mode === 'FSKH245' && best.levels[1] - best.levels[0] < 170) mode = 'FSKH105';
  return { mode, label: hellName(mode), hz: best.hz, pairing: best.pairing, ink: best.ink };
}
