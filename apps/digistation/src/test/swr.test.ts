/**
 * File Name swr.test.ts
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
 * Purpose : Tests the SWR meter and its transmit stop.
 *
 * The SWR meter against a stand-in for rigctld.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { SwrMeter, parseSwr, parseAlc, rigctldOf } from '../main/swr';
import type { SwrSettings, SwrState } from '../shared/types';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(what: string, f: () => boolean, ms = 3000) {
  for (const end = Date.now() + ms; !f();) { if (Date.now() > end) assert.fail(`timed out: ${what}`); await sleep(5); }
}

/** Stands in for rigctld. */
async function rigctld(t: TestContext, answer: (q: string) => string | null) {
  const asked: string[] = [], socks = new Set<net.Socket>();
  const srv = net.createServer(s => {
    socks.add(s);
    s.on('error', () => undefined);
    s.on('data', d => { for (const q of d.toString().split('\n').filter(Boolean)) { asked.push(q); const a = answer(q); if (a !== null) s.write(a + '\n'); } });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => { socks.forEach(s => s.destroy()); srv.close(); });
  return { asked, port: (srv.address() as net.AddressInfo).port };
}

/** An SWR meter with short times, and what it told. */
function meter(t: TestContext, s: SwrSettings, rig?: Parameters<typeof rigctldOf>[0]) {
  const m = new SwrMeter({ settings: () => s, rig: () => rig, ms: { first: 10, every: 20, answer: 150, over: 60, stop: 80 } });
  const states: SwrState[] = [], notices: string[] = [];
  m.on('swr', (x: SwrState) => states.push(x));
  m.on('notice', (x: string) => notices.push(x));
  t.after(() => m.reset());
  return { m, states, notices };
}

test('answers to "l SWR"', () => {
  assert.equal(parseSwr('1.35'), 1.35);
  assert.equal(parseSwr('1.000000\r'), 1);
  for (const x of ['RPRT -9', 'RPRT 0', '', '0', '-1', 'nan', '14074000']) assert.equal(parseSwr(x), null, x);
});

test('parses ALC as a percent 0-100', () => {
  assert.equal(parseAlc('0'), 0);
  assert.equal(parseAlc('0.25'), 25);        // a 0-1 fraction
  assert.equal(parseAlc('1'), 100);
  assert.equal(parseAlc('40'), 40);          // already a percent
  assert.equal(parseAlc('250'), 100);        // clamped
  for (const x of ['RPRT -11', 'RPRT 0', '', 'nan', '-1']) assert.equal(parseAlc(x), null, x);
});

test('polls only while transmitting and clears the reading in receive', async t => {
  const srv = await rigctld(t, () => '1.35');
  const { m } = meter(t, { source: 'net', port: srv.port });
  await sleep(60);
  assert.deepEqual(srv.asked, []);
  m.keyed(true);
  await until('a reading', () => m.state.swr === 1.35);
  m.keyed(false);
  assert.deepEqual(m.state, { tx: false, swr: null, high: false });
  await sleep(30);
  const n = srv.asked.length;
  await sleep(100);
  assert.equal(srv.asked.length, n);
  assert.equal(m.state.swr, null, 'a late answer does not bring it back');
  assert.ok(srv.asked.every(q => q === 'l SWR' || q === 'l ALC'));
  m.keyed(true);
  await until('the next transmission', () => m.state.swr === 1.35);
});

test('RPRT means no reading; a radio without SWR is asked once', async t => {
  let a = 'RPRT -9';
  const srv = await rigctld(t, () => a);
  const { m, notices } = meter(t, { source: 'net', port: srv.port });
  m.keyed(true);
  await until('asked again', () => srv.asked.length > 2);
  assert.deepEqual(m.state, { tx: true, swr: null, high: false });
  assert.deepEqual(notices, []);
  a = '1.5';
  await until('a reading', () => m.state.swr === 1.5);
  m.keyed(false);
  a = 'RPRT -11';
  const n = srv.asked.length;
  m.keyed(true);
  await sleep(120);
  assert.ok(srv.asked.length <= n + 2);
  assert.match(notices.join(), /no SWR/);
});

test('a source that is missing or mute never holds up keying, and is reported once', async t => {
  const mute = await rigctld(t, () => null);
  const { m, notices } = meter(t, { source: 'rig' }, { kind: 'hamlib', port: mute.port });
  for (let i = 0; i < 2; i++) {
    const t0 = performance.now();
    m.keyed(true);
    m.keyed(false);
    m.keyed(true);
    assert.ok(performance.now() - t0 < 20);
    await sleep(350);
    m.keyed(false);
  }
  assert.ok(mute.asked.length <= 4, 'the radio\'s own rigctld is left alone once it does not answer');
  assert.equal(notices.length, 1);
  const gone = meter(t, { source: 'net', port: 1 });
  gone.m.keyed(true);
  await until('reported', () => gone.notices.length === 1);
  assert.deepEqual(gone.m.state, { tx: true, swr: null, high: false });
});

test('high SWR: warned once per transmission, when it stays high', async t => {
  const { m, notices, states } = meter(t, { source: 'share', limit: 2 });
  m.shared({ tx: true, swr: 4 }); // only at the start
  m.shared({ tx: true, swr: 1.2 });
  await sleep(100);
  assert.deepEqual(notices, []);
  m.shared({ tx: true, swr: 3 });
  await until('warned', () => notices.length === 1);
  assert.match(notices[0], /High SWR: 3\.00 \(limit 2\)/);
  assert.equal(states.at(-1)!.high, true);
  m.shared({ tx: true, swr: 1.5 });
  assert.equal(m.state.high, false);
  m.shared({ tx: true, swr: 3 });
  await sleep(100);
  assert.equal(notices.length, 1);
  m.shared({ tx: false, swr: null });
  m.shared({ tx: true, swr: 3 });
  await until('the next transmission', () => notices.length === 2);
  const off = meter(t, { source: 'share', limit: 0, stopAbove: 0 });
  off.m.shared({ tx: true, swr: 20 });
  await sleep(100);
  assert.deepEqual(off.notices, []);
});

test('each source by itself: the others are ignored', () => {
  const s: SwrSettings = { source: 'off' };
  const m = new SwrMeter({ settings: () => s, rig: () => undefined });
  m.keyed(true);
  m.shared({ tx: true, swr: 2 });
  assert.equal(m.state.tx, false);
  s.source = 'net';
  m.shared({ tx: true, swr: 2 });
  assert.equal(m.state.tx, false);
});

test('the radio control\'s rigctld', () => {
  assert.equal(rigctldOf({ kind: 'hrd' }), null);
  assert.deepEqual(rigctldOf({ kind: 'hamlib' }), { host: '127.0.0.1', port: 4532 });
  assert.deepEqual(rigctldOf({ kind: 'hamlib', host: '10.0.0.5', port: 4600 }), { host: '10.0.0.5', port: 4600 });
  assert.deepEqual(rigctldOf({ kind: 'hamlib', host: '10.0.0.5', hamlibStart: true, model: 1042, device: 'COM3' }), { host: '127.0.0.1', port: 4532 });
});

test('SWR over the stop limit for a moment stops transmitting, once a transmission', async t => {
  const { m, notices } = meter(t, { source: 'share', limit: 2, stopAbove: 3 });
  const stops: number[] = [];
  m.on('stop', (v: number) => stops.push(v));
  m.shared({ tx: true, swr: 5 }); // a moment only
  m.shared({ tx: true, swr: 1.3 });
  await sleep(150);
  assert.deepEqual(stops, []);
  m.shared({ tx: true, swr: 4 });
  await until('stopped', () => stops.length === 1);
  assert.equal(stops[0], 4);
  assert.ok(notices.some(n => /Transmitting stopped: SWR 4\.00 stayed over 3/.test(n)));
  m.shared({ tx: true, swr: 4.5 });
  await sleep(150);
  assert.equal(stops.length, 1, 'once a transmission');
  m.shared({ tx: false, swr: null });
  m.shared({ tx: true, swr: 4 });
  await until('stopped again', () => stops.length === 2);
  const off = meter(t, { source: 'share', stopAbove: 0 });
  const none: number[] = [];
  off.m.on('stop', (v: number) => none.push(v));
  off.m.shared({ tx: true, swr: 9 });
  await sleep(150);
  assert.deepEqual(none, [], '0: never');
});

test('every ALC reading is told, also an unchanged one', async t => {
  const srv = await rigctld(t, q => q === 'l ALC' ? '0.25' : '1.35');
  const s: SwrSettings = { source: 'net', host: '127.0.0.1', port: srv.port };
  const { m, states } = meter(t, s);
  const alc: number[] = [];
  m.on('alc', (x: number) => alc.push(x));
  m.keyed(true);
  await until('three readings', () => alc.length >= 3);
  assert.deepEqual([...new Set(alc)], [25]);
  assert.equal(states.filter(x => x.alc === 25).length, 1);
});
