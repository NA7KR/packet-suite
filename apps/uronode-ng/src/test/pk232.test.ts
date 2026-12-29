/**
 * File Name pk232.test.ts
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
 * Purpose : The Pactor port against a stand-in PK-232.
 *
 * PK-232 Pactor port against a stand-in PK-232 in AEA host mode (HPOLL ON): getting it out of
 * host mode and set up, calls in and out, data both ways with changeover, a call that fails.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../store';
import { aeaFrame } from '../transports/pk232';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';

/** Wait until something is true; fail with `what` when it takes too long. */
const until = async (cond: () => boolean, what: string, ms = 10000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await new Promise(r => setTimeout(r, 50)); }
};

/** A PK-232 stand-in: terminal mode with a cmd: prompt, then host mode answering polls. */
function fakePk(port: number) {
  const f = {
    host: true,               // starts in host mode, as if the node had crashed: the node must get it out
    lines: [] as string[], cmds: [] as string[], rx: '', sender: false,
    pending: [] as Buffer[], sock: null as net.Socket | null,
    onCmd: (_c: string) => {},
  };
  const reply = (b: Buffer | string) => f.sock!.write(aeaFrame(b));
  /** What the stand-in does with one host-mode frame. */
  const handle = (fr: Buffer) => {
    const head = fr[0];
    if (head === 0x20) {                                 // link data
      const data = fr.subarray(1);
      if (data.length === 1 && data[0] === 0x1a) { f.sender = false; f.cmds.push('OVER'); }
      else f.rx += data.toString('latin1');
      reply(Buffer.from([0x5f, 0x58, 0x58, 0]));         // taken
      f.pending.push(Buffer.concat([Buffer.from([0x2f]), data]));   // sent and acknowledged over the air
      return;
    }
    const c = fr.toString('latin1');
    f.cmds.push(c);
    if (c === 'OHON') { f.host = false; return; }
    if (c === 'OGG') { reply(f.pending.shift() ?? Buffer.from('OGG\0', 'latin1')); return; }
    if (c === 'OOP') { reply(`OOP00${f.sender ? '4S' : '4R'}`); return; }
    if (c === 'OAG') f.sender = true;
    if (c === 'ODI') f.pending.push(Buffer.from('\x50DISCONNECTED: W1AW\r', 'latin1'));
    reply(c.slice(0, 3) + '\0');
    f.onCmd(c);
  };
  const srv = net.createServer(s => {
    f.sock = s;
    let text = '', fb: number[] | null = null, esc = false;
    s.on('data', d => {
      for (const ch of d) {
        if (!f.host) {
          if (ch === 13) {
            const line = text.replace(/^[\x11\x18\x03*]+/, ''); text = '';
            f.lines.push(line);
            if (line === 'HOST Y') { f.host = true; continue; }
            s.write('\r\ncmd:');
          } else text += String.fromCharCode(ch);
          continue;
        }
        if (fb === null) { if (ch === 0x01) { fb = []; esc = false; } continue; }
        if (esc) { fb.push(ch); esc = false; continue; }
        if (ch === 0x10) { esc = true; continue; }
        if (ch === 0x17) { const fr = Buffer.from(fb); fb = null; handle(fr); continue; }
        fb.push(ch);
      }
    });
  }).listen(port, '127.0.0.1');
  return { f, close: () => { srv.close(); f.sock?.destroy(); } };
}

const PPORT = testPorts();
const TPORT = PPORT + 1;
const P = fakePk(PPORT);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-pk232-'));
const c = defaultConfig();
c.node.call = 'N0CALL-3'; c.node.alias = 'TSTND'; c.node.sysopCall = 'N0CALL';
c.telnet.bind = '127.0.0.1'; c.telnet.port = TPORT; c.web.enabled = false;
c.applications = [];
c.ports = [{ name: 'pactor', enabled: true, kind: 'pk232', description: 'Pactor I', host: '127.0.0.1', tcpPort: PPORT, pactorCall: 'N0CALL',
  paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: true, digipeat: false, beacon: '', beaconMin: 0 }];
fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(c));
const N = boot(dir, () => {});
N.node.store.updateUser('USER', { password: Store.hashPassword('user-pass') });
after(async () => { await N.stop(); P.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const pk = () => N.node.vara.get('pactor')!;

test('the port gets the PK-232 out of host mode, sets it up, and goes into Pactor standby', async () => {
  await until(() => pk().up, 'port up', 15000);
  assert.ok(P.f.cmds.includes('OHON'), 'HOST N sent to leave host mode');
  for (const l of ['HPOLL ON', 'CONMODE TRANS', 'PTOVER $1A', 'MYCALL N0CALL', 'HOST Y']) assert.ok(P.f.lines.includes(l), l);
  await until(() => P.f.cmds.includes('OPt'), 'Pactor standby');
  assert.ok(P.f.cmds.includes('OMfN0CALL'));
});

test('a station calls in: it gets the prompt after a changeover, uses a command, then disconnects', async () => {
  P.f.rx = ''; P.f.sender = false;
  P.f.pending.push(Buffer.from('\x50CONNECTED to K7EK\r', 'latin1'));
  await until(() => [...N.node.sessions].some(s => s.call === 'K7EK'), 'session');
  await until(() => P.f.cmds.includes('OAG'), 'asked for the link (changeover)');
  await until(() => /\} $/.test(P.f.rx), 'node prompt sent over Pactor');
  await until(() => P.f.cmds.includes('OVER'), 'link handed back with Ctrl-Z');
  const i = P.f.cmds.lastIndexOf('OVER');
  assert.equal(P.f.cmds[i - 1], 'OCECONV'); assert.equal(P.f.cmds[i + 1], 'OCETRANS');
  P.f.rx = '';
  P.f.pending.push(Buffer.from('\x30PORTS\r', 'latin1'));
  await until(() => /pactor\s+pk232\s+yes/.test(P.f.rx), 'Ports listing over Pactor');
  const n = P.f.cmds.length;
  P.f.pending.push(Buffer.from('\x50DISCONNECTED: K7EK\r', 'latin1'));
  await until(() => ![...N.node.sessions].some(s => s.call === 'K7EK'), 'session gone');
  await until(() => P.f.cmds.slice(n).includes('OTC') && P.f.cmds.slice(n).includes('OPt'), 'cleared and back in standby');
});

test('a user calls out ("C pactor W1AW"), text both ways, far end hangs up', async () => {
  P.f.onCmd = cmd => { if (cmd === '@PGW1AW') { P.f.sender = false; setTimeout(() => P.f.pending.push(Buffer.from('\x50CONNECTED to W1AW\r', 'latin1')), 200); } };
  const s = net.connect(TPORT, '127.0.0.1');
  let out = '';
  s.on('data', d => { out += d.toString('latin1').replace(/\xff[\xfb-\xfe]./g, ''); });
  const wait = (re: RegExp, what: string) => until(() => re.test(out), what);
  await wait(/login: $/, 'login'); s.write('USER-1\r\n');
  await wait(/Password: $/, 'password'); s.write('user-pass\r\n');
  await wait(/\} $/, 'prompt');
  s.write('C pactor W1AW\r\n');
  await wait(/Connected to W1AW/, 'connected');
  P.f.sender = true;                         // the caller sends first
  P.f.rx = '';
  P.f.pending.push(Buffer.from('\x30[WL2K-5.0-B2FWIHJM$]\rW1AW RMS>\r', 'latin1'));
  await wait(/W1AW RMS>/, 'remote text at the user');
  s.write('FF\r\n');
  await until(() => P.f.rx.includes('FF\r'), 'user text over Pactor');
  P.f.pending.push(Buffer.from('\x50DISCONNECTED: W1AW\r', 'latin1'));
  await wait(/Reconnected to TSTND:N0CALL-3/, 'back at the node');
  s.destroy();
});

test('a call nobody answers: "no answer", and the node hangs up with ODI', async () => {
  P.f.onCmd = cmd => { if (cmd.startsWith('@PG')) setTimeout(() => P.f.pending.push(Buffer.from('\x50DISCONNECTED: Timeout\r', 'latin1')), 200); };
  await assert.rejects(pk().connect('N0CALL-3', 'W1AW'), /no answer/);
  assert.equal(pk().active, false);
  P.f.onCmd = cmd => { if (cmd.startsWith('@PG')) setTimeout(() => P.f.pending.push(Buffer.from('\x50CONNECTED to W1AW\r', 'latin1')), 100); };
  const ch = await pk().connect('N0CALL-3', 'W1AW');
  let closed = false; ch.once('closed', () => { closed = true; });
  ch.disconnect();
  await until(() => closed, 'closed after ODI');
  assert.ok(P.f.cmds.includes('ODI'));
});
