/**
 * File Name stats.test.ts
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
 * Part of : Tests
 * Purpose : The Stats page.
 *
 * Stats page from the node's own SQLite database: buckets, totals, top lists, web logins counted,
 * the per-user list only for the sysop, and the MySQL password never sent back to the browser.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../db';
import { bucketsFor } from '../stats';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.DXC_QUIET = '1';

test('bucket labels for each range', () => {
  const now = Date.UTC(2026, 10, 21, 19, 30);
  const d = bucketsFor('day', now);
  assert.equal(d.keys.length, 24);
  assert.equal(d.keys[23], '2026-11-21 19');
  assert.equal(d.keys[0], '2026-11-20 20');
  assert.equal(bucketsFor('week', now).keys.join(','), '2026-11-15,2026-11-16,2026-11-17,2026-11-18,2026-11-19,2026-11-20,2026-11-21');
  const y = bucketsFor('year', now);
  assert.equal(y.keys[0], '2025-12');
  assert.equal(y.keys[11], '2026-11');
  assert.deepEqual(bucketsFor('years', now, 2024).keys, ['2024', '2025', '2026']);
});

const WEB = testPorts();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dxcstats-'));
const cfg = defaultConfig();
cfg.node.call = 'AA7AL-2';
cfg.node.sysopCall = 'AA7AL';
cfg.telnet.enabled = false;
cfg.web = { enabled: true, bind: '127.0.0.1', port: WEB, trustProxy: [] };
cfg.mysql = { enabled: false, host: 'db.invalid', port: 3306, user: 'dx', password: 'secret-pw', database: 'dxcluster' };
fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
const N = boot(dir);
after(() => { N.web?.close(); N.archive.stop(); N.node.store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Sign in to the web console; gives back the cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie')?.split(';')[0] ?? '';
  return (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-dxc': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() }));
}

test('stats from SQLite: spots, countries, bands, modes, logins', async () => {
  await new Promise(r => setTimeout(r, 300));
  const st = N.node.store;
  st.ensureUser('K7USR');
  st.updateUser('K7USR', { password: Store.hashPassword('user-pass-1') });
  st.updateUser('AA7AL', { password: Store.hashPassword('sysop-pass-1'), priv: 9 });
  const now = Date.now();
  const add = (call: string, freq: number, comment: string, ago: number, spotter = 'W1AAA') =>
    st.addSpot({ freq, call, time: now - ago, comment, spotter, origin: 'X', ip: '' });
  add('VP8LP', 14025, '', 60_000);
  add('VP8LP', 14074, 'FT8', 120_000, 'W1BBB');
  add('JA1ABC', 21250, 'ssb', 3 * 3600_000);
  add('DL1XYZ', 7025, '', 3 * 86400_000);        // in week, not in day
  add('VK2ABC', 14200, '', 200 * 86400_000);     // only in year / years
  const id = st.logConnect('K7USR', 'telnet', '10.0.0.5');
  st.logDisconnect(id);
  st.logConnect('NA7KR-5', 'node', '10.0.0.6');  // node links are not logins

  const u = await signIn('K7USR', 'user-pass-1');
  const day = (await u('GET', '/api/stats?range=day')).body;
  assert.equal(day.source, 'sqlite');
  assert.equal(day.buckets.length, 24);
  assert.equal(day.totals.spots, 3);
  assert.equal(day.totals.dx, 2);
  assert.equal(day.totals.spotters, 2);
  assert.equal(day.totals.countries, 2);
  assert.equal(day.buckets.reduce((a: number, b: any) => a + b.spots, 0), 3);
  assert.deepEqual(day.bands.map((b: any) => b.k).sort(), ['15m', '20m']);
  assert.ok(day.modes.some((m: any) => m.k === 'FT8') && day.modes.some((m: any) => m.k === 'CW'));
  assert.equal(day.countries[0].n, 2);
  assert.match(day.countries[0].name, /Falkland/);
  assert.equal(day.dxCalls[0].k, 'VP8LP');
  // a USA call is "United States", not the first country whose name contains a K
  st.addSpot({ freq: 14030, call: 'KM7W', time: now - 30_000, comment: '', spotter: 'W1AAA', origin: 'X', ip: '' });
  assert.ok((await u('GET', '/api/stats?range=week')).body.countries.some((c: any) => c.k === 'K' && c.name === 'United States'));
  // a telnet login plus this web sign-in; the node link is not counted
  assert.equal(day.totals.logins, 2);
  assert.deepEqual(day.loginsByKind.map((k: any) => k.k).sort(), ['telnet', 'web']);
  assert.equal(day.users, undefined, 'per-user list is for the sysop');
  assert.equal((await u('GET', '/api/stats?range=week')).body.totals.spots, 5);
  const year = (await u('GET', '/api/stats?range=year')).body;
  assert.equal(year.totals.spots, 6);
  assert.equal(year.buckets.length, 12);
  assert.equal((await u('GET', '/api/stats?range=bogus')).status, 400);
  assert.equal((await u('GET', '/api/mysql/status')).status, 403);

  const s = await signIn('AA7AL', 'sysop-pass-1');
  const sd = (await s('GET', '/api/stats?range=day')).body;
  assert.ok(sd.users.some((x: any) => x.k === 'K7USR'));
  assert.equal(sd.archive.enabled, false);
  // the MySQL password is masked, and saving the mask keeps it
  const c = (await s('GET', '/api/config')).body;
  assert.notEqual(c.mysql.password, 'secret-pw');
  assert.equal((await s('PUT', '/api/config', c)).status, 200);
  assert.equal(N.node.cfg.mysql.password, 'secret-pw');
  assert.match((await s('POST', '/api/mysql/test', { ...c.mysql, host: '127.0.0.1', port: 1 })).body.result, /^Failed/);
});

test('map: home is the user locator, else the node; spots carry a position and a time window', async () => {
  const u = await signIn('K7USR', 'user-pass-1');
  let home = (await u('GET', '/api/home')).body;
  assert.equal(home.own, false);
  assert.equal(home.call, 'AA7AL-2');
  N.node.store.updateUser('K7USR', { qra: 'JO01aa' });
  home = (await u('GET', '/api/home')).body;
  assert.equal(home.own, true);
  assert.equal(home.loc, 'JO01aa');
  assert.ok(Math.abs(home.lat - 51) < 1 && Math.abs(home.lon - 0) < 2, JSON.stringify(home));
  const spots = (await u('GET', '/api/spots?minutes=60&limit=50')).body as any[];
  assert.ok(spots.length > 0);
  for (const s of spots) assert.ok(s.time >= Date.now() - 3600_000 - 5000);
  const vp8 = spots.find(s => s.call === 'VP8LP');
  assert.ok(vp8 && typeof vp8.lat === 'number' && typeof vp8.lon === 'number' && vp8.lat < -40, JSON.stringify(vp8));
  const w = await fetch(`http://127.0.0.1:${WEB}/world.json`);
  assert.equal(w.status, 200);
  assert.ok(((await w.json()) as any).rings.length > 200);
});

test('behind a trusted proxy: lockout is per visitor (X-Forwarded-For), cookie Secure on https', async () => {
  N.node.cfg.web.trustProxy = ['127.0.0.1'];
  const login = (password: string, ip: string) => fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `9.9.9.9, ${ip}`, 'x-forwarded-proto': 'https' }, body: JSON.stringify({ call: 'K7USR', password }) });
  for (let i = 0; i < 5; i++) assert.equal((await login('wrong', '203.0.113.7')).status, 401);
  assert.equal((await login('user-pass-1', '203.0.113.7')).status, 429);
  const ok = await login('user-pass-1', '198.51.100.20');
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie') ?? '', /; Secure/);
  N.node.cfg.web.trustProxy = [];
});
