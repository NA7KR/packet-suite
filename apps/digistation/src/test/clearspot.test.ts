/**
 * File Name clearspot.test.ts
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
/*
 * Part of : Tests – npm test
 * Purpose : Tests finding a clear spot to transmit on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AutoSettings, DigiMode, FoxSettings, Ft8Decode } from '../shared/types';
import { DEFAULT_AUTO } from '../shared/modes';
import { HeardPeriods, levelsOf, pickSpot, signalShape, type Heard, type SpotRequest } from '../main/clearspot';
import { Ft8Engine } from '../main/ft8';
import { ft8Wave, Ft8Tx } from '../main/ft8tx';
import { FOX_MAX } from '../main/foxhound';
import { refusal } from '../main/remote';

const RATE = 12000, P = 15_000, T0 = Date.UTC(2026, 11, 23, 12, 0, 0);

/** Noise from a fixed seed, so that every run sees the same band. */
function noise(seed: number) {
  let s = seed;
  const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 1) / 4294967297; };
  return () => Math.sqrt(-2 * Math.log(r())) * Math.cos(2 * Math.PI * r());
}

/** A signal on the band: an FT8 one (50 Hz wide), or a plain carrier. */
interface Sig { hz: number; amp?: number; carrier?: boolean }

/** A period's sound: noise with signals; `pass` cuts everything outside a filter. */
function band(sigs: Sig[], seed = 1, o: { sec?: number; pass?: [number, number] } = {}): Int16Array {
  const n = RATE * (o.sec ?? 15), out = new Float64Array(n), rnd = noise(seed);
  if (o.pass) {
    // noise made of many tones, inside the filter only (one second of it, repeated), over the sound card's own weak noise
    const second = new Float64Array(RATE);
    for (let f = o.pass[0]; f < o.pass[1]; f += 3) { const ph = rnd() * 9; for (let i = 0; i < RATE; i++) second[i] += 12 * Math.sin(2 * Math.PI * f * i / RATE + ph); }
    for (let i = 0; i < n; i++) out[i] = second[i % RATE] + rnd() * 3;
  } else for (let i = 0; i < n; i++) out[i] = rnd() * 300;
  for (const s of sigs) {
    const a = s.amp ?? 300;
    if (s.carrier) { for (let i = 0; i < n; i++) out[i] += a * Math.sin(2 * Math.PI * s.hz * i / RATE); continue; }
    const w = ft8Wave(Array.from({ length: 79 }, (_, k) => (k * 5 + Math.floor(s.hz)) % 8), s.hz, RATE, a);
    for (let i = 0; i < w.length && i + 6000 < n; i++) out[i + 6000] += w[i];
  }
  return Int16Array.from(out, v => Math.max(-32768, Math.min(32767, Math.round(v))));
}

/** Period n as heard: with these signals, and these decodes. */
const heard = (n: number, sigs: Sig[] = [], decodes: number[] = [], ms = P): Heard => ({ slot: T0 + n * ms, levels: levelsOf(band(sigs, n + 1))!, decodes });
/** A request in FT8, transmitting in the even periods, after period 3. */
const ask = (o: Partial<SpotRequest> = {}): SpotRequest => ({ ...signalShape('FT8', 15)!, freq: 1500, low: 300, high: 2700, parity: 0, periodMs: P, now: T0 + 4 * P, ...o });
const four = (sigs: Sig[] = [], decodes: number[] = []) => [0, 1, 2, 3].map(n => heard(n, sigs, decodes));

test('an empty band: stays where it is, and an edge of the passband is no better', () => {
  assert.deepEqual(pickSpot(four(), ask()), { kind: 'stay', freq: 1500 });
});

test('a station on our frequency: goes to the middle of the widest gap', () => {
  const a = pickSpot(four([], [1480, 700, 2300]), ask());
  assert.ok(a.kind === 'move');
  assert.ok(a.freq > 1870 && a.freq < 1970, `${a.freq}`); // between 1530 and 2300 our 50 Hz fit best here
  assert.ok(a.gap > 700 && a.gap < 800, `${a.gap}`);
});

test('a crowded band: the one free place is found, and none when that is taken too', () => {
  const all = Array.from({ length: 41 }, (_, i) => 290 + i * 60), but = all.filter(f => f !== 1790 && f !== 1850);
  const a = pickSpot(four([], but), ask());
  assert.ok(a.kind === 'move' && a.freq >= 1790 && a.freq <= 1850, JSON.stringify(a));
  assert.equal(pickSpot(four([], all), ask()).kind, 'full');
});

test('a crowded band by its sound alone: the gap between the signals is not taken for the filter\'s edge', () => {
  const sigs = Array.from({ length: 41 }, (_, i) => ({ hz: 290 + i * 60, amp: 1500 })).filter(s => s.hz < 1780 || s.hz > 1920);
  const a = pickSpot(four(sigs), ask());
  assert.ok(a.kind === 'move' && a.freq >= 1770 && a.freq <= 1870, JSON.stringify(a));
});

test('signals nobody could decode count: a carrier, and an FT8 signal without a decode', () => {
  for (const s of [{ hz: 1520, amp: 60, carrier: true }, { hz: 1470 }]) {
    const a = pickSpot(four([s]), ask());
    assert.ok(a.kind === 'move' && Math.abs(a.freq - 1500) > 60, JSON.stringify(a));
  }
});

test('our own slot counts most: clear in both, else clear in ours', () => {
  const even = [heard(0, [], [1500]), heard(1), heard(2, [], [1500]), heard(3)];
  assert.equal(pickSpot(even, ask()).kind, 'move', 'somebody sends when we do');
  const odd = [heard(0), heard(1, [], [1500]), heard(2), heard(3, [], [1500])];
  assert.equal(pickSpot(odd, ask()).kind, 'move', 'asked for: better clear in both');
  assert.deepEqual(pickSpot(odd, ask({ calm: true })), { kind: 'stay', freq: 1500 }, 'before a CQ: no needless jump');
  const all = Array.from({ length: 50 }, (_, i) => 290 + i * 50);
  assert.deepEqual(pickSpot([heard(0), heard(1, [], all), heard(2), heard(3, [], all)], ask()), { kind: 'stay', freq: 1500 }, 'the other slot is full everywhere');
  assert.equal(pickSpot(odd, ask({ parity: 1, calm: true })).kind, 'move', 'in the odd slot it is ours');
});

test('too little heard: says so, and which slot is missing', () => {
  assert.deepEqual(pickSpot([], ask()), { kind: 'wait', ownSlot: false });
  assert.deepEqual(pickSpot([heard(2)], ask()), { kind: 'wait', ownSlot: false });
  assert.deepEqual(pickSpot([heard(1), heard(3)], ask()), { kind: 'wait', ownSlot: true }, 'our own slot was never heard');
  assert.deepEqual(pickSpot(four(), ask({ now: T0 + 60 * P })), { kind: 'wait', ownSlot: false }, 'too long ago');
  assert.equal(levelsOf(new Int16Array(RATE * 15)), null, 'no sound at all');
  const half = band([]); half.fill(0, 0, RATE * 10);
  assert.equal(levelsOf(half), null, 'most of the period is missing');
});

test('wide modes get a gap as wide as they are, inside the passband; one that never fits finds nothing', () => {
  for (const [mode, period, sub, least] of [['FT4', 7.5, undefined, 83], ['JT65', 60, 'A', 177], ['JT65', 60, 'C', 700], ['Q65', 60, 'C', 430], ['JT4', 60, 'E', 240], ['JT9', 60, undefined, 15]] as [DigiMode, number, string | undefined, number][]) {
    const s = signalShape(mode, period, sub)!;
    assert.ok(s.width >= least && s.width < least * 1.15, `${mode}${sub ?? ''}: ${s.width}`);
    const a = pickSpot(four([{ hz: 1500, carrier: true, amp: 100 }]), ask({ ...s }));
    assert.ok(a.kind === 'move', `${mode}: ${JSON.stringify(a)}`);
    assert.ok(a.freq >= 300 && a.freq + s.width <= 2700 && (a.freq > 1500 || a.freq + s.width < 1500), `${mode}: ${a.freq}`);
  }
  assert.equal(pickSpot(four([{ hz: 1500, carrier: true, amp: 100 }]), ask({ ...signalShape('Q65', 30, 'E')! })).kind, 'full');
  assert.equal(signalShape('MSK144', 15), null);
});

test('the edges: the whole signal stays inside, and where the radio\'s filter passes nothing is not clear', () => {
  const low = Array.from({ length: 45 }, (_, i) => 290 + i * 50); // all taken up to 2540
  const a = pickSpot(four([], low), ask());
  assert.ok(a.kind === 'move' && a.freq >= 2550 && a.freq + 50 <= 2700, JSON.stringify(a));
  const narrow = [0, 1, 2, 3].map(n => ({ slot: T0 + n * P, levels: levelsOf(band([], n + 1, { pass: [400, 2400] }))!, decodes: low.filter(f => f < 2360) }));
  assert.equal(pickSpot(narrow, ask()).kind, 'full', 'above 2400 Hz it is only silent');
});

test('WSPR stays in its own window', () => {
  const a = pickSpot([0, 1, 2].map(n => heard(n, [], [1500, 1450], 120_000)), ask({ ...signalShape('WSPR', 120)!, low: 1400, high: 1600, parity: null, periodMs: 120_000, now: T0 + 360_000 }));
  assert.ok(a.kind === 'move' && a.freq > 1505 && a.freq < 1600, JSON.stringify(a));
});

test('what was heard on another frequency or in another mode is forgotten', () => {
  const h = new HeardPeriods();
  h.sound('a', T0, band([]));
  h.decoded([{ slot: T0, freq: 900, doubtful: false }, { slot: T0, freq: 950, doubtful: true }, { slot: T0 + P, freq: 1, doubtful: false }]);
  assert.deepEqual(h.list('a').map(p => p.decodes), [[900]]);
  assert.equal(h.list('b').length, 0);
  h.sound('b', T0 + P, band([]));
  assert.deepEqual([h.list('a').length, h.list('b').length], [0, 1]);
});

test('the engine gives the sound of a period we listened in, not of one we sent in', () => {
  let now = T0;
  const e = new Ft8Engine({ jt9: () => null, workDir: () => '.', now: () => now, sentDuring: from => from === T0 + P });
  e.on('error', () => undefined);
  const slots: number[] = [];
  e.on('heard', (slot: number, audio: Int16Array) => { slots.push(slot); assert.equal(audio.length, 15 * RATE); });
  e.start();
  try {
    const piece = new Int16Array(RATE / 2).fill(100);
    for (; now < T0 + 3 * P + 100;) { now += 500; e.push(piece, now); (e as unknown as { tick(): void }).tick(); }
  } finally { e.stop(); }
  assert.deepEqual(slots.filter(s => s >= T0), [T0, T0 + 2 * P]); // the period before the start is silent: levelsOf refuses it
});

/** The real transmitter with these periods heard. */
function station(list: Heard[], o: { auto?: Partial<AutoSettings>; mode?: DigiMode; fox?: FoxSettings } = {}) {
  let now = T0 + 4 * P + 5000;
  const said: string[] = [], errors: string[] = [];
  const tx = new Ft8Tx({
    me: () => 'W1AW', myGrid: () => 'FN31', ft8code: () => 'ft8code', jt9: () => 'jt9', rig: () => null, rigLabel: () => 'test',
    encode: async m => ({ tones: [0], decoded: m, kind: '' }), play: () => new Promise(() => undefined), stopPlay: () => undefined, level: () => 0.3,
    stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => true, dialHz: () => 14_090_000, log: async () => 'log', now: () => now,
    auto: () => ({ ...DEFAULT_AUTO, ...o.auto }), fox: () => o.fox ?? { slots: 3, order: 'distance', moreCq: false }, heard: () => list,
    mode: () => o.mode ?? 'FT8', period: () => (o.mode === 'WSPR' ? 120 : 15),
  });
  tx.on('info', (t: string) => said.push(t));
  tx.on('error', (t: string) => errors.push(t));
  return { tx, said, errors, freq: () => tx.state().txFreq, async at(ms: number) { now = ms; (tx as unknown as { tick(): void }).tick(); for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); } };
}
const taken = () => four([], [1500]);
const dec = (msg: string): Ft8Decode => ({ slot: T0 + 3 * P, utc: '', snr: -10, dt: 0.1, freq: 1500, msg, mode: 'FT8', doubtful: false });

test('the button: moves and names the frequency, stays, or says that nothing is clear or too little was heard', () => {
  const s = station(taken());
  s.tx.clearSpot();
  assert.notEqual(s.freq(), 1500);
  assert.match(s.said[0], new RegExp(`TX is now on ${s.freq()} Hz`));
  assert.deepEqual([s.tx.state().clearSpot?.from, s.tx.state().clearSpot?.to], [s.freq(), s.freq() + 50]);
  assert.equal(s.tx.state().enabled, false, 'it never starts to transmit');
  for (const [list, says] of [[four(), /1500 Hz is already clear/], [four([], Array.from({ length: 50 }, (_, i) => 290 + i * 50)), /No clear spot/], [[], /Not enough received/], [[heard(1), heard(3)], /slot you transmit in/]] as [Heard[], RegExp][]) {
    const t = station(list);
    t.tx.clearSpot();
    assert.equal(t.freq(), 1500);
    assert.match(t.said.join(), says);
  }
});

test('never in a QSO, while tuning or while transmitting', async () => {
  const q = station(taken());
  q.tx.callStation(dec('CQ K9ABC EN52'));
  q.tx.clearSpot();
  assert.equal(q.freq(), 1500);
  assert.match(q.errors[0], /In a QSO/);
  const t = station(taken());
  void t.tx.tune(true);
  t.tx.clearSpot();
  assert.match(t.errors[0], /Transmitting now/);
  const c = station(taken());
  c.tx.callCq();
  await c.at(T0 + 6 * P + 100);
  assert.equal(c.tx.state().transmitting, true);
  c.tx.clearSpot();
  assert.deepEqual([c.freq(), c.errors.length], [1500, 1]);
});

test('before a CQ: only with the option on, only at its start, and silent when nothing changes', () => {
  const off = station(taken());
  off.tx.callCq();
  assert.equal(off.freq(), 1500, 'off by default');
  const on = station(taken(), { auto: { clearSpot: true } });
  on.tx.callCq();
  const f = on.freq();
  assert.notEqual(f, 1500);
  assert.equal(on.said.length, 1);
  on.tx.set({ txFreq: 1500 });
  on.tx.callCq();
  assert.equal(on.freq(), 1500, 'already calling CQ: my own choice stays');
  const auto = station(taken(), { auto: { clearSpot: true } });
  auto.tx.setAuto({ cq: true });
  assert.notEqual(auto.freq(), 1500, 'Auto CQ too');
  const clear = station([], { auto: { clearSpot: true } });
  clear.tx.callCq();
  assert.deepEqual([clear.freq(), clear.said.length, clear.errors.length, clear.tx.state().enabled], [1500, 0, 0, true], 'nothing known: calls where it is');
  const answer = station(taken(), { auto: { clearSpot: true } });
  answer.tx.callStation(dec('CQ K9ABC EN52'));
  assert.equal(answer.freq(), 1500, 'answering somebody is no CQ');
  const qso = station(taken(), { auto: { clearSpot: true } });
  qso.tx.callStation(dec('CQ K9ABC EN52'));
  qso.tx.callCq();
  assert.equal(qso.freq(), 1500, 'CQ pressed in the middle of a QSO');
});

test('the Fox finds a place for all its signals and stays below its limit; a Hound does not look', () => {
  const fox = station(four([], [400, 450]));
  fox.tx.setRole('fox');
  fox.tx.set({ txFreq: 400 });
  fox.tx.clearSpot();
  assert.ok(fox.freq() > 500 && fox.freq() <= FOX_MAX, `${fox.freq()}`);
  assert.equal(fox.tx.state().clearSpot!.to - fox.freq(), 170, 'three signals, 60 Hz apart');
  const hound = station(taken());
  hound.tx.setRole('hound');
  const was = hound.freq();
  hound.tx.clearSpot();
  assert.equal(hound.freq(), was);
  assert.match(hound.errors[0], /Hound/);
});

test('WSPR and MSK144 on the button', () => {
  const w = station([0, 1, 2].map(n => heard(n, [], [1500], 120_000)).map(h => ({ ...h, slot: h.slot - 3 * 120_000 })), { mode: 'WSPR' });
  w.tx.clearSpot();
  assert.ok(w.freq() !== 1500 && w.freq() >= 1403 && w.freq() <= 1597, `${w.freq()}`);
  const m = station(taken(), { mode: 'MSK144' });
  m.tx.clearSpot();
  assert.equal(m.freq(), 1500);
});

test('a phone may use it like any change of the transmit frequency', () => {
  const s = { allowed: true, mine: true, onAir: () => false, transmit: true };
  assert.equal(refusal('ft8Tx', [{ a: 'clearSpot' }], s), '');
  assert.notEqual(refusal('ft8Tx', [{ a: 'clearSpot' }], { ...s, transmit: false }), '');
  assert.notEqual(refusal('ft8Tx', [{ a: 'clearSpot' }], { ...s, mine: false }), '');
  assert.notEqual(refusal('ft8Tx', [{ a: 'clearSpot' }], { ...s, onAir: () => true }), '');
});
