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
 * The stand-ins can drop the connection, stay silent or answer with an error, which is what a crash, a restart or a
 * hanging program looks like from here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { HrdPtt, RigctldPtt, hrdFrame, hrdUnframe, radiosReleased } from '../transports/ptt';

process.env.URO_QUIET = '1';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Wait until something is true; fail with `what` when it takes too long. */
const until = async (cond: () => boolean, what: string, ms = 6000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(20); }
};

/**
 * A rig control program with a radio behind it. `got` has the commands of each connection, `tx` is what the radio does.
 * A command in `mute` works but is not answered; one in `refuse` is answered with an error and does nothing.
 */
class FakeRig {
  got: string[][] = [];
  tx = false;
  mute: string[] = [];
  refuse: string[] = [];
  port = 0;
  private srv: net.Server | null = null;
  private socks = new Set<net.Socket>();

  constructor(private hrd = false) {}

  /** Listen; the second time on the same port again. */
  async up() {
    this.srv = net.createServer(s => this.accept(s));
    await new Promise<void>(r => this.srv!.listen(this.port, '127.0.0.1', () => r()));
    this.port = (this.srv.address() as net.AddressInfo).port;
  }
  /** Every connection breaks. */
  drop() { for (const s of this.socks) s.destroy(); }
  /** The program is gone. */
  async down() { const c = new Promise(r => this.srv?.close(r)); this.drop(); await c; }

  /** One client. */
  private accept(s: net.Socket) {
    this.socks.add(s);
    s.on('close', () => this.socks.delete(s));
    s.on('error', () => undefined);
    const mine: string[] = [];
    this.got.push(mine);
    let buf: Buffer = Buffer.alloc(0);
    s.on('data', d => {
      buf = Buffer.concat([buf, d]);
      if (this.hrd) {
        for (let m = hrdUnframe(buf); m; m = hrdUnframe(buf)) { buf = m.rest; this.answer(s, mine, m.text.replace(/^\[\d+\] /, '')); }
      } else {
        for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10)) { const l = buf.subarray(0, i).toString(); buf = buf.subarray(i + 1); this.answer(s, mine, l); }
      }
    });
  }
  /** Do one command and answer it. */
  private answer(s: net.Socket, mine: string[], t: string) {
    mine.push(t);
    const bad = this.refuse.includes(t);
    const key = /^(?:T|set button-select TX) ([01])$/.exec(t);
    if (key && !bad) this.tx = key[1] === '1';
    if (this.mute.includes(t)) return;
    if (!this.hrd) { s.write(bad ? 'RPRT -5\n' : t === 't' ? '0\n' : 'RPRT 0\n'); return; }
    s.write(hrdFrame(bad ? 'ERROR' : ({ 'get context': '1', 'get radio': 'FTDX10', 'get buttons': 'MOX,TX,TUNE' } as Record<string, string>)[t] ?? 'OK'));
  }
}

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
  // VARA: a command port and the data port after it
  let cmd: net.Socket | null = null;
  const vport = 41500 + Math.floor(Math.random() * 50) * 2;
  const c = net.createServer(s => { cmd = s; s.on('data', () => s.write('OK\r')); s.on('error', () => undefined); }).listen(vport, '127.0.0.1');
  const socks: net.Socket[] = [];
  const d = net.createServer(s => { socks.push(s); s.on('error', () => undefined); }).listen(vport + 1, '127.0.0.1');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-ptt-'));
  const cfg = defaultConfig();
  cfg.node.call = 'N0CALL-3'; cfg.node.alias = 'TSTND'; cfg.node.sysopCall = 'N0CALL';
  cfg.telnet.enabled = false; cfg.web.enabled = false; cfg.applications = [];
  cfg.ports = [{ name: 'hf', enabled: true, kind: 'vara', description: 'HF', host: '127.0.0.1', tcpPort: vport, varaMode: 'hf',
    pttKind: 'rigctld', pttHost: '127.0.0.1', pttPort: R.port,
    paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: true, digipeat: false, beacon: '', beaconMin: 0 }];
  fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(cfg));
  const N = boot(dir, () => {});
  try {
    const port = N.node.vara.get('hf')!;
    await until(() => port.up && !!port.ptt?.up, 'VARA and rigctld up');
    cmd!.write('PTT ON\r');
    await until(() => R.tx, 'keyed');
    await R.down();
    cmd!.write('PTT OFF\r');
    await until(() => /may still be transmitting/.test(port.detail()), 'shown on the Ports page');
    let stopped = false;
    const stop = N.stop().then(() => { stopped = true; });
    await sleep(3000);
    assert.equal(stopped, false, 'the node does not end with the radio keyed');
    await R.up();
    await stop;
    assert.equal(R.tx, false, 'unkeyed before the end');
  } finally {
    await N.stop(); (cmd as net.Socket | null)?.destroy(); for (const s of socks) s.destroy(); c.close(); d.close(); await R.down();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
