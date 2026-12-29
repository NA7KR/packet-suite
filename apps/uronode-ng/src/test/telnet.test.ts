/**
 * File Name telnet.test.ts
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
 * Purpose : Who gets in over telnet, and with what rights.
 */
/* Telnet login: password needed, sysop only with the right password. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../store';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

const PORT = testPorts();

process.env.URO_QUIET = '1';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-tn-'));
const c = defaultConfig();
c.node.call = 'TEST-5'; c.node.alias = 'TTT'; c.node.sysopCall = 'TEST';
c.telnet.bind = '127.0.0.1'; c.telnet.port = PORT; c.web.enabled = false; c.ports = [];
fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(c));
const N = boot(dir, () => {});
N.node.store.updateUser('TEST', { password: Store.hashPassword('right-pass'), sysop: true });
N.node.store.updateUser('USER', { password: Store.hashPassword('user-pass') });

after(async () => { await N.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

/** One telnet visit: type these lines, and give back everything the node said up to `waitFor`. */
async function session(lines: string[], waitFor: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(PORT, '127.0.0.1');
    let out = '';
    const t = setTimeout(() => { s.destroy(); reject(new Error(`timeout; got: ${out}`)); }, 10000);
    let i = 0;
    s.on('data', d => {
      out += d.toString('latin1').replace(/\xff[\xfb-\xfe]./g, '');
      if (i < lines.length && /(login: |Password: |\} )$/.test(out)) s.write(lines[i++] + '\r\n');
      if (waitFor.test(out)) { clearTimeout(t); s.destroy(); resolve(out); }
    });
    s.on('close', () => { clearTimeout(t); resolve(out); });
  });
}

test('telnet asks for a password and refuses a wrong one', async () => {
  const out = await session(['user', 'nope'], /incorrect/);
  assert.match(out, /Password: /);
  assert.match(out, /Invalid or incorrect password/);
});

test('telnet user with the right password gets the prompt, without sysop', async () => {
  const out = await session(['USER-1', 'user-pass', 'V'], /URONode-NG v.*\n.*TTT:TEST-5\} $/s);
  assert.match(out, /Welcome USER-1/);
  assert.ok(![...N.node.sessions].some(s => s.call === 'USER-1' && s.sysop));
});

test('unknown call without password is refused', async () => {
  const out = await session(['N0BODY'], /Password required/);
  assert.match(out, /Password required/);
});

test('a program on a trusted host logs in by callsign, never as sysop; others still need a password', async () => {
  N.node.cfg.telnet.trustedHosts = ['127.0.0.1'];
  try {
    const out = await session(['TEST-7', 'V'], /URONode-NG v.*\n.*TTT:TEST-5\} $/s);
    assert.doesNotMatch(out, /Password/);
    assert.match(out, /Welcome TEST-7/);
    assert.ok(![...N.node.sessions].some(s => s.call === 'TEST-7' && s.sysop), 'TEST-7 is the sysop call, but not sysop this way');
  } finally {
    N.node.cfg.telnet.trustedHosts = [];
  }
  const out2 = await session(['N0BODY'], /Password required/);
  assert.match(out2, /Password required/);
});

test('ping takes a host name, never an option', async () => {
  const bad = await session(['USER-1', 'user-pass', 'PING -t'], /four pings|usage|option|required/i);
  assert.match(bad, /Ping <host>/, 'the help text');
  assert.doesNotMatch(bad, /TTL=|bytes of data|Bad option|invalid|must be supplied|required argument/i);
  const good = await session(['USER-1', 'user-pass', 'PING 127.0.0.1'], /127\.0\.0\.1[\s\S]*(ttl|TTL)=/);
  assert.match(good, /ttl=/i);
});
