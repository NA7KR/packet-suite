/**
 * File Name country.ts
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
 * Purpose : Finds the country and flag of a call.
 *
 * The sending station's country for each WSJT-X-mode decode, from cty.dat (AD1C's country file,
 * the same lookup the DX cluster windows use) and its flag.
 */
import { cty } from './dxc/prefix';
import { loadCty } from './dxc/spots';
import { flagOf } from './dxc/flags';
import { senderOf } from './pskreporter';
import { gridKm } from '../shared/modes';
import type { County } from './county';
import type { DxStatus, Ft8B4, Ft8Decode } from '../shared/types';
import fs from 'fs';
import path from 'path';

/*
 * US state from a 4-character grid square: WSJT-X's grid.dat (NJ0A, GPL-3), one entry per square,
 * squares on a state line listing every state they touch ("PA-NJ-NY"); only the first, the main one, is shown. For
 * calls of the US family of entities whose message gives a grid.
 */
let states: Map<string, string> | null = null;

/** Read grid.dat ("FN<\n\t42:CT-RI-MA-NH,\n...>" blocks). */
export function parseGridDat(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const b of text.matchAll(/([A-R]{2})<([^>]*)>/g)) {
    for (const e of b[2].matchAll(/(\d\d):([A-Z]{2}(?:-[A-Z]{2})*)/g)) m.set(b[1] + e[1], e[2]);
  }
  return m;
}

/** The grid-to-state table, read once. Without the file no state is shown. */
export function loadStates(file = path.join(__dirname, 'dxc', 'grid.dat')) {
  if (states) return states;
  try { states = parseGridDat(fs.readFileSync(file, 'latin1')); } catch { states = new Map(); }
  return states;
}

/** The state for a grid ("EN52" → "IL"; a square on a state line gives its first, main state), or undefined outside the US / unknown square. */
export function stateOf(grid: string | undefined, file?: string): string | undefined {
  if (!grid || grid.length < 4) return undefined;
  return loadStates(file).get(grid.slice(0, 4).toUpperCase())?.split('-')[0];
}

/** US state and county of a station, as far as known. */
export interface UsPlace { state?: string; county?: County }

/**
 * Where a US station is: the licence's state and county when its grid square touches that state (or it gave no grid),
 * so a square on a state line shows the right state. Elsewhere it is away from home: the grid's state, no county.
 */
export function usPlace(call: string, grid: string | undefined, countyOf?: (call: string) => County | undefined, gridFile?: string): UsPlace {
  const home = countyOf?.(call);
  if (!home) return { state: stateOf(grid, gridFile) };
  if (grid && !loadStates(gridFile).get(grid.slice(0, 4).toUpperCase())?.split('-').includes(home.state)) return { state: stateOf(grid, gridFile) };
  return { state: home.state, county: home };
}

/** Entities licensed from the US call blocks whose stations can be operating from a state (WSJT-X's list). */
const US_FAMILY = new Set(['K', 'KL', 'KH6', 'KH0', 'KH2', 'KH8', 'KP2', 'KP4', 'KG4']);
/** Alaska and Hawaii are "states" in grid.dat: a KL / KH6 call there is at home. */
const HOME_STATE: Record<string, string> = { KL: 'AK', KH6: 'HI' };

/** A call's DXCC country name, or undefined (no country file, or a call it doesn't know). */
export function countryOf(call: string, ctyFile?: string): string | undefined {
  try { loadCty(ctyFile); } catch { return undefined; }
  return cty.lookup(call)?.name;
}

/** What the log knows of a call, country, US state or county on the current band in this mode: 0 not worked, 1 worked, 2 confirmed. */
export type B4Fn = (kind: 'call' | 'ctry' | 'state' | 'cnty' | 'pfx', key: string, mode: string) => 0 | 1 | 2;

/** What the user is hunting: these flash orange when not worked on this band and mode. */
export interface Wanted { dxcc?: boolean; state?: boolean; county?: boolean; prefix?: boolean }

/** portable suffixes that are not a place */
const NOT_PLACE = /^(P|M|MM|AM|QRP|QRPP|A|B|LH|R|J)$/;

/**
 * The WPX prefix (CQ WPX rules): letters and digits up to the last digit before the suffix (K6RAX → K6, 2E0ABC → 2E0,
 * 3DA0RU → 3DA0); VE3/W1AW → VE3; W1AW/7 → W7; a prefix without a digit gets a 0 (PJ/… → PJ0).
 */
export function wpxPrefix(call: string): string | undefined {
  const parts = call.toUpperCase().replace(/[<>]/g, '').split('/').filter(p => p && !NOT_PLACE.test(p));
  if (!parts.length) return undefined;
  const base = parts.reduce((a, b) => (/\d[A-Z]+$/.test(b) && b.length > a.length) || !/\d[A-Z]+$/.test(a) ? b : a);
  const own = (c: string) => /^([A-Z0-9]*?\d)[A-Z]+$/.exec(c)?.[1] ?? /^([A-Z0-9]*\d)[A-Z]*$/.exec(c)?.[1];
  const other = parts.find(p => p !== base);
  if (other && /^\d$/.test(other)) { const p = own(base); return p ? p.replace(/\d+$/, '') + other : undefined; }
  if (other) return /\d$/.test(other) ? other : /\d/.test(other) ? own(other) : other + '0';
  return own(base);
}

/**
 * What is new about a station, on this band and mode: each column (this call, its US state and county, its DXCC country, its
 * WPX prefix), and so the row: wanted (something the user hunts is new: flashes), new (something is), done (nothing).
 */
export function dxStatus(call: string, country: string | undefined, state: string | undefined, mode: string, b4: B4Fn, wanted: Wanted = {}, county?: County):
  { dx: DxStatus; b4: Ft8B4; why?: string } {
  const f: Ft8B4 = { b: b4('call', call, mode) };
  if (state) f.s = b4('state', state, mode);
  if (county) f.c = b4('cnty', `${county.state},${county.name}`, mode);
  if (country) f.cty = b4('ctry', country, mode);
  const pfx = wpxPrefix(call);
  if (pfx) { f.p = b4('pfx', pfx, mode); f.pfx = pfx; }
  const why: string[] = [];
  if (wanted.dxcc && f.cty === 0) why.push(`New country (${country})`);
  if (wanted.state && f.s === 0) why.push(`New state (${state})`);
  if (wanted.county && f.c === 0) why.push(`New county (${county!.name}, ${county!.state})`);
  if (wanted.prefix && f.p === 0) why.push(`New prefix (${pfx})`);
  if (why.length) return { dx: 'wanted', b4: f, why: why.join(' · ') };
  return { dx: [f.b, f.s, f.c, f.cty, f.p].includes(0) ? 'new' : 'done', b4: f };
}

/** What to add to each decode besides the country. */
export interface CountryOptions {
  /** the log, to colour stations by worked before and confirmed */
  b4?: B4Fn;
  wanted?: Wanted;
  /** my grid, for the distance to a station whose message gives its grid */
  myGrid?: string;
  /** distance in miles (default) or km */
  miles?: boolean;
  ctyFile?: string;
  /** is this call a LoTW user? (Settings → Digital modes) */
  lotw?: (call: string) => boolean;
  /** the US county of a call's licence address (the FCC list, once downloaded) */
  countyOf?: (call: string) => County | undefined;
  /** WSJT-X's grid.dat, for the US state (default: next to cty.dat) */
  gridFile?: string;
  /**
   * Grids heard so far, by call: filled from messages that give one (CQ, a first call), so the
   * station's later lines (reports, RR73, 73) also show its state and distance.
   */
  grids?: Map<string, string>;
}

/** How many calls' grids to remember (the oldest are dropped). */
const MAX_GRIDS = 20000;

/** "1724 mi" / "2774 km" from my grid to theirs, or undefined */
export function distanceText(myGrid: string | undefined, grid: string | undefined, miles = true): string | undefined {
  if (!myGrid || !grid) return undefined;
  const km = gridKm(myGrid, grid);
  if (km === null) return undefined;
  return miles ? `${Math.round(km * 0.621371)} mi` : `${Math.round(km)} km`;
}

/**
 * Add country and flag to each decode whose message carries the sender's call; with the log, how to
 * colour it; with my grid, the distance when the message gives the station's grid.
 */
export function addCountries(decodes: Ft8Decode[], o: CountryOptions = {}) {
  try { loadCty(o.ctyFile); } catch { return; } // no country file: the decodes go out as they are
  for (const d of decodes) {
    const s = senderOf(d.msg, d.mode);
    if (!s) continue;
    let grid: string | undefined = s.grid;
    if (o.grids) {
      if (grid) {
        o.grids.delete(s.call);                 // re-insert: newest last
        o.grids.set(s.call, grid);
        if (o.grids.size > MAX_GRIDS) o.grids.delete(o.grids.keys().next().value as string);
      } else grid = o.grids.get(s.call);
    }
    const dist = distanceText(o.myGrid, grid, o.miles ?? true);
    if (dist) d.dist = dist;
    const e = cty.lookup(s.call);
    if (!e) continue;
    d.country = e.name;
    let flag = flagOf(e.prefix);
    const { state, county }: UsPlace = US_FAMILY.has(e.prefix) ? usPlace(s.call, grid, o.countyOf, o.gridFile) : {};
    if (county) d.county = `${county.name}, ${county.state}`;
    if (state) {
      d.state = state;
      // a KL7 or KP4 call sending a grid in the lower 48 is operating from there: show United States
      if (state !== HOME_STATE[e.prefix]) { d.country = 'United States'; flag = flagOf('K'); }
    }
    if (flag) d.flag = flag;
    if (o.lotw?.(s.call)) d.lotw = true;
    if (o.b4) {
      const st = dxStatus(s.call, e.name, state, d.mode ?? 'FT8', o.b4, o.wanted, county);
      d.dx = st.dx;
      d.b4 = st.b4;
      if (st.why) d.dxWhy = st.why;
    }
  }
}
