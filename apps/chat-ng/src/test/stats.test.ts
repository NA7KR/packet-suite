/**
 * File Name stats.test.ts
 * NA7KR Packet Suite - Chat-NG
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
 * Purpose : The Stats page.
 *
 * Stats page on the web: every signed-in user sees it, the per-user list is for the sysop only,
 * links and their time up are counted, and the MySQL password never goes back to the browser.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../store';
import type { Member } from '../chat';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.CHAT_QUIET = '1';
const WEB = testPorts();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatstats-'));
const cfg: any = defaultConfig();
cfg.chat.call = 'AA7CH-4'; cfg.chat.alias = 'TSTCHT'; cfg.chat.sysopCall = 'AA7CH';
cfg.telnet.enabled = false;
cfg.web = { enabled: true, bind: '127.0.0.1', port: WEB, trustProxy: [] };
cfg.mysql = { enabled: false, host: 'db.invalid', port: 3306, user: 'chat', password: 'secret-pw', database: 'chat' };
fs.writeFileSync(path.join(dir, 'chat.json'), JSON.stringify(cfg));
const C = boot(dir, () => {});
after(async () => { await C.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Sign in to the web page; gives back the cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie')?.split(';')[0] ?? '';
  return (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-chat': '1', 'content-type': 'application/json', origin: `http://127.0.0.1:${WEB}` }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() as any }));
}

test('stats: logins, messages, links; per-user list for the sysop only', async () => {
  const chat = C.chat, st = chat.stats!;
  chat.store.updateUser('K7USR', { password: Store.hashPassword('user-pass-1') });
  chat.store.updateUser('AA7CH', { password: Store.hashPassword('sysop-pass-1'), sysop: true });
  const member = (call: string): Member => ({ call, kind: 'telnet', from: '10.0.0.5', user: null, account: chat.store.ensureUser(call), deliver() {}, close() {} });
  const m = member('K7USR');
  assert.equal(chat.join(m), true);
  chat.say(m, 'hello all');
  chat.say(m, 'anyone on?');
  chat.leave(m);
  // a link that was up for a while, and one still up
  const l1 = {}, l2 = {};
  st.linkUp(l1, 'GB7BPQ-1', 'BPQCHT', true);
  st.linkUp(l2, 'BB1BB-4', 'BCHAT', false);
  st.linkDown(l1);
  st.said('W1REM', 'BB1BB-4', 'General');

  const u = await signIn('K7USR', 'user-pass-1');
  const day = (await u('GET', '/api/stats?range=day')).body;
  assert.equal(day.source, 'sqlite');
  assert.equal(day.keys.length, 24);
  assert.equal(day.totals.messages, 3);
  assert.equal(day.totals.local, 2);
  assert.equal(day.totals.remote, 1);
  assert.equal(day.totals.talkers, 2);
  assert.equal(day.totals.logins, 1);
  assert.equal(day.totals.links, 2);
  assert.equal(day.totals.linkNodes, 2);
  assert.equal(day.talkers[0].k, 'K7USR');
  assert.equal(day.buckets.reduce((a: number, b: any) => a + b.local + b.remote, 0), 3);
  assert.equal(day.users, undefined, 'per-user list is for the sysop');
  assert.equal((await u('GET', '/api/stats?range=bogus')).status, 400);
  assert.equal((await u('GET', '/api/mysql/status')).status, 403);

  const s = await signIn('AA7CH', 'sysop-pass-1');
  const sd = (await s('GET', '/api/stats?range=year')).body;
  assert.equal(sd.keys.length, 12);
  assert.ok(sd.users.some((x: any) => x.k === 'K7USR' && x.n === 1));
  const c = (await s('GET', '/api/config')).body;
  assert.notEqual(c.mysql.password, 'secret-pw');
  assert.equal((await s('POST', '/api/config', c)).status, 200);
  assert.equal(C.chat.cfg.mysql.password, 'secret-pw');
  assert.match((await s('POST', '/api/mysql/test', { ...c.mysql, host: '127.0.0.1', port: 1 })).body.result, /^Failed/);
});
