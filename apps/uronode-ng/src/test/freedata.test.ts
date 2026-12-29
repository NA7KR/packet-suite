/**
 * File Name freedata.test.ts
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
 * Purpose : The FreeDATA port against a stand-in modem.
 *
 * A FreeDATA port against a stand-in for FreeDATA's socket interface (as in FreeDATA 0.18):
 * "VERSION FREEDATA", extra status lines after CONNECT, "WRONG" for unknown commands, and
 * data that arrives stripped at the edges with a CR added to each piece.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';

const KNOWN = ['CONNECT', 'DISCONNECT', 'MYCALL', 'BW', 'ABORT', 'PUBLIC', 'CWID', 'LISTEN', 'COMPRESSION', 'WINLINK SESSION', 'VERSION'];

/** A stand-in for FreeDATA's socket interface. */
function fakeFreedata(cmdPort: number) {
  const f = { cmds: [] as string[], wrong: [] as string[], cmd: null as net.Socket | null, data: null as net.Socket | null, rx: '', onCmd: (_l: string) => {} };
  const c = net.createServer(s => {
    f.cmd = s;
    let buf = '';
    s.on('data', d => {
      buf += d.toString('latin1');
      let i: number;
      while ((i = buf.indexOf('\r')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        f.cmds.push(line);
        if (!KNOWN.some(k => line.startsWith(k))) { f.wrong.push(line); s.write('WRONG \r'); continue; }
        if (line === 'VERSION') s.write('VERSION FREEDATA\r');
        else if (line.startsWith('CONNECT ')) s.write(`OK\rREGISTERED ${line.split(' ')[1]}\rUNENCRYPTED LINK\r`);
        else if (line.startsWith('MYCALL')) s.write('OK\rUNENCRYPTED LINK\rENCRYPTION DISABLED\r');
        else s.write('OK\r');
        f.onCmd(line);
      }
    });
  }).listen(cmdPort, '127.0.0.1');
  // what the node sends is stripped (as FreeDATA's data socket does) before it "goes on the air"
  const d = net.createServer(s => { f.data = s; s.on('data', x => { f.rx += x.toString('latin1').trim() + '\n'; }); }).listen(cmdPort + 1, '127.0.0.1');
  const say = (l: string) => f.cmd!.write(l + '\r');
  /** the far station's text, delivered as FreeDATA does: the piece plus a CR */
  const air = (t: string) => f.data!.write(Buffer.from(t.trim() + '\r', 'latin1'));
  /** Wait until something is true; fail with `what` when it takes too long. */
  const until = async (cond: () => boolean, what: string, ms = 8000) => {
    const end = Date.now() + ms;
    while (!cond()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}; data ${JSON.stringify(f.rx)}; cmds ${f.cmds.join(' | ')}`); await new Promise(r => setTimeout(r, 50)); }
  };
  return { f, say, air, until, close: () => { c.close(); d.close(); f.cmd?.destroy(); f.data?.destroy(); } };
}

const FPORT = testPorts();
const F = fakeFreedata(FPORT);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-fd-'));
const c = defaultConfig();
c.node.call = 'N0CALL-3'; c.node.alias = 'TSTND'; c.node.sysopCall = 'N0CALL';
c.telnet.enabled = false; c.web.enabled = false;
c.applications = [];
c.ports = [{ name: 'fd', enabled: true, kind: 'vara', description: 'HF FreeDATA', host: '127.0.0.1', tcpPort: FPORT, varaMode: 'freedata',
  paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: true, digipeat: false, beacon: '', beaconMin: 0 }];
fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(c));
const N = boot(dir, () => {});
after(async () => { await N.stop(); F.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the port sets FreeDATA up with commands it knows (no BW), and reads its version', async () => {
  await F.until(() => F.f.cmds.includes('LISTEN ON'), 'LISTEN ON');
  assert.ok(F.f.cmds.includes('MYCALL N0CALL-3'));
  assert.ok(!F.f.cmds.some(x => x.startsWith('BW')));
  assert.deepEqual(F.f.wrong, []);
  const p = N.node.vara.get('fd')!;
  await F.until(() => p.version === 'FREEDATA', 'version');
  assert.equal(p.up, true);
  assert.match(p.status().detail, /FreeDATA|FREEDATA/);
});

test('a station calls the node over FreeDATA, gets the prompt, uses a command, hangs up', async () => {
  F.f.rx = '';
  F.say('CONNECTED W1AW-5 N0CALL-3 2300');
  await F.until(() => /\}\n?$/.test(F.f.rx), 'node prompt');
  assert.ok([...N.node.sessions].some(s => s.call === 'W1AW-5'));
  F.air('PORTS');
  await F.until(() => /fd\s+vara\s+yes/.test(F.f.rx), 'Ports listing');
  F.say('DISCONNECTED');
  await F.until(() => ![...N.node.sessions].some(s => s.call === 'W1AW-5'), 'session gone');
});

test('the node calls out over FreeDATA: OK / REGISTERED first, then CONNECTED; text both ways', async () => {
  F.f.onCmd = l => { if (l === 'CONNECT N0CALL-3 W1AW') setTimeout(() => F.say('CONNECTED N0CALL-3 W1AW 2300'), 300); if (l === 'DISCONNECT') setTimeout(() => F.say('DISCONNECTED'), 100); };
  const ch = await N.node.vara.get('fd')!.connect('N0CALL-3', 'W1AW');
  let got = '';
  void (async () => { for (;;) { const b = await ch.readSome(); if (!b) break; got += b.toString('latin1'); } })();
  F.air('Welcome to W1AW');
  await F.until(() => got.includes('Welcome to W1AW\r'), 'far text');
  F.f.rx = '';
  ch.write('hello there\n');
  await F.until(() => F.f.rx.includes('hello there'), 'our text');
  let closed = false;
  ch.once('closed', () => { closed = true; });
  ch.disconnect();
  await F.until(() => closed, 'closed');
  await assert.rejects(N.node.vara.get('fd')!.connect('N0CALL-3', 'W1AW', ['RELAY']), /digipeaters/);
  assert.deepEqual(F.f.wrong, []);
});
