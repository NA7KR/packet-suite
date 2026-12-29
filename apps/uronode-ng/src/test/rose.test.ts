/**
 * File Name rose.test.ts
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
 * Purpose : ROSE packets, and calls between two nodes.
 *
 * ROSE: the packets against the example in F6BVP's specification, two nodes on this computer linked by AXUDP,
 * and a bare neighbour that sends exactly the packets we choose.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig, Config } from '../config';
import { Channel } from '../channel';
import type { Ax25Link } from '../ax25/link';
import { PID_ROSE, Reassembler, buildCallRequest, normAddress, readCallRequest, readHeader } from '../rose/packet';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';

const EXAMPLE = Buffer.from(('10020b aa 2080178520 2080175520 2d 0000 7fc002 000f c91120470011 0a 2080178520 46364b4b522d38'
  + ' cb1120470011 0a 2080175520 46364256502d33').replace(/ /g, ''), 'hex');

/** A user at a keyboard: type() is what they type, `out` what they see. */
class TestChannel extends Channel {
  out = '';
  constructor(call: string) { super(call, 'test', 'local', '\n'); }
  /** One line and Enter. */
  type(line: string) { this.feed(Buffer.from(line + '\r')); }
  /** What the node sends to the user. */
  protected sendRaw(b: Buffer) { this.out += b.toString('latin1'); }
  /** Nothing ever waits. */
  queued() { return 0; }
  /** The user is gone. */
  disconnect() { this.ended('closed'); }
}

/** Wait until something is true; fail with `what` when it takes too long. */
async function until(fn: () => boolean, ms = 8000, what = 'condition') {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await new Promise(r => setTimeout(r, 15)); }
}

const PORT = testPorts();
const ADDR_A = '3100503001', ADDR_B = '3100503002';
/** Settings for node 1 or node 2. */
function config(n: 1 | 2): Config {
  const o = n === 1 ? 2 : 1;
  const c = defaultConfig();
  c.node.call = `RTEST${n}-1`; c.node.alias = n === 1 ? 'RAA' : 'RBB'; c.node.sysopCall = `RTEST${n}`;
  c.telnet.enabled = false; c.web.enabled = false; c.netrom.enabled = false;
  c.ports = [{ ...c.ports[0], udpPort: PORT + n, udpBind: '127.0.0.1', frack: 2, quality: 0, nodesBroadcast: false,
    peers: [{ call: `RTEST${o}-9`, host: '127.0.0.1', port: PORT + o, broadcast: true, enabled: true }] }];
  c.rose = {
    enabled: true, call: `RTEST${n}-9`, address: n === 1 ? ADDR_A : ADDR_B, users: true,
    neighbours: [{ enabled: true, call: `RTEST${o}-9`, port: 'udp', digis: [] }, { enabled: true, call: 'BARE-9', port: 'udp', digis: [] }],
    routes: [{ prefix: '3100', neighbours: [`RTEST${o}-9`] }, { prefix: '3100503009', neighbours: ['BARE-9'] }],
  };
  return c;
}

const dirs: string[] = [];
/** A node in a folder of its own. */
function start(cfg: Config) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-rose-'));
  dirs.push(d);
  fs.writeFileSync(path.join(d, 'uronode.json'), JSON.stringify(cfg));
  return boot(d, () => {});
}
const A = start(config(1)), B = start(config(2));
const srv = net.createServer(sock => { sock.on('error', () => {}); sock.write('Callsign : '); sock.on('data', d => sock.write(d)); });
after(async () => {
  srv.close();
  await Promise.all([A.stop(), B.stop()]);
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test('Call Request: the example of the specification, both ways', () => {
  assert.equal(EXAMPLE.length, 15 + 0x2d);
  const r = readCallRequest(EXAMPLE);
  assert.ok(r !== 'bad');
  assert.equal(r.address, '2080178520');
  assert.deepEqual(r.request, { called: { address: '2080178520', call: 'F6KKR-8' }, calling: { address: '2080175520', call: 'F6BVP-3' }, tag: 0xc002 });
  assert.equal(readHeader(EXAMPLE)!.lci, 2);
  assert.deepEqual(buildCallRequest(2, r.request!), EXAMPLE);
});

test('Call Request: SSID 0, unknown facilities skipped, damaged ones refused, never a crash', () => {
  const req = { called: { address: ADDR_A, call: 'F3KT' }, calling: { address: ADDR_B, call: 'K7ABC-12' }, tag: 7 };
  const b = buildCallRequest(300, req);
  assert.ok(b.includes('F3KT-0') && b.includes('K7ABC-12'));
  assert.equal(readHeader(b)!.lci, 300);
  assert.deepEqual((readCallRequest(b) as { request: unknown }).request, req);
  // a digipeater facility (0xEB) and a 1-byte one (0x3F) in the ROSE set
  const extra = Buffer.from('3f00eb07' + '8c6e8462406060'.slice(0, 14), 'hex');
  const x = Buffer.concat([b.subarray(0, 14), Buffer.from([b[14] + extra.length]), b.subarray(15, 17), extra, b.subarray(17)]);
  assert.deepEqual((readCallRequest(x) as { request: unknown }).request, req);
  for (let n = 0; n < b.length; n++) { const r = readCallRequest(b.subarray(0, n)); assert.ok(r === 'bad' || r.request === null, `cut at ${n}`); }
  for (let k = 0; k < 20000; k++) { const y = Buffer.from(b); for (let j = 0; j < 3; j++) y[3 + Math.floor(Math.random() * (y.length - 3))] = Math.floor(Math.random() * 256); readCallRequest(y); }
});

test('addresses and segments', () => {
  assert.equal(normAddress('3100 503-001'), ADDR_A);
  assert.equal(normAddress('503001'), '');
  const r = new Reassembler();
  assert.equal(r.add(Buffer.from([0x82, PID_ROSE, 1, 2])), null);
  assert.equal(r.add(Buffer.from([1, 3, 4])), null);
  assert.deepEqual(r.add(Buffer.from([0, 5])), { pid: PID_ROSE, data: Buffer.from([1, 2, 3, 4, 5]) });
  // one missing: the rest is thrown away
  r.add(Buffer.from([0x82, PID_ROSE, 1]));
  assert.equal(r.add(Buffer.from([0, 5])), null);
  assert.equal(r.add(Buffer.from([])), null);
});

test('a user on A calls node B over ROSE by its short address, uses it and comes back', async () => {
  await until(() => A.node.stack.ports.get('udp')!.up && B.node.stack.ports.get('udp')!.up, 5000, 'ports');
  await new Promise(r => setTimeout(r, 200));
  const ch = new TestChannel('USER-3');
  const sess = A.node.runSession(ch, 'web', 'test', 'USER-3');
  await until(() => ch.out.includes('RAA:RTEST1-1}'), 5000, 'prompt');
  ch.type('C RTEST2-1 503002');
  await until(() => ch.out.includes('*** Connected to RTEST2-1 at 3100 503002'), 8000, 'connected: ' + ch.out);
  await until(() => ch.out.includes('Welcome to RBB:RTEST2-1'), 8000, 'greeting');
  const there = [...B.node.sessions].find(s => s.call === 'USER-3')!;
  assert.equal(there.via, 'rose');
  assert.equal(there.sysop, false);
  assert.equal(there.from, `${ADDR_A} via RTEST1-9`);
  // A sent the restart, so it picks channels from the top (6.2)
  assert.equal(A.node.rose.calls()[0].lci, 50);
  ch.type('H connect');
  await until(() => ch.out.includes('brings you back here.'), 8000, 'a long answer');
  ch.type('S');
  await until(() => /USER-3 +3100 503001/.test(ch.out), 8000, 'ROSE call in Sessions');
  ch.type('B');
  await until(() => ch.out.includes('*** Reconnected to RAA:RTEST1-1'), 8000, 'back on A');
  await until(() => !A.node.rose.calls().length && !B.node.rose.calls().length, 5000, 'calls gone');
  ch.type('ROSE');
  await until(() => /RTEST2-9 +udp +ready/.test(ch.out), 5000, 'ROSE command');
  ch.type('B');
  await sess;
});

test('100 KB both ways to an application call, byte for byte; then B calls back on the same link', async () => {
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const cmd = `telnet 127.0.0.1 ${(srv.address() as net.AddressInfo).port}`;
  B.node.cfg.applications = [{ call: 'RTEST2-8', alias: 'RBBBS', command: cmd, sendCall: false, quality: 0 }];
  const c = await A.node.rose.connect('USER-4', 'RTEST2-8', ADDR_B);
  const got: Buffer[] = [];
  c.on('data', d => got.push(d));
  const data = Buffer.alloc(100_000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7 + (i >> 8)) & 0xff;
  c.send(data);
  const size = () => got.reduce((n, b) => n + b.length, 0);
  await until(() => size() >= data.length + 11, 40000, 'echo');
  const all = Buffer.concat(got);
  assert.equal(all.subarray(0, 11).toString(), 'Callsign : ');
  assert.ok(all.subarray(11).equals(data));
  const back = await B.node.rose.connect('USER-5', 'RTEST1-1', ADDR_A);
  assert.equal(back.lci, 1);
  let text = '';
  back.on('data', d => { text += d.toString('latin1'); });
  await until(() => text.includes('Welcome to RAA'), 5000, 'greeting from A');
  back.disconnect(); c.disconnect();
  await until(() => !A.node.rose.calls().length && !B.node.rose.calls().length, 8000, 'calls gone');
});

test('calls that can\'t be made say why', async () => {
  await assert.rejects(A.node.rose.connect('USER-4', 'NOBODY-3', ADDR_B), /nothing answers to that call/);
  await assert.rejects(A.node.rose.connect('USER-4', 'RTEST2-1', '3100999999'), /not obtainable/); // B does not relay
  await assert.rejects(A.node.rose.connect('USER-4', 'F6KKR-8', '2080178520'), /no route to 2080 178520/);
  await assert.rejects(A.node.rose.connect('USER-4', 'RTEST1-1', ADDR_A), /own address/);
  B.node.cfg.rose.users = false;
  await assert.rejects(A.node.rose.connect('USER-4', 'RTEST2-1', ADDR_B), /nothing answers/);
  B.node.cfg.rose.users = true;
});

// ---------------------------------------------------------------- a bare neighbour, packet by packet

const P = (hex: string) => Buffer.from(hex.replace(/ /g, ''), 'hex');
let bare: Ax25Link;
let seen: string[] = [];
const tx = (hex: string) => bare.send(P(hex), PID_ROSE);
const wait = (hex: string) => until(() => seen.includes(hex.replace(/ /g, '')), 5000, `${hex}; got ${seen.join(' ')}`);
const callTo = (lci: number, call: string, address = ADDR_A) =>
  bare.send(buildCallRequest(lci, { called: { address, call }, calling: { address: '3100503009', call: 'BARE-3' }, tag: 1 }), PID_ROSE);

test('only a listed neighbour may open a ROSE link', async () => {
  await assert.rejects(B.node.stack.connect('udp', 'STRNGR-9', 'RTEST1-9'), /busy/);
  bare = await B.node.stack.connect('udp', 'BARE-9', 'RTEST1-9');
  bare.on('data', (pid: number, d: Buffer) => { assert.equal(pid, PID_ROSE); seen.push(d.toString('hex')); });
});

test('restart, a call, refused calls, unknown channels', async () => {
  callTo(5, 'RTEST1-1'); // before the restart: ignored
  tx('1000fb0000');
  await wait('1000ff');
  assert.equal(seen.length, 1);
  callTo(6, 'WP'); // FPAC's White Pages: nothing here answers
  await wait('100613 05 78');
  tx('100617');
  callTo(7, 'RTEST1-1', '3100999999');
  await wait('100713 0d 00');
  tx('100717');
  const bad = buildCallRequest(8, { called: { address: ADDR_A, call: 'RTEST1-1' }, calling: { address: '3100503009', call: 'BARE-3' }, tag: 1 });
  bad[15 + 7 + 11] = 0xff; // a byte of the called address that is no digit
  bare.send(bad, PID_ROSE);
  await wait('100813 03 4c');
  tx('100817');
  tx('100901'); // RR on a channel with no call
  await wait('100913 13 24');
  const n = seen.length;
  tx('100a13 0000'); tx('100a17'); tx('1000'); tx('ffffff'); // no answer to these
  await new Promise(r => setTimeout(r, 200));
  assert.equal(seen.length, n);
});

test('a lost packet and a wrong acknowledgement reset the call, and the data arrives again', async () => {
  seen = [];
  const calls: import('../rose/rose').RoseCall[] = [];
  A.node.rose.once('incoming', c => calls.push(c));
  callTo(3, 'RTEST1-1');
  await wait('10030f 0000');
  await until(() => seen.some(x => x.startsWith('100300')), 5000, 'first data packet');
  const c = calls[0];
  // P(S) 1 when 0 is expected: they lost one
  tx('100302 41');
  await wait('10031b 0000');
  const first = seen.find(x => x.startsWith('100300'))!;
  seen = [];
  tx('10031f');
  await wait(first); // sent again from 0
  assert.equal(c.state, 'data');
  tx('1003e1'); // acknowledges 7, never sent
  await wait('10031b 0000');
  tx('10031b 0000'); // two resets that cross
  await wait('10031f');
  assert.equal(c.state, 'data');
  tx('100323 01');
  await wait('100327');
  tx('100313 0000');
  await wait('100317');
  assert.equal(c.state, 'closed');
});

test('RNR stops the data, RR starts it; the window is 7; qualified data stays out of the session', async () => {
  seen = [];
  const calls: import('../rose/rose').RoseCall[] = [];
  B.node.cfg.applications = [];
  A.node.cfg.applications = [{ call: 'RTEST1-8', alias: 'RABBS', command: `telnet 127.0.0.1 ${(srv.address() as net.AddressInfo).port}`, sendCall: false, quality: 0 }];
  A.node.rose.once('incoming', c => calls.push(c));
  callTo(4, 'RTEST1-8');
  await until(() => seen.some(x => x.startsWith('100400')), 5000, 'the program\'s prompt');
  tx('100425'); // RNR, P(R) 1
  await until(() => !calls[0].queued, 5000, 'acknowledged');
  const data = () => seen.filter(x => x.startsWith('1004') && !(parseInt(x.slice(4, 6), 16) & 1));
  calls[0].send(Buffer.alloc(3000, 0x55));
  await new Promise(r => setTimeout(r, 200));
  assert.equal(data().length, 1);
  tx('100421'); // RR
  await until(() => data().length === 8, 5000, 'seven more');
  await new Promise(r => setTimeout(r, 200));
  assert.equal(data().length, 8);
  const before = calls[0].bytesIn;
  tx('900400 4142'); // Q bit; P(R) 0 acknowledges all seven (1 to 7)
  await until(() => data().length > 8, 5000, 'the rest');
  assert.equal(calls[0].bytesIn, before);
  // a restart on a running link: every call on it is gone
  tx('1000fb0000');
  await wait('1000ff');
  assert.equal(calls[0].state, 'closed');
});

test('when the link goes, its calls end and the next call opens it again', async () => {
  seen = [];
  let why = '';
  const calling = A.node.rose.connect('USER-6', 'BARE-3', '3100503009');
  await until(() => seen.some(x => x.slice(4, 6) === '0b'), 5000, 'call request');
  const lci = seen.find(x => x.slice(4, 6) === '0b')!.slice(0, 4);
  tx(`${lci}0f`); // Call Accepted with nothing after the header (5.7)
  const c = await calling;
  c.on('closed', w => { why = w; });
  bare.abort();
  await until(() => !!why, 5000, 'call ended');
  assert.match(why, /the link to BARE-9 was lost/);
  const again = await B.node.rose.connect('USER-7', 'RTEST1-1', ADDR_A);
  again.disconnect();
});

test('settings that can\'t work leave ROSE off, with the reason', () => {
  const r = A.node.cfg.rose, call = r.call, address = r.address;
  r.call = A.node.call;
  A.node.rose.start();
  assert.match(A.node.rose.problem, /already used by this node/);
  r.call = call; r.address = '3100';
  A.node.rose.start();
  assert.match(A.node.rose.problem, /10 digits/);
  assert.equal(A.node.rose.running, false);
  r.address = address;
  A.node.rose.start();
  assert.equal(A.node.rose.problem, '');
  assert.equal(A.node.rose.running, true);
});

test('ROSE is off in a new configuration', () => {
  assert.equal(defaultConfig().rose.enabled, false);
});
