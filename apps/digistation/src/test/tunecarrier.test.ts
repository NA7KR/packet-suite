/**
 * File Name tunecarrier.test.ts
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
 * Purpose : Tests the Tune carrier and its window: the radio always goes back to receive and Tune works again.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-tunecarrier-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const electron = { app: { getPath: () => folder, getVersion: () => '0' }, safeStorage: { isEncryptionAvailable: () => false } };
const loader = Module as unknown as { _load(name: string, ...a: unknown[]): unknown }, load = loader._load;
loader._load = function (name, ...a) { return name === 'electron' ? electron : load.call(this, name, ...a); };
/* eslint-disable @typescript-eslint/no-require-imports */
const { Core } = require('../main/core') as typeof import('../main/core');
const { SwrMeter } = require('../main/swr') as typeof import('../main/swr');
const { getSettings, saveSettings } = require('../main/settings') as typeof import('../main/settings');

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(what: string, f: () => boolean, ms = 4000) {
  for (const end = Date.now() + ms; !f();) { if (Date.now() > end) assert.fail(`timed out: ${what}`); await sleep(5); }
}

/** A pretend rigctld that knows whether the radio is keyed. */
async function radio() {
  const st = { keyed: false, refuse: 0, asked: [] as string[], socks: [] as net.Socket[] };
  const srv = net.createServer(c => {
    st.socks.push(c);
    c.on('error', () => undefined);
    c.on('data', d => {
      for (const l of d.toString().trim().split('\n')) {
        st.asked.push(l);
        if (l === 'T 0' && st.refuse) { st.refuse--; c.write('RPRT -5\n'); continue; }
        if (l.startsWith('T ')) st.keyed = l === 'T 1';
        c.write(l === 'f' ? '14074000\n' : 'RPRT 0\n');
      }
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  return Object.assign(st, { port: (srv.address() as net.AddressInfo).port, end: () => { st.socks.forEach(s => s.destroy()); srv.close(); } });
}

/** The radio part of the core with a pretend sound card; the other engines are only what it asks of them. */
function station(port: number, bridgePort?: number) {
  saveSettings({ ...getSettings(), rig: { kind: 'hamlib', host: '127.0.0.1', port, hrdBridge: !!bridgePort, hrdBridgePort: bridgePort } });
  let done: (() => void) | null = null;
  const plays = { n: 0, on: false };
  const stopPlay = () => { plays.on = false; done?.(); };
  const c = Object.create(Core.prototype) as Record<string, unknown>;
  EventEmitter.call(c as never);
  // Auto ALC has its own tests: here only what Tune tells it
  const autoAlc = { sound: () => undefined, silence: () => undefined };
  const events: { type: string; on?: boolean; text?: string }[] = [];
  Object.assign(c, {
    autoAlc, tuning: false, stopTuneFn: null, rig: null, rigPoll: null, rigOpening: null, hamlibBridge: null, dialSets: 0, reopenMs: 100, unkeyDue: false, reopenTimer: null, ending: false, packet: null,
    swr: new SwrMeter({ settings: () => ({ source: 'off' }) as never, rig: () => undefined }),
    tx: Object.assign(new EventEmitter(), { state: () => ({ transmitting: false, tuning: false }), halt: stopPlay }),
    ft8: { running: !!bridgePort, dialHz: 14_074_000, setDial: () => undefined }, rtty: { transmitting: false }, freedv: { status: () => ({ talking: false }), isRunning: false },
    audio: { play: () => { plays.n++; plays.on = true; return new Promise<void>(r => { done = r; }); }, stopPlay },
  });
  (c as unknown as EventEmitter).on('radio', e => events.push(e));
  const core = c as unknown as { openRig(d: boolean): Promise<void>; closeRig(): void; tuneCarrier(on: boolean): Promise<void>; rig: unknown; tuning: boolean; swr: { tuning: boolean }; rtty: { transmitting: boolean } };
  return { core, plays, events };
}

test('Tune: the radio is lost while it is keyed: connected again, unkeyed, and the SWR stop is back', async () => {
  const r = await radio(), { core, plays, events } = station(r.port);
  try {
    await core.openRig(false);
    const tune = core.tuneCarrier(true);
    await until('on the air', () => r.keyed && plays.on);
    r.socks[0].destroy();
    await tune;
    assert.equal(core.tuning, false); assert.equal(core.swr.tuning, false); assert.equal(plays.on, false);
    assert.equal(events.filter(e => e.type === 'tune').at(-1)?.on, false);
    await until('back to receive', () => !r.keyed);
    await until('the radio is there', () => !!core.rig);
    // and Tune works again
    const again = core.tuneCarrier(true);
    await until('on the air again', () => r.keyed && plays.n === 2);
    await core.tuneCarrier(false); await again;
    assert.equal(r.keyed, false);
  } finally { core.closeRig(); r.end(); }
});

test('Radio lost while keyed: a refused unkeying is tried until the radio takes it', async () => {
  const r = await radio(), { core, plays } = station(r.port);
  try {
    await core.openRig(false);
    const tune = core.tuneCarrier(true);
    await until('on the air', () => r.keyed && plays.on);
    r.refuse = 2;
    r.socks[0].destroy();
    await tune;
    await until('back to receive', () => !r.keyed);
    await until('the radio is there', () => !!core.rig);
    assert.equal(r.refuse, 0);
  } finally { core.closeRig(); r.end(); }
});

test('Radio lost while HRD uses it through the bridge: opened again, and the bridge with it', async () => {
  const free = net.createServer();
  await new Promise<void>(d => free.listen(0, '127.0.0.1', d));
  const port = (free.address() as net.AddressInfo).port;
  await new Promise<void>(d => free.close(() => d()));
  const r = await radio(), { core } = station(r.port, port);
  const bridge = () => (core as unknown as { hamlibBridge: { status(): { on: boolean } } | null }).hamlibBridge;
  try {
    await core.openRig(false);
    await until('the bridge listens', () => !!bridge()?.status().on);
    const first = bridge();
    r.socks[0].destroy();
    await until('a new bridge listens', () => bridge() !== first && !!bridge()?.status().on);
    assert.ok(core.rig);
  } finally { core.closeRig(); r.end(); }
});

test('Tune: the radio is closed while it is keyed: the tone stops and the radio is unkeyed', async () => {
  const r = await radio(), { core, plays } = station(r.port);
  try {
    await core.openRig(false);
    const tune = core.tuneCarrier(true);
    await until('on the air', () => r.keyed && plays.on);
    core.closeRig();
    await until('the tone stops', () => !plays.on);
    await tune;
    await until('unkeyed', () => !r.keyed);
    assert.equal(core.tuning, false); assert.equal(core.swr.tuning, false);
  } finally { core.closeRig(); r.end(); }
});

test('Tune: a stop unkeys at once, also when the sound card does not answer', async () => {
  const r = await radio(), { core, plays } = station(r.port);
  (core as unknown as { audio: { stopPlay(): void } }).audio.stopPlay = () => undefined;
  try {
    await core.openRig(false);
    void core.tuneCarrier(true);
    await until('on the air', () => r.keyed && plays.on);
    void core.tuneCarrier(false);
    await until('back to receive', () => !r.keyed, 1000);
    await until('over', () => !core.tuning, 1000);
  } finally { core.closeRig(); r.end(); }
});

test('Tune: refused while a keyboard mode transmits', async () => {
  const r = await radio(), { core, events } = station(r.port);
  try {
    await core.openRig(false);
    core.rtty.transmitting = true;
    void core.tuneCarrier(true);
    await sleep(100);
    assert.equal(r.keyed, false);
    assert.ok(events.some(e => e.type === 'notice' && /transmitting/i.test(e.text ?? '')));
  } finally { await core.tuneCarrier(false); core.closeRig(); r.end(); }
});

// ---- the window, with as much of a page as it needs

/** An element with only what the Tune window uses. */
class El {
  l: Record<string, (() => void)[]> = {}; kids: unknown[] = []; className = ''; textContent = ''; open = false; onclick: (() => void) | null = null;
  classList = { toggle() { /* looks only */ } };
  constructor(readonly tag: string) {}
  /** Keeps the listener. */
  addEventListener(k: string, f: () => void) { (this.l[k] ??= []).push(f); }
  /** Not needed here. */
  setAttribute() { /* looks only */ }
  /** Adds children. */
  append(...k: unknown[]) { this.kids.push(...k); }
  /** Adds one child. */
  appendChild<T>(k: T) { this.kids.push(k); return k; }
  /** New children. */
  replaceChildren(...k: unknown[]) { this.kids = k; }
  /** Opens the dialog. */
  showModal() { this.open = true; }
  /** Closes it; as in a browser, 'close' comes a moment later. */
  close() { this.open = false; queueMicrotask(() => (this.l.close ?? []).forEach(f => f())); }
  /** The first element with this class. */
  find(cls: string): El | undefined { return this.className.includes(cls) ? this : this.kids.map(k => k instanceof El ? k.find(cls) : undefined).find(Boolean); }
}

test('Tune window: closing always stops the carrier, and Start works after it is opened again', async () => {
  const body = new El('body');
  (globalThis as unknown as { document: unknown }).document = { createElement: (t: string) => new El(t), body };
  // built for the browser, so not known to this project's types
  const { tunePopup } = require(path.join(__dirname, '../web/renderer/tunepopup.js')) as { tunePopup(api: unknown): { open(): void } };
  const calls: boolean[] = [];
  let tell: (e: { type: 'tune'; on: boolean }) => void = () => undefined;
  const popup = tunePopup({ onRadio: (f: typeof tell) => { tell = f; }, tune: async (on: boolean) => { calls.push(on); }, getSettings: async () => ({}), setTxGain: async () => undefined });
  popup.open();
  const dlg = body.kids[0] as El, btn = dlg.find('tune-go')!;
  btn.onclick!();
  dlg.close();                             // before DigiStation said that the carrier is on
  await sleep(5);
  assert.deepEqual(calls, [true, false]);
  tell({ type: 'tune', on: true }); tell({ type: 'tune', on: false });

  popup.open(); btn.onclick!(); tell({ type: 'tune', on: true });
  dlg.close(); await sleep(5);
  tell({ type: 'tune', on: false });       // comes when the window is closed already
  popup.open();
  assert.equal(btn.textContent, 'Start tune');
  calls.length = 0;
  btn.onclick!();
  assert.deepEqual(calls, [true]);
});
