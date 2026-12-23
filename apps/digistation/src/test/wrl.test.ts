/**
 * File Name wrl.test.ts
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
 * Part of : Tests – npm test
 * Purpose : Tests logging to World Radio League.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// the fields WRL's POST /v1/contacts accepts (from api.worldradioleague.com/v1/openapi.json, 2026-12-02)
const ALLOWED = new Set(['programId', 'logbookId', 'call', 'timestamp', 'freq', 'band', 'mode', 'rstSent', 'rstRcvd', 'txPwr', 'notes',
  'stationCallsign', 'myGridsquare', 'name', 'gridsquare', 'qth', 'state', 'operator', 'myActivities', 'theirActivities']);
const REQUIRED = ['programId', 'call', 'timestamp', 'freq', 'band', 'mode'];

const seen: { auth?: string; body: any }[] = [];
let mode: 'ok' | 'dup' | 'busy-once' | 'badkey' = 'ok';
const srv = http.createServer((req, res) => {
  let b = '';
  req.on('data', d => { b += d; });
  req.on('end', () => {
    const send = (code: number, j: unknown, h: Record<string, string> = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(j)); };
    if (mode === 'badkey') return send(401, { data: null, error: { code: 'UNAUTHORIZED', message: 'bad key' } });
    if (req.url === '/v1/me') return send(200, { data: { environment: 'live', scopes: ['contacts:write'], defaultLogbook: { logbookId: 'lb-1', resolution: 'sole' } }, error: null });
    seen.push({ auth: req.headers.authorization, body: JSON.parse(b || '{}') });
    if (mode === 'busy-once') { mode = 'ok'; return send(429, { error: { code: 'RATE_LIMITED' } }, { 'retry-after': '1' }); }
    if (mode === 'dup') return send(409, { data: null, error: { code: 'DUPLICATE_CONTACT', existingContactId: 'c-9' } });
    return send(201, { data: { id: 'c-1', enrichment: 'pending' }, error: null });
  });
}).listen(0, '127.0.0.1');
after(() => srv.close());

test('World Radio League: the contact, duplicates, a busy server, a bad key', async () => {
  if (!srv.listening) await new Promise(r => srv.once('listening', r));
  process.env.DIGISTATION_WRL_API = `http://127.0.0.1:${(srv.address() as any).port}`;
  const { wrlLog, wrlWhoAmI, wrlContact } = await import('../main/wrl');
  const q = { call: 'k1abc', mode: 'RTTY' as const, freqHz: 14_082_000, rstSent: '599', rstRcvd: '579', name: 'Bob', qth: 'Boston',
    notes: 'NAQP', timeOn: Date.UTC(2026, 11, 2, 15, 4, 30, 123), timeOff: 0, myCall: 'NA7KR', myGrid: 'CN84lv' };
  const c = wrlContact(q);
  for (const k of Object.keys(c)) assert.ok(ALLOWED.has(k), `WRL would reject field ${k}`);
  for (const k of REQUIRED) assert.ok(k in c, `missing ${k}`);
  assert.deepEqual([c.call, c.timestamp, c.freq, c.band, c.mode, c.programId], ['K1ABC', '2026-12-02T15:04:30Z', 14.082, '20m', 'RTTY', 'DigiStation']);

  assert.match(await wrlWhoAmI('wrl_live_x'), /default logbook/);
  assert.equal(await wrlLog('wrl_live_x', q), 'logged');
  assert.equal(seen.at(-1)!.auth, 'Bearer wrl_live_x');
  mode = 'dup';
  assert.equal(await wrlLog('wrl_live_x', q), 'already there');
  mode = 'busy-once';
  assert.equal(await wrlLog('wrl_live_x', q), 'logged', 'waits Retry-After and tries again');
  mode = 'badkey';
  await assert.rejects(wrlLog('wrl_live_x', q), /API key/);
  await assert.rejects(wrlLog('wrl_live_x', { ...q, freqHz: 13_000_000 }), /not in a ham band/);
});
