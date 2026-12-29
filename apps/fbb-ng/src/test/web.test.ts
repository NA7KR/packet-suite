/**
 * File Name web.test.ts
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
 * Purpose : What users and the sysop can reach on the web page.
 *
 * Web sign-in for BBS users: a sysop-set temporary password must be changed first, users only get
 * their own pages (Terminal, My account), the sysop keeps the console. Telnet: temporary password
 * forces a new one at login; NP changes it.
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
import { checkPassword } from '@na7kr/packet-common/dist/access';

process.env.FBB_QUIET = '1';
const WEB = testPorts();
const TEL = WEB + 100;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbweb-'));
const cfg = defaultConfig();
cfg.bbs.call = 'AA7WB';
cfg.bbs.sysopCall = 'AA7WB';
cfg.telnet = { enabled: true, bind: '127.0.0.1', port: TEL, allowNewUsers: true };
cfg.web = { enabled: true, bind: '127.0.0.1', port: WEB };
cfg.forwarding.enabled = false;
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(cfg));
const B = boot(dir);
after(async () => { await B.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Sign in to the web console; gives back the cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  const body = await r.json();
  const cookie = r.headers.get('set-cookie')?.split(';')[0] ?? '';
  const call_ = (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-fbb': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() }));
  return { status: r.status, body, call: call_, cookie };
}

test('BBS users sign in, change a temporary password, and only reach their own pages', async () => {
  await new Promise(r => setTimeout(r, 300));
  const pw = fs.readFileSync(path.join(dir, 'INITIAL-SYSOP-PASSWORD.txt'), 'utf8').match(/password: (\S+)/)![1];
  const sysop = await signIn('AA7WB', pw);
  assert.equal(sysop.status, 200);
  assert.equal(sysop.body.sysop, true);

  assert.equal((await sysop.call('PUT', '/api/users/K7NEW', { name: 'Newbie', password: 'temp-1234' })).status, 200);
  assert.equal(B.bbs.store.getUser('K7NEW')!.must_change, 1);

  assert.equal((await signIn('K7NONE', 'x')).status, 401);
  assert.equal((await signIn('K7NEW', 'wrong')).status, 401);

  const u = await signIn('K7NEW', 'temp-1234');
  assert.equal(u.status, 200);
  assert.equal(u.body.mustChange, true);
  assert.equal((await u.call('GET', '/api/account')).status, 403);
  assert.equal((await u.call('POST', '/api/password', { old: 'temp-1234', new: 'new-pass-99' })).status, 200);
  assert.equal(B.bbs.store.getUser('K7NEW')!.must_change, 0);

  assert.equal((await u.call('GET', '/api/account')).body.name, 'Newbie');
  assert.equal((await u.call('POST', '/api/account', { qth: 'Salem' })).body.qth, 'Salem');
  for (const p of ['/api/status', '/api/messages', '/api/users', '/api/config', '/api/logs', '/api/forward', '/api/channels']) {
    assert.equal((await u.call('GET', p)).status, 403, `${p} is sysop-only`);
  }
  assert.equal((await sysop.call('GET', '/api/messages')).status, 200);
});

test('web console: a new or edited message needs a usable address', async () => {
  B.bbs.store.updateUser('AA7WB', { password: Store.hashPassword('sysop-pass-1'), must_change: 0 });
  const s = await signIn('AA7WB', 'sysop-pass-1');
  const post = (o: object) => s.call('POST', '/api/messages', { type: 'B', to: 'KEPS', at: 'WW', subject: 's', body: 'x', ...o });
  const bad = await post({ at: 'ROSE TEST, ALPHA-5' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /must be one word/);
  assert.equal((await post({ to: 'KE PS' })).status, 400);
  assert.equal((await post({ at: '' })).status, 200);
  const ok = await post({ at: ' n0call.#wor.or.usa.noam ' });
  assert.equal(ok.body.at_bbs, 'N0CALL.#WOR.OR.USA.NOAM');

  // a message stored by an older version: other edits still work, and the address can be corrected
  const old = B.bbs.post({ type: 'B', from: 'AA7WB', to: 'KEPS', at: 'ROSE TEST', subject: 'old', body: 'x' });
  const patch = (o: object) => s.call('PATCH', `/api/messages/${old.num}`, o);
  assert.equal((await patch({ at_bbs: 'ROSE TEST', to_call: 'KEPS', subject: 'edited' })).body.subject, 'edited');
  assert.equal((await patch({ at_bbs: 'STILL BAD' })).status, 400);
  assert.equal((await patch({ at_bbs: 'ww' })).body.at_bbs, 'WW');
});

test('telnet: a temporary password must be replaced at login; NP changes it', async () => {
  B.bbs.store.ensureUser('K7TMP');
  B.bbs.store.updateUser('K7TMP', { password: Store.hashPassword('temp-5678'), must_change: 1 });
  const s = net.connect(TEL, '127.0.0.1');
  let buf = '';
  s.on('data', d => { buf += d.toString('latin1').replace(/\xff[\xfb-\xfe]./g, ''); });
  const wait = async (re: RegExp) => { const e = Date.now() + 8000; while (Date.now() < e) { if (re.test(buf)) return; await new Promise(r => setTimeout(r, 50)); } throw new Error(`no ${re} in ${JSON.stringify(buf.slice(-200))}`); };
  const send = (l: string) => s.write(l + '\r\n');
  await wait(/Callsign : $/); send('K7TMP');
  await wait(/Password : $/); send('temp-5678');
  await wait(/choose your own/); await wait(/New password : $/); send('mine-12345');
  await wait(/Repeat password : $/); send('mine-12345');
  await wait(/Password changed/);
  await wait(/BBS >/);
  assert.equal(B.bbs.store.getUser('K7TMP')!.must_change, 0);
  buf = '';
  send('NP');
  await wait(/Current password : $/); send('mine-12345');
  await wait(/New password : $/); send('again-12345');
  await wait(/Repeat password : $/); send('again-12345');
  await wait(/Password changed/);
  assert.ok(await checkPassword(B.bbs.store.getUser('K7TMP')!.password, 'again-12345'));
  s.destroy();
});

test('web socket: a message far longer than any command closes that page only', async () => {
  B.bbs.store.ensureUser('K7BIG');
  B.bbs.store.updateUser('K7BIG', { password: Store.hashPassword('big-pass-1') });
  const u = await signIn('K7BIG', 'big-pass-1');
  assert.equal(u.status, 200);
  const open = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${WEB}/ws`, { headers: { cookie: u.cookie } });
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    return ws;
  };
  const ws = await open();
  const code = new Promise(r => ws.once('close', r));
  ws.send(JSON.stringify({ type: 'term', text: 'x'.repeat(200_000) }));
  assert.equal(await code, 1009, 'message too big');
  const again = await open();
  again.close();
});

test('web console: a message only gets a type, a status and a forwarding state that exist', async () => {
  B.bbs.store.updateUser('AA7WB', { password: Store.hashPassword('sysop-pass-1'), must_change: 0 });
  const s = await signIn('AA7WB', 'sysop-pass-1');
  const m = B.bbs.post({ type: 'B', from: 'AA7WB', to: 'KEPS', at: 'WW', subject: 'state', body: 'x' });
  const patch = (o: object) => s.call('PATCH', `/api/messages/${m.num}`, o);
  for (const bad of [{ status: 'Z' }, { status: '' }, { status: 5 }, { type: 'Q' }, { type: null }]) assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
  assert.equal(B.bbs.store.getMessage(m.num)!.status, m.status);
  assert.equal((await patch({ status: 'k', type: 'p' })).status, 200);
  assert.equal(B.bbs.store.getMessage(m.num)!.status, 'K');
  assert.equal((await s.call('POST', `/api/messages/${m.num}/fwd`, { partner: 'W1AW', state: 'nonsense' })).status, 400);
  assert.equal((await s.call('POST', `/api/messages/${m.num}/fwd`, { partner: 'W1AW' })).status, 200);
});
