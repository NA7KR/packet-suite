/**
 * File Name lotwlog.ts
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
 * Purpose : Downloads the user's own LoTW log.
 *
 * The user's own log from LoTW (lotwreport.adi): every QSO they uploaded, from any program, and which of them are
 * confirmed. The decode list uses it to colour stations worked before and confirmed, on the same band and mode.
 * The login is the user's LoTW website login; ARRL's report interface takes it in the query string, over HTTPS.
 */
import fs from 'node:fs';
import { bandOf } from './adif';

export const LOTW_REPORT = process.env.DIGISTATION_LOTW_REPORT || 'https://lotw.arrl.org/lotwuser/lotwreport.adi';

/** ADIF text → records of upper-case field names → values (the field lengths are honoured, so values may hold spaces). */
export function parseAdif(text: string): Record<string, string>[] { return [...adifRecords(text)]; }

/** The records one by one, so a long log can be read in slices. */
export function* adifRecords(text: string): Generator<Record<string, string>> {
  const eoh = text.search(/<eoh>/i);
  let i = eoh >= 0 ? eoh + 5 : 0;
  let rec: Record<string, string> = {};
  const tag = /<([A-Za-z0-9_]+)(?::(\d+)(?::[A-Za-z])?)?>/g;
  tag.lastIndex = i;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    const name = m[1].toUpperCase();
    if (name === 'EOR') { if (Object.keys(rec).length) yield rec; rec = {}; continue; }
    if (!m[2]) continue;
    const len = Number(m[2]);
    const at = m.index + m[0].length;
    rec[name] = text.slice(at, at + len).trim();
    tag.lastIndex = at + len;
  }
}

/** A log's QSOs for the worked-before index, read in slices so a big log never holds everything else up. */
export async function readAdifQsos(text: string, lotwReport = false): Promise<LogQso[]> {
  const out: LogQso[] = [];
  let n = 0;
  for (const r of adifRecords(text)) {
    const q = logQso(r, lotwReport);
    if (q) out.push(q);
    if (++n % 2000 === 0) await new Promise<void>(res => setImmediate(res));
  }
  return out;
}

/** The mode a QSO counts under: FT4 and Q65 are logged as MFSK with a submode. */
export function qsoMode(mode?: string, submode?: string): string {
  const m = (mode ?? '').toUpperCase(), s = (submode ?? '').toUpperCase();
  return m === 'MFSK' && s ? s : m;
}

/** One QSO as the worked-before index needs it, whichever log it is from. */
export interface LogQso { call: string; band: string; mode: string; confirmed: boolean; state?: string; grid?: string; county?: string }

/**
 * One ADIF record as the worked-before list needs it; undefined if it lacks the call, band or mode. Confirmed means
 * confirmed in LoTW: LOTW_QSL_RCVD in a logger's ADIF, QSL_RCVD in LoTW's own report (lotwReport).
 */
export function logQso(r: Record<string, string>, lotwReport = false): LogQso | undefined {
  const call = r.CALL?.toUpperCase();
  const band = (r.BAND || (r.FREQ ? bandOf(Number(r.FREQ) * 1e6) : '')).toLowerCase();
  const mode = qsoMode(r.MODE, r.SUBMODE);
  if (!call || !band || !mode) return undefined;
  return {
    call, band, mode,
    confirmed: /^[YV]$/i.test((lotwReport ? r.QSL_RCVD : r.LOTW_QSL_RCVD) ?? ''),
    state: r.STATE?.toUpperCase() || undefined,
    grid: r.GRIDSQUARE?.toUpperCase().slice(0, 4) || undefined,
    ...(r.CNTY ? { county: r.CNTY } : {}),
  };
}

/** One QSO's identity, so a later download replaces the earlier copy of it */
const qsoKey = (r: Record<string, string>) =>
  [r.CALL, r.BAND, r.MODE, r.SUBMODE, r.QSO_DATE, (r.TIME_ON ?? '').slice(0, 4)].map(x => (x ?? '').toUpperCase()).join('|');

/** Records back to ADIF, with our own header: when to ask LoTW from next time */
export function writeAdif(records: Record<string, string>[], since: string): string {
  const f = (k: string, v: string) => `<${k}:${v.length}>${v}`;
  return `DigiStation copy of my LoTW log\n${f('APP_DIGISTATION_SINCE', since)}\n<EOH>\n`
    + records.map(r => Object.entries(r).map(([k, v]) => f(k, v)).join(' ') + ' <EOR>\n').join('');
}

/** "2026-12-17 08:30:00" in UTC: a day before now, so nothing at the edge is missed */
const sinceNow = (now = Date.now()) => new Date(now - 86_400_000).toISOString().slice(0, 19).replace('T', ' ');

/**
 * My LoTW log into `file`; returns how many QSOs it holds. The first time it is the whole log (LoTW can take many
 * minutes for a big one); after that only QSOs and confirmations since the last time, merged into the copy.
 */
export async function downloadLotwLog(user: string, password: string, file: string, agent = 'DigiStation'): Promise<number> {
  /** Asks LoTW's report page. LoTW says errors in a web page with status 200, so the ADIF header is checked for. */
  const get = async (p: Record<string, string>) => {
    const q = new URLSearchParams({ login: user, password, qso_query: '1', qso_qsldetail: 'yes', qso_withown: 'yes', ...p });
    const r = await fetch(`${LOTW_REPORT}?${q}`, { headers: { 'user-agent': agent }, signal: AbortSignal.timeout(3600_000) });
    if (!r.ok) throw new Error(`LoTW answered HTTP ${r.status}`);
    const text = await r.text();
    if (!/<eoh>/i.test(text)) {
      throw new Error(/password|login|incorrect|invalid/i.test(text) ? 'LoTW did not accept the user name or password' : 'LoTW sent no log');
    }
    return parseAdif(text);
  };
  let old = '';
  try { old = fs.readFileSync(file, 'utf8'); } catch { /* the first time */ }
  const since = /<APP_DIGISTATION_SINCE:\d+>([0-9: -]{10,19})/i.exec(old)?.[1];
  const started = sinceNow();
  let records: Record<string, string>[];
  if (!since) {
    records = await get({ qso_qsl: 'no', qso_qsorxsince: '1900-01-01' });
  } else {
    const merged = new Map(parseAdif(old).map(r => [qsoKey(r), r]));
    for (const r of await get({ qso_qsl: 'no', qso_qsorxsince: since })) merged.set(qsoKey(r), { ...merged.get(qsoKey(r)), ...r });
    for (const r of await get({ qso_qsl: 'yes', qso_qslsince: since })) merged.set(qsoKey(r), { ...merged.get(qsoKey(r)), ...r });
    records = [...merged.values()];
  }
  fs.writeFileSync(file + '.part', writeAdif(records, started), 'utf8');
  fs.renameSync(file + '.part', file);
  return records.length;
}
