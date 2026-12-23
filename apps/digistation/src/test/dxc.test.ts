/**
 * File Name dxc.test.ts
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
 * Purpose : Tests reading spots and the watch list.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSpotLine, enrich, cleanWatch, callMatches, countries, Watch } from '../main/dxc/spots';

const NOW = Date.UTC(2026, 11, 1, 20, 30);

test('spot lines from DXSpider, AR-Cluster, CC Cluster and DXCluster-NG', () => {
  assert.deepEqual(parseSpotLine('DX de W1AW:      14025.3  VP8LP        up 1                          2018Z FN31', NOW),
    { time: Date.UTC(2026, 11, 1, 20, 18), freq: 14025.3, call: 'VP8LP', comment: 'up 1', spotter: 'W1AW' });
  assert.deepEqual(parseSpotLine('DX de K7EK-#:     7022.0  3Y0K         CW 23 dB 28 WPM CQ              2359Z\x07\x07', NOW),
    { time: Date.UTC(2026, 10, 30, 23, 59), freq: 7022, call: '3Y0K', comment: 'CW 23 dB 28 WPM CQ', spotter: 'K7EK' }, 'skimmer, yesterday');
  assert.deepEqual(parseSpotLine('DX de EA4RKC:   145500.0  EA4ZZ                                         2030Z', NOW)?.comment, '');
  assert.deepEqual(parseSpotLine('  14025.3  VP8LP        1-Dec-2026 2018Z up 1                     <W1AW>', NOW),
    { time: Date.UTC(2026, 11, 1, 20, 18), freq: 14025.3, call: 'VP8LP', comment: 'up 1', spotter: 'W1AW' });
  assert.equal(parseSpotLine('N0CALL de N0DXC-2  1-Dec-2026 2030Z dxspider >', NOW), null);
  assert.equal(parseSpotLine('WWV de W0MU <18>:   SFI=150, A=5, K=1, No Storms', NOW), null);
});

test('spots get country, flag, band and mode; the watch list marks them', () => {
  const ws: Watch[] = [
    { id: 'a', kind: 'country', value: 'VP8', bands: ['20m'], modes: ['CW'], email: true, push: true, active: true, changed: 0 },
    { id: 'b', kind: 'call', value: '3Y0*', bands: [], modes: [], email: true, push: true, active: true, changed: 0 },
    { id: 'c', kind: 'call', value: 'VP8LP', bands: [], modes: [], email: true, push: true, active: false, changed: 0 },
  ];
  const vp8 = countries().find(c => c.name === 'Falkland Islands')!;
  ws[0].value = vp8.prefix;
  const s = enrich({ time: NOW, freq: 14025.3, call: 'VP8LP', comment: 'up 1', spotter: 'W1AW' }, ws);
  assert.deepEqual([s.country, s.cont, s.band, s.mode, s.spotterFlag, s.hits], ['Falkland Islands', 'SA', '20m', 'CW', 'us', ['a']]);
  assert.ok(s.flag);
  assert.deepEqual(enrich({ time: NOW, freq: 14250, call: 'VP8LP', comment: '', spotter: 'W1AW' }, ws).hits, [], 'SSB is not CW; paused watch ignored');
  assert.deepEqual(enrich({ time: NOW, freq: 7022, call: '3Y0K', comment: '', spotter: 'K7EK' }, ws).hits, ['b']);
  assert.ok(callMatches('3B8XX,3Y0K', '3Y0K/P'));
});

test('watch entries are checked like DXCluster-NG checks them', () => {
  assert.deepEqual(cleanWatch({ kind: 'call', value: ' k1abc, w9xyz ', bands: '40m 20m bogus', modes: ['cw', 'ssb', 'x'], email: 'no' }),
    { kind: 'call', value: 'K1ABC,W9XYZ', bands: ['40m', '20m'], modes: ['CW', 'SSB'], email: false, push: true, active: true });
  assert.deepEqual(cleanWatch({ kind: 'country', value: 'NOPE' }), { error: 'Unknown country.' });
  assert.deepEqual(cleanWatch({ kind: 'grid', value: 'CN84' }), { error: 'Choose a country or type a call.' });
});
