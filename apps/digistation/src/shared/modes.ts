/**
 * File Name modes.ts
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
 * Purpose : What each WSJT-X mode needs: periods, decoder and frequencies.
 *
 * The WSJT-X modes DigiStation decodes (with WSJT-X's own decoders) and
 * what they need: T/R period choices, decoder and flags, submodes, when to
 * decode, and the usual dial frequencies.
 */
import type { AutoSettings, FoxSettings, DigiMode } from './types';

export const DEFAULT_AUTO: AutoSettings = {
  cqWord: '', callMinSnr: -20, skipWorked: true, skipCallAny: false, skipGridBand: false, skipGridAny: false,
  maxCalls: 3, ignore: '', alwaysAnswer: true, priority: 'snr', treat73AsCq: false, pounce: false,
  autoIgnore: true, ignoreResetMin: 60, cqTargetMode: 'off', cqTargets: '', prefixMode: 'off', prefixes: '', stopAfter: 0,
  callerOrder: 'distance', clearSpot: false,
};

export const DEFAULT_FOX: FoxSettings = { slots: 3, order: 'distance', moreCq: true };

/** Maidenhead locator (4 or 6 chars) → great-circle distance in km. */
export function gridKm(a: string, b: string): number | null {
  /** A locator's middle, as latitude and longitude in radians; null when it is not a locator. */
  const ll = (g: string) => {
    const s = g.toUpperCase();
    if (!/^[A-R]{2}\d{2}([A-X]{2})?$/.test(s)) return null;
    let lon = (s.charCodeAt(0) - 65) * 20 - 180 + Number(s[2]) * 2;
    let lat = (s.charCodeAt(1) - 65) * 10 - 90 + Number(s[3]);
    if (s.length === 6) { lon += (s.charCodeAt(4) - 65) / 12 + 1 / 24; lat += (s.charCodeAt(5) - 65) / 24 + 1 / 48; }
    else { lon += 1; lat += 0.5; }
    return [lat * Math.PI / 180, lon * Math.PI / 180];
  };
  const p = ll(a), q = ll(b);
  if (!p || !q) return null;
  const d = Math.acos(Math.min(1, Math.sin(p[0]) * Math.sin(q[0]) + Math.cos(p[0]) * Math.cos(q[0]) * Math.cos(p[1] - q[1])));
  return Math.round(d * 6371);
}

/** What DigiStation knows about a WSJT-X mode. */
export interface ModeDef {
  id: DigiMode;
  label: string;
  /** what it's for, shown under the picker */
  blurb: string;
  /** T/R periods offered, seconds */
  periods: number[];
  defaultPeriod: number;
  decoder: 'jt9' | 'wsprd';
  /** jt9 mode flag */
  flag?: string;
  submodes?: string[];
  defaultSubmode?: string;
  /** decode this many ms before the end of the period (the signal must be complete) */
  decodeEarlyMs: number;
  /** can DigiStation transmit it yet */
  tx: boolean;
  /** usual dial frequencies, USB, Hz, as in WSJT-X's own list; none when they are all above what a radio here tunes */
  bands: [band: string, hz: number, note?: string][];
}

const FT8_BANDS: [string, number][] = [['160m', 1_840_000], ['80m', 3_573_000], ['60m', 5_357_000], ['40m', 7_074_000], ['30m', 10_136_000],
  ['20m', 14_074_000], ['17m', 18_100_000], ['15m', 21_074_000], ['12m', 24_915_000], ['10m', 28_074_000], ['6m', 50_313_000], ['2m', 144_174_000]];

export const MODES: ModeDef[] = [
  {
    id: 'FT8', label: 'FT8', blurb: 'The everyday weak-signal mode, 15 s periods',
    periods: [15], defaultPeriod: 15, decoder: 'jt9', flag: '-8', decodeEarlyMs: 800, tx: true, bands: FT8_BANDS,
  },
  {
    id: 'FT4', label: 'FT4', blurb: 'Faster than FT8 for contests, 7.5 s periods',
    periods: [7.5], defaultPeriod: 7.5, decoder: 'jt9', flag: '-5', decodeEarlyMs: 700, tx: true,
    bands: [['80m', 3_575_000], ['40m', 7_047_500], ['30m', 10_140_000], ['20m', 14_080_000], ['17m', 18_104_000], ['15m', 21_140_000],
      ['12m', 24_919_000], ['10m', 28_180_000], ['6m', 50_318_000], ['2m', 144_170_000]],
  },
  {
    id: 'JT65', label: 'JT65', blurb: 'One-minute mode, HF DX and EME',
    periods: [60], defaultPeriod: 60, decoder: 'jt9', flag: '-6', submodes: ['A', 'B', 'C'], defaultSubmode: 'A', decodeEarlyMs: 8000, tx: true,
    bands: [['160m', 1_838_000], ['80m', 3_576_000], ['40m', 7_076_000], ['30m', 10_138_000], ['20m', 14_076_000], ['17m', 18_102_000],
      ['15m', 21_076_000], ['12m', 24_917_000], ['10m', 28_076_000], ['6m', 50_310_000]],
  },
  {
    id: 'JT9', label: 'JT9', blurb: 'One-minute mode for LF/MF and HF',
    periods: [60], defaultPeriod: 60, decoder: 'jt9', flag: '-9', decodeEarlyMs: 8000, tx: true,
    bands: [['2200m', 136_000], ['630m', 474_200], ['160m', 1_839_000], ['80m', 3_572_000], ['40m', 7_078_000], ['30m', 10_140_000],
      ['20m', 14_078_000], ['17m', 18_104_000], ['15m', 21_078_000], ['12m', 24_919_000], ['10m', 28_078_000], ['6m', 50_312_000]],
  },
  {
    id: 'JT4', label: 'JT4', blurb: 'Microwave EME and tropo',
    periods: [60], defaultPeriod: 60, decoder: 'jt9', flag: '-4', submodes: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], defaultSubmode: 'A', decodeEarlyMs: 8000, tx: true,
    bands: [],   // 2301 MHz and up
  },
  {
    id: 'Q65', label: 'Q65', blurb: 'Ionospheric/tropo scatter, EME and weak VHF+',
    periods: [15, 30, 60, 120, 300], defaultPeriod: 60, decoder: 'jt9', flag: '-3', submodes: ['A', 'B', 'C', 'D', 'E'], defaultSubmode: 'A',
    decodeEarlyMs: 1500, tx: true,
    bands: [['6m', 50_275_000], ['6m', 50_211_000, 'EME'], ['2m', 144_180_000], ['2m', 144_116_000, 'EME'], ['1.25m', 222_065_000],
      ['70cm', 432_065_000, 'EME'], ['33cm', 902_065_000], ['23cm', 1_296_065_000]],
  },
  {
    id: 'FST4', label: 'FST4', blurb: 'Very weak signals on LF/MF, 15 s to 30 min',
    periods: [15, 30, 60, 120, 300, 900, 1800], defaultPeriod: 60, decoder: 'jt9', flag: '-7', decodeEarlyMs: 1000, tx: false,
    bands: [['2200m', 136_000], ['630m', 474_200], ['160m', 1_839_000]],
  },
  {
    id: 'FST4W', label: 'FST4W', blurb: 'Beacon reports like WSPR, very weak signals on LF/MF',
    periods: [120, 300, 900, 1800], defaultPeriod: 120, decoder: 'jt9', flag: '-W', decodeEarlyMs: 1000, tx: false,
    bands: [['2200m', 136_000], ['630m', 474_200], ['160m', 1_836_600], ['80m', 3_568_600], ['40m', 7_038_600], ['30m', 10_138_700], ['20m', 14_095_600]],
  },
  {
    id: 'MSK144', label: 'MSK144', blurb: 'Meteor scatter on 6 m and 2 m',
    periods: [15], defaultPeriod: 15, decoder: 'jt9', flag: '-k', decodeEarlyMs: 300, tx: true,
    bands: [['10m', 28_145_000], ['6m', 50_260_000], ['4m', 70_230_000], ['2m', 144_150_000], ['1.25m', 222_065_000], ['70cm', 432_360_000]],
  },
  {
    id: 'WSPR', label: 'WSPR', blurb: 'Propagation beacons, 2-minute periods',
    periods: [120], defaultPeriod: 120, decoder: 'wsprd', decodeEarlyMs: 5000, tx: true,
    bands: [['2200m', 136_000], ['630m', 474_200], ['160m', 1_836_600], ['80m', 3_568_600], ['60m', 5_287_200], ['40m', 7_038_600],
      ['30m', 10_138_700], ['20m', 14_095_600], ['17m', 18_104_600], ['15m', 21_094_600], ['12m', 24_924_600], ['10m', 28_124_600],
      ['6m', 50_293_000], ['2m', 144_489_000]],
  },
];

export const modeDef = (id: DigiMode) => MODES.find(m => m.id === id) ?? MODES[0];
