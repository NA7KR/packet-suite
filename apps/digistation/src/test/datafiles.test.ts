/**
 * File Name datafiles.test.ts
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
 * Purpose : Tests the data file downloads.
 *
 * Country file and LoTW user list: parsing, checking, monthly download (from a local test server).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DataFiles, parseLotw, homeCall } from '../main/datafiles';
import { addCountries } from '../main/country';
import type { Ft8Decode } from '../shared/types';

const day = (d: Date) => d.toISOString().slice(0, 10);
const ago = (n: number) => day(new Date(Date.now() - n * 86400_000));

test('LoTW list: parse, home calls, age limit', () => {
  const m = parseLotw(`W1AW,${ago(10)},12:00:00\nG4ABC,${ago(400)},01:02:03\nbad line\n`);
  assert.equal(m.size, 2);
  assert.equal(homeCall('W1AW/P'), 'W1AW');
  assert.equal(homeCall('DL/G4ABC'), 'G4ABC');
  assert.equal(homeCall('KH6/W1AW/M'), 'W1AW');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-files-'));
  fs.writeFileSync(path.join(dir, 'lotw-user-activity.csv'), `W1AW,${ago(10)},12:00:00\nG4ABC,${ago(400)},01:02:03\n`);
  const files = new DataFiles(() => dir, () => false);
  assert.equal(files.isLotw('W1AW'), true);
  assert.equal(files.isLotw('w1aw/p'), true);       // portable: the home call counts
  assert.equal(files.isLotw('G4ABC'), false);       // last upload over a year ago
  assert.equal(files.isLotw('G4ABC', 500), true);
  assert.equal(files.isLotw('N1CALL'), false);
  assert.equal(files.status().lotw.users, 2);

  const dec = (msg: string): Ft8Decode => ({ slot: 0, utc: '120000', snr: -10, dt: 0.1, freq: 1200, msg, mode: 'FT8', doubtful: false });
  const d = [dec('CQ W1AW FN31'), dec('CQ G4ABC IO91')];
  addCountries(d, { lotw: c => files.isLotw(c) });
  assert.equal(d[0].lotw, true);
  assert.equal(d[1].lotw, undefined);
});

test('downloads: the county list only once an FT8 screen is used, nothing when turned off', async () => {
  let auto = true;
  const files = new DataFiles(() => fs.mkdtempSync(path.join(os.tmpdir(), 'ds-files-')), () => auto);
  const asked: string[] = [];
  files.update = async k => { asked.push(k); return ''; };
  await files.tick();
  assert.deepEqual(asked.splice(0), ['cty', 'lotw']);           // packet only: not the big one
  files.need();
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(asked.splice(0), ['cty', 'lotw', 'county']);
  auto = false;
  files.need();
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(asked, []);
});

test('downloads: a bad file is refused and the old one kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-files-'));
  const files = new DataFiles(() => dir, () => true);
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response('<html>Not found</html>', { status: 200 })) as typeof fetch;
    const r = await files.update('lotw');
    assert.match(r, /download failed .*does not look like/);
    assert.equal(fs.existsSync(files.file('lotw')), false);

    const big = Array.from({ length: 12000 }, (_, i) => `K${i}ABC,${ago(5)},00:00:00`).join('\n');
    globalThis.fetch = (async () => new Response(big, { status: 200 })) as typeof fetch;
    assert.match(await files.update('lotw'), /updated \(12,000 users\)/);
    assert.equal(files.isLotw('K5ABC'), true);

    globalThis.fetch = (async () => new Response('', { status: 503, statusText: 'Busy' })) as typeof fetch;
    assert.match(await files.update('cty'), /Country file: download failed .*503/);
    assert.equal(files.isLotw('K5ABC'), true);       // the good list is still there
  } finally {
    globalThis.fetch = realFetch;
  }
});
