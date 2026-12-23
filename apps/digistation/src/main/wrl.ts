/**
 * File Name wrl.ts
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
 * Purpose : Logs contacts to World Radio League.
 *
 * World Radio League (worldradioleague.com) logging through its Developer API
 * (https://api.worldradioleague.com/v1, key from WRL → Integrations → Developer API).
 * One contact per request, ADIF field names in camelCase; a QSO already there comes back as
 * 409 DUPLICATE_CONTACT, so sending again can never log it twice.
 */
import type { Ft8Qso } from '../shared/types';
import { bandOf } from './adif';

export const WRL_API = process.env.DIGISTATION_WRL_API || 'https://api.worldradioleague.com';
const PROGRAM = 'DigiStation';

/** An answer of World Radio League's server. */
interface WrlReply { data?: any; error?: { code?: string; message?: string; existingContactId?: string } | null; meta?: { warnings?: string[] } }

/** One request; told to slow down (429), it waits and tries once more. */
async function call(key: string, method: string, path: string, body?: unknown, retry = true): Promise<{ status: number; j: WrlReply }> {
  const r = await fetch(WRL_API + path, {
    method,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'user-agent': PROGRAM },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (r.status === 429 && retry) {
    const wait = Math.min(60, Number(r.headers.get('retry-after')) || 5);
    await new Promise(res => setTimeout(res, wait * 1000));
    return call(key, method, path, body, false);
  }
  const j = await r.json().catch(() => ({})) as WrlReply;
  return { status: r.status, j };
}

const why = (status: number, j: WrlReply) => j.error?.message || j.error?.code || `HTTP ${status}`;

/** Check a key: what it may do and where QSOs will go, in a sentence for the user. */
export async function wrlWhoAmI(key: string, logbookId?: string): Promise<string> {
  const { status, j } = await call(key, 'GET', '/v1/me');
  if (status !== 200) throw new Error(status === 401 ? 'WRL does not accept that API key' : why(status, j));
  const d = j.data ?? {};
  const scopes: string[] = Array.isArray(d.scopes) ? d.scopes : [];
  if (scopes.length && !scopes.some(x => /write|contacts/i.test(x))) throw new Error(`the key can't log contacts (scopes: ${scopes.join(', ')})`);
  const env = d.environment === 'test' ? ' (a TEST key: contacts go to the WRL test system)' : '';
  if (logbookId) return `Key works${env}; QSOs go to logbook ${logbookId}.`;
  const lb = d.defaultLogbook ?? {};
  if (!lb.logbookId) throw new Error('the key works, but the account has several logbooks and no default: pick a default in WRL, or put a logbook id here');
  return `Key works${env}; QSOs go to your default logbook.`;
}

/** The JSON WRL takes for one contact. */
export function wrlContact(q: Ft8Qso, logbookId?: string): Record<string, unknown> {
  const band = bandOf(q.freqHz);
  const c: Record<string, unknown> = {
    programId: PROGRAM,
    call: q.call.toUpperCase(),
    timestamp: new Date(q.timeOn).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    freq: Number((q.freqHz / 1e6).toFixed(6)),
    band,
    // WRL keeps one field: FT4 as FT4, not MFSK + submode; Olivia, THOR, DominoEX, MT63, Throb, FSQ, IFKP, NAVTEX and the Hell variants without their speed
    mode: q.mode.startsWith('OLIVIA') ? 'OLIVIA' : q.mode.startsWith('CONTESTIA') ? 'CONTESTI' : /^THOR(\d+|-M|\d+X\d)$/.test(q.mode) ? 'THOR' : /^DOM(\d+|-M)$/.test(q.mode) ? 'DOMINO' : /^MT63/.test(q.mode) ? 'MT63' : /^THROBX?\d$/.test(q.mode) ? 'THRB' : /^(HELL|SLOWHELL|HELLX5|HELLX9|FSKHELL|HFSK|HELL80)$/.test(q.mode) ? 'HELL' : /^MFSK\d+L?$/.test(q.mode) || q.mode === 'FSQ' || q.mode === 'IFKP' ? 'MFSK' : q.mode === 'NAVTEX' || q.mode === 'SITORB' ? 'TOR' : q.mode,
    stationCallsign: q.myCall || undefined,
    rstSent: q.rstSent || undefined,
    rstRcvd: q.rstRcvd || undefined,
    gridsquare: q.grid || undefined,
    myGridsquare: q.myGrid || undefined,
    name: q.name || undefined,
    qth: q.qth || undefined,
    notes: q.notes || undefined,
    logbookId: logbookId || undefined,
  };
  for (const k of Object.keys(c)) if (c[k] === undefined) delete c[k];
  return c;
}

/** Log one QSO. Resolves "logged" or "already there"; rejects with WRL's reason. */
export async function wrlLog(key: string, q: Ft8Qso, logbookId?: string): Promise<'logged' | 'already there'> {
  if (!bandOf(q.freqHz)) throw new Error(`${(q.freqHz / 1e6).toFixed(3)} MHz is not in a ham band WRL knows`);
  const { status, j } = await call(key, 'POST', '/v1/contacts', wrlContact(q, logbookId));
  if (status === 200 || status === 201) return 'logged';
  if (status === 409 && j.error?.code === 'DUPLICATE_CONTACT') return 'already there';
  if (status === 401) throw new Error('WRL does not accept the API key (Settings → Logging)');
  if (status === 422 && j.error?.code === 'LOGBOOK_REQUIRED') throw new Error('WRL: this account has several logbooks and no default; put a logbook id in Settings → Logging');
  throw new Error(`WRL: ${why(status, j)}`);
}
