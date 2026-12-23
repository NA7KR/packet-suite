/**
 * File Name country.test.ts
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
 * Purpose : Tests finding a country and flag.
 *
 * The sending station's country and flag on FT8 / WSPR decodes (cty.dat, as the DX cluster windows).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Ft8Decode } from '../shared/types';
import { addCountries, parseGridDat, stateOf } from '../main/country';

const dec = (msg: string, mode: Ft8Decode['mode'] = 'FT8'): Ft8Decode =>
  ({ slot: 0, utc: '120000', snr: -10, dt: 0.1, freq: 1200, msg, mode, doubtful: false });

test('FT8 decodes: the sender\'s country and flag', () => {
  const d = [dec('CQ W1AW FN31'), dec('W1AW G4ABC IO91'), dec('G4ABC JA1XYZ -12'), dec('CQ DX VK2ABC QF56'), dec('W1AW <...> RR73'), dec('TNX 73 GL'), dec('DL1ABC JO62 37', 'WSPR')];
  addCountries(d);
  assert.equal(d[0].country, 'United States'); assert.equal(d[0].flag, 'us');
  assert.equal(d[1].country, 'England');       // the sender is the second call
  assert.equal(d[2].country, 'Japan');         assert.equal(d[2].flag, 'jp');
  assert.equal(d[3].country, 'Australia');     // CQ DX VK2ABC
  assert.equal(d[4].country, undefined);       // hashed call: unknown sender
  assert.equal(d[5].country, undefined);       // free text
  assert.equal(d[6].country, 'Fed. Rep. of Germany'); // WSPR: the call comes first
});

test('FT8 decodes: colours from the log on this band and mode, and distance from my grid', () => {
  // band 20m: W1AW confirmed in FT8; K9DXA worked in FT8, not confirmed; G4ABC worked in FT4 only; USA and WA worked in FT8
  const log = new Map<string, 1 | 2>([['call|W1AW|FT8', 2], ['call|K9DXA|FT8', 1], ['call|G4ABC|FT4', 1], ['ctry|UNITED STATES|FT8', 1], ['ctry|ENGLAND|FT4', 1], ['state|WA|FT8', 1], ['state|NJ|FT8', 2], ['state|IL|FT8', 1]]);
  const b4 = (kind: string, key: string, mode: string) => log.get(`${kind}|${key.toUpperCase()}|${mode}`) ?? 0;
  const d = [dec('CQ W1AW FN31'), dec('CQ K9DXA EN51'), dec('W1AW G4ABC IO91'), dec('W1AW JA1XYZ PM95'), dec('CQ K7ABC CN87'), dec('CQ N5XYZ EM12')];
  addCountries(d, { b4, wanted: { dxcc: true, state: true }, myGrid: 'CN84', miles: true });
  // W1AW: call confirmed, USA, NJ and W1 worked → nothing new; K9DXA: call, USA, IL worked, K9 not → something new
  assert.equal(d[0].dx, 'new'); assert.deepEqual(d[0].b4, { b: 2, s: 2, cty: 1, p: 0, pfx: 'W1' });
  assert.equal(d[1].dx, 'new'); assert.equal(d[1].b4?.b, 1);
  assert.equal(d[2].dx, 'wanted');            // England worked only in FT4: new in FT8
  assert.match(d[2].dxWhy ?? '', /New country \(England\)/);
  assert.equal(d[3].dx, 'wanted');            // Japan never worked
  assert.equal(d[4].dx, 'new');               // WA worked: a new call
  assert.equal(d[4].b4?.b, 0); assert.equal(d[4].b4?.s, 1);
  assert.equal(d[5].dx, 'wanted');            // EM12 is Texas: a new state
  assert.match(d[5].dxWhy ?? '', /New state \(TX\)/);
  const plain = [dec('W1AW G4ABC IO91')];
  addCountries(plain, { b4 });               // nothing hunted: a new call is only orange
  assert.equal(plain[0].dx, 'new');
  const done = [dec('CQ W1AW FN31')];
  addCountries(done, { b4: (kind, key, mode) => (kind === 'pfx' && key === 'W1' && mode === 'FT8' ? 1 : b4(kind, key, mode)) });
  assert.equal(done[0].dx, 'done');          // everything worked: the row goes grey
  assert.match(d[1].dist ?? '', /^1[5-9]\d\d mi$/, `CN84 to EN51: ${d[1].dist}`);
  const km = [dec('CQ K9DXA EN51')];
  addCountries(km, { myGrid: 'CN84', miles: false });
  assert.match(km[0].dist ?? '', /^\d{4} km$/);
});

test('WPX prefix, as CQ WPX counts it', async () => {
  const { wpxPrefix } = await import('../main/country');
  for (const [c, p] of [['K6RAX', 'K6'], ['2E0ABC', '2E0'], ['3DA0RU', '3DA0'], ['VE3/W1AW', 'VE3'], ['W1AW/7', 'W7'], ['W1AW/P', 'W1'], ['PJ/K1ABC', 'PJ0']]) assert.equal(wpxPrefix(c), p, c);
});

test('FT8 decodes: US state from the grid square, as WSJT-X (grid.dat)', () => {
  assert.equal(stateOf('CN87'), 'WA');
  assert.equal(stateOf('cn87us'), 'WA');           // 6-character grid, lower case
  assert.equal(stateOf('FN20'), 'PA');             // on a state line (PA-NJ-NY): one state, the first
  assert.equal(stateOf('CN85'), 'OR');
  assert.equal(stateOf('CN86'), 'WA');
  assert.equal(stateOf('IO91'), undefined);        // not in the US
  assert.equal(stateOf('FN'), undefined);
  const g = parseGridDat('AA<\n\t00:XX,\n\t01:YY-ZZ>\n\nAB<\n\t05:QQ>\n');
  assert.deepEqual([...g], [['AA00', 'XX'], ['AA01', 'YY-ZZ'], ['AB05', 'QQ']]);

  const d = [dec('CQ W1AW CN87'), dec('CQ KL7ABC DM79'), dec('CQ KL7ABC BP51'), dec('CQ KH6ABC BL11'), dec('CQ G4ABC CN87'), dec('W1AW N1CALL -08'), dec('CQ KP4ABC FK68')];
  addCountries(d);
  assert.equal(d[0].state, 'WA'); assert.equal(d[0].country, 'United States');
  assert.equal(d[1].state, 'CO'); assert.equal(d[1].country, 'United States'); assert.equal(d[1].flag, 'us'); // KL7 operating from Colorado
  assert.equal(d[2].country, 'Alaska');            // KL7 at home
  assert.equal(d[3].state, 'HI'); assert.equal(d[3].country, 'Hawaii');
  assert.equal(d[4].state, undefined);             // not a US call: no state, even in a US square
  assert.equal(d[5].state, undefined);             // no grid in the message
  assert.equal(d[6].state, undefined); assert.equal(d[6].country, 'Puerto Rico');

  // a grid heard once is remembered: the station's report and 73 lines show its state and distance too
  const grids = new Map<string, string>();
  const q = [dec('CQ N1CALL FN20'), dec('W1AW N1CALL -08'), dec('W1AW N1CALL RR73'), dec('W1AW N0CALL -10')];
  addCountries(q, { grids, myGrid: 'CN87' });
  assert.deepEqual(q.map(x => x.state), ['PA', 'PA', 'PA', undefined]);
  assert.equal(q[1].dist, q[0].dist);
  assert.equal(grids.get('N1CALL'), 'FN20');
});
