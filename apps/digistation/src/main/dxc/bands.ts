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
 * Part of : Main process – DX cluster
 * Purpose : The bands and their mode segments, to label spots.
 *
 * Band plan, as in DXSpider's data/bands.pl: bands and their mode sub-bands
 * (kHz ranges, in pairs), plus regions. Used by "on 20m/cw" in filters and
 * SH/DX, and to label spots.
 */
/** Frequency ranges in kHz, in pairs: from, to, from, to … */
type Ranges = number[];
/** A band's whole range under `band`, and its mode sub-bands by name. */
interface Band { band: Ranges; [mode: string]: Ranges }

export const BANDS: Record<string, Band> = {
  '73khz': { band: [71, 75] },
  '136khz': { band: [135, 138] },
  '630m': { band: [472, 479] },
  '160m': { band: [1800, 2000], cw: [1800, 1840], rtty: [1838, 1841], data: [1838, 1843], ft8: [1840, 1843], ssb: [1831, 2000] },
  '80m': { band: [3500, 4000], cw: [3500, 3600], data: [3570, 3619], rtty: [3580, 3619], sstv: [3730, 3740], ft8: [3573, 3576], ft4: [3575, 3578], ssb: [3601, 4000] },
  '60m': { band: [5195, 5450], ssb: [5276, 5410], cw: [5258, 5264, 5351, 5366], data: [5366, 5467] },
  '40m': { band: [7000, 7300], cw: [7000, 7040], data: [7040, 7100], rtty: [7040, 7060], ft8: [7074, 7077], ft4: [7047, 7051], ssb: [7080, 7300] },
  '30m': { band: [10100, 10150], cw: [10100, 10130], data: [10141, 10149, 10131, 10134, 10140, 10143], ft8: [10131, 10134], ft4: [10140, 10143], rtty: [10141, 10149] },
  '20m': { band: [14000, 14350], cw: [14000, 14100], ssb: [14101, 14350], beacon: [14099, 14101], sstv: [14225, 14235], ft8: [14074, 14077], ft4: [14080, 14083], data: [14070, 14098, 14101, 14111], rtty: [14070, 14098, 14101, 14111] },
  '17m': { band: [18068, 18168], cw: [18068, 18100], ssb: [18111, 18168], data: [18100, 18108], ft8: [18100, 18103], ft4: [18104, 18107], rtty: [18101, 18108], beacon: [18109, 18111] },
  '15m': { band: [21000, 21450], cw: [21000, 21150], data: [21070, 21119, 21140, 21143], rtty: [21070, 21119], ft8: [21074, 21077], ft4: [21140, 21143], ssb: [21151, 21450], beacon: [21149, 21151] },
  '12m': { band: [24890, 24990], cw: [24890, 24930], ssb: [24931, 24990], rtty: [24920, 24929], data: [24920, 24929, 24915, 24918], ft8: [24915, 24918], ft4: [24919, 24922], beacon: [24929, 24931] },
  '10m': { band: [28000, 29700], cw: [28000, 28198], data: [28050, 28149, 29200, 29299, 28180, 28183], rtty: [28050, 28149], space: [29200, 29300], ssb: [28201, 29299, 29550, 29700], ft8: [28074, 28077], ft4: [28180, 28183], beacon: [28190, 28225, 28225, 28300] },
  '8m': { band: [40000, 42000] },
  '6m': { band: [50000, 54000], cw: [50000, 50100], ssb: [50100, 50400], data: [50300, 50500], ft8: [50313, 50316], ft4: [50318, 50321], beacon: [50000, 50100, 50400, 50500] },
  '5m': { band: [60000, 62000] },
  '4m': { band: [69887, 71500], cw: [70000, 70250], ssb: [70100, 70250], beacon: [70000, 70100] },
  '2m': { band: [144000, 148000], cw: [144000, 144150], ssb: [144150, 144400], beacon: [144400, 144490] },
  '220': { band: [220000, 225000] },
  '70cm': { band: [420000, 450000] },
  '902': { band: [902000, 928000] },
  '23cm': { band: [1240000, 1300000] },
  '13cm': { band: [2300000, 2450000] },
  '9cm': { band: [3300000, 3500000] },
  '6cm': { band: [5650000, 5925000] },
  '3cm': { band: [10000000, 10500000] },
  '12mm': { band: [24000000, 24250000] },
  '6mm': { band: [47000000, 47200000] },
  '4mm': { band: [75500000, 81500000] },
  hf: { band: [1800, 29999] },
  vhf: { band: [30000, 299999] },
  uhf: { band: [300000, 2999999] },
  shf: { band: [3000000, 299999999] },
};

const ALIASES: Record<string, string> = { '500khz': '630m', '1.25m': '220', '33cm': '902', '24g': '12mm', '47g': '6mm', '76g': '4mm', '160': '160m', '80': '80m', '60': '60m', '40': '40m', '30': '30m', '20': '20m', '17': '17m', '15': '15m', '12': '12m', '10': '10m', '6': '6m', '4': '4m', '2': '2m' };

export const REGIONS: Record<string, string[]> = {
  vlf: ['73khz', '136khz', '630m'],
  lf: ['160m', '80m', '60m', '40m'],
  hf: ['160m', '80m', '60m', '40m', '30m', '20m', '17m', '15m', '12m', '10m'],
  contest: ['160m', '80m', '40m', '20m', '15m', '10m'],
  warc: ['60m', '30m', '17m', '12m'],
  vhf: ['6m', '4m', '2m', '220'],
  uhf: ['70cm', '902', '23cm'],
  shf: ['13cm', '9cm', '6cm', '3cm'],
  all: Object.keys(BANDS).filter(b => !['hf', 'vhf', 'uhf', 'shf'].includes(b)),
};

/** Whether f is in one of the pairs [from, to, from, to, …]; the ends count. */
function inRanges(f: number, r: Ranges) {
  for (let i = 0; i + 1 < r.length; i += 2) if (f >= r[i] && f <= r[i + 1]) return true;
  return false;
}

/** The ham band a frequency (kHz) is in, e.g. "20m". */
export function bandOf(freq: number): string | null {
  for (const [name, b] of Object.entries(BANDS)) {
    if (['hf', 'vhf', 'uhf', 'shf'].includes(name)) continue;
    if (inRanges(freq, b.band)) return name;
  }
  return null;
}

/** Whether "20m", "20m/cw", an alias or a region is known. */
export function isBandName(s: string) {
  const k = s.toLowerCase().split('/')[0];
  return k in BANDS || k in ALIASES || k in REGIONS;
}

/**
 * Turn "20m", "20m/cw", "hf/ft8", "14000/14100", "hf,6m" into kHz ranges.
 * Returns null when nothing is recognised.
 */
export function bandRanges(spec: string): Ranges | null {
  const out: number[] = [];
  for (const raw of spec.toLowerCase().split(',')) {
    const s = raw.trim();
    if (!s) continue;
    const num = /^(\d+(?:\.\d+)?)\s*[-/]\s*(\d+(?:\.\d+)?)$/.exec(s);
    if (num) { out.push(Number(num[1]), Number(num[2])); continue; }
    const [bandPart, mode] = s.split('/');
    const name = ALIASES[bandPart] ?? bandPart;
    const names = REGIONS[name] && !(name in BANDS && !mode) ? REGIONS[name] : [name];
    let any = false;
    for (const n of names) {
      const b = BANDS[n];
      if (!b) continue;
      const r = mode ? b[mode] : b.band;
      if (r) { out.push(...r); any = true; }
    }
    if (!any) return null;
  }
  return out.length ? out : null;
}

export function freqIn(freq: number, ranges: Ranges) { return inRanges(freq, ranges); }
