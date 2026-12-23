/**
 * File Name county.test.ts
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
 * Purpose : Tests the US county list.
 *
 * US counties: the list made from a small ZIP laid out as the FCC's, the names logs use, and the decode list's C column.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import type { Ft8Decode } from '../shared/types';
import { addCountries, countryOf, usPlace } from '../main/country';
import { B4Index } from '../main/b4index';
import { logQso } from '../main/lotwlog';
import { buildCountyList, CountyList, countyNamed } from '../main/county';

/** a ZIP file of deflated entries, with an extra field before the data as some ZIP programs write */
function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [], dir: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'latin1'), data = zlib.deflateRawSync(raw), n = Buffer.from(name), extra = Buffer.alloc(9);
    const l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt16LE(n.length, 26); l.writeUInt16LE(extra.length, 28);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(zlib.crc32(raw), 16); c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(l, n, extra, data); dir.push(c, n);
    at += 30 + n.length + extra.length + data.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}

const hd = (id: number, call: string, status = 'A') => `HD|${id}|000||${call}|${status}|HA|01/01/2020`;
const en = (id: number, call: string, town: string, state: string, zipCode: string) => `EN|${id}|||${call}|L|L1|Example||||||||1 Example St|${town}|${state}|${zipCode}|||000`;

const LIST = {
  'AM.dat': 'AM|1|not needed\n'.repeat(5000),
  'EN.dat': [en(1, 'W1AW', 'Newington', 'CT', '061111400'), en(2, 'K1ABC', 'Boston', 'MA', '02110'), en(3, 'K1ABC', 'Boston', 'MA', '02110'),
    en(4, 'W9XYZ', 'Chicago', 'IL', '60601'), en(5, 'N0CALL', 'NEWINGTON ', 'CT', '06131'), en(6, 'KP4ABC', 'San Juan', 'PR', '00901'),
    en(7, 'K3ABC', 'Baltimore', 'MD', '21201')].join('\r\n') + '\r\n',
  'HD.dat': [hd(1, 'W1AW'), hd(2, 'K1ABC', 'C'), hd(3, 'K1ABC'), hd(4, 'W9XYZ', 'E'), hd(5, 'N0CALL'), hd(6, 'KP4ABC'), hd(7, 'K3ABC')].join('\r\n') + '\r\n',
};

/** A web server with this file, that can send parts of it. */
async function serve(body: Buffer, fn: (url: string, sent: () => number) => Promise<void>, ranges = true) {
  let sent = 0;
  const srv = http.createServer((req, res) => {
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    const from = r?.[1] ? Number(r[1]) : Math.max(0, body.length - Number(r?.[2]));
    const to = r?.[1] ? Math.min(body.length - 1, Number(r[2])) : body.length - 1;
    const out = ranges ? body.subarray(from, to + 1) : body;
    sent += out.length;
    res.writeHead(ranges ? 206 : 200, { 'last-modified': 'Sun, 13 Dec 2026 14:10:12 GMT', ...(ranges ? { 'content-range': `bytes ${from}-${to}/${body.length}` } : {}) });
    res.end(out);
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/l_amat.zip`, () => sent); } finally { srv.close(); srv.closeAllConnections(); }
}

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ds-county-')), 'us-county.dat');

test('US county list: made from the FCC list, only licences in force, no names kept', async () => {
  const file = tmp();
  await serve(zip(LIST), async url => {
    const pct: number[] = [];
    assert.equal(await buildCountyList(file, p => pct.push(p), 'test', url, 1), 4);
    assert.equal(pct.at(-1), 100);
  });
  const list = CountyList.read(file);
  assert.equal(list.date, '2026-12-13');
  assert.deepEqual(list.of('W1AW'), { state: 'CT', name: 'Hartford' });
  assert.deepEqual(list.of('k1abc'), { state: 'MA', name: 'Suffolk' });
  assert.equal(list.of('W9XYZ'), undefined);                              // expired
  assert.deepEqual(list.of('N0CALL'), { state: 'CT', name: 'Hartford' }); // a PO box ZIP code: the town's county
  assert.deepEqual(list.of('K3ABC'), { state: 'MD', name: 'Baltimore City' });
  assert.equal(list.of('KP4ABC'), undefined);                             // Puerto Rico: not in the county awards
  assert.equal(list.of('W1AW/7'), undefined);                             // away from home
  assert.equal(list.of('G4ABC'), undefined);
  assert.ok(!/Example|Newington/i.test(fs.readFileSync(file, 'latin1')));
});

test('US county list: a wrong, damaged or unsupported download leaves the old list alone', async () => {
  const file = tmp();
  fs.writeFileSync(file, 'old');
  const good = zip(LIST);
  const bad = Buffer.from(good);
  bad.writeUInt32LE(123, bad.lastIndexOf('EN.dat') - 46 + 16); // another checksum than the contents
  await serve(bad, url => assert.rejects(buildCountyList(file, undefined, 'test', url, 1), /damaged/));
  await serve(good, url => assert.rejects(buildCountyList(file, undefined, 'test', url), /does not look like the FCC/));
  await serve(good, url => assert.rejects(buildCountyList(file, undefined, 'test', url, 1), /answered 200/), false);
  await serve(Buffer.from('<html>busy</html>'), url => assert.rejects(buildCountyList(file, undefined, 'test', url, 1), /not a ZIP/));
  assert.equal(fs.readFileSync(file, 'utf8'), 'old');
});

test('county names as logs write them', () => {
  const n = (t: string, st?: string) => { const c = countyNamed(t, st); return c && `${c.state},${c.name}`; };
  assert.equal(n('CT,Hartford'), 'CT,Hartford');
  assert.equal(n('HARTFORD', 'CT'), 'CT,Hartford');
  assert.equal(n('MD,Saint Marys'), "MD,St. Mary's");
  assert.equal(n('LA,Orleans Parish'), 'LA,Orleans');
  assert.equal(n('MD,Baltimore'), 'MD,Baltimore');
  assert.equal(n('MD,Baltimore City'), 'MD,Baltimore City');
  assert.equal(n('VA,Alexandria City'), 'VA,Alexandria');
  assert.equal(n('NM,Dona Ana'), 'NM,Doña Ana');
  assert.equal(n('NV,Carson City'), 'NV,Carson City');
  assert.equal(n('Hartford'), undefined);
  assert.equal(n('CT,Nowhere'), undefined);
});

test('decode list: the C column, the state on a state line, and a new county', async () => {
  const homes: Record<string, { state: string; name: string }> = {
    W1AW: { state: 'CT', name: 'Hartford' }, K1ABC: { state: 'CT', name: 'Hartford' }, K2ABC: { state: 'NJ', name: 'Sussex' }, N1ABC: { state: 'MA', name: 'Suffolk' },
  };
  const countyOf = (c: string) => homes[c];
  const index = new B4Index(c => countryOf(c), (c, g) => usPlace(c, g, countyOf));
  const log = (r: Record<string, string>) => logQso({ BAND: '20m', MODE: 'FT8', ...r })!;
  await index.replace('own', [log({ CALL: 'W1AW' })]);                                   // no county in the log: the licence's
  await index.replace('lotw', [log({ CALL: 'K9DXA', STATE: 'MA', CNTY: 'MA,Suffolk', LOTW_QSL_RCVD: 'Y' })]);
  assert.equal(index.level('cnty', 'CT,Hartford', '20m', 'FT8'), 1);
  assert.equal(index.level('cnty', 'CT,Hartford', '40m', 'FT8'), 0);
  assert.equal(index.level('cnty', 'MA,Suffolk', '20m', 'FT8'), 2);
  index.add('own', [log({ CALL: 'K2ABC', STATE: 'FL' })]);                               // worked while in Florida: not their home county
  assert.equal(index.level('cnty', 'NJ,Sussex', '20m', 'FT8'), 0);

  const dec = (msg: string): Ft8Decode => ({ slot: 0, utc: '120000', snr: -10, dt: 0.1, freq: 1200, msg, mode: 'FT8', doubtful: false });
  const d = [dec('CQ K1ABC FN31'), dec('CQ K2ABC FN20'), dec('CQ N1ABC EM12'), dec('W1AW N1ABC -10'), dec('CQ G4ABC IO91'), dec('CQ W9XYZ EN52')];
  addCountries(d, { b4: (k, key, mode) => index.level(k, key, '20m', mode), wanted: { county: true }, countyOf });
  assert.equal(d[0].county, 'Hartford, CT'); assert.equal(d[0].b4?.c, 1); assert.equal(d[0].dx, 'new');
  assert.equal(d[1].state, 'NJ');                        // FN20 is PA-NJ-NY: the licence says which
  assert.equal(d[1].b4?.c, 0); assert.equal(d[1].dxWhy, 'New county (Sussex, NJ)'); assert.equal(d[1].dx, 'wanted');
  assert.equal(d[2].state, 'TX'); assert.equal(d[2].county, undefined); assert.equal(d[2].b4?.c, undefined); // in Texas now
  assert.equal(d[3].county, 'Suffolk, MA'); assert.equal(d[3].b4?.c, 2);                 // no grid in the message
  assert.equal(d[4].b4?.c, undefined);
  assert.equal(d[5].state, 'IL'); assert.equal(d[5].county, undefined);                  // not in the list: as before
});
