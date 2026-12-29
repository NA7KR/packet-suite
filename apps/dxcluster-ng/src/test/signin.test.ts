/**
 * File Name signin.test.ts
 * NA7KR Packet Suite - DXCluster-NG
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
import { KEY_HEADER, USER_HEADER } from '@na7kr/packet-common/dist/suitehub';
import { Channel } from '../channel';
import { runInbound } from '../user/session';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.DXC_QUIET = '1';
const WEB = testPorts(), TEL = WEB + 1;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dxcluster-ng-signin-'));
const dir = path.join(root, 'dxcluster-ng');
fs.mkdirSync(dir);
fs.mkdirSync(path.join(root, 'packet-suite'));
fs.writeFileSync(path.join(root, 'packet-suite', 'suite.key'), 'k'.repeat(32));
const cfg: any = defaultConfig();
cfg.node.call = 'AA7WB-2'; cfg.node.sysopCall = 'AA7WB';
cfg.telnet = { enabled: true, bind: '127.0.0.1', port: TEL, allowNewUsers: true, requirePassword: true, trustedHosts: [] };
cfg.web = { ...cfg.web, enabled: true, bind: '127.0.0.1', port: WEB };
fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
const S: any = boot(dir, () => { /* no restart */ });
// a folder next to the web page's, with a name that begins the same
const beside = path.join(__dirname, '..', '..', 'web-signin-test');
fs.mkdirSync(beside, { recursive: true });
fs.writeFileSync(path.join(beside, 'x.txt'), 'not for you');
after(() => { fs.rmSync(beside, { recursive: true, force: true }); setTimeout(() => process.exit(), 200).unref(); void S.stop?.(); });
const store = () => S.node.store;

/** A station on the radio; `out` is what it reads. */
class Radio extends Channel {
  out = '';
  constructor(call: string) { super(call, 'test', 'ax25', '\r', false); }
  /** Keep it. */
  protected sendRaw(b: Buffer) { this.out += b.toString('latin1'); }
  /** Gone at once. */
  disconnect() { this.ended(); }
  /** Nothing waits. */
  queued() { return 0; }
}

/** Sign in to the web page; call() asks something with that cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  assert.equal(r.status, 200, await r.text());
  const cookie = r.headers.get('set-cookie')!.split(';')[0];
  return { cookie, call: (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-dxc': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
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
  const cfgNow = () => JSON.parse(JSON.stringify((S.bbs ?? S.node ?? S.chat).cfg.partners));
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
  set({ password: Store.hashPassword('first-pass'), ...{ priv: 9 } });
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
  set({ priv: 0 });
  assert.equal((await a.call('GET', '/api/config')).status, 403);
  assert.equal((await a.call('GET', '/api/me')).status, 200);
  // locked out
  set({ lockout: 1 });
  assert.equal((await a.call('GET', '/api/me')).status, 401);
  set({ lockout: 0 });
  assert.equal((await a.call('GET', '/api/me')).status, 401, 'they have to sign in again');
  a = await signIn('K7AAA', 'second-pass');
  assert.equal((await a.call('GET', '/api/me')).status, 200);
  // the other apps' Settings screen asks in the name of the sysop
  const other = (call: string) => fetch(`http://127.0.0.1:${WEB}/api/me`, { headers: { [KEY_HEADER]: 'k'.repeat(32), [USER_HEADER]: call } }).then(r => r.status);
  st.ensureUser('AA7WB');
  assert.equal(await other('AA7WB'), 200);
  st.updateUser('AA7WB', { lockout: 1 });
  assert.equal(await other('AA7WB'), 401);
  st.updateUser('AA7WB', { lockout: 0 });
});

test('telnet: after five wrong passwords the right one does not work either, for that callsign only', async () => {
  for (const c of ['K7LCK', 'K7OTH']) { store().ensureUser(c); store().updateUser(c, { password: Store.hashPassword('right-pass') }); }
  /** One login: true when the password was asked for. */
  const login = async (call: string, pw: string, re: RegExp) => {
    const t = await tel();
    try { await t.wait(/login: $/); t.send(call); await t.wait(/password: $/); t.send(pw); await t.wait(re); } finally { t.close(); }
  };
  await Promise.all([1, 2, 3, 4, 5].map(() => login('K7LCK', 'wrong', /wrong password/)));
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
    await Promise.all(lines.map(async t => { await t.wait(/login: $/); t.send('K7BUR'); await t.wait(/password: $/); }));
    for (const t of lines) t.send('wrong');
    await Promise.all(lines.map(t => t.wait(/wrong password/)));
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

test('the settings and the status go to the browser without passwords, and come back whole', async () => {
  S.node.cfg.partners = [{ call: 'W1AW-2', enabled: false, kind: 'spider', outbound: true, connect: { via: 'telnet', host: 'h', port: 1, script: [{ expect: 'login' }, { send: '$C' }, { expect: 'word:' }, { send: 'step-secret' }, { send: 'C W1AW-3' }] } }];
  await roundTrip(['step-secret'], ['"$C"', '"C W1AW-3"'], ['/api/status']);
});

test('"users must have a password": an unknown callsign is refused on telnet; on the radio nobody is asked', async () => {
  const t = await tel();
  await t.wait(/login: $/); t.send('K7UNKN');
  await t.wait(/Ask the sysop/);
  t.close();
  assert.equal(store().getUser('K7UNKN'), undefined);
  // the same two from the radio, one of them with a password
  store().ensureUser('K7RADP'); store().updateUser('K7RADP', { password: Store.hashPassword('right-pass'), priv: 9 });
  for (const call of ['K7RADN', 'K7RADP']) {
    const ch = new Radio(call);
    void runInbound(S.node, ch, 'AGW test:0', call);
    for (let i = 0; i < 100 && !/dxspider >/.test(ch.out); i++) await new Promise(r => setTimeout(r, 20));
    assert.match(ch.out, /dxspider >/, call);
    assert.doesNotMatch(ch.out, /password:/);
    assert.equal(S.node.locals.get(call).priv, 0, 'and has no sysop rights');
    ch.disconnect();
  }
});

test('so it is through a trusted node', async () => {
  S.node.cfg.telnet.trustedHosts = ['127.0.0.1'];
  const t = await tel();
  try { await t.wait(/login: $/); t.send('K7VIAN'); await t.wait(/dxspider >/); } finally { S.node.cfg.telnet.trustedHosts = []; t.close(); }
});

test('SYSOP: five wrong passwords, then the right one does not work either', async () => {
  store().ensureUser('K7SYS'); store().updateUser('K7SYS', { password: Store.hashPassword('right-pass'), priv: 9 });
  S.node.cfg.telnet.requirePassword = false;
  const t = await tel();
  try {
    await t.wait(/login: $/); t.send('K7SYS'); await t.wait(/dxspider >/);
    for (let i = 0; i < 5; i++) { t.send('sysop'); await t.wait(/password: $/); t.send('wrong'); await t.wait(/Sorry\.[^]*dxspider >/); }
    t.send('sysop');
    await t.wait(/Too many wrong passwords[^]*dxspider >/);
    assert.equal(S.node.locals.get('K7SYS').priv, 0);
  } finally { S.node.cfg.telnet.requirePassword = true; t.close(); }
});

test('the lock-out counts by address, on this computer and the radio by callsign, and ends', async () => {
  const { LoginLimit } = await import('@na7kr/packet-common/dist/access');
  assert.equal(LoginLimit.key('::ffff:203.0.113.5:4711', 'k1a'), '203.0.113.5');
  assert.equal(LoginLimit.key('127.0.0.1:4711', 'k1a'), '127.0.0.1|K1A');
  assert.equal(LoginLimit.key('AGW tnc:0', 'k1a', false), 'AGW tnc|K1A');
  const l = new LoginLimit(2, 40);
  l.fail('a'); assert.equal(l.blocked('a'), false);
  l.fail('a'); assert.equal(l.blocked('a'), true); assert.equal(l.blocked('b'), false);
  await new Promise(r => setTimeout(r, 60));
  assert.equal(l.blocked('a'), false);
  l.fail('a'); l.ok('a'); l.fail('a'); assert.equal(l.blocked('a'), false);
});
