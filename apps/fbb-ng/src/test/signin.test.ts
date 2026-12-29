/**
 * File Name signin.test.ts
 * NA7KR Packet Suite - FBB-NG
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
import { Store } from '../db';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.FBB_QUIET = '1';
const WEB = testPorts(), TEL = WEB + 1;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fbb-ng-signin-'));
const dir = path.join(root, 'fbb-ng');
fs.mkdirSync(dir);
fs.mkdirSync(path.join(root, 'packet-suite'));
fs.writeFileSync(path.join(root, 'packet-suite', 'suite.key'), 'k'.repeat(32));
const cfg: any = defaultConfig();
cfg.bbs.call = 'AA7WB'; cfg.bbs.sysopCall = 'AA7WB'; cfg.forwarding.enabled = false;
cfg.telnet = { enabled: true, bind: '127.0.0.1', port: TEL, allowNewUsers: true, trustedHosts: [] };
cfg.web = { ...cfg.web, enabled: true, bind: '127.0.0.1', port: WEB };
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(cfg));
const S: any = boot(dir, );
// a folder next to the web page's, with a name that begins the same
const beside = path.join(__dirname, '..', '..', 'web-signin-test');
fs.mkdirSync(beside, { recursive: true });
fs.writeFileSync(path.join(beside, 'x.txt'), 'not for you');
after(() => { fs.rmSync(beside, { recursive: true, force: true }); setTimeout(() => process.exit(), 200).unref(); void S.stop?.(); });
const store = () => S.bbs.store;

/** Sign in to the web page; call() asks something with that cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  assert.equal(r.status, 200, await r.text());
  const cookie = r.headers.get('set-cookie')!.split(';')[0];
  return { cookie, call: (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-fbb': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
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

/** The secrets are in no answer, the harmless texts are, and saving what the page got changes nothing. */
async function roundTrip(secrets: string[], plain: string[], also: string[] = []) {
  store().updateUser('AA7WB', { password: Store.hashPassword('sysop-pass-1') });
  const s = await signIn('AA7WB', 'sysop-pass-1');
  const cfgNow = () => JSON.parse(JSON.stringify((S.bbs ?? S.node ?? S.chat).cfg.forwarding));
  const before = cfgNow();
  for (const u of ['/api/config', ...also]) {
    const t = JSON.stringify((await s.call('GET', u)).body);
    for (const x of secrets) assert.ok(!t.includes(x), `${u} shows ${x}`);
    if (u === '/api/config') for (const x of plain) assert.ok(t.includes(x), `${x} can be read`);
  }
  const page = (await s.call('GET', '/api/config')).body;
  assert.equal((await s.call('PUT', '/api/config', page)).status, 200);
  assert.deepEqual(cfgNow(), before);
  // a cover of an earlier run of the program must not be saved as the password
  const old = JSON.parse(JSON.stringify(page).replace(/••••••••[0-9a-f]{12}/g, '••••••••000000000000'));
  assert.equal((await s.call('PUT', '/api/config', old)).status, 400);
  assert.deepEqual(cfgNow(), before);
}

test('a web sign-in ends with the right to it, on the open page too', async () => {
  const st = store();
  const set = (f: object) => st.updateUser('K7AAA', f);
  st.ensureUser('K7AAA');
  set({ password: Store.hashPassword('first-pass'), ...{ is_sysop: 1 } });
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
  set({ is_sysop: 0 });
  assert.equal((await a.call('GET', '/api/config')).status, 403);
  assert.equal((await a.call('GET', '/api/me')).status, 200);
  // locked out
  set({ excluded: 1 });
  assert.equal((await a.call('GET', '/api/me')).status, 401);
  set({ excluded: 0 });
  assert.equal((await a.call('GET', '/api/me')).status, 401, 'they have to sign in again');
  a = await signIn('K7AAA', 'second-pass');
  assert.equal((await a.call('GET', '/api/me')).status, 200);
});

test('telnet: after five wrong passwords the right one does not work either, for that callsign only', async () => {
  for (const c of ['K7LCK', 'K7OTH']) { store().ensureUser(c); store().updateUser(c, { password: Store.hashPassword('right-pass') }); }
  /** One login: true when the password was asked for. */
  const login = async (call: string, pw: string, re: RegExp) => {
    const t = await tel();
    try { await t.wait(/Callsign : $/); t.send(call); await t.wait(/Password : $/); t.send(pw); await t.wait(re); } finally { t.close(); }
  };
  await Promise.all([1, 2, 3, 4, 5].map(() => login('K7LCK', 'wrong', /Invalid password/)));
  const t = await tel();
  await t.wait(/Callsign : $/); t.send('K7LCK');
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
    await Promise.all(lines.map(async t => { await t.wait(/Callsign : $/); t.send('K7BUR'); await t.wait(/Password : $/); }));
    for (const t of lines) t.send('wrong');
    await Promise.all(lines.map(t => t.wait(/Invalid password/)));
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

test('the settings go to the browser without passwords, and come back whole', async () => {
  S.bbs.cfg.bbs.sysPassword = 'SYS-SECRET-STRING-123';
  S.bbs.cfg.forwarding.partners = [{ call: 'W1AW', enabled: false, intervalMin: 0, protocol: 'auto', password: 'they-give-this', types: 'PBT', routes: [], connect: { via: 'telnet', host: 'h', port: 1, password: 'we-give-this', script: [{ expect: 'call' }, { send: 'AA7WB' }, { send: 'step-secret' }] } }];
  await roundTrip(['SYS-SECRET-STRING-123', 'they-give-this', 'we-give-this', 'step-secret'], ['"AA7WB"']);
});

test('a callsign that is known here, or has mail waiting, cannot be claimed on telnet by choosing a password', async () => {
  const st = store();
  st.ensureUser('K7RAD');   // came in on the radio
  S.bbs.post({ type: 'P', from: 'AA7WB', to: 'K7MAIL', at: '', subject: 'private', body: 'x' });
  for (const call of ['K7RAD', 'K7MAIL']) {
    const t = await tel();
    await t.wait(/Callsign : $/); t.send(call);
    await t.wait(/ask the sysop/);
    assert.doesNotMatch(t.buf(), /New password/);
    t.close();
    assert.equal(st.getUser(call)?.password || '', '');
  }
  const t = await tel();
  await t.wait(/Callsign : $/); t.send('K7FRSH');
  await t.wait(/New password : $/);
  t.close();
});
