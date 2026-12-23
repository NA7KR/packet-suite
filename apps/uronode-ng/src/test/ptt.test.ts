/**
 * File Name ptt.test.ts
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
 * Purpose : Keying the radio through HRD and rigctld, with the safety cut-off.
 *
 * VARA HF can't key the radio: the VARA port keys it on VARA's PTT ON / OFF
 * through HRD (TCP 7809, v5 framing) or Hamlib rigctld, and unkeys it if
 * PTT OFF never comes or VARA goes away.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { VaraPort } from '../transports/vara';
import { hrdFrame, hrdUnframe } from '../transports/ptt';
import type { PortConfig } from '../config';

process.env.URO_QUIET = '1';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Wait until something is true; fail with `what` when it takes too long. */
const until = async (cond: () => boolean, what: string, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(20); }
};
const listen = (srv: net.Server) => new Promise<number>(r => srv.listen(0, '127.0.0.1', () => r((srv.address() as net.AddressInfo).port)));

/** VARA stand-in: just the two ports; say() sends a line on the command port. */
async function fakeVara() {
  const v = { cmd: null as net.Socket | null, cmds: [] as string[], data: null as net.Socket | null };
  const c = net.createServer(s => { v.cmd = s; s.on('data', d => { for (const l of d.toString().split('\r')) if (l) { v.cmds.push(l); s.write('OK\r'); } }); });
  // the data port must be command port + 1: retry until a free pair is found
  for (;;) {
    const port = await listen(c);
    const d = net.createServer(s => { v.data = s; });
    const ok = await new Promise<boolean>(r => { d.once('error', () => r(false)); d.listen(port + 1, '127.0.0.1', () => r(true)); });
    if (ok) return { v, port, say: (l: string) => v.cmd!.write(l + '\r'), close: () => { v.cmd?.destroy(); v.data?.destroy(); c.close(); d.close(); } };
    await new Promise(r => c.close(r));
  }
}

/** HRD Rig Control stand-in: answers the v5-framed commands like HRD does. */
async function fakeHrd() {
  const h = { cmds: [] as string[], tx: false };
  const srv = net.createServer(s => {
    s.on('error', () => undefined);
    let buf: Buffer = Buffer.alloc(0);
    s.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (let m = hrdUnframe(buf); m; m = hrdUnframe(buf)) {
        buf = m.rest;
        const t = m.text.replace(/^\[\d+\] /, '');
        h.cmds.push(m.text);
        let r = 'OK';
        if (t === 'get context') r = '1';
        else if (t === 'get radio') r = 'FTDX10';
        else if (t === 'get buttons') r = 'ATT,IPO,MOX,TX,TUNE';
        else if (/^set button-select TX [01]$/.test(t)) h.tx = t.endsWith('1');
        s.write(hrdFrame(r));
      }
    });
  });
  const port = await listen(srv);
  return { h, port, close: () => srv.close() };
}

const cfg = (o: Partial<PortConfig>): PortConfig => ({ name: 'hf', enabled: true, kind: 'vara', description: 'HF', host: '127.0.0.1', varaMode: 'hf',
  paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: false, digipeat: false, beacon: '', beaconMin: 0, ...o });

test('HRD: VARA PTT ON / OFF key and unkey the radio; a missing PTT OFF is cut off', async () => {
  const V = await fakeVara(), H = await fakeHrd();
  const p = new VaraPort(cfg({ tcpPort: V.port, pttKind: 'hrd', pttHost: '127.0.0.1', pttPort: H.port, pttMaxSec: 1 }));
  p.myCalls = ['NA7KR-3'];
  p.start();
  try {
    await until(() => p.up && !!p.ptt?.up, 'VARA and HRD up');
    assert.ok(H.h.cmds.includes('get context'), 'HRD asked for its context first');
    assert.match(p.detail(), /PTT HRD 127\.0\.0\.1:\d+ · FTDX10/);
    V.say('PTT ON');
    await until(() => H.h.tx, 'keyed');
    assert.ok(H.h.cmds.includes('[1] set button-select TX 1'), 'the TX button, with HRD\'s context');
    V.say('PTT OFF');
    await until(() => !H.h.tx, 'unkeyed');
    // PTT ON and then nothing: unkeyed after pttMaxSec
    V.say('PTT ON');
    await until(() => H.h.tx, 'keyed again');
    await until(() => !H.h.tx, 'safety unkey', 3000);
    // VARA goes away while keyed: unkeyed at once
    V.say('PTT ON');
    await until(() => H.h.tx, 'keyed a third time');
    V.v.cmd!.destroy();
    await until(() => !H.h.tx, 'unkeyed when VARA went away', 2000);
  } finally { p.stop(); V.close(); H.close(); }
});

test('rigctld: T 1 / T 0', async () => {
  const V = await fakeVara();
  const got: string[] = [];
  const srv = net.createServer(s => s.on('error', () => undefined).on('data', d => { for (const l of d.toString().split('\n')) if (l) { got.push(l); s.write(l === 't' ? '0\n' : 'RPRT 0\n'); } }));
  const port = await listen(srv);
  const p = new VaraPort(cfg({ tcpPort: V.port, pttKind: 'rigctld', pttHost: '127.0.0.1', pttPort: port }));
  p.start();
  try {
    await until(() => p.up && !!p.ptt?.up, 'up');
    V.say('PTT ON'); await until(() => got.includes('T 1'), 'T 1');
    V.say('PTT OFF'); await until(() => got.includes('T 0'), 'T 0');
  } finally { p.stop(); V.close(); srv.close(); }
});

test('no PTT set (VARA FM keys the radio itself): PTT lines are only passed on', async () => {
  const V = await fakeVara();
  const p = new VaraPort(cfg({ tcpPort: V.port, varaMode: 'fm' }));
  const seen: boolean[] = [];
  p.on('ptt', on => seen.push(on));
  p.start();
  try {
    await until(() => p.up, 'up');
    assert.equal(p.ptt, null);
    V.say('PTT ON'); V.say('PTT OFF');
    await until(() => seen.length === 2, 'ptt events');
    assert.deepEqual(seen, [true, false]);
  } finally { p.stop(); V.close(); }
});

test('activity: signals heard, CQs and calls are recorded for the Ports page', async () => {
  const V = await fakeVara();
  const p = new VaraPort(cfg({ tcpPort: V.port }));
  p.start();
  try {
    await until(() => p.up, 'up');
    V.say('BUSY ON');
    await until(() => p.status().vara!.busy, 'busy');
    await sleep(1100);
    V.say('BUSY OFF');
    V.say('CQFRAME K7EK-1 2300');
    V.say('PENDING');
    V.say('CANCELPENDING');
    await until(() => p.activity.length >= 4, 'four activity entries');
    const what = p.status().vara!.activity.map(a => a.what);
    assert.match(what[0], /^signal on the frequency for 1 s$/);
    assert.equal(what[1], 'CQ from K7EK-1 2300');
    assert.match(what[2], /a station is calling/);
    assert.match(what[3], /did not complete/);
    assert.equal(p.status().vara!.busy, false);
  } finally { p.stop(); V.close(); }
});
