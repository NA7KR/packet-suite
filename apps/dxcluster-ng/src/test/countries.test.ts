/**
 * File Name countries.test.ts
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
 * Purpose : The country filters.
 *
 * Spot country filters: the spotter's and the DX's country come from the same lookup as the flags shown, the
 * API narrows spots by either or both, and each user's choice is kept.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cty } from '../prefix';
import { flagOf } from '../flags';
import { spotCountries, cleanCountries, countryMatch, countryList } from '../countries';
import { compile } from '../filter';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

cty.load(path.join(__dirname, '..', '..', 'data-default', 'cty.dat'));

test('spot countries come from the lookup the flags use', () => {
  const c = spotCountries({ call: '3D2AG', spotter: 'W1AW' });
  assert.equal(c.dx?.prefix, '3D2');
  assert.equal(c.dx?.name, 'Fiji');
  assert.equal(c.spotter?.prefix, 'K');
  assert.equal(flagOf(c.spotter?.prefix), 'us');
  // skimmer spotters ("DK9IP-#") and SSIDs are dropped before the lookup, for flag and filter alike
  assert.equal(spotCountries({ call: 'K1ABC', spotter: 'DK9IP-#' }).spotter?.prefix, 'DL');
  assert.equal(spotCountries({ call: 'K1ABC', spotter: 'VE7CC-1' }).spotter?.prefix, 'VE');
  assert.equal(cty.lookup('DK9IP-#')?.name, cty.lookup('DK9IP')?.name);
  // portable calls: the prefix part decides, as in the Country column
  assert.equal(spotCountries({ call: 'DL/G4ABC' }).dx?.prefix, 'DL');
  assert.equal(spotCountries({ call: 'KH6XX' }).dx?.prefix, 'KH6');
  assert.equal(spotCountries({ call: 'K1ABC', spotter: '' }).spotter, null);
});

test('a country filter matches on primary prefix; empty lets everything through', () => {
  const spot = (call: string, spotter: string) => {
    const c = spotCountries({ call, spotter });
    return { pfx: c.dx?.prefix ?? '', spotterPfx: c.spotter?.prefix ?? '' };
  };
  const fiji = spot('3D2AG', 'W1AW'), fijiFromJa = spot('3D2AG', 'JA1XYZ'), usa = spot('K1ABC', 'W1AW'), hawaii = spot('KH6XX', 'N0CALL');
  assert.ok(countryMatch({}, fiji));
  assert.ok(countryMatch({ dx: [], spotter: [] }, fiji));
  assert.ok(countryMatch({ dx: ['3D2'] }, fiji));
  assert.ok(!countryMatch({ dx: ['3D2'] }, usa));
  assert.ok(countryMatch({ spotter: ['K'] }, usa));
  assert.ok(!countryMatch({ spotter: ['K'] }, fijiFromJa));
  // both together: USA spotters AND Fiji DX
  assert.ok(countryMatch({ dx: ['3D2'], spotter: ['K'] }, fiji));
  assert.ok(!countryMatch({ dx: ['3D2'], spotter: ['K'] }, fijiFromJa));
  assert.ok(!countryMatch({ dx: ['3D2'], spotter: ['K'] }, usa));
  // several countries in one filter = any of them; Hawaii is its own entity
  assert.ok(countryMatch({ dx: ['K', 'KH6'] }, hawaii));
  assert.ok(!countryMatch({ dx: ['K'] }, hawaii));
  // a spot with no known country never matches a set filter
  assert.ok(!countryMatch({ dx: ['K'] }, { pfx: '', spotterPfx: 'K' }));
});

test('country lists from a request are cleaned against cty.dat', () => {
  assert.deepEqual(cleanCountries(['k', '3d2', 'K', 'NOPE', '']), ['K', '3D2']);
  assert.deepEqual(cleanCountries('VP8/H, it9'), ['VP8/H', 'IT9']);
  assert.deepEqual(cleanCountries(undefined), []);
  assert.deepEqual(cleanCountries({ x: 1 }), []);
});

test('the picker list holds every entity the Country column can show', () => {
  const list = countryList();
  assert.equal(list.length, cty.entities.length);
  assert.equal(new Set(list.map(c => c.prefix)).size, list.length, 'primary prefixes are unique');
  const names = list.map(c => c.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
  assert.equal(list.find(c => c.prefix === 'IT9')?.wae, true, 'Sicily is WAE-only but a spot can show it');
  assert.equal(list.find(c => c.prefix === '3D2')?.flag, 'fj');
  // every country a spot can come out as is in the list
  for (const call of ['IT9ABC', 'GM/S', 'K1ABC', '3D2AG', 'VP8/H', '4U1VIC']) {
    const p = cty.lookup(call)?.prefix;
    if (p) assert.ok(list.some(c => c.prefix === p), `${call} → ${p} is in the list`);
  }
});

test('telnet by_dxcc agrees with the web filter for skimmer spotters', () => {
  const p = compile('by_dxcc DL');
  assert.ok(p({ call: 'K1ABC', by: 'DK9IP-#', freq: 14025 } as any));
  assert.ok(!p({ call: 'K1ABC', by: 'W1AW', freq: 14025 } as any));
  const both = compile('by_dxcc K and call_dxcc 3D2');
  assert.ok(both({ call: '3D2AG', by: 'W1AW', freq: 14074 } as any));
  assert.ok(!both({ call: '3D2AG', by: 'JA1XYZ', freq: 14074 } as any));
  assert.ok(!both({ call: 'K1ABC', by: 'W1AW', freq: 14074 } as any));
});

// ---------------------------------------------------------------- the web API

process.env.DXC_QUIET = '1';
const PORT = testPorts();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dxcctyf-'));
const cfg = defaultConfig();
cfg.node.call = 'AA7WB-2';
cfg.node.sysopCall = 'AA7WB';
cfg.telnet.enabled = false;
cfg.web = { enabled: true, bind: '127.0.0.1', port: PORT, trustProxy: [] };
fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
const N = boot(dir);
after(() => { N.web?.close(); N.node.store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the spots API filters by spotter and DX country, and the choice is kept per user', async () => {
  await new Promise(r => setTimeout(r, 300));
  const pw = fs.readFileSync(path.join(dir, 'INITIAL-SYSOP-PASSWORD.txt'), 'utf8').match(/password: (\S+)/)![1];
  const login = await fetch(`http://127.0.0.1:${PORT}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call: 'AA7WB', password: pw }) });
  const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
  const call = (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${PORT}${p}`, {
    method: m, headers: { cookie, 'x-dxc': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() as any }));

  const st = N.node.store, now = Date.now();
  const add = (call: string, spotter: string, i: number, freq = 14074, comment = 'FT8') =>
    st.addSpot({ freq, call, time: now - i * 1000, comment, spotter, origin: 'AA7WB-2', ip: '' });
  add('3D2AG', 'W1AW', 1);
  add('3D2AG', 'JA1XYZ', 2);
  add('K1ABC', 'W1AW', 3);
  add('K1ABC', 'DK9IP-#', 4, 14025, '22 dB 25 WPM CQ');
  // a rare one far back, behind more than one page of other spots
  for (let i = 0; i < 6000; i++) add('G4ABC', 'F5XYZ', 10 + i);
  add('3D2AG', 'VE7CC', 7000);

  const calls = (rows: any[]) => rows.map(r => `${r.call}<${r.spotter}`);
  let r = await call('GET', '/api/spots?dxcc=3D2&limit=10');
  assert.deepEqual(calls(r.body), ['3D2AG<W1AW', '3D2AG<JA1XYZ', '3D2AG<VE7CC']);
  r = await call('GET', '/api/spots?spotterDxcc=K&limit=10');
  assert.deepEqual(calls(r.body), ['3D2AG<W1AW', 'K1ABC<W1AW']);
  r = await call('GET', '/api/spots?spotterDxcc=K&dxcc=3D2');
  assert.deepEqual(calls(r.body), ['3D2AG<W1AW']);
  r = await call('GET', '/api/spots?spotterDxcc=DL');
  assert.deepEqual(calls(r.body), ['K1ABC<DK9IP-#']);
  // each row's filter field agrees with the flag shown
  assert.equal(r.body[0].spotterPfx, 'DL');
  assert.equal(r.body[0].spotterFlag, 'de');
  r = await call('GET', '/api/spots?spotterDxcc=K,VE&dxcc=3D2');
  assert.deepEqual(calls(r.body), ['3D2AG<W1AW', '3D2AG<VE7CC']);
  // with modes as well, and nothing chosen = everything
  r = await call('GET', '/api/spots?dxcc=K&modes=CW');
  assert.deepEqual(calls(r.body), ['K1ABC<DK9IP-#']);
  r = await call('GET', '/api/spots?limit=3&dxcc=');
  assert.equal(r.body.length, 3);

  // remembered per user; unknown prefixes are dropped
  r = await call('POST', '/api/prefs', { dxcc: ['3d2', 'BOGUS'], spotterDxcc: ['K'] });
  assert.equal(r.status, 200);
  r = await call('GET', '/api/prefs');
  assert.deepEqual(r.body.dxcc, ['3D2']);
  assert.deepEqual(r.body.spotterDxcc, ['K']);
  // saving bands alone keeps the countries
  await call('POST', '/api/prefs', { bands: ['20m'] });
  r = await call('GET', '/api/prefs');
  assert.deepEqual(r.body.dxcc, ['3D2']);

  r = await call('GET', '/api/countries?all=1');
  assert.ok(r.body.some((c: any) => c.prefix === 'IT9' && c.wae));
  assert.ok(r.body.some((c: any) => c.prefix === '3D2' && c.name === 'Fiji' && c.flag === 'fj'));
  r = await call('GET', '/api/countries');
  assert.ok(!r.body.some((c: any) => c.prefix === 'IT9'), 'the watch list keeps its DXCC-only list');
});
