/**
 * File Name pttlost.test.ts
 * NA7KR Packet Suite - URONode-NG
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
 * Purpose : The radio goes back to receive when HRD or rigctld is lost while it transmits.
 *
 * The stand-ins (rigs.ts) can drop the connection, stay silent or answer with an error, which is what a crash, a restart
 * or a hanging program looks like from here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { boot } from '../main';
import { HrdPtt, RigctldPtt, radiosReleased } from '../transports/ptt';
import { FakeRig, FakeVara, sleep, until, varaNode } from './rigs';

process.env.URO_QUIET = '1';

test('rigctld lost while the radio transmits: T 0 is the first command when it is back', async () => {
  const R = new FakeRig(); await R.up();
  const p = new RigctldPtt('hf', '127.0.0.1', R.port); p.start();
  try {
    await until(() => p.up, 'up');
    await p.set(true);
    assert.ok(R.tx, 'keyed');
    R.drop();
    await until(() => !p.up, 'the loss is noticed');
    await p.set(false);                       // VARA's PTT OFF comes while there is no connection
    assert.match(p.detail(), /may still be transmitting/, 'the Ports page says so');
    await until(() => !R.tx, 'unkeyed after connecting again');
    assert.deepEqual(R.got[1], ['t', 'T 0'], 'nothing before T 0 but the greeting');
    await until(() => p.up, 'up again');
    assert.doesNotMatch(p.detail(), /transmitting/);
  } finally { p.stop(); await R.down(); }
});

test('HRD lost while the radio transmits: the TX button is released when it is back', async () => {
  const H = new FakeRig(true); await H.up();
  const p = new HrdPtt('hf', '127.0.0.1', H.port); p.start();
  try {
    await until(() => p.up, 'up');
    await p.set(true);
    assert.ok(H.tx, 'keyed');
    await H.down();                           // HRD crashes; no PTT OFF from the modem at all
    assert.ok(H.tx, 'the radio stays keyed');
    await H.up();
    await until(() => !H.tx, 'unkeyed after connecting again');
    assert.equal(H.got.at(-1)!.at(-1), 'set button-select TX 0');
  } finally { p.stop(); await H.down(); }
});

test('a PTT ON without an answer counts as keyed, and its late answer is not taken for another', async () => {
  const R = new FakeRig(); await R.up();
  const p = new RigctldPtt('hf', '127.0.0.1', R.port); p.start();
  try {
    await until(() => p.up, 'up');
    R.mute = ['T 1'];
    await p.set(true);                        // 3 s without an answer
    await until(() => R.got.length === 2, 'a new connection');
    await until(() => !R.tx, 'unkeyed');
    assert.deepEqual(R.got, [['t', 'T 1'], ['t', 'T 0']]);
  } finally { p.stop(); await R.down(); }
});

test('a PTT OFF that is refused is tried again until it works', async () => {
  const R = new FakeRig(); await R.up();
  const p = new RigctldPtt('hf', '127.0.0.1', R.port); p.start();
  try {
    await until(() => p.up, 'up');
    await p.set(true);
    R.refuse = ['T 0'];
    await p.set(false);
    await until(() => R.got.length >= 3, 'tried on new connections');
    assert.ok(R.tx && !p.up, 'still keyed, and not reported as working');
    R.refuse = [];
    await until(() => !R.tx, 'unkeyed');
  } finally { p.stop(); await R.down(); }
});

test('keyed again before the PTT OFF was answered: the new transmission is still remembered', async () => {
  const R = new FakeRig(); await R.up();
  const p = new RigctldPtt('hf', '127.0.0.1', R.port); p.start();
  try {
    await until(() => p.up, 'up');
    await Promise.all([p.set(true), p.set(false), p.set(true)]);
    assert.ok(R.tx, 'keyed');
    R.drop();
    await until(() => !R.tx, 'unkeyed after connecting again');
  } finally { p.stop(); await R.down(); }
});

test('the port is stopped while the connection is down: it still unkeys before it lets go', async () => {
  const R = new FakeRig(); await R.up();
  const p = new RigctldPtt('hf', '127.0.0.1', R.port); p.start();
  try {
    await until(() => p.up, 'up');
    await p.set(true);
    await R.down();
    p.stop();
    let released = false;
    void radiosReleased().then(() => { released = true; });
    await sleep(300);
    assert.equal(released, false, 'the node waits before it exits');
    await R.up();
    await until(() => !R.tx, 'unkeyed');
    await until(() => released, 'released');
    const n = R.got.length;
    await sleep(1500);
    assert.equal(R.got.length, n, 'no new connection after that');
  } finally { p.stop(); await R.down(); }
});

test('nothing answers any more: the wait at the end has a limit', async () => {
  const R = new FakeRig(); await R.up();
  const p = new RigctldPtt('hf', '127.0.0.1', R.port); p.start();
  await until(() => p.up, 'up');
  await p.set(true);
  await R.down();
  const t0 = Date.now();
  p.stop();
  await radiosReleased();
  const ms = Date.now() - t0;
  assert.ok(ms > 8000 && ms < 12_000, `${ms} ms`);
});

test('a radio that is not keyed gets no extra commands, and stopping does not wait', async () => {
  const R = new FakeRig(); await R.up();
  const p = new RigctldPtt('hf', '127.0.0.1', R.port); p.start();
  await until(() => p.up, 'up');
  await p.set(true); await p.set(false);
  const t0 = Date.now();
  p.stop();
  await radiosReleased();
  assert.ok(Date.now() - t0 < 200, 'at once');
  assert.deepEqual(R.got, [['t', 'T 1', 'T 0']]);
  await R.down();
});

test('the whole node: rigctld goes away while VARA transmits, and the node is shut down', async () => {
  const R = new FakeRig(); await R.up();
  const V = new FakeVara(); await V.up();
  const dir = varaNode(V.port, R.port);
  const N = boot(dir, () => {});
  try {
    const port = N.node.vara.get('hf')!;
    await until(() => port.up && !!port.ptt?.up, 'VARA and rigctld up');
    V.say('PTT ON');
    await until(() => R.tx, 'keyed');
    await R.down();
    V.say('PTT OFF');
    await until(() => /may still be transmitting/.test(port.detail()), 'shown on the Ports page');
    let stopped = false;
    const stop = N.stop().then(() => { stopped = true; });
    await sleep(3000);
    assert.equal(stopped, false, 'the node does not end with the radio keyed');
    await R.up();
    await stop;
    assert.equal(R.tx, false, 'unkeyed before the end');
  } finally {
    await N.stop(); V.down(); await R.down();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
