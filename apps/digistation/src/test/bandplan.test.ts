/**
 * File Name bandplan.test.ts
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
 * Purpose : Tests band plans, usual frequencies and the range check.
 *
 * The countries' bands, the modes' usual frequencies, and the check of what goes on the air.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COUNTRIES, checkRange, choices, findCountry, keyboardNow, onAir, sidebandAt, voiceNow, wsjtNow, type ModeNow } from '../shared/bandplan';
import { FREEDV_MODES, MODE_FAMILIES, type KeyboardMode, type RttySettings } from '../shared/types';
import { MODES } from '../shared/modes';
import { bandOf, readDial } from '../shared/bands';
import { RTTY_DEFAULTS } from '../main/rttyengine';
import { keyboardSignal } from '../main/signal';

const C = (code: string) => findCountry(code)!;
/** A keyboard mode with these settings, as the frequency bar gets it. */
const now = (mode: KeyboardMode, p: Partial<RttySettings> = {}): ModeNow => {
  const s = { ...RTTY_DEFAULTS, ...p, mode };
  return keyboardNow(mode, s, keyboardSignal(s));
};
const dials = (m: ModeNow, code?: string) => choices(m, code ? C(code) : undefined).map(x => x.dialHz);
const keyboard = MODE_FAMILIES.filter(f => f.modes.length).map(f => f.modes[0] as KeyboardMode);

test('bands: six countries, each with its segments in order and apart', () => {
  assert.deepEqual(COUNTRIES.map(c => c.code), ['US', 'CA', 'MX', 'GB', 'DE', 'FR']);
  for (const c of COUNTRIES) c.segments.forEach(([a, b], i) => {
    assert.ok(a < b, `${c.code} ${a}`);
    if (i) assert.ok(c.segments[i - 1][1] <= a, `${c.code} ${a} overlaps the one before`);
  });
  assert.equal(findCountry('ZZ'), undefined);
  assert.equal(findCountry(undefined), undefined);
});

test('bands: the whole signal counts, not the dial', () => {
  const s = { mid: 1500, width: 50 };
  assert.deepEqual(onAir(14_074_000, 'USB', s), [14_075_475, 14_075_525]);
  assert.deepEqual(onAir(7_171_000, 'LSB', { mid: 1750, width: 1200 }), [7_168_650, 7_169_850]);
  // dial in the band, signal above it; and the other way round
  assert.equal(checkRange(C('US'), 'data', 14_149_000, 'USB', s).ok, false);
  assert.equal(checkRange(C('GB'), 'data', 6_999_000, 'USB', s).ok, true);
  // half of the signal out
  assert.equal(checkRange(C('GB'), 'data', 7_198_500, 'USB', { mid: 1500, width: 500 }).ok, false);
  // across two parts that touch
  assert.equal(checkRange(C('US'), 'cw', 7_125_000 - 700, 'USB', { mid: 700, width: 100 }).ok, true);
});

test('bands: what is sent matters in the USA, and the width where there is a limit', () => {
  const us = C('US');
  const voice = { mid: 1500, width: 2400 };
  assert.match(checkRange(us, 'phone', 14_100_000, 'USB', voice).text, /voice not allowed/);
  assert.match(checkRange(us, 'data', 14_230_000, 'USB', voice).text, /data not allowed/);
  assert.equal(checkRange(us, 'phone', 5_403_500, 'USB', voice).ok, true, '60 m channel');
  assert.match(checkRange(us, 'image', 5_403_500, 'USB', voice).text, /pictures not allowed/);
  assert.match(checkRange(C('DE'), 'data', 10_141_000, 'USB', { mid: 1500, width: 1000 }).text, /too wide/);
  assert.equal(checkRange(C('DE'), 'data', 10_141_000, 'USB', { mid: 1500, width: 500 }).ok, true);
});

test('bands: the countries differ, in the EU too', () => {
  const s = { mid: 1500, width: 50 };
  const ok = (code: string, dial: number) => checkRange(C(code), 'data', dial, 'USB', s).ok;
  assert.deepEqual(['GB', 'DE', 'FR'].map(c => ok(c, 1_860_000)), [true, true, false], '160 m');
  assert.deepEqual(['US', 'GB', 'DE', 'FR'].map(c => ok(c, 5_357_000)), [true, false, true, true], 'FT8 on 60 m: at 1500 Hz it is above the UK segment');
  assert.deepEqual(['US', 'GB', 'DE', 'FR'].map(c => ok(c, 70_100_000)), [false, true, false, false], '4 m');
});

test('usual frequencies: all of them in range for their country, in every mode', () => {
  for (const c of COUNTRIES) {
    for (const m of [...keyboard.map(k => now(k)), ...MODES.map(x => wsjtNow(x.id)), ...FREEDV_MODES.map(x => voiceNow(x.id))]) {
      for (const x of choices(m, c)) assert.ok(checkRange(c, m.kind, x.dialHz, x.sb, m.signal).ok, `${c.code} ${m.name} ${x.dialHz}`);
    }
  }
});

test('usual frequencies: every keyboard mode has one in each country, on 20 m for those that send', () => {
  for (const k of keyboard) for (const c of COUNTRIES) {
    const list = choices(now(k), c);
    assert.ok(list.length, `${k} in ${c.name}`);
    if (now(k).kind !== 'rx' && k !== 'FSQ') assert.ok(list.some(x => x.band === '20m'), `${k} 20 m in ${c.name}`);
  }
});

test('usual frequencies: none lands on FT8, but for the two on 17 m that say so', () => {
  const ft8 = wsjtNow('FT8').usual.map(u => u.dial * 1000);
  for (const k of keyboard) {
    const m = now(k);
    if (m.kind === 'rx') continue;
    for (const x of choices(m)) {
      const [lo, hi] = onAir(x.dialHz, x.sb, m.signal);
      const hit = ft8.some(d => hi > d + 250 && lo < d + 2800);
      assert.equal(hit, x.note?.includes('FT8') ?? false, `${k} ${x.dialHz}`);
    }
  }
});

test('usual frequencies: no other WSJT-X mode is sent to FT8\'s', () => {
  const ft8 = wsjtNow('FT8').usual.map(u => u.dial);
  for (const m of MODES.filter(x => x.id !== 'FT8')) assert.deepEqual(wsjtNow(m.id).usual.filter(u => ft8.includes(u.dial)), [], m.id);
  assert.deepEqual(choices(wsjtNow('FST4'), findCountry('US')).map(x => x.band), ['2200m', '630m', '160m']);
  assert.deepEqual(choices(wsjtNow('Q65'), findCountry('DE')).map(x => x.dialHz), [50_275_000, 50_211_000, 144_180_000, 144_116_000, 432_065_000, 1_296_065_000]);
  assert.deepEqual(choices(wsjtNow('JT4')), []);
  assert.match(wsjtNow('JT4').note ?? '', /microwave/);
});

test('usual frequencies: the dial follows our own audio frequency', () => {
  // Olivia's 14.0715 is meant with the signal at 1500 Hz: at 1000 Hz the dial goes 500 Hz up
  assert.ok(dials(now('OLIVIA', { oliviaHz: 1500 }), 'US').includes(14_071_500));
  assert.ok(dials(now('OLIVIA', { oliviaHz: 1000 }), 'US').includes(14_072_000));
  // RTTY on LSB: the dial is above the signal, on USB below it
  assert.ok(dials(now('RTTY', { sideband: 'LSB' }), 'US').includes(14_083_000 + 2210));
  assert.ok(dials(now('RTTY', { sideband: 'USB' }), 'US').includes(14_083_000 - 2210));
  // CW: its tone on 14.060
  assert.ok(dials(now('CW', { cwHz: 700 }), 'US').includes(14_059_300));
  // NAVTEX 518 kHz is dial 517 with fldigi's 1000 Hz; WEFAX is 1.9 kHz under the published frequency
  assert.deepEqual(dials(now('NAVTEX'), 'US'), [517_000, 489_000]);
  assert.ok(dials(now('WEFAX')).includes(7_878_100));
});

test('usual frequencies: by region and by country', () => {
  assert.ok(dials(now('PSK31'), 'US').includes(7_070_000) && !dials(now('PSK31'), 'US').includes(7_040_000));
  assert.ok(dials(now('PSK31'), 'FR').includes(7_040_000) && !dials(now('PSK31'), 'FR').includes(7_070_000));
  assert.ok(!choices(now('OLIVIA'), C('US')).some(x => x.band === '60m'));
  assert.ok(choices(now('OLIVIA'), C('GB')).some(x => x.band === '60m'));
  // no country: everything
  assert.ok(choices(now('PSK31')).length > choices(now('PSK31'), C('US')).length);
  // a very wide mode has no place on 30 m in Germany
  assert.ok(!choices(now('PSK1000'), C('DE')).some(x => x.band === '30m'));
});

test('sideband: pictures and voice on LSB below 10 MHz but for 60 m, data on USB', () => {
  assert.equal(sidebandAt(now('SSTV'), 7_171_000), 'LSB');
  assert.equal(sidebandAt(now('SSTV'), 14_230_000), 'USB');
  assert.equal(sidebandAt(voiceNow('RADE'), 5_403_500), 'USB');
  assert.equal(sidebandAt(voiceNow('M17'), 144_875_000), 'FM');
  assert.equal(sidebandAt(now('PSK31'), 7_070_000), 'USB');
  for (const m of [now('SSTV'), voiceNow('RADE')]) for (const x of choices(m)) assert.equal(sidebandAt(m, x.dialHz), x.sb, `${m.name} ${x.dialHz}`);
});

test('a typed dial frequency: MHz or kHz, on an amateur band', () => {
  assert.deepEqual(['14.090', '14,090', '14090', ' 14.09 MHz', '14090.5 kHz', '3567', '50.313', '144.174', '432.174', '10368.2'].map(readDial),
    [14_090_000, 14_090_000, 14_090_000, 14_090_000, 14_090_500, 3_567_000, 50_313_000, 144_174_000, 432_174_000, 10_368_200_000]);
  assert.deepEqual(['', 'abc', '0', '-7', '12.5', '9000000'].map(readDial), Array(6).fill(undefined));
  assert.equal(bandOf(14_090_000), '20m');
});
