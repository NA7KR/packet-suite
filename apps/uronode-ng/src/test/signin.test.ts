/**
 * File Name signin.test.ts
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
 * Purpose : Who gets in, how long, and what the settings page may show.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { WebSocket } from 'ws';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../store';
import { KEY_HEADER, USER_HEADER } from '@na7kr/packet-common/dist/suitehub';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';
const WEB = testPorts(), TEL = WEB + 1;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uronode-ng-signin-'));
const dir = path.join(root, 'uronode-ng');
fs.mkdirSync(dir);
fs.mkdirSync(path.join(root, 'packet-suite'));
fs.writeFileSync(path.join(root, 'packet-suite', 'suite.key'), 'k'.repeat(32));
const cfg: any = defaultConfig();
cfg.node.call = 'AA7WB-3'; cfg.node.sysopCall = 'AA7WB'; cfg.ports = [];
cfg.telnet = { enabled: true, bind: '127.0.0.1', port: TEL, requirePassword: true, allowNewUsers: false, trustedHosts: [] };
cfg.web = { ...cfg.web, enabled: true, bind: '127.0.0.1', port: WEB };
fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(cfg));
const S: any = boot(dir, () => { /* no restart */ });
// a folder next to the web page's, with a name that begins the same
const beside = path.join(__dirname, '..', '..', 'web-signin-test');
fs.mkdirSync(beside, { recursive: true });
fs.writeFileSync(path.join(beside, 'x.txt'), 'not for you');
after(() => { fs.rmSync(beside, { recursive: true, force: true }); setTimeout(() => process.exit(), 200).unref(); void S.stop?.(); });
const store = () => S.node.store;

/** Sign in to the web page; call() asks something with that cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  assert.equal(r.status, 200, await r.text());
  const cookie = r.headers.get('set-cookie')!.split(';')[0];
  return { cookie, call: (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-uro': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() as any })) };
}

/** A telnet caller. wait() looks only at what came after the last send(). */
async function tel() {
  const s = net.connect(TEL, '127.0.0.1');
  let buf = '';
  s.on('error', () => {}); s.on('data', d => { buf += d.toString('latin1').replace(/\xff[\xfb-\xfe]./g, ''); });
  return {
    buf: () => buf, send: (l: string) => { buf = ''; s.write(l + '\r\n'); }, close: () => s.destroy(),
    wait: async (re: RegExp) => { const e = Date.now() + 6000; while (Date.now() < e) { if (re.test(buf)) return; await new Promise(r => setTimeout(r, 20)); } throw new Error(`no ${re} in ${JSON.stringify(buf.slice(-200))}`); },
  };
}

test('a web sign-in ends with the right to it, on the open page too', async () => {
  const st = store();
  const set = (f: object) => st.updateUser('K7AAA', f);
  st.ensureUser('K7AAA');
  set({ password: Store.hashPassword('first-pass'), ...{ sysop: true } });
  let a = await signIn('K7AAA', 'first-pass');
  const b = await signIn('K7AAA', 'first-pass');
  assert.equal((await a.call('GET', '/api/config')).status, 200);
  const ws = new WebSocket(`ws://127.0.0.1:${WEB}/ws`, { headers: { cookie: b.cookie } });
  let closed = false;
  ws.on('close', () => { closed = true; }); ws.on('error', () => {});
  await new Promise(r => ws.once('open', r));
  // a new password: this browser stays, the other one is out
  assert.equal((await a.call('POST', '/api/password', { old: 'first-pass', new: 'second-pass' })).status, 200);
  assert.equal((await a.call('GET', '/api/me')).status, 200);
  assert.equal((await b.call('GET', '/api/me')).status, 401);
  for (let i = 0; i < 160 && !closed; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(closed, true, 'the live connection is closed');
  // no longer sysop
  set({ sysop: false });
  assert.equal((await a.call('GET', '/api/config')).status, 403);
  assert.equal((await a.call('GET', '/api/me')).status, 200);
  // locked out
  set({ lockout: true });
  assert.equal((await a.call('GET', '/api/me')).status, 401);
  set({ lockout: false });
  assert.equal((await a.call('GET', '/api/me')).status, 401, 'they have to sign in again');
  a = await signIn('K7AAA', 'second-pass');
  assert.equal((await a.call('GET', '/api/me')).status, 200);
  // the other apps' Settings screen asks in the name of the sysop
  const other = (call: string) => fetch(`http://127.0.0.1:${WEB}/api/me`, { headers: { [KEY_HEADER]: 'k'.repeat(32), [USER_HEADER]: call } }).then(r => r.status);
  st.ensureUser('AA7WB');
  assert.equal(await other('AA7WB'), 200);
  st.updateUser('AA7WB', { lockout: true });
  assert.equal(await other('AA7WB'), 401);
  st.updateUser('AA7WB', { lockout: false });
});

test('telnet: after five wrong passwords the right one does not work either, for that callsign only', async () => {
  for (const c of ['K7LCK', 'K7OTH']) { store().ensureUser(c); store().updateUser(c, { password: Store.hashPassword('right-pass') }); }
  /** One login: true when the password was asked for. */
  const login = async (call: string, pw: string, re: RegExp) => {
    const t = await tel();
    try { await t.wait(/login: $/); t.send(call); await t.wait(/Password: $/); t.send(pw); await t.wait(re); } finally { t.close(); }
  };
  await Promise.all([1, 2, 3, 4, 5].map(() => login('K7LCK', 'wrong', /incorrect password/)));
  const t = await tel();
  await t.wait(/login: $/); t.send('K7LCK');
  await t.wait(/Too many wrong passwords/);
  t.close();
  await login('K7OTH', 'right-pass', /K7OTH|Name/);
});

test('telnet: of many wrong passwords sent at the same moment only five are checked', async () => {
  const st = store();
  st.ensureUser('K7BUR'); st.updateUser('K7BUR', { password: Store.hashPassword('right-pass') });
  const lines = await Promise.all(Array.from({ length: 12 }, tel));
  let checked = 0;
  const real = st.signIn;
  st.signIn = function (...a: unknown[]) { checked++; return real.apply(st, a); };
  try {
    await Promise.all(lines.map(async t => { await t.wait(/login: $/); t.send('K7BUR'); await t.wait(/Password: $/); }));
    for (const t of lines) t.send('wrong');
    await Promise.all(lines.map(t => t.wait(/incorrect password/)));
    assert.equal(checked, 5);
  } finally { st.signIn = real; for (const t of lines) t.close(); }
});

test('files beside the web folder are not sent', async () => {
  const get = (u: string) => new Promise<string>(resolve => {
    const s = net.connect(WEB, '127.0.0.1');
    let out = '';
    s.on('data', d => { out += d; }); s.on('close', () => resolve(out)); s.on('error', () => {});
    s.write(`GET ${u} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
  });
  for (const u of ['/..%2fweb-signin-test/x.txt', '/..%5cweb-signin-test/x.txt', '/../web-signin-test/x.txt']) assert.doesNotMatch(await get(u), /not for you/, u);
});
