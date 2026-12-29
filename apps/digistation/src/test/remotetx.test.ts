/**
 * File Name remotetx.test.ts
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
 * Purpose : Tests transmitting from a phone, and that it stops.
 *
 * Whose transmission it is (main/remote.ts), with the real FT8 transmitter; and the station's key. Electron is not here, so a stand-in is.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Ft8TxCommand } from '../shared/types';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-remotetx-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
let readable = true;
const electron = {
  app: { getPath: () => folder, getVersion: () => '0', commandLine: { appendSwitch() { /* nothing */ } } }, ipcMain: { on() { /* nothing */ } }, BrowserWindow: class {},
  safeStorage: { isAsyncEncryptionAvailable: async () => true, encryptStringAsync: async (s: string) => Buffer.from('enc' + s), decryptStringAsync: async (b: Buffer) => { if (!readable) throw new Error('another computer'); return { result: b.toString().slice(3), shouldReEncrypt: false }; } },
};
const loader = Module as unknown as { _load(name: string, ...a: unknown[]): unknown }, load = loader._load;
loader._load = function (name, ...a) { return name === 'electron' ? electron : load.call(this, name, ...a); };
/* eslint-disable @typescript-eslint/no-require-imports */
const { Remote, Pulse, refusal, ON_AIR, NOT_AS_FOX } = require('../main/remote') as typeof import('../main/remote');
const { Core } = require('../main/core') as typeof import('../main/core');
const { Ft8Tx } = require('../main/ft8tx') as typeof import('../main/ft8tx');
const { getSettings, openSecrets, remoteSecret, saveSettings, sealSecrets } = require('../main/settings') as typeof import('../main/settings');

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** a station with FT8 as it is and a keyboard mode that is only a flag, and a phone (1) in control */
function station() {
  const tx = new Ft8Tx({
    me: () => 'W1AW', myGrid: () => 'FN31', ft8code: () => 'ft8code', rig: () => null, rigLabel: () => '', play: async () => undefined, stopPlay: () => undefined,
    level: () => 0.3, stopCalls: () => 10, autoStopMin: () => 60, autoLog: () => false, dialHz: () => 14_090_000, log: async () => '',
  });
  const over = { on: false }, core = Object.assign(new EventEmitter(), {
    tx, ft8: { mode: 'FT8' }, rtty: { abort: () => { over.on = false; } }, freedv: { cut: () => undefined },
    ft8TxState: () => tx.state(), rttyStatus: () => ({ transmitting: over.on, queued: 0 }), freedvStatus: () => ({ talking: false, running: false }),
    ft8Tx: Core.prototype.ft8Tx, holdTx: Core.prototype.holdTx,
  });
  const web = { call: async (m: string) => { if (m === 'rttySend') over.on = true; } };
  const r = new Remote(core as never, web as never, '', () => undefined) as unknown as {
    let: Map<number, string>; linked: Set<number>; pulses: Map<number, InstanceType<typeof Pulse>>; controller: number; watch: unknown;
    transmit(id: number, m: string, a: unknown[]): Promise<unknown>; control(id: number, on: boolean): void; onAir(): boolean; busy(): boolean; done(): void;
  };
  const pulse = new Pulse();
  r.let.set(1, 'd'); r.linked.add(1); r.pulses.set(1, pulse); r.controller = 1;
  const alive = setInterval(() => pulse.heard(performance.now(), performance.now()), 50);
  pulse.heard(performance.now(), performance.now());
  return {
    tx, over, r, here: (c: Ft8TxCommand) => core.ft8Tx(c as never), phone: (c: Ft8TxCommand) => r.transmit(1, 'ft8Tx', [c]), gone: () => clearInterval(alive),
    asks: (m: string, a: unknown[]) => refusal(m, a, { allowed: true, mine: true, transmit: true, onAir: () => r.onAir(), busy: () => r.busy(), role: tx.state().role }),
    end: () => { clearInterval(alive); r.done(); tx.stop(); },
  };
}
test.before(() => { saveSettings({ ...getSettings(), mycall: 'W1AW', remote: { enabled: false, control: true, transmit: true } }); });

test('remote tx: FT8 started at the station is the station\'s, also after the phone used it', async () => {
  for (const c of [{ a: 'auto', cq: true }, { a: 'cq' }, { a: 'enable', on: true }] as Ft8TxCommand[]) {
    const s = station();
    await s.phone({ a: 'set', p: { txFreq: 1200 } });
    assert.equal(s.asks('ft8Tx', [{ a: 'cq' }]), '', 'the phone may start');
    s.here(c);
    assert.ok(s.tx.state().enabled);
    assert.equal(s.asks('ft8Tx', [{ a: 'cq' }]), ON_AIR, `not over the station's own: ${JSON.stringify(c)}`);
    assert.equal(s.asks('rttySend', ['x']), ON_AIR);
    s.r.control(1, false);
    assert.ok(s.tx.state().enabled, 'and it goes on when the phone gives control back');
    s.end();
  }
});

test('remote tx: what the phone started stops with it', async () => {
  const s = station();
  await s.phone({ a: 'enable', on: true });
  s.here({ a: 'set', p: { txFreq: 900 } }); s.here({ a: 'caller', call: 'K1ABC' });
  assert.ok(s.tx.state().enabled);
  assert.equal(s.asks('ft8Tx', [{ a: 'cq' }]), '', 'still the phone\'s: nobody started it at the station');
  s.r.control(1, false);
  assert.ok(!s.tx.state().enabled);
  s.end();
});

test('remote tx: text sent by the phone does not end the watch on its FT8', async () => {
  const s = station();
  await s.phone({ a: 'enable', on: true });
  await s.r.transmit(1, 'rttySend', ['CQ']);
  s.over.on = false; s.tx.enable(false);      // both have ended
  await sleep(450);
  assert.ok(s.r.watch, 'FT8 can go on by itself, so the phone is still watched');
  s.tx.st.enabled = true;                     // the other station calls again
  s.gone();
  await sleep(2700);
  assert.ok(!s.tx.state().enabled, 'stopped 2 seconds after the phone was lost');
  s.end();
});

test('remote tx: a text of the phone is watched until it is over, and then it is free', async () => {
  const s = station();
  await s.r.transmit(1, 'rttySend', ['CQ']);
  await sleep(300); assert.ok(s.r.watch);
  s.over.on = false; await sleep(450); assert.ok(!s.r.watch);
  s.over.on = true; assert.equal(s.asks('rttySend', ['x']), ON_AIR, 'the next one is the station\'s');
  s.end();
});

test('remote tx: Fox and Hound stay at the station', () => {
  for (const role of ['fox', 'hound'] as const) {
    const s = station();
    s.here({ a: 'role', role });
    for (const c of [{ a: 'enable', on: true }, { a: 'cq' }, { a: 'caller', call: 'K1ABC' }, { a: 'set', p: { txFreq: 500 } }]) assert.equal(s.asks('ft8Tx', [c]), NOT_AS_FOX, role + JSON.stringify(c));
    for (const c of [{ a: 'enable', on: false }, { a: 'log' }, { a: 'dismissLog' }, { a: 'halt' }]) assert.equal(s.asks('ft8Tx', [c]), '', role + JSON.stringify(c));
    assert.equal(s.asks('rttySend', ['x']), '', 'the other modes are not concerned');
    s.end();
  }
});

test('remote: a station key that can\'t be read is made anew by turning it off and on, and only then', async () => {
  const set = async (p: object) => { const s = { ...getSettings(), remote: { ...getSettings().remote, ...p } }; await sealSecrets(s); saveSettings(s); };
  /** DigiStation starts again, here or on another computer. */
  const restart = (here: boolean) => { readable = here; return openSecrets(); };
  await set({ enabled: true });
  const first = remoteSecret().key;
  assert.match(first ?? '', /^[0-9a-f]{64}$/);
  await set({ enabled: false }); await set({ enabled: true });
  assert.equal(remoteSecret().key, first, 'one that can be read stays');
  await restart(false);
  assert.equal(remoteSecret().key, undefined);
  await set({ control: true });
  await restart(true); assert.equal(remoteSecret().key, first, 'saving something else leaves it alone'); await restart(false);
  await set({ enabled: false }); await set({ enabled: true });
  await restart(true);
  assert.match(remoteSecret().key ?? '', /^[0-9a-f]{64}$/);
  assert.notEqual(remoteSecret().key, first);
});
