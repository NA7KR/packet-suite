/**
 * File Name countryfilter.ts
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
 * Purpose : The country filters of the cluster window.
 *
 * The DX cluster Spots view's country filters: only spots whose spotter is in some countries (e.g.
 * spots posted from the United States) and/or whose DX station is (e.g. Fiji). Countries are cty.dat's
 * country names, the same ones the spot's Country column and flags come from (spots.ts enrich()), so
 * a filter always agrees with the flag shown. An empty list is no filter.
 */

/** Countries to show spots of; none means all. */
export interface CountryFilter {
  /** spotter's country names */
  spotter: string[];
  /** DX station's country names */
  dx: string[];
}

/** Does a spot pass the country filters? A spot whose country is unknown passes only an empty filter. */
export function countryFilterOk(f: CountryFilter, s: { country: string; spotterCountry: string }): boolean {
  if (f.spotter.length && !f.spotter.includes(s.spotterCountry)) return false;
  if (f.dx.length && !f.dx.includes(s.country)) return false;
  return true;
}

/** A saved selection as a clean list of names (anything else, e.g. an old or broken setting, gives none). */
export function cleanCountryList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === 'string').map(x => x.trim()).filter(Boolean))].slice(0, 400);
}

/** The dropdown's button text: "All", one or two names, or "3 countries". */
export function countryFilterLabel(sel: string[], all = 'All countries'): string {
  if (!sel.length) return all;
  if (sel.length <= 2) return sel.join(', ');
  return `${sel.length} countries`;
}

/**
 * Names matching what is typed in the dropdown's search box: by name ("fij"), or by prefix
 * ("3D2" finds Fiji). Chosen ones come first; then an exact prefix, names that start with it,
 * and the rest, each in list order.
 */
export function searchCountries<T extends { name: string; prefix: string }>(list: T[], q: string, chosen: string[] = []): T[] {
  const u = q.trim().toUpperCase();
  const sel = new Set(chosen);
  /** How well a country fits the search: 1 is best, 0 is not at all. */
  const rank = (c: T) => {
    const n = c.name.toUpperCase(), p = c.prefix.toUpperCase();
    if (!u) return 3;
    if (p === u) return 1;
    if (n.startsWith(u)) return 2;
    if (n.includes(u) || p.startsWith(u)) return 3;
    return 0;
  };
  return list.map((c, i) => ({ c, i, r: rank(c) })).filter(x => x.r > 0)
    .sort((a, b) => (sel.has(b.c.name) ? 1 : 0) - (sel.has(a.c.name) ? 1 : 0) || a.r - b.r || a.i - b.i).map(x => x.c);
}
