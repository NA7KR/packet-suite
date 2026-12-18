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
 * The sending station's country for each WSJT-X-mode decode, from cty.dat (AD1C's country file,
 * the same lookup the DX cluster windows use) and its flag.
 */
import { cty } from './dxc/prefix';
import { loadCty } from './dxc/spots';
import { flagOf } from './dxc/flags';
import { senderOf } from './pskreporter';
import { gridKm } from '../shared/modes';
import type { DxStatus, Ft8Decode } from '../shared/types';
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

/** Entities licensed from the US call blocks whose stations can be operating from a state (WSJT-X's list). */
const US_FAMILY = new Set(['K', 'KL', 'KH6', 'KH0', 'KH2', 'KH8', 'KP2', 'KP4', 'KG4']);
/** Alaska and Hawaii are "states" in grid.dat: a KL / KH6 call there is at home. */
const HOME_STATE: Record<string, string> = { KL: 'AK', KH6: 'HI' };

/** A call's DXCC country name, or undefined (no country file, or a call it doesn't know). */
export function countryOf(call: string, ctyFile?: string): string | undefined {
  try { loadCty(ctyFile); } catch { return undefined; }
  return cty.lookup(call)?.name;
}

/** What the log knows of a call, country or US state on the current band in this mode: 0 not worked, 1 worked, 2 confirmed. */
export type B4Fn = (kind: 'call' | 'ctry' | 'state', key: string, mode: string) => 0 | 1 | 2;

/** What the user is hunting: these flash orange when not worked on this band and mode. */
export interface Wanted { dxcc?: boolean; state?: boolean }

/**
 * How the decode list colours a station, on this band and mode: wanted (a new country or state the user hunts),
 * confirmed, worked, or a new call.
 */
export function dxStatus(call: string, country: string | undefined, state: string | undefined, mode: string, b4: B4Fn, wanted: Wanted = {}):
  { dx: DxStatus; why?: string } {
  const why: string[] = [];
  if (wanted.dxcc && country && !b4('ctry', country, mode)) why.push(`New country (${country})`);
  if (wanted.state && state && !b4('state', state, mode)) why.push(`New state (${state})`);
  if (why.length) return { dx: 'wanted', why: why.join(' · ') };
  const c = b4('call', call, mode);
  return { dx: c === 2 ? 'confirmed' : c === 1 ? 'worked' : 'new' };
}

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
    const state = US_FAMILY.has(e.prefix) ? stateOf(grid, o.gridFile) : undefined;
    if (state) {
      d.state = state;
      // a KL7 or KP4 call sending a grid in the lower 48 is operating from there: show United States
      if (state !== HOME_STATE[e.prefix]) { d.country = 'United States'; flag = flagOf('K'); }
    }
    if (flag) d.flag = flag;
    if (o.lotw?.(s.call)) d.lotw = true;
    if (o.b4) {
      const st = dxStatus(s.call, e.name, US_FAMILY.has(e.prefix) ? state : undefined, d.mode ?? 'FT8', o.b4, o.wanted);
      d.dx = st.dx;
      if (st.why) d.dxWhy = st.why;
    }
  }
}
