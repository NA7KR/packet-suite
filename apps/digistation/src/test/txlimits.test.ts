/**
 * File Name txlimits.test.ts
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
 * Purpose : Tests the two limits on calling: a number of calls by hand, a time for Auto and the WSPR beacon.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ft8Tx } from '../main/ft8tx';
import { DEFAULT_AUTO } from '../shared/modes';
import type { DigiMode, Ft8Decode } from '../shared/types';

const T0 = Date.UTC(2026, 10, 17, 12, 0, 0), P = 15_000;
const heard = (msg: string, slot: number) => ({ msg, slot: T0 + slot * P, snr: -10, freq: 1200, dt: 0.1 }) as Ft8Decode;

/** A transmitter with its own clock: at(n) begins period n. */
function station(o: { calls?: number; min?: number; mode?: DigiMode; period?: number } = {}) {
  let now = T0 + 50; // as at(0)
  const sent: string[] = [], errors: string[] = [], per = (o.period ?? 15) * 1000;
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => 'ft8code', jt9: () => 'jt9', rig: () => null, rigLabel: () => 'test',
    encode: async m => ({ tones: [0], decoded: m, kind: '' }),
    play: async () => undefined, stopPlay: () => undefined, level: () => 0.3,
    stopCalls: () => o.calls ?? 10, autoStopMin: () => o.min ?? 60,
    autoLog: () => true, dialHz: () => 14_074_000, log: async () => 'log', now: () => now,
    auto: () => ({ ...DEFAULT_AUTO, skipWorked: false, maxCalls: 2 }), mode: () => o.mode ?? 'FT8', period: () => o.period ?? 15, wspr: () => ({ dbm: 37, pct: 100 }),
  });
  let on = false;
  tx.on('state', s => { if (s.transmitting && !on) sent.push(s.lastSent!); on = s.transmitting; });
  tx.on('error', e => errors.push(e));
  return {
    tx, sent, errors,
    async at(n: number) {
      now = T0 + n * per + 50;
      (tx as unknown as { tick(): void }).tick();
      for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
    },
  };
}

test('Call CQ by hand stops after 10 calls, and not before the answer to the last one could be heard', async () => {
  const s = station();
  s.tx.callCq();
  for (let n = 0; n < 20; n++) await s.at(n);
  assert.equal(s.sent.length, 10);
  assert.equal(s.tx.state().enabled, true, 'still listening for an answer to the tenth call');
  for (let n = 20; n < 40; n++) await s.at(n);
  assert.equal(s.sent.length, 10);
  assert.equal(s.tx.state().enabled, false);
  assert.deepEqual(s.errors, ['Stopped calling: no answer to 10 calls']);
  s.tx.callCq(); // again by hand: ten more
  for (let n = 40; n < 80; n++) await s.at(n);
  assert.equal(s.sent.length, 20);
});

test('an answer to the last call is worked, with its own full number of calls', async () => {
  const s = station({ calls: 3 });
  s.tx.callCq();
  for (let n = 0; n < 6; n++) await s.at(n);
  assert.equal(s.sent.length, 3);
  s.tx.onDecodes([heard('NA7KR W1AW FN31', 5)]);
  for (let n = 6; n < 20; n++) await s.at(n);
  assert.deepEqual(s.sent.slice(3), Array(3).fill('W1AW NA7KR -10'));
  assert.equal(s.tx.state().enabled, false);
});

test('the limits can be changed, and 0 is no limit', async () => {
  const two = station({ calls: 2 });
  two.tx.callCq();
  for (let n = 0; n < 12; n++) await two.at(n);
  assert.equal(two.sent.length, 2);
  const none = station({ calls: 0, min: 0 });
  none.tx.callCq();
  for (let n = 0; n < 100; n++) await none.at(n);
  assert.equal(none.sent.length, 50);
  none.tx.setAuto({ cq: true });
  for (let n = 100; n < 600; n++) await none.at(n);
  assert.equal(none.tx.state().autoCq, true);
});

test('Auto CQ goes on for 60 minutes without an answer; an answer starts the time again', async () => {
  const s = station();
  s.tx.setAuto({ cq: true });
  for (let n = 0; n <= 240; n++) await s.at(n); // 60 minutes
  assert.ok(s.sent.length >= 120, `${s.sent.length} calls`);
  assert.equal(s.tx.state().autoCq, true);
  await s.at(241);
  assert.deepEqual([s.tx.state().autoCq, s.tx.state().enabled], [false, false]);
  assert.deepEqual(s.errors, ['Auto CQ / Auto Call turned off: no answer in 60 minutes']);

  const a = station();
  a.tx.setAuto({ cq: true });
  for (let n = 0; n < 200; n++) await a.at(n);
  a.tx.onDecodes([heard('NA7KR W1AW FN31', 199)]);
  for (let n = 200; n < 430; n++) await a.at(n);
  assert.equal(a.tx.state().autoCq, true, 'counts from the answer');
  for (let n = 430; n < 445; n++) await a.at(n);
  assert.equal(a.tx.state().autoCq, false);
});

test('Auto Call: always another station to call is no answer, so the time still ends it', async () => {
  const s = station({ min: 10 });
  s.tx.setAuto({ call: true });
  for (let n = 0; n < 60; n++) {
    await s.at(n);
    if (n % 2 === 0) s.tx.onDecodes([heard(`CQ K${n % 10}A${String.fromCharCode(65 + n % 26)}${String.fromCharCode(65 + n / 4)} FN42`, n)]);
  }
  assert.ok(new Set(s.sent).size > 5, 'called several stations');
  assert.equal(s.tx.state().autoCall, false);
  assert.ok(s.sent.length <= 21, `${s.sent.length} calls in 10 minutes`);
});

test('Auto Call that hears nobody stops on time too', async () => {
  const s = station({ min: 10 });
  s.tx.setAuto({ call: true });
  for (let n = 0; n <= 40; n++) await s.at(n);
  assert.equal(s.tx.state().autoCall, true);
  await s.at(41);
  assert.equal(s.tx.state().autoCall, false);
});

test('Auto switched off in a QSO: the QSO goes on by hand with its full number of calls', async () => {
  const s = station({ calls: 3 });
  s.tx.setAuto({ cq: true });
  for (let n = 0; n < 40; n++) await s.at(n);
  s.tx.onDecodes([heard('NA7KR W1AW FN31', 39)]);
  s.tx.setAuto({ cq: false });
  const was = s.sent.length;
  for (let n = 40; n < 60; n++) await s.at(n);
  assert.equal(s.sent.length - was, 3);
});

test('a WSPR beacon is not stopped by the number of calls, only by the time', async () => {
  const s = station({ mode: 'WSPR', period: 120, calls: 2, min: 60 });
  s.tx.enable(true);
  for (let n = 0; n <= 30; n++) await s.at(n);
  assert.ok(s.sent.length > 10, `${s.sent.length} beacons`);
  assert.equal(s.tx.state().enabled, true);
  for (let n = 31; n < 34; n++) await s.at(n);
  assert.equal(s.tx.state().enabled, false);
  assert.deepEqual(s.errors, ['WSPR beacon stopped after 60 minutes']);
});
