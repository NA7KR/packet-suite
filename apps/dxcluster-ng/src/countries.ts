/**
 * File Name countries.ts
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
 * Purpose : The country filters of the web page and the API.
 *
 * Country filters for spot lists: "only spots from spotters in these countries" and "only spots of DX in these
 * countries". A country is a cty.dat entity named by its primary prefix (K, 3D2, IT9 …), which stays the same when
 * AD1C renames an entity; the page shows cty.dat's name. The countries come from the same cty.lookup() that gives
 * a spot its flags (spotOut), so a filter always agrees with the flag and the Country column shown.
 */
import { cty, type CountryFile, type Lookup } from './prefix';
import { flagOf } from './flags';

/** Only spots of these DX countries, by spotters in these countries. Empty means all. */
export interface CountryFilter { dx?: string[]; spotter?: string[] }

/** A spot's DX and spotter countries, from the lookup the flags use. */
export function spotCountries(s: { call: string; spotter?: string }, file: CountryFile = cty): { dx: Lookup | null; spotter: Lookup | null } {
  return { dx: file.lookup(s.call), spotter: s.spotter ? file.lookup(s.spotter) : null };
}

/** Primary prefixes from a request (array or comma list): known ones only, upper case, no repeats. */
export function cleanCountries(v: unknown, file: CountryFile = cty): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  const known = new Set(file.entities.map(e => e.prefix.toUpperCase()));
  return [...new Set(list.map(x => String(x).trim().toUpperCase()).filter(x => known.has(x)))].slice(0, 500);
}

/** Does a spot (its pfx and spotterPfx as spotOut gives them) pass the filter? An empty list lets everything through. */
export function countryMatch(f: CountryFilter, s: { pfx?: string; spotterPfx?: string }): boolean {
  if (f.dx?.length && !f.dx.includes((s.pfx ?? '').toUpperCase())) return false;
  if (f.spotter?.length && !f.spotter.includes((s.spotterPfx ?? '').toUpperCase())) return false;
  return true;
}

/**
 * Every entity in cty.dat for the filter pickers, by name. WAE-only entities (Sicily, Shetland …) are in too,
 * marked wae, because a spot of IT9ABC shows "Sicily": the list has to hold every name the Country column can show.
 */
export function countryList(file: CountryFile = cty) {
  return file.entities.map(e => ({ prefix: e.prefix, name: e.name, cont: e.cont, flag: flagOf(e.prefix), wae: e.waeOnly }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.prefix.localeCompare(b.prefix));
}
