/**
 * File Name spots.ts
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
 * Purpose : Reads spots out of a cluster's text and matches the watch list.
 *
 * Spots out of a DX cluster's telnet text, and the watch list matched against them.
 *
 *   live   "DX de W1AW:      14025.3  VP8LP        up 1                          2018Z FN31"
 *          (DXSpider, AR-Cluster, CC Cluster, DXCluster-NG all send this)
 *   sh/dx  "  14025.3  VP8LP        1-Dec-2026 2018Z up 1                     <W1AW>"   (DXSpider style)
 *
 * The watch list has the same entries as DXCluster-NG's (country by cty.dat prefix, or calls with *
 * wildcards, optionally only some bands and modes), so the two can be kept the same.
 */
import path from 'node:path';
import { cty } from './prefix';
import { bandOf, isBandName } from './bands';
import { spotMode, MODES } from './mode';
import { flagOf } from './flags';

let ctyLoaded = false;
/** a downloaded cty.dat (Data folder) to use in place of the one that came with DigiStation */
let ctyOverride: string | undefined;
export function useCtyFile(file: string | undefined) { ctyOverride = file; }

/** Loads the country file once: the given one, the downloaded one, or the one that came with DigiStation. */
export function loadCty(file?: string) {
  if (ctyLoaded) return;
  const f = file ?? ctyOverride ?? path.join(__dirname, 'cty.dat');
  try { cty.load(f); } catch (e) {
    if (file || !ctyOverride) throw e;
    cty.load(path.join(__dirname, 'cty.dat')); // downloaded copy unreadable: fall back to ours
  }
  ctyLoaded = true;
}

/** Load the country file again (after a download). */
export function reloadCty() {
  ctyLoaded = false;
  try { loadCty(); } catch { /* no country file at all: lookups stay empty */ }
}

/** A spot as the cluster sent it; `freq` in kHz. */
export interface RawSpot { time: number; freq: number; call: string; comment: string; spotter: string }

/** A spot with band, mode and countries worked out. */
export interface Spot extends RawSpot {
  band: string;
  mode: string;
  country: string;
  cont: string;
  flag: string;
  spotterCountry: string;
  spotterFlag: string;
  /** ids of the watches it matches */
  hits: string[];
}

const CALL = /^[A-Z0-9][A-Z0-9/]{1,19}$/i;
const LIVE = /^DX de\s+([^\s:]+):?\s+(\d+(?:\.\d+)?)\s+(\S+)\s*(.*?)\s+(\d{4})Z(?:\s+\S+)?\s*$/i;
const SHDX = /^\s*(\d+(?:\.\d+)?)\s+(\S+)\s+(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{4})Z\s*(.*?)\s*<([^>\s]+)>\s*$/;
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** UTC hhmm today, or yesterday when that is still ahead of now. */
function todayAt(hhmm: string, now: number): number {
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(hhmm.slice(0, 2)), Number(hhmm.slice(2, 4)));
  if (t > now + 5 * 60_000) t -= 86_400_000;
  return t;
}

/** One line of cluster text as a spot, or null. */
export function parseSpotLine(line: string, now = Date.now()): RawSpot | null {
  const l = line.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trimEnd();
  let m = LIVE.exec(l);
  if (m) {
    const [, spotter, f, call, comment, hhmm] = m;
    if (!CALL.test(call)) return null;
    return { time: todayAt(hhmm, now), freq: Number(f), call: call.toUpperCase(), comment: comment.trim(), spotter: spotter.toUpperCase().replace(/-#$/, '') };
  }
  m = SHDX.exec(l);
  if (m) {
    const [, f, call, dd, mon, yyyy, hhmm, comment, spotter] = m;
    const mi = MON.indexOf(mon.toLowerCase());
    if (mi < 0 || !CALL.test(call)) return null;
    const time = Date.UTC(Number(yyyy), mi, Number(dd), Number(hhmm.slice(0, 2)), Number(hhmm.slice(2, 4)));
    return { time, freq: Number(f), call: call.toUpperCase(), comment: comment.trim(), spotter: spotter.toUpperCase() };
  }
  return null;
}

// ---------------------------------------------------------------- watch list

/** One entry of the watch list. */
export interface Watch {
  /** local id */
  id: string;
  kind: 'country' | 'call';
  /** country: cty.dat primary prefix; call: calls / prefixes with *, comma separated */
  value: string;
  bands: string[];
  modes: string[];
  email: boolean;
  push: boolean;
  active: boolean;
  /** last time it was changed here (for syncing) */
  changed: number;
}

const list = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean);

/** "VP8*,3B8XX" style: * is a wildcard; a plain call matches itself, also with /P etc. */
export function callMatches(patterns: string, call: string): boolean {
  const c = call.toUpperCase();
  const base = c.split('/').sort((a, b) => b.length - a.length)[0];
  return list(patterns.toUpperCase()).some(p => {
    const re = new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    return re.test(c) || re.test(base);
  });
}

/** A spot with country, flag, band and mode filled in, and the watches it matches. */
export function enrich(s: RawSpot, watches: Watch[]): Spot {
  loadCty();
  const e = cty.lookup(s.call), sp = cty.lookup(s.spotter);
  const band = bandOf(s.freq) ?? '';
  const mode = spotMode(s.freq, s.comment);
  const hits = watches.filter(w => w.active && matches(w, s.call, e?.prefix, band, mode)).map(w => w.id);
  return {
    ...s, band, mode, hits,
    country: e?.name ?? '', cont: e?.cont ?? '', flag: e ? flagOf(e.prefix) : '',
    spotterCountry: sp?.name ?? '', spotterFlag: sp ? flagOf(sp.prefix) : '',
  };
}

/** Whether a watch list entry fits a spot. Empty band and mode lists fit all. */
function matches(w: Watch, call: string, prefix: string | undefined, band: string, mode: string): boolean {
  if (w.kind === 'country') { if (!prefix || prefix.toUpperCase() !== w.value.toUpperCase()) return false; }
  else if (!callMatches(w.value, call)) return false;
  if (w.bands.length && !w.bands.includes(band)) return false;
  if (w.modes.length && !w.modes.includes(mode)) return false;
  return true;
}

/** Countries for the watch list's picker. */
export function countries(): { prefix: string; name: string; cont: string }[] {
  loadCty();
  return cty.entities.filter(e => !e.waeOnly).map(e => ({ prefix: e.prefix, name: e.name, cont: e.cont })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Every country a spot can show, for the Spots view's spotter / DX country filters: the names
 * enrich() gives, so the WAE-only ones (Sicily, European Turkey …) too, as their calls look up to them.
 */
export function spotCountries(): { prefix: string; name: string; cont: string }[] {
  loadCty();
  const seen = new Set<string>();
  return cty.entities.filter(e => !seen.has(e.name) && seen.add(e.name)).map(e => ({ prefix: e.prefix, name: e.name, cont: e.cont }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Cleaned watch fields from a form, a file or DXCluster-NG; or why not. */
export function cleanWatch(b: Record<string, unknown>): Omit<Watch, 'id' | 'changed'> | { error: string } {
  loadCty();
  const kind = b.kind === 'country' ? 'country' : b.kind === 'call' ? 'call' : '';
  let value = String(b.value ?? '').trim().toUpperCase();
  if (!kind || !value) return { error: 'Choose a country or type a call.' };
  if (kind === 'country') {
    const e = cty.entities.find(x => x.prefix.toUpperCase() === value);
    if (!e) return { error: 'Unknown country.' };
    value = e.prefix;
  }
  if (kind === 'call' && !/^[A-Z0-9/*,\s-]{2,60}$/.test(value)) return { error: 'Type a call, a prefix with *, or several separated by commas.' };
  value = value.replace(/\s+/g, '');
  const arr = (v: unknown) => (Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/)).map(x => String(x).trim()).filter(Boolean);
  const flag = (v: unknown, d: boolean) => v === undefined || v === '' ? d : !(v === false || v === 0 || /^(no|false|0|off)$/i.test(String(v)));
  return {
    kind, value,
    bands: [...new Set(arr(b.bands).map(x => x.toLowerCase()).filter(x => isBandName(x)))],
    modes: [...new Set(arr(b.modes).map(x => x.toUpperCase()).filter(x => (MODES as readonly string[]).includes(x)))],
    email: flag(b.email, true), push: flag(b.push, true), active: flag(b.active, true),
  };
}

