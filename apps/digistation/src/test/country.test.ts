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
// The sending station's country and flag on FT8 / WSPR decodes (cty.dat, as the DX cluster windows).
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

test('FT8 decodes: colours from the log, and distance from my grid', () => {
  // worked: K (USA) on 20m and any band; G4ABC on 40m only (so England on 40m, not 20m); band = 20m
  const log = new Set(['call|W1AW|20m', 'call|W1AW|*', 'ctry|UNITED STATES|20m', 'ctry|UNITED STATES|*', 'call|G4ABC|40m', 'call|G4ABC|*', 'ctry|ENGLAND|40m', 'ctry|ENGLAND|*']);
  const worked = (kind: 'call' | 'ctry', key: string, any: boolean) => log.has(`${kind}|${key.toUpperCase()}|${any ? '*' : '20m'}`);
  const d = [dec('CQ W1AW FN31'), dec('CQ K9DXA EN51'), dec('W1AW G4ABC IO91'), dec('W1AW JA1XYZ PM95'), dec('CQ G4ABC'), dec('W1AW <...> RR73')];
  addCountries(d, { worked, myGrid: 'CN84', miles: true });
  assert.equal(d[0].dx, 'worked');            // W1AW on 20m
  assert.equal(d[1].dx, undefined);           // new call, but USA worked on 20m: no colour
  assert.equal(d[2].dx, 'new-country-band');  // England worked, not on 20m
  assert.equal(d[3].dx, 'new-country');       // Japan never worked
  assert.match(d[1].dist ?? '', /^1[5-9]\d\d mi$/, `CN84 to EN51: ${d[1].dist}`);
  assert.equal(d[4].dist, undefined);         // no grid in the message
  assert.equal(d[5].dx, undefined);
  const km = [dec('CQ K9DXA EN51')];
  addCountries(km, { myGrid: 'CN84', miles: false });
  assert.match(km[0].dist ?? '', /^\d{4} km$/);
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
