/**
 * File Name bandplan.ts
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
 * Purpose : Band plans, usual frequencies, and whether a signal is in range.
 *
 * The amateur bands of each country, and the usual frequencies of each mode: what the frequency bar on the
 * mode screens offers, and whether a signal is inside what the country allows.
 *
 * A signal is checked by what goes on the air, not by the dial: on USB it is the dial plus the audio frequency,
 * on LSB the dial less it, and its whole width has to fit.
 *
 * Limits are those of the highest licence class. Sources: USA 47 CFR 97.301–97.307; Canada RBR-4 issue 3 (2022);
 * Mexico CNAF 2021; UK RSGB band plan 2026 and its 5 MHz page; Germany AFuV Anlage 1 (2024); France Arcep
 * decision 2019-1412 (metropolitan France). The EU has no common table: each country sets its own.
 * Another country is one more entry in COUNTRIES.
 */
import { modeFamily, type DigiMode, type FreeDvMode, type KeyboardMode, type RttySettings } from './types.js';
import { modeDef } from './modes.js';

/** what is sent, as the rules sort it ('rx': the mode is only received, so anything goes) */
export type SignalKind = 'cw' | 'data' | 'image' | 'phone' | 'rx';
/** from, to (kHz), the kinds allowed there (all when left out), the widest signal (Hz) */
type Segment = readonly [from: number, to: number, kinds?: readonly SignalKind[], maxHz?: number];

/** A country's band plan. */
export interface Country {
  code: string; name: string;
  /** ITU region: 1 Europe, 2 the Americas */
  region: 1 | 2;
  segments: readonly Segment[];
  /** what the table can't show */
  note: string;
}

const CD = ['cw', 'data'] as const, CPI = ['cw', 'phone', 'image'] as const, CDP = ['cw', 'data', 'phone'] as const;

export const COUNTRIES: readonly Country[] = [
  {
    code: 'US', name: 'USA', region: 2, note: 'Limits for an Amateur Extra licence: other classes have less.',
    segments: [
      [135.7, 137.8], [472, 479], [1800, 2000],
      [3500, 3600, CD, 2800], [3600, 4000, CPI],
      // 60 m: four channels 2.8 kHz wide, and the band between them
      [5330.6, 5333.4, CDP, 2800], [5346.6, 5349.4, CDP, 2800], [5351.5, 5366.5, CDP, 2800], [5371.6, 5374.4, CDP, 2800], [5403.6, 5406.4, CDP, 2800],
      [7000, 7125, CD, 2800], [7125, 7300, CPI],
      [10100, 10150, CD, 2800],
      [14000, 14150, CD, 2800], [14150, 14350, CPI],
      [18068, 18110, CD, 2800], [18110, 18168, CPI],
      [21000, 21200, CD, 2800], [21200, 21450, CPI],
      [24890, 24930, CD, 2800], [24930, 24990, CPI],
      [28000, 28300, CD, 2800], [28300, 29700, CPI],
      [50000, 50100, ['cw']], [50100, 54000], [144000, 144100, ['cw']], [144100, 148000],
      [222000, 225000], [420000, 450000], [902000, 928000], [1240000, 1300000],
    ],
  },
  {
    code: 'CA', name: 'Canada', region: 2, note: 'Limits for a licence that allows HF.',
    segments: [
      [135.7, 137.8, undefined, 100], [472, 479, undefined, 1000], [1800, 2000, undefined, 6000], [3500, 4000, undefined, 6000],
      [5330.6, 5333.4, undefined, 2800], [5346.6, 5349.4, undefined, 2800], [5351.5, 5366.5, undefined, 2800], [5371.6, 5374.4, undefined, 2800], [5403.6, 5406.4, undefined, 2800],
      [7000, 7300, undefined, 6000], [10100, 10150, undefined, 1000], [14000, 14350, undefined, 6000], [18068, 18168, undefined, 6000],
      [21000, 21450, undefined, 6000], [24890, 24990, undefined, 6000], [28000, 29700, undefined, 20000],
      [50000, 54000, undefined, 30000], [144000, 148000, undefined, 30000], [222000, 225000, undefined, 100000],
      [430000, 450000], [902000, 928000], [1240000, 1300000],
    ],
  },
  {
    code: 'MX', name: 'Mexico', region: 2, note: 'From the 2021 national frequency table: check for a newer one.',
    segments: [
      [135.7, 137.8], [472, 479], [1800, 2000], [3500, 4000], [5351.5, 5366.5], [7000, 7300], [10100, 10150], [14000, 14350], [18068, 18168],
      [21000, 21450], [24890, 24990], [28000, 29700], [50000, 54000], [144000, 148000], [220000, 225000], [430000, 440000], [902000, 928000], [1240000, 1300000],
    ],
  },
  {
    code: 'GB', name: 'United Kingdom', region: 1, note: 'Limits for a Full licence; 60 m is for Full licences only, 100 W at most.',
    segments: [
      [135.7, 137.8], [472, 479], [1810, 2000], [3500, 3800],
      [5258.5, 5264], [5276, 5284], [5288.5, 5292], [5298, 5307], [5313, 5323], [5333, 5338], [5354, 5358], [5362, 5374.5], [5378, 5382], [5395, 5401.5], [5403.5, 5406.5],
      [7000, 7200], [10100, 10150], [14000, 14350], [18068, 18168], [21000, 21450], [24890, 24990], [28000, 29700],
      [50000, 52000], [70000, 70500], [144000, 146000], [430000, 440000], [1240000, 1325000],
    ],
  },
  {
    code: 'DE', name: 'Germany', region: 1, note: 'Limits for class A; less power is allowed above 1850 kHz, on 60 m and above 50.4 MHz.',
    segments: [
      [135.7, 137.8, undefined, 800], [472, 479, undefined, 800], [1810, 2000, undefined, 2700], [3500, 3800, undefined, 2700], [5351.5, 5366.5, undefined, 2700],
      [7000, 7200, undefined, 2700], [10100, 10150, undefined, 800], [14000, 14350, undefined, 2700], [18068, 18168, undefined, 2700],
      [21000, 21450, undefined, 2700], [24890, 24990, undefined, 2700], [28000, 29700],
      [50000, 52000, undefined, 12000], [144000, 146000, undefined, 40000], [430000, 440000], [1240000, 1300000],
    ],
  },
  {
    code: 'FR', name: 'France', region: 1, note: 'Limits for metropolitan France and Réunion (ITU region 1).',
    segments: [
      [135.7, 137.8], [472, 479], [1810, 1850], [3500, 3800], [5351.5, 5366.5], [7000, 7200], [10100, 10150], [14000, 14350], [18068, 18168],
      [21000, 21450], [24890, 24990], [28000, 29700], [50000, 52000], [144000, 146000], [430000, 440000], [1240000, 1300000],
    ],
  },
];
export const findCountry = (code: string | undefined): Country | undefined => COUNTRIES.find(c => c.code === code);

/** where a signal is in the audio: its middle and how wide it is, Hz */
export interface AudioSignal { mid: number; width: number }
/** How the radio must be set. */
export type Sideband = 'USB' | 'LSB' | 'FM';

/** what goes on the air: the lowest and the highest frequency, Hz */
export function onAir(dialHz: number, sb: Sideband, s: AudioSignal): [number, number] {
  const mid = sb === 'FM' ? dialHz : sb === 'LSB' ? dialHz - s.mid : dialHz + s.mid;
  return [mid - s.width / 2, mid + s.width / 2];
}

/** Whether a signal is inside the band plan. */
export interface RangeCheck { ok: boolean; /** why not, or where it is fine */ text: string }

/** does the country allow this signal here? */
export function checkRange(c: Country, kind: SignalKind, dialHz: number, sb: Sideband, s: AudioSignal): RangeCheck {
  if (kind === 'rx') return { ok: true, text: 'receive only' };
  const [lo, hi] = onAir(dialHz, sb, s);
  // the parts of the bands that take this kind of signal, those that touch joined into one
  const covers = (segs: readonly Segment[]) => {
    let at = lo;
    for (const [a, b] of [...segs].sort((x, y) => x[0] - y[0])) if (a * 1000 <= at + 0.5 && b * 1000 > at) { at = b * 1000; if (at + 0.5 >= hi) return true; }
    return false;
  };
  const forKind = c.segments.filter(x => !x[2] || x[2].includes(kind));
  if (covers(forKind.filter(x => !x[3] || s.width <= x[3]))) return { ok: true, text: `in range for ${c.name}` };
  if (covers(forKind)) return { ok: false, text: `signal too wide here for ${c.name}` };
  if (covers(c.segments)) return { ok: false, text: `${{ cw: 'CW', data: 'data', image: 'pictures', phone: 'voice' }[kind]} not allowed here in ${c.name}` };
  return { ok: false, text: `out of range for ${c.name}` };
}

/** a usual frequency. `dial` in kHz; with `audio`, the signal's middle is meant to be that many Hz above it
 *  (0: `dial` is the signal itself), so the dial is moved when our own audio frequency is another one */
interface Usual { band: string; dial: number; sb?: Sideband; audio?: number; region?: 1 | 2; only?: readonly string[]; note?: string }

const list = (rows: readonly (readonly [band: string, dial: number, more?: Partial<Usual>])[], all: Partial<Usual> = {}): Usual[] =>
  rows.map(([band, dial, more]) => ({ band, dial, ...all, ...more }));
const R1 = { region: 1 } as const, R2 = { region: 2 } as const;

/** MFSK16's list: the part of the bands where the other narrow keyboard modes are found too */
const MFSK = list([['160m', 1838.5], ['80m', 3582.5], ['40m', 7042.5], ['30m', 10141], ['20m', 14072.5], ['17m', 18103], ['15m', 21086.5], ['12m', 24921.5], ['10m', 28072.5]]);

const FREEDV = list([
  ['160m', 1870, { sb: 'LSB', only: ['US', 'CA', 'MX', 'GB', 'DE'] }], ['80m', 3630, { sb: 'LSB', region: 1, note: 'digital voice centre' }], ['80m', 3643, { sb: 'LSB', region: 1 }], ['80m', 3803, { sb: 'LSB', region: 2 }],
  ['60m', 5368.5, { only: ['GB'] }], ['60m', 5403.5, { only: ['US', 'CA', 'GB'] }],
  ['40m', 7070, { sb: 'LSB', region: 1, note: 'digital voice centre' }], ['40m', 7177, { sb: 'LSB' }],
  ['20m', 14236, { note: 'the most used' }], ['20m', 14240], ['17m', 18118], ['15m', 21313], ['12m', 24933], ['10m', 28330], ['10m', 28720],
]);
const M17 = list([['2m', 144612.5, { only: ['GB'], note: 'digital voice calling' }], ['2m', 144875, { only: ['DE', 'FR'] }], ['70cm', 433475, R1], ['70cm', 438612.5, { only: ['GB'], note: 'digital voice calling' }]], { sb: 'FM' });

/** usual frequencies by mode family (types.ts MODE_FAMILIES); the WSJT-X modes' are in modes.ts */
const USUAL: Record<string, Usual[]> = {
  cw: list([
    ['160m', 1812, R2], ['160m', 1836, R1], ['80m', 3555, { note: 'slow CW' }], ['80m', 3560], ['40m', 7030], ['30m', 10116], ['20m', 14055, { note: 'slow CW' }], ['20m', 14060],
    ['17m', 18086], ['15m', 21055, { note: 'slow CW' }], ['15m', 21060], ['12m', 24906], ['10m', 28055, { note: 'slow CW' }], ['10m', 28060],
  ], { audio: 0 }).map(u => ({ ...u, note: u.note ?? 'QRP centre' })),
  psk: list([['160m', 1838.15], ['80m', 3580.15], ['40m', 7040, R1], ['40m', 7070, R2], ['30m', 10142.15], ['20m', 14070.15], ['17m', 18100.15, { note: 'FT8 is here too' }], ['15m', 21080.15],
    ['12m', 24920.15], ['10m', 28120.15], ['6m', 50305]]),
  rtty: list([['80m', 3590], ['40m', 7043, R1], ['40m', 7085, R2], ['30m', 10143], ['20m', 14083], ['17m', 18106, R1], ['17m', 18103.5, R2], ['15m', 21080], ['12m', 24922], ['10m', 28080]], { audio: 0 }),
  olivia: list([['160m', 1837.5, R1], ['160m', 1825.5, R2], ['80m', 3581.5], ['60m', 5366.5, { only: ['GB'] }], ['40m', 7038.5], ['40m', 7071.5, R2], ['30m', 10141.5], ['20m', 14071.5, { note: 'narrow, 8/250' }],
    ['20m', 14106, { note: 'wide, 32/1000' }], ['17m', 18101.5, { note: 'FT8 is here too' }], ['15m', 21071.5], ['12m', 24921.5], ['10m', 28121.5]], { audio: 1500 }),
  contestia: [...MFSK, ...list([['20m', 14109.5]])],
  mfsk: MFSK, thor: MFSK, throb: MFSK, ifkp: MFSK,
  domino: [...MFSK.filter(u => u.band !== '20m'), ...list([['20m', 14071.5]])],
  jtty: list([['20m', 14090]]),
  mt63: list([['80m', 3590, R2], ['40m', 7053, { region: 1, note: 'wide digital part' }], ['40m', 7090, R2], ['20m', 14109]]),
  fsq: list([['80m', 3594, R2], ['40m', 7104, R2], ['30m', 10141.5, { note: 'FSQCall, mostly North America' }]], { audio: 1500 }),
  hell: list([['80m', 3580], ['40m', 7037], ['20m', 14063.5], ['15m', 21063], ['10m', 28120]]),
  sstv: list([['80m', 3735, { sb: 'LSB', region: 1 }], ['80m', 3845, { sb: 'LSB', region: 2 }], ['40m', 7165, { sb: 'LSB' }], ['40m', 7171, { sb: 'LSB', region: 2 }], ['20m', 14230, { note: 'the most used' }], ['15m', 21340], ['10m', 28680]]),
  navtex: list([['518 kHz', 517, { note: 'international, in English' }], ['490 kHz', 489, { note: 'local language' }]], { audio: 1000 }),
  // the frequency published, which is the middle of the picture signal
  wefax: list([
    ['Boston', 4235], ['Boston', 6340.5], ['Boston', 9110], ['Boston', 12750], ['New Orleans', 4317.9], ['New Orleans', 8503.9], ['New Orleans', 12789.9], ['New Orleans', 17146.4],
    ['Point Reyes', 4346], ['Point Reyes', 8682], ['Point Reyes', 12786], ['Point Reyes', 17151.2], ['Point Reyes', 22527], ['Kodiak', 2054], ['Kodiak', 4298], ['Kodiak', 8459], ['Kodiak', 12412.5],
    ['Honolulu', 9982.5], ['Honolulu', 11090], ['Honolulu', 16135],
    ['Northwood', 2618.5], ['Northwood', 4610], ['Northwood', 8040], ['Northwood', 11086.5], ['Hamburg', 3855], ['Hamburg', 7880], ['Hamburg', 13882.5],
  ], { audio: 0 }),
};
/** shown under the list, where there is something to know about it */
const FAMILY_NOTE: Record<string, string> = {
  wefax: 'NOAA proposed closing the US stations at the end of 2026: they may be silent.',
  ifkp: 'IFKP has no calling frequency that we know of: these are where the narrow keyboard modes are found.',
  throb: 'Throb has no calling frequency that we know of: these are where the narrow keyboard modes are found.',
  thor: 'THOR: where the narrow keyboard modes are found.',
  domino: 'DominoEX: where the narrow keyboard modes are found.',
  jtty: 'JTTY is new: only its 20 m frequency is known.',
};

/** what a screen is set to */
export interface ModeNow { usual: readonly Usual[]; kind: SignalKind; signal: AudioSignal; /** the sideband it is received on, when the frequency doesn't say */ sb: Sideband; note?: string; name: string }

/** What the frequency bar needs to know about a keyboard mode. */
export function keyboardNow(mode: KeyboardMode, s: Pick<RttySettings, 'sideband'>, signal: AudioSignal): ModeNow {
  const f = modeFamily(mode) ?? '';
  const kind: SignalKind = f === 'cw' ? 'cw' : f === 'sstv' ? 'image' : f === 'navtex' || f === 'wefax' ? 'rx' : 'data';
  return { usual: USUAL[f] ?? [], kind, signal, sb: f === 'rtty' && s.sideband === 'LSB' ? 'LSB' : 'USB', note: FAMILY_NOTE[f], name: mode };
}

/** how wide the WSJT-X modes' signals are, Hz (the widest usual submode where they differ) */
const WSJT_WIDTH: Record<DigiMode, number> = { FT8: 50, FT4: 84, JT65: 180, JT9: 16, JT4: 18, Q65: 65, FST4: 25, FST4W: 12, MSK144: 2400, WSPR: 6 };
/** The same for a WSJT-X mode. */
export function wsjtNow(mode: DigiMode, audioHz = 1500): ModeNow {
  const mid = mode === 'WSPR' || mode === 'FST4W' || mode === 'MSK144' ? 1500 : audioHz;
  return { usual: modeDef(mode).bands.map(([band, hz, note]) => ({ band, dial: hz / 1000, note })), kind: 'data', signal: { mid, width: WSJT_WIDTH[mode] }, sb: 'USB', name: mode,
    note: mode === 'JT4' ? 'JT4 is used on the microwave bands, 2.3 GHz and up.' : undefined };
}

/** The same for a digital voice mode. */
export function voiceNow(mode: FreeDvMode): ModeNow {
  if (mode === 'M17') return { usual: M17, kind: 'phone', signal: { mid: 0, width: 9000 }, sb: 'FM', name: mode, note: 'M17: the IARU Region 1 frequencies. No common one is known for the Americas: ask locally.' };
  // codec2's FSK modes are for VHF and UHF, where they have no usual frequency
  if (mode === '2400A' || mode === '2400B' || mode === '800XA') return { usual: [], kind: 'phone', signal: { mid: 0, width: mode === '800XA' ? 2000 : 5000 }, sb: mode === '2400B' ? 'FM' : 'USB', name: mode };
  return { usual: FREEDV, kind: 'phone', signal: { mid: 1500, width: 2400 }, sb: 'USB', name: mode };
}

/** A frequency in the list. */
export interface Choice { band: string; dialHz: number; sb: Sideband; note?: string }

/** the sideband a mode is on at this dial: SSTV and FreeDV use LSB below 10 MHz except on 60 m, the others their own */
export const sidebandAt = (m: ModeNow, dialHz: number): Sideband =>
  (m.kind === 'image' || m.kind === 'phone') && m.sb === 'USB' && dialHz < 10e6 && !(dialHz > 5.2e6 && dialHz < 5.5e6) ? 'LSB' : m.sb;

/** the mode's usual frequencies that can be used in the country (all of them when none is set) */
export function choices(m: ModeNow, c?: Country): Choice[] {
  const out: Choice[] = [];
  for (const u of m.usual) {
    if (c && m.kind !== 'rx' && ((u.region && u.region !== c.region) || (u.only && !u.only.includes(c.code)))) continue;
    const sb = u.sb ?? m.sb;
    const shift = u.audio === undefined ? 0 : u.audio - (sb === 'LSB' ? -m.signal.mid : m.signal.mid);
    const dialHz = Math.round(u.dial * 1000 + shift);
    if (c && !checkRange(c, m.kind, dialHz, sb, m.signal).ok) continue;
    out.push({ band: u.band, dialHz, sb, ...(u.note ? { note: u.note } : {}) });
  }
  return out;
}
