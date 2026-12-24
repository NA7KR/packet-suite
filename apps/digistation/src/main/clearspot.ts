/**
 * File Name clearspot.ts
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
/*
 * Part of : Main process – FT8 and WSJT-X modes
 * Purpose : Finds a clear spot in the passband to transmit on.
 *
 * Two things tell where others are: the decodes of the last periods, and the sound itself, so that signals nobody
 * could decode (carriers, other modes, stations on top of each other) count too. Everything here is plain arithmetic
 * without a clock or a radio: ft8.ts measures each period it hears, ft8tx.ts asks and moves the transmit frequency.
 *
 * Stations that send in our own periods matter most: we never hear them while we transmit, but they are what the
 * others hear on top of us. The other periods count for less.
 */
import type { DigiMode } from '../shared/types';
import { WF_MAX_HZ } from '../shared/waterfall';
import { FFT_N, HANN, RATE, fftMag } from './ft8';
import { JT4_MULT, Q65_NSPS } from './txmodes';

/** What a radio's usual filter passes, Hz: the whole signal stays inside. */
export const PASS_LOW = 300, PASS_HIGH = 2700;
/** WSPR's own 200 Hz window */
export const WSPR_LOW = 1400, WSPR_HIGH = 1600;
/** width of one spectrum bin, Hz */
export const BIN_HZ = RATE / FFT_N;
const BINS = Math.ceil(WF_MAX_HZ / BIN_HZ);
/** a level for "the filter lets nothing through here": never clear */
const NO_SOUND = 99;
/** at most this many pieces of a period are measured, spread over it, so that long periods cost no more than short ones */
const MAX_BLOCKS = 90;
/** candidates are this far apart, Hz */
const STEP = 5;
/** so many heard periods of each slot are looked at, and none older than MAX_AGE periods */
const PERIODS = 4, MAX_AGE = 24;
/** each older period counts this much of the one after it */
const FADE = 0.8;
/** up to this much of the time somebody there still counts as clear */
const CLEAR = 0.1;

/** One period that was received: what stood out of the noise, and what was decoded. */
export interface Heard {
  /** start of the period, ms */
  slot: number;
  /** dB over the noise, one value per BIN_HZ from 0 Hz (levelsOf) */
  levels: Float32Array;
  /** audio frequencies of the decodes, Hz */
  decodes: number[];
}

/** Where a signal lies: `offset` from the transmit frequency to its lower edge, and its width, Hz. */
export interface SignalShape { offset: number; width: number }

/** The room a mode's signal takes, or null where the transmit frequency has no meaning (MSK144 fills the passband). */
export function signalShape(mode: DigiMode, period: number, submode = 'A'): SignalShape | null {
  switch (mode) {
    case 'FT8': return { offset: 0, width: 50 };                                           // 8 tones, 6.25 Hz
    case 'FT4': return { offset: 0, width: 84 };                                           // 4 tones, 20.8 Hz
    case 'JT65': return { offset: 0, width: 66 * 2.7 * ({ A: 1, B: 2, C: 4 }[submode] ?? 1) };
    case 'JT9': return { offset: 0, width: 16 };
    case 'JT4': return { offset: 0, width: 3 * 4.375 * (JT4_MULT[submode] ?? 1) + 4.375 };
    case 'Q65': return { offset: 0, width: 66 * (RATE / (Q65_NSPS[period] ?? 7200)) * 2 ** Math.max(0, 'ABCDE'.indexOf(submode)) };
    case 'WSPR': return { offset: -3, width: 6 };                                          // its frequency is the middle
    default: return null;
  }
}

/** Remembers the periods heard lately on one frequency and in one mode, for pickSpot. */
export class HeardPeriods {
  private periods: Heard[] = [];
  private where = '';

  /** A period's sound. `where` names dial, mode and period length: when it changes, what was heard before says nothing any more. */
  sound(where: string, slot: number, audio: Int16Array) {
    if (where !== this.where) { this.where = where; this.periods = []; }
    const levels = levelsOf(audio);
    if (!levels) return;
    this.periods.push({ slot, levels, decodes: [] });
    if (this.periods.length > MAX_AGE) this.periods.shift();
  }

  /** The decodes, which come some seconds after the sound. Doubtful ones are left out: the sound tells of those. */
  decoded(list: { slot: number; freq: number; doubtful: boolean }[]) {
    for (const d of list) if (!d.doubtful) this.periods.find(p => p.slot === d.slot)?.decodes.push(d.freq);
  }

  /** The periods heard here; none when dial or mode have changed since. */
  list(where: string): Heard[] { return where === this.where ? this.periods : []; }
}

/** The value that this share of the numbers lies below. */
const percentile = (v: Float64Array, share: number) => v.slice().sort()[Math.floor((v.length - 1) * share)];

/**
 * How far each part of a period's sound stands out of the noise, in dB. Null when less than half of the period was
 * received. The noise is taken from the neighbourhood, because no filter is flat; outside the filter the value is
 * NO_SOUND, or its silence would look like the clearest spot of all.
 */
export function levelsOf(audio: Int16Array): Float32Array | null {
  const all = Math.floor(audio.length / FFT_N) * 2 - 1; // half overlapped
  const blocks = Math.min(MAX_BLOCKS, all);
  const power = new Float64Array(BINS);
  const re = new Float64Array(FFT_N), im = new Float64Array(FFT_N);
  let heard = 0;
  for (let b = 0; b < blocks; b++) {
    const from = Math.floor((b * all) / blocks) * (FFT_N / 2);
    let any = 0;
    for (let i = 0; i < FFT_N; i++) { const s = audio[from + i]; any |= s; re[i] = s * HANN[i]; im[i] = 0; }
    if (!any) continue; // nothing arrived then
    heard++;
    fftMag(re, im);
    for (let i = 0; i < BINS; i++) power[i] += re[i] * re[i] + im[i] * im[i];
  }
  if (heard < 1 || heard < blocks / 2) return null;
  const db = Float64Array.from(power, (_, i) => 10 * Math.log10(
    (power[Math.max(0, i - 1)] + power[i] + power[Math.min(BINS - 1, i + 1)]) / 3 / heard + 1e-9));
  const bin = (hz: number) => Math.round(hz / BIN_HZ);
  // the middle of the passband is inside every filter used for these modes: its quietest parts are the noise
  const noise = percentile(db.subarray(bin(700), bin(2300)), 0.1);
  let low = 0, high = BINS - 1;
  while (low < bin(700) && db[low] < noise - 6) low++;
  while (high > bin(2300) && db[high] < noise - 6) high--;
  const out = new Float32Array(BINS).fill(NO_SOUND);
  const near = bin(400);
  let floor = noise;
  for (let i = low; i <= high; i++) {
    // a crowded neighbourhood is no noise: the floor rises only a little above the quietest parts
    if ((i - low) % 8 === 0) floor = Math.min(noise + 4, percentile(db.subarray(Math.max(low, i - near), Math.min(high, i + near) + 1), 0.2));
    out[i] = db[i] - floor;
  }
  return out;
}

/** What is asked: for which signal, and where it may go. */
export interface SpotRequest extends SignalShape {
  /** transmit frequency now, Hz */
  freq: number;
  /** the signal's lower and upper edge stay within these, Hz */
  low: number;
  high: number;
  /** the slot we transmit in; null when it may be any (WSPR) */
  parity: 0 | 1 | null;
  periodMs: number;
  now: number;
  /** stay also when only the other slot is in use here: callers often answer on our own frequency */
  calm?: boolean;
}

/** The answer: go to `freq`, stay there, nothing is clear, or too little was heard (`ownSlot`: only of our own slot). */
export type SpotAnswer =
  | { kind: 'move'; freq: number; /** clear room around it, Hz */ gap: number }
  | { kind: 'stay'; freq: number }
  | { kind: 'full' }
  | { kind: 'wait'; ownSlot: boolean };

/** How much one period was in use between two frequencies, 0 to 1. */
function inUse(h: Heard, from: number, to: number, q: SpotRequest): number {
  if (h.decodes.some(d => d + q.offset < to && d + q.offset + q.width > from)) return 1;
  let top = 0;
  const last = Math.min(h.levels.length - 1, Math.floor(to / BIN_HZ));
  for (let i = Math.max(0, Math.ceil(from / BIN_HZ)); i <= last; i++) top = Math.max(top, h.levels[i]);
  return Math.max(0, Math.min(1, (top - 4) / 8)); // 4 dB is the noise's own ups and downs; from 12 dB it is surely a signal
}

/** Picks a clear transmit frequency from the periods heard. The caller leaves out periods from another dial frequency or mode. */
export function pickSpot(heard: Heard[], q: SpotRequest): SpotAnswer {
  const usable = heard.filter(h => q.now - h.slot <= MAX_AGE * q.periodMs).sort((a, b) => b.slot - a.slot);
  const ours = (h: Heard) => q.parity === null || Math.round(h.slot / q.periodMs) % 2 === q.parity;
  const own = usable.filter(ours).slice(0, PERIODS), other = usable.filter(h => !ours(h)).slice(0, PERIODS);
  if (!own.length || own.length + other.length < 2) return { kind: 'wait', ownSlot: !own.length && other.length >= 2 };

  const guard = Math.max(2, Math.min(10, q.width * 0.2));
  /** How much of the time a frequency was in use in these periods, the latest counting most. */
  const busy = (list: Heard[], f: number) => {
    let sum = 0, all = 0;
    list.forEach((h, i) => { const w = FADE ** i; all += w; sum += w * inUse(h, f + q.offset - guard, f + q.offset + q.width + guard, q); });
    return all ? sum / all : 0;
  };
  const ownClear = (f: number) => busy(own, f) < CLEAR, bothClear = (f: number) => ownClear(f) && busy(other, f) < CLEAR;
  if (bothClear(q.freq) || (q.calm && ownClear(q.freq))) return { kind: 'stay', freq: q.freq };

  const first = Math.ceil((q.low - q.offset) / STEP) * STEP, last = q.high - q.offset - q.width;
  /** The middle of the widest run of clear frequencies. */
  const widest = (clear: (f: number) => boolean) => {
    let best: { from: number; to: number } | null = null, run: { from: number; to: number } | null = null;
    for (let f = first; f <= last; f += STEP) {
      if (!clear(f)) { run = null; continue; }
      if (run) run.to = f; else run = { from: f, to: f };
      if (!best || run.to - run.from > best.to - best.from) best = { ...run };
    }
    return best && { freq: Math.round((best.from + best.to) / 2 / STEP) * STEP, gap: Math.round(best.to - best.from + q.width) };
  };
  const both = widest(bothClear);
  if (both) return { kind: 'move', ...both };
  // nothing is free in both slots: our own is the one that counts
  if (ownClear(q.freq)) return { kind: 'stay', freq: q.freq };
  const mine = widest(ownClear);
  return mine ? { kind: 'move', ...mine } : { kind: 'full' };
}
