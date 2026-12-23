/**
 * File Name units.test.ts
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
 * Purpose : The small parts: countries, filters, bands, PC lines, dates, locators and commands.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { cty, CountryFile } from '../prefix';
import { compile, passes } from '../filter';
import { bandOf, bandRanges } from '../bands';
import { parsePc, decHops, dupeKey, pc, decode92, encode92 } from '../protocol';
import { cldate, ztime, parseClDate, locatorToLatLon, latLonToLocator, bearingDistance, isCallsign, sunTimes, isPublicIp } from '../util';
import { resolve } from '../user/commands';
import { flagOf, FLAG_CODES } from '../flags';
import fs from 'node:fs';

cty.load(path.join(__dirname, '..', '..', 'data-default', 'cty.dat'));

test('country flags', () => {
  const flag = (c: string) => flagOf(cty.lookup(c)?.prefix);
  assert.equal(flag('K1ABC'), 'us');
  assert.equal(flag('KH6XX'), 'us', 'Hawaii gets the US flag');
  assert.equal(flag('GW4ABC'), 'gb-wls');
  assert.equal(flag('3Y0J'), 'bv');
  assert.equal(flag('DL/G4ABC'), 'de');
  assert.equal(flag('1S1A'), '', 'Spratly has no flag');
  // every entity in the shipped cty.dat has a flag, except the few with none
  const none = new Set(['1A', '1S', 'BS7']);
  const missing = cty.entities.filter(e => !flagOf(e.prefix) && !none.has(e.prefix.toUpperCase())).map(e => `${e.prefix} ${e.name}`);
  assert.deepEqual(missing, []);
  // and every flag has its picture
  const dir = path.join(__dirname, '..', '..', 'web', 'flags');
  assert.deepEqual(FLAG_CODES.filter(c => !fs.existsSync(path.join(dir, c + '.svg'))), []);
});

test('country lookup', () => {
  assert.equal(cty.lookup('K1ABC')?.name, 'United States');
  assert.equal(cty.lookup('G4ABC')?.name, 'England');
  assert.equal(cty.lookup('DL/G4ABC')?.name, 'Fed. Rep. of Germany');
  assert.equal(cty.lookup('G4ABC/P')?.name, 'England');
  assert.equal(cty.lookup('VP8LP')?.cont, 'SA');
  assert.equal(cty.lookup('KH6XX')?.name, 'Hawaii');
  assert.equal(cty.lookup('AA0Y')?.cq, 3, 'exact-call zone override (=AA0Y(3)[6])');
  assert.equal(cty.lookup('AA0Y')?.itu, 6);
  assert.equal(cty.lookup('AA0Z')?.cq, 5, 'other US calls keep the entity zone');
  assert.equal(CountryFile.countryPart('W1AW/7'), 'W7AW');
  assert.equal(CountryFile.countryPart('VE3ABC/W4'), 'W4');
});

test('bands', () => {
  assert.equal(bandOf(14025), '20m');
  assert.equal(bandOf(1830), '160m');
  assert.equal(bandOf(50313), '6m');
  assert.equal(bandOf(13000), null);
  assert.deepEqual(bandRanges('20m/cw'), [14000, 14100]);
  assert.deepEqual(bandRanges('hf'), [1800, 29999]);
  assert.ok(bandRanges('hf/cw')!.length >= 18, 'hf/cw is the CW part of every HF band');
  assert.equal(bandRanges('nonsense'), null);
});

test('filters', () => {
  const hfcw = compile('on hf/cw');
  assert.ok(hfcw({ freq: 14025 }));
  assert.ok(!hfcw({ freq: 14250 }));
  const notEu = compile('on 20m and not call_cont EU');
  assert.ok(notEu({ freq: 14200, call: 'K1ABC' }));
  assert.ok(!notEu({ freq: 14200, call: 'DL1ABC' }));
  assert.ok(compile('by_zone 3,4,5')({ by: 'NA7KR' }));
  assert.ok(compile('call VP8* or call_dxcc 3B8')({ call: '3B8XX' }));
  assert.throws(() => compile('on nowhere'));
  assert.throws(() => compile('bogus 1'));
  // slots: reject wins, accept-only means everything else is rejected
  const set = { spots: { '1': { accept: 'on hf' }, '2': { reject: 'call_cont EU' } } };
  assert.ok(passes(set, 'spots', { freq: 7020, call: 'K1ABC' }));
  assert.ok(passes(set, 'spots', { freq: 7020, call: 'G4ABC' }), 'slot 1 accepts before slot 2 rejects');
  assert.ok(!passes(set, 'spots', { freq: 144300, call: 'K1ABC' }));
  assert.ok(passes(undefined, 'spots', { freq: 1 }));
});

test('dates, locators, headings', () => {
  const t = Date.UTC(2026, 10, 20, 12, 34);
  assert.equal(cldate(t), '20-Nov-2026');
  assert.equal(ztime(t), '1234Z');
  assert.equal(parseClDate('20-Nov-2026', '1234Z'), t);
  assert.equal(parseClDate(' 5-Jan-2026', '0001'), Date.UTC(2026, 0, 5, 0, 1));
  const [lat, lon] = locatorToLatLon('CN85or')!;
  assert.ok(Math.abs(lat - 45.73) < 0.05 && Math.abs(lon + 122.79) < 0.05);
  assert.equal(latLonToLocator(lat, lon).toUpperCase(), 'CN85OR');
  const b = bearingDistance(51.5, 0, 40.7, -74);
  assert.ok(Math.abs(b.km - 5570) < 30 && Math.abs(b.bearing - 288) < 2);
  assert.ok(isCallsign('NA7KR') && isCallsign('DL/G4ABC') && isCallsign('VP8LP-2') && !isCallsign('HELLO') && !isCallsign('14025'));
  assert.ok(isPublicIp('8.8.8.8') && isPublicIp('2001:db8::1'));
  assert.ok(!isPublicIp('127.0.0.1') && !isPublicIp('192.168.10.50') && !isPublicIp('10.1.2.3') && !isPublicIp('172.20.0.1') && !isPublicIp('::1') && !isPublicIp('fd00::1') && !isPublicIp('::ffff:192.168.1.2'));
  const s = sunTimes(Date.UTC(2026, 5, 21), 51.5, 0);
  assert.ok(s.rise && s.set && s.set > s.rise);
});

test('PC sentences', () => {
  const line = 'PC11^14025.0^K1ABC^20-Nov-2026^1234Z^cq cq^G4XYZ^GB7NODE^H27^~';
  const p = parsePc(line)!;
  assert.equal(p.no, 11);
  assert.equal(p.f[2], 'K1ABC');
  assert.equal(decHops(p), 'PC11^14025.0^K1ABC^20-Nov-2026^1234Z^cq cq^G4XYZ^GB7NODE^H26^~');
  assert.equal(dupeKey(p), dupeKey(parsePc(decHops(p)!)!));
  assert.equal(decHops(parsePc('PC11^1.0^X^20-Nov-2026^1234Z^ ^Y^Z^H1^~')!), null);
  const t = Date.UTC(2026, 10, 20, 12, 34);
  assert.equal(pc[11](14025, 'K1ABC', t, 'up 2', 'NA7KR', 'NA7KR-2'), 'PC11^14025.0^K1ABC^20-Nov-2026^1234Z^up 2^NA7KR^NA7KR-2^H25^~');
  assert.equal(pc[12]('NA7KR', '*', 'a^b', false, 'NA7KR-2'), 'PC12^NA7KR^*^a~b^ ^NA7KR-2^0^H25^~');
  assert.equal(encode92('NA7KR-2', true, true, 5457), '5NA7KR-2:5457');
  // one event, one time stamp: the same sentence must go to every link
  assert.equal(pc[92]('NA7KR-2', 'A', ['', '1K1ABC'], '6732'), 'PC92^NA7KR-2^6732^A^^1K1ABC^H99^');
  assert.equal(pc[93]('NA7KR-2', '*', 'K1ABC', '*', 'hi', undefined, '6733.01'), 'PC93^NA7KR-2^6733.01^*^K1ABC^*^hi^H99^');
  assert.deepEqual(decode92('5GB7DJK:5457'), { call: 'GB7DJK', node: true, ext: false, here: true, version: 5457 });
  assert.equal(decode92('1G1TLH')?.node, false);
});

test('command names resolve like DXSpider', () => {
  assert.equal(resolve('sh/dx')?.cmd.name, 'show/dx');
  assert.equal(resolve('SH/C')?.cmd.name, 'show/configuration');
  assert.equal(resolve('set/nobeep')?.cmd.name, 'unset/beep');
  assert.equal(resolve('acc/spot')?.cmd.name, 'accept/spots');
  assert.equal(resolve('rej/ann')?.cmd.name, 'reject/announce');
  assert.equal(resolve('dx')?.cmd.name, 'dx');
  assert.equal(resolve('b')?.cmd.name, 'bye');
  assert.equal(resolve('a')?.cmd.name, 'announce');
  assert.equal(resolve('w')?.cmd.name, 'who');
  assert.equal(resolve('ann/full')?.extra, 'full');
  assert.equal(resolve('xyzzy'), null);
});
