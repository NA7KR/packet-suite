/**
 * File Name autoalc.test.ts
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
 * Purpose : Tests Auto ALC against a simulated radio, on a simulated clock.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { AutoAlc, ALC_MAX, CLIMB, MAX_LEVEL, MIN_LEVEL, SETTLE_MS } from '../main/autoalc';

/** A radio whose ALC lifts from the audio level `knee` on. The audio takes `delay` ms to get there. */
function bench(o: { level: number; knee?: number; alc?: (heard: number, t: number) => number | null; live?: boolean; queue?: number; every?: number }) {
  const s = { t: 1_000_000, on: true, sending: false, level: o.level, band: '20m', swrHigh: false, knee: o.knee ?? 0.2 };
  const sets: { t: number; level: number }[] = [], notices: string[] = [], shows: string[] = [];
  /** what reaches the radio: the level as it was a while ago */
  let line: { t: number; level: number }[] = [{ t: 0, level: o.level }];
  const live = o.live ?? true, delay = 200 + (o.queue ?? 0);
  const a = new AutoAlc({
    on: () => s.on, sending: () => s.sending, level: () => s.level, band: () => s.band, swrHigh: () => s.swrHigh, now: () => s.t,
    set: g => { s.level = g; sets.push({ t: s.t, level: g }); line.push({ t: s.t + delay, level: g }); },
    show: (state, text) => shows.push(`${state} ${text}`), notice: n => notices.push(n),
  });
  const heard = () => line.filter(x => x.t <= s.t).at(-1)!.level;
  const meter = o.alc ?? ((g: number) => g <= s.knee ? 0 : Math.min(100, Math.round((g / s.knee - 1) * 150)));
  /** Transmits for `ms`, with a reading every 300 ms and a tick every 100 ms. `loud` false: a pause in the sound. */
  const send = (ms: number, loud: (t: number) => boolean = () => true) => {
    s.sending = true;
    a.tick();
    const end = s.t + ms, first = s.t;
    if (live) a.sound(s.t + 100, end, true);
    for (; s.t < end; s.t += 100) {
      if (!live) a.sound(s.t + (o.queue ?? 0), s.t + (o.queue ?? 0) + 100, false, loud(s.t - first));
      a.tick();
      if ((s.t - first) % (o.every ?? 300) === 0) { const x = loud(s.t - first) ? meter(heard(), s.t - first) : 0; if (x !== null) a.reading(x); }
    }
    a.silence();
    s.sending = false;
    a.tick();
    s.t += 2000;
    a.tick();
  };
  const move = (g: number) => { a.manual(g); s.level = g; line = [{ t: 0, level: g }]; };
  a.tick();
  return { a, s, sets, notices, shows, send, move, alcNow: () => meter(s.level, 0) };
}

test('far too much: down quickly, until the ALC is fine, and then it stays', () => {
  const b = bench({ level: 0.8, knee: 0.1 });
  b.send(12_000);
  assert.ok(b.alcNow()! <= ALC_MAX, `ALC ${b.alcNow()} at ${b.s.level}`);
  assert.ok(b.s.level > 0.07, `not far too low: ${b.s.level}`);
  b.send(12_000); b.send(12_000);
  const n = b.sets.length;
  for (let i = 0; i < 10; i++) b.send(12_000);
  assert.equal(b.sets.length, n, 'it does not hunt');
  assert.deepEqual(b.notices, []);
});

test('a little too low: up slowly until the ALC just lifts, then it stays', () => {
  const b = bench({ level: 0.16, knee: 0.2 });
  for (let i = 0; i < 4; i++) b.send(12_000);
  assert.ok(b.alcNow()! >= 1 && b.alcNow()! <= ALC_MAX, `ALC ${b.alcNow()} at ${b.s.level}`);
  for (let i = 1; i < b.sets.length; i++) assert.ok(b.sets[i].level / b.sets[i - 1].level < 1.07, 'small steps');
  const n = b.sets.length;
  for (let i = 0; i < 10; i++) b.send(12_000);
  assert.equal(b.sets.length, n);
});

test('after each step it waits for the new level to be heard', () => {
  const b = bench({ level: 0.8, knee: 0.1 });
  b.send(12_000);
  for (let i = 1; i < b.sets.length; i++) assert.ok(b.sets[i].t - b.sets[i - 1].t >= SETTLE_MS);
});

test('sound queued ahead (keyboard modes): it waits for that too, so it does not go too low', () => {
  const b = bench({ level: 0.8, knee: 0.1, live: false, queue: 3000 });
  b.send(60_000);
  for (let i = 1; i < b.sets.length; i++) assert.ok(b.sets[i].t - b.sets[i - 1].t >= 3000 + SETTLE_MS - 100);
  assert.ok(b.alcNow()! <= ALC_MAX);
  assert.ok(b.s.level > 0.07, `${b.s.level}`);
});

test('a steep meter (nothing, then far too much): one overshoot, then it stays under it', () => {
  const b = bench({ level: 0.18, alc: g => g > 0.2 ? 90 : 0 });
  for (let i = 0; i < 10; i++) b.send(12_000);
  assert.equal(b.sets.filter(x => x.level > 0.2).length, 1);
  assert.ok(b.s.level > 0.18 && b.s.level <= 0.2, `${b.s.level}`);
  assert.deepEqual(b.notices, []);
});

test('a meter that always reads 0: 3 dB up at most, then back to the user’s level, said once', () => {
  const b = bench({ level: 0.3, alc: () => 0 });
  for (let i = 0; i < 20; i++) b.send(12_000);
  assert.ok(Math.max(...b.sets.map(x => x.level)) <= 0.3 * CLIMB + 1e-4);
  assert.equal(b.s.level, 0.3);
  assert.equal(b.notices.length, 1);
  assert.match(b.notices[0], /no ALC/);
  // the user raises it: a new try from there
  b.move(0.5);
  b.send(12_000);
  assert.ok(b.sets.at(-1)!.level > 0.5);
});

test('never over the upper limit, but a higher level of the user is left alone', () => {
  const b = bench({ level: 0.7, alc: () => 0 });
  for (let i = 0; i < 10; i++) b.send(12_000);
  assert.ok(Math.max(...b.sets.map(x => x.level)) <= MAX_LEVEL);
  const c = bench({ level: 1, alc: () => 0 });
  for (let i = 0; i < 5; i++) c.send(12_000);
  assert.equal(c.sets.length, 0);
});

test('no ALC reading at all: the level is left alone and the user is told, once', () => {
  const b = bench({ level: 0.3, alc: () => null });
  for (let i = 0; i < 5; i++) b.send(12_000);
  assert.equal(b.sets.length, 0);
  assert.equal(b.notices.length, 1);
  assert.match(b.notices[0], /no ALC reading/);
});

test('readings that stop: the last one is not used again', () => {
  const b = bench({ level: 0.3, alc: (_g, t) => t < 2000 ? 0 : null });
  b.send(30_000);
  assert.equal(b.sets.length, 0);
  assert.equal(b.notices.length, 1);
  assert.ok(b.shows.some(x => x.startsWith('noreading')));
});

test('ALC too high at any level: down to the lower limit, and the user is told once', () => {
  const b = bench({ level: 0.8, alc: () => 100 });
  for (let i = 0; i < 5; i++) b.send(12_000);
  assert.equal(b.s.level, MIN_LEVEL);
  assert.equal(b.notices.length, 1);
});

test('the user moves the slider: hands off until the next transmission, then on from there', () => {
  const b = bench({ level: 0.8, knee: 0.1 });
  b.s.sending = true;
  b.a.sound(b.s.t, b.s.t + 60_000, true);
  b.a.tick();
  b.s.t += 1500; b.a.tick(); b.a.reading(100);
  assert.equal(b.sets.length, 1);
  b.move(0.6);
  for (let i = 0; i < 30; i++) { b.s.t += 300; b.a.reading(100); }
  assert.equal(b.sets.length, 1);
  assert.equal(b.s.level, 0.6);
  b.s.sending = false; b.a.silence(); b.a.tick(); b.s.t += 2000;
  b.send(3000);
  assert.ok(b.sets.length > 1 && b.sets[1].level < 0.6);
});

test('only while DigiStation transmits, and only when switched on', () => {
  const b = bench({ level: 0.8 });
  for (let i = 0; i < 30; i++) { b.s.t += 300; b.a.tick(); b.a.reading(100); } // HRD or the microphone keys the radio
  assert.equal(b.sets.length, 0);
  b.s.on = false;
  b.send(12_000);
  assert.equal(b.sets.length, 0);
  assert.deepEqual(b.notices, []);
});

test('SWR high: the level is not raised, but it is lowered', () => {
  const b = bench({ level: 0.16, knee: 0.2 });
  b.s.swrHigh = true;
  b.send(12_000);
  assert.equal(b.sets.length, 0);
  b.s.knee = 0.05;
  b.send(12_000);
  assert.ok(b.s.level < 0.16);
});

test('key up (CW without text): no ALC then means nothing', () => {
  const b = bench({ level: 0.19, knee: 0.18, live: false, queue: 0 });
  b.send(60_000, t => t < 3000);
  assert.equal(b.sets.length, 0);
  assert.deepEqual(b.notices, []);
});

test('another band: what was learned does not count', () => {
  const b = bench({ level: 0.18, alc: g => g > 0.2 ? 90 : 0 });
  for (let i = 0; i < 5; i++) b.send(12_000);
  const n = b.sets.length;
  b.s.band = '40m';
  b.send(12_000);
  assert.ok(b.sets.length > n, 'it tries again there');
});
