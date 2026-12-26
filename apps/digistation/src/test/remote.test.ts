/**
 * File Name remote.test.ts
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
 * Purpose : Tests what a phone may ask for.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fromMulaw, toMulaw } from '../shared/mulaw';
import { answer, CONTROL, LOOK_ONLY, LOOKING_ONLY, NOT_YET, ON_AIR, Pulse, TAKE_CONTROL, TOO_LATE, TX_OFF, refusal, screens, type Standing } from '../main/remote';

const renderer = path.join(__dirname, '..', 'web', 'renderer');
const LOOKING: Standing = { allowed: false, mine: false, onAir: () => false };
const IN_CONTROL: Standing = { allowed: true, mine: true, onAir: () => false };
/** A request from a phone: the answer, and what was called. */
const ask = async (m: string, a: unknown[] = [], s = LOOKING) => {
  const called: string[] = [];
  const r = JSON.parse((await answer(JSON.stringify({ id: 1, m, a }), async n => { called.push(n); return 'R'; }, renderer, s))!);
  return { r, called };
};

test('remote: everything the web interface can do is refused, except looking', async () => {
  const names = webCalls();
  for (const n of LOOK_ONLY) assert.ok(names.includes(n), `${n} is a call`);
  for (const n of names) {
    const { r, called } = await ask(n);
    if (LOOK_ONLY.has(n)) { assert.deepEqual(called, [n]); assert.equal(r.r, 'R'); } else { assert.deepEqual(called, [], `${n} must not be called`); assert.equal(r.e, LOOKING_ONLY); }
  }
  // the ones that would hurt, by name
  for (const n of ['ft8Tx', 'ft8Start', 'ft8Set', 'rigTune', 'freedvTalk', 'rttySend', 'rttySendPicture', 'send', 'send7plus', 'sendYapp', 'saveSettings', 'openSession', 'scanAsk', 'alarmTest', 'sstvDelete', 'mailSync', 'mailSend', 'mailDelete', 'mailOpen']) assert.ok(!LOOK_ONLY.has(n), n);
});

/** every call web.ts has, taken from its source, so a call added there later is covered too */
function webCalls() {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'web.ts'), 'utf8');
  const names = [...src.matchAll(/^ {6}case '(\w+)'/gm)].map(x => x[1]);
  const body = src.slice(src.indexOf('async call('), src.indexOf('const SECURITY_HEADERS'));
  assert.equal(names.length, (body.match(/\bcase '/g) ?? []).length, 'every call was found');
  return names;
}

test('remote: the phone in control gets the frequency, the mode and the receiver, and nothing else', async () => {
  const good: Record<string, unknown[]> = {
    ft8Start: [], ft8Stop: [], rttyStart: [], rttyStop: [], freedvStart: [], freedvStop: [],
    ft8Set: [{ mode: 'FT4', dialHz: 14_080_000 }], rigTune: [{ dialHz: 7_074_000, mode: 'USB' }], rttySet: [{ mode: 'PSK31', pskHz: 1500 }], freedvSet: [{ mode: '700D' }],
  };
  assert.deepEqual(Object.keys(CONTROL).sort(), Object.keys(good).sort(), 'a call added to the list needs a check here');
  for (const n of webCalls()) {
    if (LOOK_ONLY.has(n)) continue;
    if (!good[n]) { for (const a of [[], [{}], [true], ['x']]) if (n !== 'rttyAbort' || a.length) assert.ok([NOT_YET, TX_OFF].includes(refusal(n, a, IN_CONTROL)), n); continue; }
    assert.deepEqual((await ask(n, good[n], IN_CONTROL)).called, [n]);
    assert.equal((await ask(n, good[n])).r.e, LOOKING_ONLY);
    assert.equal((await ask(n, good[n], { ...IN_CONTROL, mine: false })).r.e, TAKE_CONTROL);
    const onAir = await ask(n, good[n], { ...IN_CONTROL, onAir: () => true });
    assert.equal(onAir.r.e, ON_AIR); assert.deepEqual(onAir.called, [], n);
  }
  const no: [string, unknown][] = [
    ['ft8Set', undefined], ['ft8Set', {}], ['ft8Set', []], ['ft8Set', { mode: 'NONE' }], ['ft8Set', { dialHz: 5 }], ['ft8Set', { dialHz: '7074000' }], ['ft8Set', { mode: 'FT8', enabled: true }],
    ['rigTune', {}], ['rigTune', { dialHz: NaN }], ['rigTune', { dialHz: 7e6, ptt: true }], ['rigTune', { dialHz: 7e6, mode: 'TX' }],
    ['rttySet', { macros: [] }], ['rttySet', { scanActions: {} }], ['rttySet', { pskPilot: true }], ['rttySet', { mode: 'PSK31', macros: 'x' }], ['rttySet', { pskHz: { a: 1 } }], ['rttySet', { mode: 'x'.repeat(99) }],
    ['freedvSet', { codec2Dir: 'C:\\x' }], ['freedvSet', { mode: 'RADE', micLabel: 'x' }],
  ];
  for (const [m, p] of no) assert.equal(refusal(m, [p], IN_CONTROL), NOT_YET, `${m} ${JSON.stringify(p)}`);
});

test('remote: transmitting is off unless Settings allows it; stopping always works', () => {
  const onAir = { ...IN_CONTROL, onAir: () => true };
  for (const s of [IN_CONTROL, onAir]) { assert.equal(refusal('ft8Tx', [{ a: 'halt' }], s), ''); assert.equal(refusal('rttyAbort', [], s), ''); assert.equal(refusal('freedvTalk', [false], s), ''); }
  for (const a of [{ a: 'tune', on: true }, { a: 'auto', cq: true }, { a: 'call' }, { a: 'level', level: 1 }, { a: 'set', p: {} }, {}, null]) assert.equal(refusal('ft8Tx', [a], IN_CONTROL), NOT_YET, JSON.stringify(a));
  for (const a of [1, 'false', undefined, null]) assert.equal(refusal('freedvTalk', [a], IN_CONTROL), NOT_YET, String(a));
  assert.equal(refusal('ft8Tx', [{ a: 'halt' }], { ...IN_CONTROL, mine: false }), TAKE_CONTROL);
});

const SEND: Standing = { ...IN_CONTROL, transmit: true, late: false, busy: () => false };
const DECODE = { msg: 'CQ W1AW FN31', slot: 1_700_000_000_000, snr: -5, freq: 1200, mode: 'FT8' };
test('remote: transmitting, when allowed: these and nothing else, and only from the phone in control', () => {
  const good = [{ a: 'enable', on: true }, { a: 'enable', on: false }, { a: 'cq' }, { a: 'log' }, { a: 'dismissLog' }, { a: 'call', decode: DECODE }, { a: 'caller', call: 'K1ABC' }, { a: 'caller', call: 'K1ABC', drop: true },
    { a: 'set', p: { txFreq: 1500 } }, { a: 'set', p: { next: 3, freeText: '' } }, { a: 'set', p: { dxCall: 'VK2/K1ABC', dxGrid: 'FN42', report: -12, parity: 1 } }, { a: 'set', p: { freeText: 'TNX BOB 73 GL' } }];
  for (const c of good) {
    const t = JSON.stringify(c);
    assert.equal(refusal('ft8Tx', [c], SEND), '', t);
    assert.equal(refusal('ft8Tx', [c], { ...SEND, onAir: () => true }), '', 'its own transmission is no reason to refuse: ' + t);
    assert.equal(refusal('ft8Tx', [c], { ...SEND, busy: () => true }), ON_AIR, 'the station\'s own is: ' + t);
    assert.equal(refusal('ft8Tx', [c], { ...SEND, transmit: false }), TX_OFF, t);
    assert.equal(refusal('ft8Tx', [c], IN_CONTROL), TX_OFF, t);
    assert.equal(refusal('ft8Tx', [c], { ...SEND, late: true }), TOO_LATE, t);
    assert.equal(refusal('ft8Tx', [c], { ...SEND, mine: false }), TAKE_CONTROL, t);
    assert.equal(refusal('ft8Tx', [c], { ...SEND, allowed: false }), LOOKING_ONLY, t);
  }
  const bad: unknown[] = [{ a: 'tune', on: true }, { a: 'auto', cq: true }, { a: 'auto', call: true }, { a: 'role', role: 'fox' }, { a: 'level', level: 1 }, { a: 'reconnectRig' }, { a: 'unignore' }, { a: 'enable' }, { a: 'enable', on: 1 }, { a: 'call' },
    { a: 'call', decode: { ...DECODE, slot: NaN } }, { a: 'call', decode: { ...DECODE, msg: 'x'.repeat(99) } }, { a: 'caller', call: '' }, { a: 'caller', call: '-x' }, { a: 'set', p: {} }, { a: 'set', p: { enabled: true } }, { a: 'set', p: { txFreq: 1500, autoCq: true } },
    { a: 'set', p: { next: 9 } }, { a: 'set', p: { next: 'x' } }, { a: 'set', p: { txFreq: 1e9 } }, { a: 'set', p: { dxCall: 'K1 ABC' } }, { a: 'set', p: { freeText: '-h' } }, { a: 'set', p: { freeText: 'a|b' } }, { a: 'constructor' }, { a: '__proto__' }, {}, null, 'cq', []];
  for (const c of bad) assert.equal(refusal('ft8Tx', [c], SEND), NOT_YET, JSON.stringify(c));
  for (const [m, a] of [['rttySend', []], ['rttySend', ['x', 1]], ['rttySend', [{}]], ['rttySend', ['x'.repeat(4001)]], ['freedvTalk', [1]], ['freedvTalk', [true, true]], ['saveSettings', [{}]], ['rttySendPicture', []], ['rttySendPicture', ['AAAA', 'M1']],
    ['rttySendPicture', ['', '../x']], ['sstvPart', [60, 'AAAA']], ['sstvPart', [0, 'A'.repeat(48001)]], ['sstvPart', [0, '<x>']], ['sstvPart', [0]], ['rttyRx', [1]], ['rttyLog', [{}]], ['rttyLog', [{ call: 'K1ABC', timeOn: 1, file: 'x' }]], ['sstvDelete', ['x']], ['scanAsk', ['x']]] as [string, unknown[]][]) assert.equal(refusal(m, a, SEND), NOT_YET, m);
  assert.equal(refusal('ft8Tx', [{ a: 'halt' }], { ...SEND, late: true, busy: () => true }), '', 'stopping is never too late');
});

test('remote: the keyboard modes, pictures and voice follow the same rules', () => {
  const good: [string, unknown[]][] = [['rttySend', ['CQ DE N0CALL <RX>']], ['rttySend', ['']], ['rttyRx', []], ['sstvPart', [0, 'AAAA']], ['rttySendPicture', ['', 'PD290']], ['freedvTalk', [true]],
    ['rttyLog', [{ call: 'K1ABC', rstSent: '599', rstRcvd: '599', name: 'BOB', qth: '', notes: '', timeOn: 1_700_000_000_000 }]]];
  for (const [m, a] of good) {
    assert.equal(refusal(m, a, SEND), '', m);
    assert.equal(refusal(m, a, { ...SEND, busy: () => true }), ON_AIR, m);
    assert.equal(refusal(m, a, IN_CONTROL), TX_OFF, m);
    assert.equal(refusal(m, a, { ...SEND, mine: false }), TAKE_CONTROL, m);
    assert.equal(refusal(m, a, { ...SEND, allowed: false }), LOOKING_ONLY, m);
    assert.equal(refusal(m, a, { ...SEND, late: true }), ['rttyRx', 'sstvPart', 'rttyLog'].includes(m) ? '' : TOO_LATE, m);
  }
});

test('remote: speech as mu-law comes back as it was, to a few per cent', () => {
  const s = Int16Array.from({ length: 65536 }, (_, i) => i - 32768), b = fromMulaw(toMulaw(s));
  for (let i = 0; i < s.length; i++) assert.ok(Math.abs(b[i] - s[i]) <= (Math.abs(s[i]) + 132) * 0.035, `${s[i]} -> ${b[i]}`);
  assert.deepEqual([...toMulaw(Int16Array.of(0, 32767, -32768))], [255, 128, 0], 'as G.711 has it');
});

test('remote: the sign of life', () => {
  const p = new Pulse(), PHONE = 5_000_000;          // the phone's clock is somewhere else
  assert.ok(p.lost(0), 'nothing heard yet');
  for (let t = 0; t <= 60_000; t += 350) assert.ok(p.heard(PHONE + t, t + 80) < 1);
  assert.ok(!p.lost(60_000 + 1900)); assert.ok(p.lost(60_000 + 2200));
  // what was held up on the way arrives in a bunch: too late, and no sign of life
  assert.ok(p.heard(PHONE + 61_000, 66_000) > 4000); assert.ok(p.lost(66_000));
  assert.ok(p.heard(PHONE + 66_000, 66_090) < 100); assert.ok(!p.lost(66_090));
  for (const x of [undefined, null, 'x', NaN, Infinity]) assert.equal(p.heard(x, 66_100), Infinity);
  // a clock that was put back: it is the new normal after a minute
  for (let t = 0; t <= 70_000; t += 350) p.heard(PHONE - 20_000 + t, 67_000 + t);
  assert.ok(!p.lost(137_100));
});

test('remote: junk is ignored, and only flags can be read as files', async () => {
  const never = async () => { throw new Error('called'); };
  for (const t of ['', 'x', 'null', '[]', '{}', '{"id":"1","m":"getSettings"}', '{"id":1}', '{"id":1,"m":["ft8Tx"]}']) assert.equal(await answer(t, never, renderer, IN_CONTROL), null, t);
  assert.match((await ask('flag', ['us'])).r.r, /<svg/);
  for (const f of ['../index', '../../../package', 'us.svg', '', 'C:\\x', 'zz']) assert.ok((await ask('flag', [f])).r.e, f);
  for (const n of ['constructor', '__proto__', 'toString']) assert.equal((await ask(n)).r.e, LOOKING_ONLY);
});

test('remote: the screens are complete', () => {
  const s = screens(renderer, 'dark');
  assert.match(s.html, /id="sidebar"/);
  assert.doesNotMatch(s.html, /<script|<\/?body/);
  assert.ok(!/@media \(prefers-color-scheme/.test(s.css), 'in the theme of Settings');
  for (const m of ['renderer/app', 'renderer/web-api']) assert.ok(s.js.includes(`define("${m}"`), m);
  assert.ok(!s.js.includes('</script'), 'fits in a script element');
});
