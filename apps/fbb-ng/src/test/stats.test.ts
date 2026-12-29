/**
 * File Name stats.test.ts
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
 * Purpose : The Stats page.
 *
 * Stats page: messages in (personal / bulletins, written here or forwarded in), forwarded out,
 * forwarding sessions per partner, logins; what fbb.db had before is copied in once; the per-user
 * list only for the sysop, and the MySQL password never sent back to the browser.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../db';
import { bus } from '../bus';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.FBB_QUIET = '1';
const WEB = testPorts();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbstats-'));
const cfg = defaultConfig();
cfg.bbs.call = 'AA7WB';
cfg.bbs.sysopCall = 'AA7WB';
cfg.telnet = { enabled: false, bind: '127.0.0.1', port: WEB + 100, allowNewUsers: true };
cfg.web = { enabled: true, bind: '127.0.0.1', port: WEB };
cfg.forwarding.enabled = false;
cfg.mysql = { enabled: false, host: 'db.invalid', port: 3306, user: 'fbb', password: 'secret-pw', database: 'fbb' };
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(cfg));

// a BBS that already has a login and a message from before this version
{
  const old = new Store(path.join(dir, 'fbb.db'));
  old.endConnect(old.logConnect('K7OLD', 'telnet:5000', 'user'));
  old.logConnect('N7PART', 'radio:0', 'bbs');
  old.addMessage({ type: 'B', status: '$', from_call: 'K7OLD', to_call: 'ALL', at_bbs: 'WW', bid: 'OLD1_AA7WB', subject: 'old', headers: '', body: 'x', created: Date.now() - 3600_000, received: Date.now() - 3600_000, source: '' });
  old.close();
}
const B = boot(dir);
after(async () => { await B.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Sign in to the web console; gives back the cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie')?.split(';')[0] ?? '';
  return (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-fbb': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() as any }));
}

test('stats: messages, forwarding, logins, and what was there before', async () => {
  const bbs = B.bbs, st = bbs.stats!;
  B.bbs.store.ensureUser('K7USR');
  B.bbs.store.updateUser('K7USR', { password: Store.hashPassword('user-pass-1') });
  B.bbs.store.updateUser('AA7WB', { password: Store.hashPassword('sysop-pass-1') });
  // written here: a personal and a bulletin; forwarded in from a partner: a bulletin
  const p = bbs.post({ type: 'P', from: 'K7USR', to: 'W1AW', subject: 'hi', body: 'hello', source: '' });
  bbs.post({ type: 'B', from: 'K7USR', to: 'ALL', at: 'WW', subject: 'b1', body: 'x', source: '' });
  bbs.post({ type: 'B', from: 'W9XYZ', to: 'DX', at: 'WW', subject: 'b2', body: 'y', source: 'N7PART' });
  // the personal goes out to the partner in a session we started; they also called us once
  bbs.store.queueFwd(p.num, 'N7PART');
  bbs.store.setFwd(p.num, 'N7PART', 'sent');
  bus.emit('forward:session', { partner: 'N7PART', direction: 'out', sent: 1, received: 0, rejected: 0, ts: Date.now() });
  bus.emit('forward:session', { partner: 'N7PART', direction: 'in', sent: 0, received: 1, rejected: 0, ts: Date.now() });
  bus.emit('forward:session', { partner: 'K7EK', direction: 'out', sent: 0, received: 0, rejected: 0, error: 'no prompt', ts: Date.now() });
  // an RF user and a telnet user
  st.logout(st.login('W1AW-7', 'ax25', 'radio:0'));
  st.login('K7USR', 'telnet', 'telnet:4000');

  const u = await signIn('K7USR', 'user-pass-1');
  const day = (await u('GET', '/api/stats?range=day')).body;
  assert.equal(day.source, 'sqlite');
  assert.equal(day.keys.length, 24);
  // the old bulletin plus three new
  assert.equal(day.totals.received, 4);
  assert.equal(day.totals.local, 3);
  assert.equal(day.totals.forwardedIn, 1);
  assert.equal(day.totals.personal, 1);
  assert.equal(day.totals.bulletins, 3);
  assert.equal(day.totals.sent, 1);
  assert.equal(day.totals.sessions, 3);
  assert.equal(day.totals.failed, 1);
  assert.equal(day.totals.partners, 2);
  const np = day.partners.find((x: any) => x.k === 'N7PART');
  assert.deepEqual([np.n, np.received, np.sent, np.failed], [2, 1, 1, 0]);
  assert.deepEqual(day.sources[0], { k: '(here)', n: 3 });
  assert.ok(day.sources.some((x: any) => x.k === 'N7PART' && x.n === 1));
  assert.equal(day.senders[0].k, 'K7USR');
  // senders of every message, and every subject (the old one's from the copy)
  assert.deepEqual(day.allSenders.find((x: any) => x.k === 'K7USR'), { k: 'K7USR', n: 2 });
  assert.ok(day.allSenders.some((x: any) => x.k === 'W9XYZ'));
  assert.deepEqual(day.subjects.map((x: any) => x.k).sort(), ['b1', 'b2', 'hi', 'old']);
  // bulletins by who they are to (the personal is not one)
  assert.deepEqual(day.bulletinsTo.map((x: any) => [x.k, x.n]).sort(), [['ALL', 2], ['DX', 1]]);
  // the old telnet login, two new ones and this web sign-in; the partner BBS is not a login
  assert.equal(day.totals.logins, 4);
  assert.deepEqual(day.loginsByKind.map((k: any) => k.k).sort(), ['RF', 'telnet', 'web']);
  assert.equal(day.buckets.reduce((a: number, b: any) => a + b.personal + b.bulletins + b.traffic, 0), 4);
  assert.equal(day.users, undefined, 'per-user list is for the sysop');
  assert.equal((await u('GET', '/api/stats?range=bogus')).status, 400);
  assert.equal((await u('GET', '/api/mysql/status')).status, 403);

  const s = await signIn('AA7WB', 'sysop-pass-1');
  const sd = (await s('GET', '/api/stats?range=month')).body;
  assert.ok(sd.users.some((x: any) => x.k === 'K7OLD' && x.n === 1));
  assert.equal((await s('GET', '/api/mysql/status')).body.enabled, false);
  const c = (await s('GET', '/api/config')).body;
  assert.notEqual(c.mysql.password, 'secret-pw');
  assert.equal((await s('PUT', '/api/config', c)).status, 200);
  assert.equal(B.bbs.cfg.mysql.password, 'secret-pw');
  assert.match((await s('POST', '/api/mysql/test', { ...c.mysql, host: '127.0.0.1', port: 1 })).body.result, /^Failed/);
});

test('stats: subjects filled in for messages counted before 0.1.17', async () => {
  const st = B.bbs.stats!, db = st.log.db;
  // as an older version recorded them: no subject
  db.exec(`UPDATE stat_events SET c = '', d = '' WHERE type = 'msg_in'`);
  db.prepare("DELETE FROM stat_kv WHERE k IN ('backfill.subject', 'backfill.to')").run();
  (st as any).fillIn('backfill.subject', 'c', (m: any) => m.subject.trim());
  (st as any).fillIn('backfill.to', 'd', (m: any) => m.to_call.toUpperCase());
  const rows = db.prepare(`SELECT c, d FROM stat_events WHERE type = 'msg_in' ORDER BY c`).all().map((r: any) => `${r.c}>${r.d}`);
  assert.deepEqual(rows, ['b1>ALL', 'b2>DX', 'hi>W1AW', 'old>ALL']);
  assert.ok(Number(st.log.kvGet('backfill.subject')) > 0);
  assert.ok(Number(st.log.kvGet('backfill.to')) > 0);
});
