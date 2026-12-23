/**
 * File Name satellites.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Part of : Program core
 * Purpose : Satellite elements, passes, and the REQKEP mail server.
 *
 * Satellites, like FBB's satellite server with F6BVP's SATUPDAT and REQKEP:
 *
 *  - Keplerian elements (NASA two-line sets) come from AMSAT/KEPS bulletins
 *    that arrive by packet (checksums verified, an older set never replaces a
 *    newer one) and, if the sysop wants, from CelesTrak's amateur list over the
 *    internet once a day.
 *  - Users get the list, the elements and the next passes over their own
 *    locator: F then T (FBB's satellite menu), or SAT from the main prompt.
 *  - REQKEP mail server: SP REQKEP @ <bbs>, title = satellite names (or ALL),
 *    and the two-line sets come back by mail.
 */
import * as sat from 'satellite.js';
import { bus } from './bus';
import { originBbs, type Bbs } from './core';
import type { Message } from './db';

/** Settings → Satellites. */
export interface SatConfig {
  enabled: boolean;
  /** read two-line sets from bulletins to AMSAT, KEPS, KEP, KEPLER, SAT … */
  fromBulletins: boolean;
  /** CelesTrak group to fetch ('' = never use the internet), e.g. "amateur" */
  celestrakGroup: string;
  /** hours between CelesTrak updates */
  updateHours: number;
  /** elements older than this are dropped (SATUPDAT /d, default 100 days) */
  dropAfterDays: number;
  /** lowest elevation for a pass to count (degrees) */
  minElevation: number;
  /** the REQKEP mail server */
  reqkep: boolean;
}

/** One satellite, as in the table. */
export interface SatRow { catnr: number; name: string; line1: string; line2: string; epoch: number; source: string; updated: number; notes: string }
/** One pass: rise, highest point and set, with the directions in degrees. */
export interface Pass { aos: number; los: number; maxEl: number; maxAt: number; aosAz: number; losAz: number; maxAz: number }

const KEPS_TO = /^(AMSAT|KEPS?|KEPLER|SAT|SATS|SATTV|SATELL|NASA|ELEMENTS)$/i;
export const REQKEP = 'REQKEP';

/** NASA two-line checksum: digits add their value, '-' adds 1, modulo 10, in column 69. */
export function tleOk(line: string): boolean {
  if (line.length < 69) return false;
  let s = 0;
  for (const c of line.slice(0, 68)) { if (c >= '0' && c <= '9') s += Number(c); else if (c === '-') s += 1; }
  return s % 10 === Number(line[68]);
}

/**
 * Catalogue number of a two-line set (columns 3-7). From 100000 up, Space-Track writes it as Alpha-5: a letter
 * for the first two digits (A = 10 … Z = 33, without I and O) and four digits, so A0000 is 100000. 0 = not one.
 */
export function catalogNumber(field: string): number {
  const s = field.trim().toUpperCase();
  if (/^\d{1,5}$/.test(s)) return Number(s);
  if (!/^[A-HJ-NP-Z]\d{4}$/.test(s)) return 0;
  return ('ABCDEFGHJKLMNPQRSTUVWXYZ'.indexOf(s[0]) + 10) * 10000 + Number(s.slice(1));
}

/** Epoch of a two-line set (from line 1: YYDDD.DDDDDDDD) in ms. */
export function tleEpoch(line1: string): number {
  const yy = Number(line1.slice(18, 20)), day = Number(line1.slice(20, 32));
  const y = yy < 57 ? 2000 + yy : 1900 + yy;
  return Date.UTC(y, 0, 1) + (day - 1) * 86400_000;
}

/** Every valid two-line set in a text, with the name on the line before it. */
export function parseTle(text: string): { name: string; catnr: number; line1: string; line2: string; epoch: number }[] {
  const lines = text.replace(/\r/g, '').split('\n').map(l => l.replace(/\s+$/, ''));
  const out: { name: string; catnr: number; line1: string; line2: string; epoch: number }[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const l1 = lines[i].trimStart(), l2 = lines[i + 1].trimStart();
    if (!/^1 /.test(l1) || !/^2 /.test(l2)) continue;
    if (!tleOk(l1) || !tleOk(l2)) continue;
    const c1 = catalogNumber(l1.slice(2, 7)), c2 = catalogNumber(l2.slice(2, 7));
    if (!c1 || c1 !== c2) continue;
    let name = i > 0 ? lines[i - 1].trim().replace(/^0 /, '') : '';
    if (!name || /^[12] /.test(name) || name.length > 40) name = `SAT-${c1}`;
    out.push({ name, catnr: c1, line1: l1.slice(0, 69), line2: l2.slice(0, 69), epoch: tleEpoch(l1) });
    i++;
  }
  return out;
}

/** Maidenhead locator (4 or 6 characters) → latitude, longitude of the square's centre. */
export function locatorToLatLon(loc: string): { lat: number; lon: number } | null {
  const l = loc.trim().toUpperCase();
  if (!/^[A-R]{2}\d{2}([A-X]{2})?$/.test(l)) return null;
  let lon = (l.charCodeAt(0) - 65) * 20 - 180 + Number(l[2]) * 2;
  let lat = (l.charCodeAt(1) - 65) * 10 - 90 + Number(l[3]);
  if (l.length === 6) { lon += (l.charCodeAt(4) - 65) / 12 + 1 / 24; lat += (l.charCodeAt(5) - 65) / 24 + 1 / 48; }
  else { lon += 1; lat += 0.5; }
  return { lat, lon };
}

/** Where the satellite is at a time, seen from the observer. Null = the elements give no answer. */
function lookAt(rec: sat.SatRec, t: number, gd: { latitude: number; longitude: number; height: number }) {
  const d = new Date(t);
  const pv = sat.propagate(rec, d);
  if (!pv || typeof pv.position === 'boolean' || !pv.position) return null;
  const gmst = sat.gstime(d);
  const look = sat.ecfToLookAngles(gd, sat.eciToEcf(pv.position, gmst));
  const geo = sat.eciToGeodetic(pv.position, gmst);
  return {
    az: look.azimuth * 180 / Math.PI, el: look.elevation * 180 / Math.PI, range: look.rangeSat,
    lat: sat.degreesLat(geo.latitude), lon: sat.degreesLong(geo.longitude), alt: geo.height,
  };
}

/** Passes over an observer between `from` and `from + hours`. */
export function passes(row: Pick<SatRow, 'line1' | 'line2'>, lat: number, lon: number, from: number, hours: number, minEl: number, max = 10): Pass[] {
  const rec = sat.twoline2satrec(row.line1, row.line2);
  const gd = { latitude: sat.degreesToRadians(lat), longitude: sat.degreesToRadians(lon), height: 0.05 };
  const out: Pass[] = [];
  const end = from + hours * 3600_000;
  const step = 30_000;
  let cur: Pass | null = null;
  for (let t = from; t <= end && out.length < max; t += step) {
    const a = lookAt(rec, t, gd);
    if (!a) return out; // decayed / bad elements
    if (a.el >= 0) {
      if (!cur) {
        // back up to the second the satellite rises
        let lo = t - step, hi = t;
        for (let k = 0; k < 6; k++) { const mid = (lo + hi) / 2; const m = lookAt(rec, mid, gd); if (m && m.el >= 0) hi = mid; else lo = mid; }
        const r = lookAt(rec, hi, gd)!;
        cur = { aos: t === from ? from : hi, los: 0, maxEl: a.el, maxAt: t, aosAz: r.az, losAz: 0, maxAz: a.az };
      }
      if (a.el > cur.maxEl) { cur.maxEl = a.el; cur.maxAt = t; cur.maxAz = a.az; }
    } else if (cur) {
      let lo = t - step, hi = t;
      for (let k = 0; k < 6; k++) { const mid = (lo + hi) / 2; const m = lookAt(rec, mid, gd); if (m && m.el >= 0) lo = mid; else hi = mid; }
      cur.los = lo; cur.losAz = lookAt(rec, lo, gd)!.az;
      if (cur.maxEl >= minEl) out.push(cur);
      cur = null;
    }
  }
  return out;
}

/** Minute by minute through one pass (FBB's tracking table). */
export function track(row: Pick<SatRow, 'line1' | 'line2'>, lat: number, lon: number, from: number, to: number, stepSec = 60) {
  const rec = sat.twoline2satrec(row.line1, row.line2);
  const gd = { latitude: sat.degreesToRadians(lat), longitude: sat.degreesToRadians(lon), height: 0.05 };
  const out: { t: number; az: number; el: number; range: number; lat: number; lon: number; alt: number }[] = [];
  for (let t = from; t <= to; t += stepSec * 1000) { const a = lookAt(rec, t, gd); if (a) out.push({ t, ...a }); }
  return out;
}

/** The list of satellites and what keeps it up to date. */
export class Satellites {
  private lastFetch = 0;
  /** after a failed download: not before this time */
  private retryAt = 0;

  /** Make its table. */
  constructor(private bbs: Bbs) {
    bbs.store.db.exec(`CREATE TABLE IF NOT EXISTS satellites (
      catnr INTEGER PRIMARY KEY, name TEXT NOT NULL, line1 TEXT NOT NULL, line2 TEXT NOT NULL,
      epoch INTEGER NOT NULL, source TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL, notes TEXT NOT NULL DEFAULT '')`);
  }

  /** The settings of now. */
  get cfg(): SatConfig { return this.bbs.cfg.satellites; }

  /** Every satellite by name. Users pick by the number in this order. */
  list(): SatRow[] { return this.bbs.store.db.prepare('SELECT * FROM satellites ORDER BY name COLLATE NOCASE').all() as unknown as SatRow[]; }

  /** By number in the list, catalogue number or name (case and spaces/dashes do not matter). */
  find(q: string): SatRow | undefined {
    const all = this.list();
    const s = q.trim();
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      return all.find(r => r.catnr === n) ?? (n >= 1 && n <= all.length ? all[n - 1] : undefined);
    }
    const alpha5 = /^[A-Z]\d{4}$/i.test(s) ? catalogNumber(s) : 0;
    const byNumber = alpha5 ? all.find(r => r.catnr === alpha5) : undefined;
    if (byNumber) return byNumber;
    const norm = (x: string) => x.toUpperCase().replace(/[\s_-]+/g, '');
    const k = norm(s);
    return all.find(r => norm(r.name) === k) ?? all.find(r => norm(r.name).startsWith(k)) ?? all.find(r => norm(r.name).includes(k));
  }

  /** Store sets that are new or newer. Returns how many changed. */
  upsert(sets: ReturnType<typeof parseTle>, source: string): { added: number; updated: number; old: number } {
    const db = this.bbs.store.db;
    const get = db.prepare('SELECT epoch, name FROM satellites WHERE catnr = ?');
    const put = db.prepare(`INSERT INTO satellites (catnr, name, line1, line2, epoch, source, updated) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(catnr) DO UPDATE SET name = excluded.name, line1 = excluded.line1, line2 = excluded.line2, epoch = excluded.epoch, source = excluded.source, updated = excluded.updated`);
    const r = { added: 0, updated: 0, old: 0 };
    const cut = Date.now() - this.cfg.dropAfterDays * 86400_000;
    for (const s of sets) {
      if (s.epoch < cut) { r.old++; continue; }
      const cur = get.get(s.catnr) as { epoch: number; name: string } | undefined;
      if (cur && cur.epoch >= s.epoch) { r.old++; continue; }
      // keep a real name over SAT-12345 from a bulletin that had none
      const name = /^SAT-\d+$/.test(s.name) && cur ? cur.name : s.name;
      put.run(s.catnr, name, s.line1, s.line2, s.epoch, source, Date.now());
      if (cur) r.updated++; else r.added++;
    }
    return r;
  }

  /** Drop elements that are too old to be of use. */
  purge(): number {
    const cut = Date.now() - this.cfg.dropAfterDays * 86400_000;
    return Number(this.bbs.store.db.prepare('DELETE FROM satellites WHERE epoch < ?').run(cut).changes);
  }

  /** The sysop's notes, such as frequencies. */
  setNotes(catnr: number, notes: string) { this.bbs.store.db.prepare('UPDATE satellites SET notes = ? WHERE catnr = ?').run(notes.slice(0, 4000), catnr); }
  /** Take one off the list. */
  remove(catnr: number) { this.bbs.store.db.prepare('DELETE FROM satellites WHERE catnr = ?').run(catnr); }

  /** Fetch the elements from the internet when it is time (`force` = now). Gives a text for the console. */
  async fetchCelestrak(force = false): Promise<string> {
    const g = this.cfg.celestrakGroup.trim();
    if (!this.cfg.enabled || !g) return 'CelesTrak is off';
    if (!force && (Date.now() < this.retryAt || Date.now() - this.lastFetch < this.cfg.updateHours * 3600_000)) return 'not due';
    // also keeps a second one from starting while this one runs
    this.retryAt = Date.now() + 30 * 60_000;
    const url = `https://celestrak.org/NORAD/elements/gp.php?GROUP=${encodeURIComponent(g)}&FORMAT=tle`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { 'user-agent': 'FBB-NG satellite update' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const sets = parseTle(await res.text());
      const r = this.upsert(sets, `CelesTrak ${g}`);
      const p = this.purge();
      this.lastFetch = Date.now();
      this.retryAt = 0;
      const msg = `CelesTrak ${g}: ${sets.length} sets, ${r.added} new, ${r.updated} updated${p ? `, ${p} too old dropped` : ''}`;
      bus.info('sat', msg);
      return msg;
    } catch (e) {
      bus.warn('sat', `CelesTrak update failed: ${(e as Error).message}`);
      return `failed: ${(e as Error).message}`;
    }
  }

  /** Every hour: see if it is time. */
  tick() { if (this.cfg.enabled) void this.fetchCelestrak(); }

  /** Every new message: keps bulletins and REQKEP requests. */
  onMessage(msg: Message) {
    if (!this.cfg.enabled) return;
    if (msg.type === 'P' && msg.to_call === REQKEP && this.bbs.isLocal(msg.at_bbs)) { if (this.cfg.reqkep) this.reqkep(msg); return; }
    if (!this.cfg.fromBulletins || msg.type !== 'B') return;
    if (!KEPS_TO.test(msg.to_call) && !/kep|element|tle\b/i.test(msg.subject)) return;
    const sets = parseTle(msg.body);
    if (!sets.length) return;
    const r = this.upsert(sets, `bulletin #${msg.num} from ${msg.from_call}`);
    bus.info('sat', `#${msg.num} ${msg.from_call} > ${msg.to_call}: ${sets.length} two-line sets, ${r.added} new, ${r.updated} updated, ${r.old} not newer`);
  }

  /** Answer a letter to REQKEP. */
  private reqkep(msg: Message) {
    this.bbs.store.setStatus(msg.num, 'K');
    const want = msg.subject.trim();
    const rows = !want || /^ALL$/i.test(want) ? this.list() : want.split(/[\s,]+/).map(w => this.find(w)).filter((r): r is SatRow => !!r);
    const uniq = [...new Map(rows.map(r => [r.catnr, r])).values()];
    const body = uniq.length
      ? [`Keplerian elements from ${this.bbs.call} (NASA two-line format)`, '', ...uniq.flatMap(r => [r.name, r.line1, r.line2])].join('\n')
      : `No satellite matches "${want}". Send SP REQKEP @ ${this.bbs.mailCall} with ALL, or names, as the title.\nKnown: ${this.list().map(r => r.name).join(', ')}`;
    this.bbs.post({ type: 'P', from: this.bbs.mailCall, to: msg.from_call, at: msg.source ? originBbs(msg.headers) || '' : '', subject: `REQKEP: ${uniq.length} satellite${uniq.length === 1 ? '' : 's'}`, body });
    bus.info('server', `REQKEP for ${msg.from_call}: ${uniq.length} sets`);
  }
}
