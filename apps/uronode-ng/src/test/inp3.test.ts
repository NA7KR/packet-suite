/**
 * File Name inp3.test.ts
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
 * Purpose : INP3: link times and routes by time.
 *
 * INP3: RIF frames byte for byte, and three nodes in a row (A - B - C) on
 * AXUDP with INP3 on and NODES broadcasts off: L3RTT measures the links,
 * RIFs carry the routes, A reaches C over NET/ROM through B, and when C
 * goes away A hears so from B.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig, Config } from '../config';
import { Channel } from '../channel';
import { encodeRif, parseRif, INP3_HORIZON } from '../netrom/netrom';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';

/** AX.25 address field bytes for a call, as in a RIF (no end bit) */
function addr(call: string, ssid: number): number[] {
  const b = [...call.padEnd(6, ' ')].map(c => c.charCodeAt(0) << 1);
  return [...b, 0x60 | (ssid << 1)];
}

test('RIF frames: our encoding, and one built by hand the way BPQ and XRouter send them', () => {
  const [f] = encodeRif([{ call: 'TEST-1', hops: 0, tt: 0, alias: 'AAA' }, { call: 'W1AW-7', hops: 2, tt: 345, alias: '' }]);
  assert.deepEqual([...f], [0xff,
    ...addr('TEST', 1), 0, 0, 0, 5, 0, 0x41, 0x41, 0x41, 0,
    ...addr('W1AW', 7), 2, 0x01, 0x59, 0]);
  assert.deepEqual(parseRif(f), [{ call: 'TEST-1', hops: 0, tt: 0, alias: 'AAA' }, { call: 'W1AW-7', hops: 2, tt: 345, alias: '' }]);

  // an alias padded with spaces, an IP address option (type 1) we skip, and a "gone" entry
  const hand = Buffer.from([0xff,
    ...addr('N0CALL', 3), 1, 0x00, 0x20, 8, 0, ...Buffer.from('BBS   '), 6, 1, 44, 0, 0, 1, 0,
    ...addr('W1AW', 0), 3, 0xea, 0x60, 0]);
  assert.deepEqual(parseRif(hand), [{ call: 'N0CALL-3', hops: 1, tt: 32, alias: 'BBS' }, { call: 'W1AW', hops: 3, tt: INP3_HORIZON, alias: '' }]);

  // a long table goes out in frames of at most 256 bytes
  const many = encodeRif(Array.from({ length: 40 }, (_, i) => ({ call: `W${i}AW`, hops: 1, tt: 10 + i, alias: `N${i}` })));
  assert.ok(many.length > 1 && many.every(b => b.length <= 256 && b[0] === 0xff));
  assert.equal(many.flatMap(b => parseRif(b)).length, 40);
});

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
async function until(fn: () => boolean, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await new Promise(r => setTimeout(r, 30)); }
}

/** Settings for one of the two nodes. */
function nodeConfig(call: string, alias: string, udp: number, peers: [string, number][]): Config {
  const c = defaultConfig();
  c.node.call = call; c.node.alias = alias; c.node.sysopCall = call.replace(/-\d+$/, '');
  c.telnet.enabled = false; c.web.enabled = false;
  c.ports = [{
    ...c.ports[0], udpPort: udp, udpBind: '127.0.0.1', frack: 2, nodesBroadcast: false, inp3: true,
    peers: peers.map(([pc, pu]) => ({ call: pc, host: '127.0.0.1', port: pu, broadcast: true, enabled: true, quality: 192 })),
  }];
  c.netrom.timeoutSec = 10;
  c.netrom.l3rttSec = 1;
  return c;
}

const dirs: string[] = [];
/** A node in a folder of its own. */
function start(cfg: Config) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-inp3-'));
  dirs.push(d);
  fs.writeFileSync(path.join(d, 'uronode.json'), JSON.stringify(cfg));
  return boot(d, () => {});
}

const P1 = testPorts(), P2 = P1 + 1, P3 = P1 + 2;
const A = start(nodeConfig('TEST-1', 'AAA', P1, [['TEST-2', P2]]));
const B = start(nodeConfig('TEST-2', 'BBB', P2, [['TEST-1', P1], ['TEST-3', P3]]));
const C = start(nodeConfig('TEST-3', 'CCC', P3, [['TEST-2', P2]]));
let cRunning = true;

after(async () => {
  await Promise.all([A.stop(), B.stop(), cRunning ? C.stop() : Promise.resolve()]);
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test('INP3 without NODES broadcasts: A learns C (2 hops) through B, connects to it, and hears when it is gone', async () => {
  const nbB = () => A.node.netrom.neighbours.get('udp|TEST-2');
  await until(() => !!nbB()?.inp3 && nbB()!.rtt !== undefined, 15000, 'A measures B and sees INP3');
  await until(() => A.node.netrom.findDest('CCC')?.routes[0]?.hops === 2, 15000, 'route to C from B\'s RIF');
  const c = A.node.netrom.findDest('CCC')!;
  assert.equal(c.call, 'TEST-3');
  assert.ok(c.routes[0].tt! >= 2, 'time = both links');
  assert.equal(A.node.netrom.findDest('BBB')?.routes[0].hops, 1);
  assert.ok(!A.node.netrom.findDest('AAA'), 'split horizon: B does not tell A about A');
  const listed = A.node.netrom.nodesList().find(n => n.call === 'TEST-3')!;
  assert.equal(listed.hops, 2);
  assert.ok(listed.time! >= 20);
  assert.ok(A.node.netrom.routesList().some(r => r.call === 'TEST-2' && r.inp3 && r.rtt !== null));

  // a user on A connects to C over NET/ROM, through B
  const ch = new TestChannel('USER-3');
  const sess = A.node.runSession(ch, 'web', 'test', 'USER-3');
  await until(() => ch.out.includes('AAA:TEST-1}'), 5000, 'prompt');
  ch.type('C CCC s');
  await until(() => ch.out.includes('*** Connected to CCC:TEST-3'), 15000, 'netrom connect through B');
  assert.ok([...C.node.sessions].some(s => s.call === 'USER-3' && s.via === 'netrom'));
  ch.type('B');
  await until(() => ch.out.includes('*** Reconnected to AAA:TEST-1'), 15000, 'back on A');
  ch.type('B');
  await sess;
  assert.ok(B.node.netrom.l3Fwd > 0, 'B forwarded the circuit');

  // C goes away: B stops getting L3RTT answers, drops C and tells A
  await C.stop();
  cRunning = false;
  await until(() => !A.node.netrom.findDest('CCC'), 20000, 'A drops C after B\'s horizon RIP');
  assert.ok(A.node.netrom.findDest('BBB'), 'B itself is still there');
});

test('L3RTT goes to neighbours heard lately; one that never answers is left alone until heard again', async () => {
  const { NetRom } = await import('../netrom/netrom');
  const cfg = defaultConfig();
  cfg.node.call = 'TEST-9';
  cfg.ports = [{ ...cfg.ports[0], inp3: true }];
  let calls = 0;
  const nr = new NetRom(cfg, { connect: () => { calls++; return new Promise(() => {}); } } as any);
  const mk = (call: string, lastHeard: number) => ({ key: `udp|${call}`, port: 'udp', call, digis: [], quality: 192, locked: false, link: null, connecting: false, queue: [], lastUsed: 0, lastHeard });
  const fresh = mk('W1AW-3', Date.now() - 60_000), old = mk('N0CALL-3', Date.now() - 24 * 3600_000);
  nr.neighbours.set(fresh.key, fresh);
  nr.neighbours.set(old.key, old);
  for (let i = 0; i < 6; i++) nr.rttTick();
  assert.equal(calls, 1, 'one link attempt to the neighbour heard lately, none to the old one');
  assert.equal((fresh as any).rttGaveUp, fresh.lastHeard, 'gave up after 3 unanswered');
  assert.ok(!(old as any).rttSent);
  const sentBefore = fresh.queue.length;
  nr.rttTick();
  assert.equal(fresh.queue.length, sentBefore, 'nothing more until heard again');
  fresh.lastHeard = Date.now();
  nr.rttTick();
  assert.equal(fresh.queue.length, sentBefore + 1, 'heard again: measured again');
});
