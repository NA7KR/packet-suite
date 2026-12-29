/**
 * File Name web.test.ts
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
 * Purpose : What users and the sysop can reach on the web page.
 *
 * Web sign-in for users: a sysop-set temporary password must be changed first, users only get
 * their own pages, the sysop keeps everything.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../db';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';
import { checkPassword } from '@na7kr/packet-common/dist/access';

process.env.DXC_QUIET = '1';
const PORT = testPorts();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dxcweb-'));
const cfg = defaultConfig();
cfg.node.call = 'AA7WB-2';
cfg.node.sysopCall = 'AA7WB';
cfg.telnet.enabled = false;
cfg.web = { enabled: true, bind: '127.0.0.1', port: PORT, trustProxy: [] };
fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
const N = boot(dir);
after(() => { N.web?.close(); N.node.store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Sign in to the web console; gives back the cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  const body = await r.json();
  const cookie = r.headers.get('set-cookie')?.split(';')[0] ?? '';
  const call_ = (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${PORT}${p}`, {
    method: m, headers: { cookie, 'x-dxc': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() }));
  return { status: r.status, body, call: call_ };
}

test('users sign in, change a temporary password, and only reach their own pages', async () => {
  await new Promise(r => setTimeout(r, 300));
  const pw = fs.readFileSync(path.join(dir, 'INITIAL-SYSOP-PASSWORD.txt'), 'utf8').match(/password: (\S+)/)![1];
  const sysop = await signIn('AA7WB', pw);
  assert.equal(sysop.status, 200);
  assert.equal(sysop.body.priv, 9);

  // the sysop adds a user with a temporary password
  const made = await sysop.call('PATCH', '/api/users/K7NEW', { name: 'Newbie', password: 'temp-1234' });
  assert.equal(made.status, 200);
  assert.equal(N.node.store.getUser('K7NEW')!.must_change, 1);

  // no password, wrong password, and node calls can't sign in
  assert.equal((await signIn('K7NONE', 'x')).status, 401);
  assert.equal((await signIn('K7NEW', 'wrong')).status, 401);

  // first sign-in: only the password change is allowed
  const u = await signIn('K7NEW', 'temp-1234');
  assert.equal(u.status, 200);
  assert.equal(u.body.mustChange, true);
  assert.equal((await u.call('GET', '/api/spots')).status, 403);
  assert.equal((await u.call('POST', '/api/password', { old: 'temp-1234', new: 'short' })).status, 400);
  assert.equal((await u.call('POST', '/api/password', { old: 'temp-1234', new: 'my-own-pass' })).status, 200);
  assert.equal(N.node.store.getUser('K7NEW')!.must_change, 0);
  assert.ok(await checkPassword(N.node.store.getUser('K7NEW')!.password, 'my-own-pass'));

  // now a normal user: spots, account and posting yes; sysop pages no
  assert.equal((await u.call('GET', '/api/spots')).status, 200);
  assert.equal((await u.call('GET', '/api/account')).body.name, 'Newbie');
  assert.equal((await u.call('POST', '/api/account', { qth: 'Salem', qra: 'CN84kw' })).body.qth, 'Salem');
  assert.equal((await u.call('POST', '/api/account', { qra: 'nonsense' })).status, 400);
  for (const p of ['/api/users', '/api/config', '/api/logs', '/api/pc', '/api/connects', '/api/mail']) {
    assert.equal((await u.call('GET', p)).status, 403, `${p} is sysop-only`);
  }
  assert.equal((await u.call('POST', '/api/restart', {})).status, 403);
  const st = (await u.call('GET', '/api/status')).body;
  assert.equal(st.partners.length, 0, 'users do not see link settings');
  assert.equal(st.telnet, undefined);

  // the sysop still sees everything
  assert.equal((await sysop.call('GET', '/api/users')).status, 200);
  assert.equal((await sysop.call('GET', '/api/config')).status, 200);
});
