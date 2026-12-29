/**
 * File Name loginburst.test.ts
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
 * Purpose : The web sign-in locks out guesses that are sent together, and does not stop the program while it checks.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { checkPassword, LoginLimit } from '@na7kr/packet-common/dist/access';

process.env.DXC_QUIET = '1';
const WEB = 19800 + Math.floor(Math.random() * 90);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dxcluster-ng-burst-'));
const dir = path.join(root, 'dxcluster-ng');
fs.mkdirSync(dir);
const cfg: any = defaultConfig();
cfg.node.call = 'AA7WB-2'; cfg.node.sysopCall = 'AA7WB';
cfg.telnet.enabled = false;
cfg.web = { ...cfg.web, enabled: true, bind: '127.0.0.1', port: WEB };
fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
const S: any = boot(dir, () => { /* no restart */ });
after(() => { setTimeout(() => process.exit(), 200).unref(); void S.stop?.(); });

/** The password the first start made for the sysop. */
const right = () => /password: (\S+)/.exec(fs.readFileSync(path.join(dir, 'INITIAL-SYSOP-PASSWORD.txt'), 'utf8'))![1];

/** One sign-in on a connection of its own: the status code. */
const signIn = (password: string) => new Promise<number>((resolve, reject) => {
  const q = http.request({ host: '127.0.0.1', port: WEB, path: '/api/login', method: 'POST', agent: false }, r => { r.resume(); r.on('end', () => resolve(r.statusCode!)); });
  q.on('error', reject);
  q.end(JSON.stringify({ call: 'AA7WB', password }));
});

test('a few wrong passwords do not keep the right one out', async () => {
  await new Promise(r => setTimeout(r, 300));
  for (let i = 0; i < 4; i++) assert.equal(await signIn(`wrong${i}`), 401);
  assert.equal(await signIn(right()), 200);
  // and the count starts again
  for (let i = 0; i < 4; i++) assert.equal(await signIn(`wrong${i}`), 401);
  assert.equal(await signIn(right()), 200);
});

test('wrong passwords sent together are locked out like those sent one by one', async () => {
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => signIn(`wrong${i}`)));
  assert.equal(all.filter(c => c === 401).length, 5, 'only five are checked');
  assert.equal(all.filter(c => c === 429).length, 35, 'the others are refused');
  assert.equal(await signIn(right()), 429, 'locked, for the right one too');
});

test('checking a password leaves the program running, and only the right one passes', async () => {
  const salt = Buffer.alloc(16, 7);
  const stored = `scrypt$${salt.toString('hex')}$${crypto.scryptSync('right-pass', salt, 32).toString('hex')}`;
  let done = false;
  const p = checkPassword(stored, 'right-pass').then(ok => { done = true; return ok; });
  await new Promise(r => setImmediate(r));
  assert.equal(done, false, 'other work goes on meanwhile');
  assert.equal(await p, true);
  assert.equal(await checkPassword(stored, 'wrong-pass'), false);
  for (const bad of ['', 'scrypt$', 'scrypt$00$', 'plain$00$00']) assert.equal(await checkPassword(bad, ''), false, bad);
});

test('two IPv6 stations do not share a lock-out', () => {
  assert.equal(LoginLimit.key('2001:db8::1:4711', 'k1a'), '2001:db8::1');
  assert.equal(LoginLimit.key('2001:db8::2:4711', 'k1a'), '2001:db8::2');
  assert.equal(LoginLimit.key('::1:4711', 'k1a'), '::1|K1A');
});
