/**
 * File Name sixpack.test.ts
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
 * Purpose : 6PACK packing, and two nodes over a stand-in radio.
 *
 * 6PACK: the byte packing (checked against a frame worked out by hand from
 * the Linux driver's rules), every frame length, bad checksums, and two
 * nodes on 6PACK ports talking through a stand-in "radio": a TCP server
 * acting as two 6PACK TNCs that hear each other.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig, Config } from '../config';
import { Ax25Channel } from '../channels';
import { encodeSixpack, SixpackDecoder, SIXP_INIT, SIXP_FOUND_TNC } from '../transports/sixpack';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';

/** A decoder that collects what it finds. */
function decoder() {
  const got = { frames: [] as Buffer[], bad: [] as string[], status: [] as number[], found: 0 };
  const d = new SixpackDecoder({ frame: f => got.frames.push(f), bad: w => got.bad.push(w), status: s => got.status.push(s), found: () => got.found++ });
  return { d, got };
}

test('6PACK packing: a frame worked out by hand, every length both ways, bad checksums refused', () => {
  // [TX delay 25, 0x01, checksum 0xFF-26 = 0xE5] in sextets: 0x19, 0x01, 0x01, 0x39
  assert.deepEqual([...encodeSixpack(Buffer.from([0x01]), 25)], [0xa0, 0x40, 0x19, 0x01, 0x01, 0x39, 0x40]);
  // 4 bytes in all (1 left over): 2 sextets for the last byte
  assert.equal(encodeSixpack(Buffer.from([1, 2]), 25).length, 2 + 4 + 2 + 1);
  // 5 bytes (2 left over): 3 sextets for the last two
  assert.equal(encodeSixpack(Buffer.from([1, 2, 3]), 25).length, 2 + 4 + 3 + 1);

  const { d, got } = decoder();
  for (let n = 1; n <= 300; n++) {
    const f = Buffer.from(Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff));
    const e = encodeSixpack(f, 30);
    assert.ok(e.subarray(2, -1).every(b => b < 0x40), 'only data bytes between the SEOFs');
    d.push(e);
    assert.deepEqual(got.frames.at(-1), f, `length ${n}`);
  }
  assert.equal(got.bad.length, 0);

  const e = encodeSixpack(Buffer.from('hello'), 25);
  e[4] ^= 0x01;
  d.push(e);
  assert.ok(got.bad[0]?.startsWith('bad checksum'));
  d.push(Buffer.from([SIXP_FOUND_TNC, 0x98, 0x50]));
  assert.equal(got.found, 1);
  assert.deepEqual(got.bad.slice(1), ['RX overrun']);
});

/** Two 6PACK TNCs on one channel: what one sends, the other receives (with DCD / RX status around it). */
function standInRadio(ports: number[]) {
  const socks: (net.Socket | null)[] = ports.map(() => null);
  const counts = { inits: 0, frames: 0, leds: 0, bad: [] as string[] };
  const servers = ports.map((p, i) => net.createServer(s => {
    socks[i] = s;
    const d = new SixpackDecoder({
      frame: f => {
        counts.frames++;
        const other = socks[1 - i];
        if (!other) return;
        // the far TNC: DCD, then RX + DCD, the frame (first byte: a status byte, not TX delay), SEOF, DCD off
        const e = encodeSixpack(f, 0);
        other.write(Buffer.concat([Buffer.from([0x88, 0x98]), e.subarray(1, -1), Buffer.from([0x40, 0x80])]));
      },
      bad: w => counts.bad.push(w), status: () => {}, found: () => {},
    });
    s.on('data', b => {
      for (const x of b) {
        if (x === SIXP_INIT) { counts.inits++; s.write(Buffer.from([SIXP_FOUND_TNC])); }
        if (x === 0x60) counts.leds++;
      }
      d.push(Buffer.from([...b].filter(x => x !== SIXP_INIT && x !== 0x60 && x !== 0x70)));
    });
    s.on('error', () => {});
    s.on('close', () => { if (socks[i] === s) socks[i] = null; });
  }).listen(p, '127.0.0.1'));
  // status bytes all the time, as a TNC does
  const t = setInterval(() => { for (const s of socks) s?.write(Buffer.from([0x80])); }, 300);
  return { counts, close: () => { clearInterval(t); for (const s of socks) s?.destroy(); for (const sv of servers) sv.close(); } };
}

/** Wait until something is true; fail with `what` when it takes too long. */
async function until(fn: () => boolean, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await new Promise(r => setTimeout(r, 30)); }
}

/** Settings for one of the two nodes. */
function nodeConfig(call: string, alias: string, tcp: number): Config {
  const c = defaultConfig();
  c.node.call = call; c.node.alias = alias; c.node.sysopCall = call.replace(/-\d+$/, '');
  c.telnet.enabled = false; c.web.enabled = false;
  c.ports = [{ name: 'sixp', enabled: true, kind: 'sixpack', description: '6PACK test', host: '127.0.0.1', tcpPort: tcp, txDelay: 100, persist: 255, slotTime: 20,
    paclen: 128, maxframe: 2, frack: 3, retries: 10, quality: 192, nodesBroadcast: true, users: true, digipeat: false, beacon: '', beaconMin: 0 }];
  return c;
}

const P1 = testPorts(), P2 = P1 + 1;
const radio = standInRadio([P1, P2]);
const dirs: string[] = [];
/** A node in a folder of its own. */
function start(cfg: Config) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-6pack-'));
  dirs.push(d);
  fs.writeFileSync(path.join(d, 'uronode.json'), JSON.stringify(cfg));
  return boot(d, () => {});
}
const A = start(nodeConfig('TEST-1', 'AAA', P1));
const B = start(nodeConfig('TEST-2', 'BBB', P2));

after(async () => {
  await Promise.all([A.stop(), B.stop()]);
  radio.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test('two nodes on 6PACK ports: TNC found, NODES both ways, a user connects over the "radio"', async () => {
  await until(() => A.node.stack.ports.get('sixp')!.up && B.node.stack.ports.get('sixp')!.up, 8000, 'TNCs found');
  assert.ok(radio.counts.inits >= 2);
  await until(() => radio.counts.leds > 4, 5000, 'status bytes answered');
  A.node.netrom.broadcast();
  B.node.netrom.broadcast();
  await until(() => !!A.node.netrom.findDest('BBB') && !!B.node.netrom.findDest('AAA'), 8000, 'NODES over 6PACK');

  const link = await B.node.stack.connect('sixp', 'USER-7', 'TEST-1');
  const ch = new Ax25Channel(link);
  let out = '';
  ch.on('closed', () => {});
  const reader = (async () => { for (;;) { const b = await ch.readSome(); if (!b) break; out += b.toString('latin1'); } })();
  await until(() => out.includes('Welcome to AAA:TEST-1'), 10000, 'welcome');
  ch.writeLine('PORTS');
  await until(() => /sixp/.test(out.slice(out.indexOf('for help.'))), 8000, 'ports list');
  ch.writeLine('B');
  await until(() => ch.closed, 10000, 'disconnect');
  await reader;
  const st = A.node.stack.ports.get('sixp')!.status();
  assert.ok(st.rxFrames > 3 && st.txFrames > 3 && st.rxErrors === 0, JSON.stringify(st));
  assert.deepEqual(radio.counts.bad, [], 'the "radio" read every frame the nodes sent');
  assert.match(st.detail, new RegExp(`6PACK TNC through 127\\.0\\.0\\.1:${P1}`));
});
