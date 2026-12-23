/**
 * File Name b4index.ts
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
 * Part of : Main process – Logging and reporting
 * Purpose : Looks up fast what was worked before and confirmed.
 *
 * Worked before and confirmed, by call, DXCC country, US state and county, on a band in a mode: one index per log
 * (DigiStation's own, LoTW, HRD Logbook). Looking a decode up is one Map.get per source, so 50 decodes a slot cost
 * nothing; building an index is done in slices, letting the rest of DigiStation run in between, and only when a
 * log changed.
 */
import type { LogQso } from './lotwlog';
import { wpxPrefix, type UsPlace } from './country';
import { countyNamed } from './county';

/** The logs, each with an index of its own: DigiStation's, LoTW's, HRD Logbook's. */
export type B4Source = 'own' | 'lotw' | 'hrd';
/** Key "kind|value|band|mode" to 1 (worked) or 2 (confirmed). */
type Index = Map<string, 1 | 2>;

const breathe = () => new Promise<void>(r => setImmediate(r));

/** The indexes of all logs and the look-ups on them. */
export class B4Index {
  private maps: Record<B4Source, Index> = { own: new Map(), lotw: new Map(), hrd: new Map() };
  private builds: Record<B4Source, number> = { own: 0, lotw: 0, hrd: 0 };
  private ctry = new Map<string, string | undefined>();

  constructor(private countryOf: (call: string) => string | undefined, private placeOf: (call: string, grid?: string) => UsPlace) {}

  /** the country file changed: countries are looked up afresh */
  forgetCountries() { this.ctry.clear(); }

  /** 0 not worked, 1 worked, 2 confirmed */
  level(kind: 'call' | 'ctry' | 'state' | 'cnty' | 'pfx', key: string, band: string, mode: string): 0 | 1 | 2 {
    const k = `${kind}|${key.toUpperCase()}|${band}|${mode.toUpperCase()}`;
    let best: 0 | 1 | 2 = 0;
    for (const m of Object.values(this.maps)) { const v = m.get(k); if (v && v > best) best = v; }
    return best;
  }

  /**
   * Adds one QSO under its call, country, state and county. A confirmed QSO is never lowered to worked by a later
   * one.
   */
  private put(map: Index, q: LogQso) {
    const add = (k: string, lvl: 1 | 2) => { if ((map.get(k) ?? 0) < lvl) map.set(k, lvl); };
    const lvl: 1 | 2 = q.confirmed ? 2 : 1;
    const tail = `|${q.band}|${q.mode}`;
    add(`call|${q.call}${tail}`, lvl);
    let ct = this.ctry.get(q.call);
    if (ct === undefined && !this.ctry.has(q.call)) { ct = this.countryOf(q.call)?.toUpperCase(); this.ctry.set(q.call, ct); }
    if (ct) add(`ctry|${ct}${tail}`, lvl);
    const us = !!ct && /^(UNITED STATES|ALASKA|HAWAII)$/.test(ct);
    const at = us ? this.placeOf(q.call, q.grid) : {};
    const st = q.state ?? at.state;
    if (st) add(`state|${st}${tail}`, lvl);
    // the county in the log, else that of the licence unless the log says another state
    const co = (us && countyNamed(q.county, st)) || (at.county?.state === st ? at.county : undefined);
    if (co) add(`cnty|${co.state},${co.name.toUpperCase()}${tail}`, lvl);
    const p = wpxPrefix(q.call);
    if (p) add(`pfx|${p}${tail}`, lvl);
  }

  /** QSOs just made or just read: into the index at once (a few) */
  add(source: B4Source, qsos: LogQso[]) { for (const q of qsos) this.put(this.maps[source], q); }

  /** A whole log again: built aside in slices, then swapped in; a newer build of the same source wins. */
  async replace(source: B4Source, qsos: LogQso[] | (() => Promise<LogQso[]>)): Promise<void> {
    const n = ++this.builds[source];
    const list = typeof qsos === 'function' ? await qsos() : qsos;
    const map: Index = new Map();
    // Yield by time, not by a fixed row count: each put resolves the country/US place, which is slow, so a
    // count-based slice could still block for ~0.2 s on a slower PC. Breathing whenever a slice has run past ~12 ms
    // keeps the rest of DigiStation responsive whatever the machine or log size.
    let since = Date.now();
    for (let i = 0; i < list.length; i++) {
      this.put(map, list[i]);
      if (Date.now() - since > 12) {
        await breathe();
        if (n !== this.builds[source]) return;
        since = Date.now();
      }
    }
    this.maps[source] = map;
  }

  /** Empties one log's index. Raising `builds` makes a build that is still running give up. */
  clear(source: B4Source) { this.builds[source]++; this.maps[source] = new Map(); }

  /** Number of keys (not QSOs) in one log's index. */
  size(source: B4Source) { return this.maps[source].size; }
}
