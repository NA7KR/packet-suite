/**
 * File Name waterfall.test.ts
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
 * Part of : Tests
 * Purpose : The waterfall's sums, palette files and settings.
 *
 * Reading WSJT-X's palette and settings files, right and wrong ones; which frequency is where when a part is shown; gain, zero
 * and flattening; and that what a page sends as palettes is checked before it is saved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WF_BIN_HZ, WF_COLS, WF_FLOOR, WF_MAX_HZ, WF_PER_DB, MAX_OWN_PALETTES, axisTicks, cleanPalettes, cleanRange, cleanView, flattenBy, hzToX, levelScale, noiseSlope,
  paletteName, paletteOf, paletteTable, parsePal, parseWsjtxIni, pixelColumns, rowToPixels, wfDefaults, wsjtxPaletteNames, xToHz, type Rgb,
} from '../shared/waterfall';
import { spectrumRow } from '../main/ft8';

const at = (t: Uint8ClampedArray, i: number) => [...t.subarray(i * 3, i * 3 + 3)];

test('palette file: as WSJT-X writes it, with either line end, spaces, a byte order mark', () => {
  const want = [[0, 0, 0], [0, 6, 136], [255, 51, 0]];
  assert.deepEqual(parsePal('  0;  0;  0\n  0;  6;136\n255; 51;  0\n'), want);
  assert.deepEqual(parsePal('\uFEFF0;0;0\r\n0;6;136\r\n255;51;0'), want);
  assert.deepEqual(parsePal('0;0;0\n\n0;6;136\n255;51;0\n\n'), want, 'empty lines are left out');
});

test('palette file: what is wrong is said, with the line', () => {
  const wrong: [string, RegExp][] = [
    ['', /no colours/], ['\n \n', /no colours/], ['0;0;0\n1;2', /Line 2 is not a colour/], ['1;2;3;', /Line 1 is not a colour/], ['1,2,3', /Line 1 is not a colour/],
    ['0;0;0\n0;0;256', /Line 2: .* 0 to 255/], ['-1;0;0', /Line 1: .* 0 to 255/], ['1.5;0;0', /whole numbers/], ['a;b;c', /whole numbers/], ['0x10;0;0', /whole numbers/], ['1;;3', /whole numbers/],
    ['0;0;0\n'.repeat(256), /Too many colours/], ['x'.repeat(20000), /too large/], ['PK\u0003\u0004\u0000\u0000', /Line 1/],
  ];
  for (const [text, why] of wrong) assert.throws(() => parsePal(text), why, JSON.stringify(text.slice(0, 20)));
  assert.equal(parsePal('0;0;0\n'.repeat(255)).length, 255);
});

test('palette: 256 steps between its colours, as WSJT-X makes them', () => {
  const t = paletteTable([[0, 0, 0], [100, 0, 200], [255, 255, 255]]);
  assert.equal(t.length, 768);
  assert.deepEqual(at(t, 0), [0, 0, 0]);
  assert.deepEqual(at(t, 64), [50, 0, 100]);
  assert.deepEqual(at(t, 128), [100, 0, 200]);
  assert.deepEqual(at(t, 255), [254, 253, 255]);
  assert.deepEqual(at(paletteTable([[0, 0, 0], [255, 0, 0]]), 128), [128, 0, 0]);
  assert.deepEqual(at(paletteTable([[200, 100, 0]]), 128), [100, 50, 0], 'one colour: from black to it');
  assert.equal(paletteTable(Array.from({ length: 255 }, (_, i) => [i, i, i] as Rgb)).length, 768);
});

test('palettes by name: every one of WSJT-X, the user\'s own, and DigiStation\'s for one that is gone', () => {
  const usual = paletteOf('digistation', []);
  assert.deepEqual([at(usual, 0), at(usual, 70), at(usual, 140), at(usual, 200), at(usual, 255)], [[8, 12, 28], [20, 50, 130], [6, 182, 212], [253, 224, 71], [239, 68, 68]]);
  assert.equal(wsjtxPaletteNames().length, 29);
  for (const n of wsjtxPaletteNames()) assert.notDeepEqual(paletteOf(`wsjtx:${n}`, []), usual, n);
  assert.deepEqual(at(paletteOf('wsjtx:Default', []), 32), [0, 6, 136]);
  const own = [{ name: 'A:b', colours: [[0, 0, 0], [0, 0, 0]] as Rgb[] }];
  assert.deepEqual(at(paletteOf('own:A:b', own), 200), [0, 0, 0]);
  for (const gone of ['own:x', 'wsjtx:toString', 'wsjtx:', '', 'nothing']) assert.deepEqual(paletteOf(gone, own), usual, gone);
});

test('palettes sent by a page: only what is right is kept', () => {
  const ok = { name: 'Mine', colours: [[0, 0, 0], [255, 255, 255]] };
  assert.deepEqual(cleanPalettes([ok, { ...ok }, { ...ok, extra: 1, name: ' Two.pal ' }]), [ok, { ...ok, name: 'Two' }]);
  for (const bad of [null, 'x', {}, [null], [{ name: 'x' }], [{ ...ok, name: 5 }], [{ ...ok, colours: [] }], [{ ...ok, colours: [[0, 0]] }], [{ ...ok, colours: [[0, 0, 256]] }],
    [{ ...ok, colours: [['0', 0, 0]] }], [{ ...ok, colours: [[0.5, 0, 0]] }], [{ ...ok, colours: Array(256).fill([0, 0, 0]) }]]) assert.deepEqual(cleanPalettes(bad), [], JSON.stringify(bad)?.slice(0, 60));
  assert.equal(cleanPalettes(Array.from({ length: 80 }, (_, i) => ({ ...ok, name: `p${i}` }))).length, MAX_OWN_PALETTES);
  assert.equal(paletteName('C:\\a\\My colours.PAL'), 'My colours');
  assert.equal(paletteName('.pal'), 'Palette');
  for (const n of ['a.pal.pal', 'x'.repeat(36) + '.pal more', ' b .PAL ']) assert.equal(paletteName(paletteName(n)), paletteName(n), n);
  assert.equal(paletteName('x'.repeat(90)).length, 40);
});

test('frequency and place: there and back, for the whole range and a part', () => {
  for (const v of [{ lo: 0, hi: WF_MAX_HZ }, { lo: 1000, hi: 2000 }, { lo: 1400, hi: 1600 }]) {
    assert.equal(hzToX(v.lo, v), 0);
    assert.equal(hzToX(v.hi, v), 1);
    for (let hz = v.lo; hz <= v.hi; hz += 7) assert.ok(Math.abs(xToHz(hzToX(hz, v), v) - hz) < 1e-9);
  }
  assert.equal(hzToX(1500, { lo: 1000, hi: 2000 }), 0.5);
  assert.equal(xToHz(0.25, { lo: 1000, hi: 2000 }), 1250);
  assert.ok(hzToX(900, { lo: 1000, hi: 2000 }) < 0 && hzToX(2100, { lo: 1000, hi: 2000 }) > 1, 'outside is outside');
});

test('a tone is drawn where a click finds it, at any range and width', () => {
  let seed = 1;
  const noise = () => { seed = (seed * 48271) % 2147483647; return (seed / 2147483647 - 0.5) * 400; };
  for (const hz of [700, 1500, 1503, 2215]) {
    const row = spectrumRow(Int16Array.from({ length: 4096 }, (_, i) => Math.round(200 * Math.sin((2 * Math.PI * hz * i) / 12000) + noise())));
    for (const [v, width] of [[{ lo: 0, hi: 3200 }, 1280], [{ lo: 0, hi: 3200 }, 360], [{ lo: 500, hi: 2500 }, 900], [{ lo: hz - 150, hi: hz + 150 }, 1920]] as const) {
      const px = new Float32Array(width);
      rowToPixels(row, pixelColumns(v, width), px);
      const top = Math.max(...px), hot = [...px.keys()].filter(x => px[x] === top), x = (hot[0] + hot[hot.length - 1]) / 2;
      const found = xToHz((x + 0.5) / width, v), near = Math.max(WF_BIN_HZ, (v.hi - v.lo) / width);
      assert.ok(Math.abs(found - hz) <= near, `${hz} Hz drawn at ${found.toFixed(1)} (${v.lo}-${v.hi}, ${width} px)`);
    }
  }
});

test('scale under the waterfall: round numbers in the range, not too close', () => {
  assert.deepEqual(axisTicks({ lo: 0, hi: 3200 }, 640, 80), [0, 500, 1000, 1500, 2000, 2500, 3000]);
  assert.deepEqual(axisTicks({ lo: 1430, hi: 1630 }, 1000), [1430, 1440, 1450, 1460, 1470, 1480, 1490, 1500, 1510, 1520, 1530, 1540, 1550, 1560, 1570, 1580, 1590, 1600, 1610, 1620, 1630]);
  for (const w of [0, 100, 320, 1000, 4000]) for (const v of [{ lo: 0, hi: 3200 }, { lo: 333, hi: 777 }]) {
    const t = axisTicks(v, w);
    assert.ok(t.every(f => f >= v.lo && f <= v.hi));
    if (w && t.length > 1) assert.ok(((t[1] - t[0]) / (v.hi - v.lo)) * w >= 48);
  }
});

test('a saved view: wrong or missing parts get their defaults', () => {
  const d = wfDefaults('ft8');
  for (const bad of [null, undefined, 'x', 5, [], {}, { gain: 'a', zero: NaN, avg: null, flatten: 1, lo: 'x', palette: 3, height: -Infinity }]) assert.deepEqual(cleanView(bad, 'ft8'), d);
  assert.equal(cleanView({}, 'keyboard').flatten, false);
  const v = cleanView({ gain: 99, zero: -99, avg: 0, lo: 1000, hi: 1050, height: 5000 }, 'ft8');
  assert.deepEqual([v.gain, v.zero, v.avg, v.lo, v.hi, v.height], [50, -50, 1, 1000, 1200, 600]);
  assert.deepEqual(cleanRange(2000, 1000), { lo: 1000, hi: 2000 });
  assert.deepEqual(cleanRange(3190, 9999), { lo: 3000, hi: 3200 });
});

test('gain and zero: 0 and 0 as DigiStation always drew it, more gain is more contrast', () => {
  const step = (db: number, gain: number, zero: number) => { const s = levelScale(gain, zero); return (WF_FLOOR + db * WF_PER_DB) * s.mul + s.add; };
  for (const db of [0, 5, 20]) assert.ok(Math.abs(step(db, 0, 0) - (db + 3) * 9) < 1e-9);
  assert.ok(Math.abs(step(5, 0, 20) - step(5, 0, 0) - 20) < 1e-9);
  assert.ok(step(20, 20, 0) - step(0, 20, 0) > 1.9 * (step(20, 0, 0) - step(0, 0, 0)));
});

test('flatten: a slope in the noise is taken out, a signal stays, and what the filter cut off stays dark', () => {
  const row = Float32Array.from({ length: WF_COLS }, (_, c) => WF_FLOOR + 40 - (80 * c) / WF_COLS), lift = new Float32Array(WF_COLS);
  for (let c = 500; c < 506; c++) row[c] += 60;
  flattenBy(noiseSlope(row), WF_COLS, lift);
  const flat = row.map((v, c) => v + lift[c]);
  for (const c of [100, 300, 700, 1000]) assert.ok(Math.abs(flat[c] - WF_FLOOR) < 4, `column ${c}: ${flat[c]}`);
  assert.ok(flat[502] - WF_FLOOR > 50);
  flattenBy(noiseSlope(new Float32Array(WF_COLS)), WF_COLS, lift);
  assert.ok(lift[500] < WF_FLOOR, 'no more than 12 dB');
});

test('WSJT-X.ini: the Wide Graph group only, numbers inside our limits', () => {
  const ini = '[Configuration]\r\nMyCall=N0CALL\r\nPlotGain=33\r\n\r\n[WideGraph]\r\ngeometry=@ByteArray(\\x1\\xd9)\r\nPlotZero=-7\r\nPlotGain=12\r\nBinsPerPixel=3\r\nPlotWidth=1000\r\nStartFreq=200\r\nWaterfallAvg=3\r\nWaterfallPalette=Fldigi\r\nFlatten=false\r\n[Other]\r\nPlotZero=9\r\n';
  assert.deepEqual(parseWsjtxIni(ini), { view: { gain: 12, zero: -7, avg: 4, flatten: false, lo: 200, hi: 2397, palette: 'wsjtx:Fldigi' }, skipped: [] });
  const own = parseWsjtxIni('[WideGraph]\nWaterfallPalette=User Defined\nWaterfallAvg=500\nPlotGain=x\nPlotZero=900\n');
  assert.deepEqual(own.view, { zero: 50, avg: 10 });
  assert.equal(own.skipped.length, 1);
  assert.throws(() => parseWsjtxIni('[Configuration]\nPlotZero=1\n'), /No Wide Graph settings/);
  assert.throws(() => parseWsjtxIni(''), /No Wide Graph settings/);
});
