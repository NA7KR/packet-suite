/**
 * File Name accounts.test.ts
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
 * Purpose : Shared accounts as the node uses them.
 */
/* Shared accounts: a password set in one app works in the others; access per app. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SharedAccounts } from '../accounts';
import { Store } from '../store';
import { checkPassword } from '@na7kr/packet-common/dist/access';

process.env.URO_QUIET = '1';

test('one password for all apps, and which apps each call may use', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-acc-'));
  const file = path.join(dir, 'accounts.db');
  const bbs = new SharedAccounts(file, 'bbs');
  const node = new Store(path.join(dir, 'node'));
  fs.mkdirSync(path.join(dir, 'node'), { recursive: true });
  node.shared = new SharedAccounts(file, 'node');

  // the BBS sysop gives W1AW a temporary password and the BBS
  bbs.setPassword('W1AW-7', Store.hashPassword('first-pw'), true, 'bbs');
  assert.deepEqual(bbs.get('W1AW')!.apps, ['bbs']);
  // not on the node yet: no password sign-in there
  assert.equal(node.getUser('W1AW'), undefined);

  // the node gets ticked from the BBS page: the node now sees the account, with must-change
  await SharedAccounts.api(bbs, 'bbs', 'POST', ['accounts'], { call: 'W1AW', apps: ['bbs', 'node'] }, 'N0SYS');
  const u = node.getUser('W1AW')!;
  assert.ok(await checkPassword(u.password, 'first-pw'));
  assert.equal(u.mustChange, true);

  // the user changes their password on the node: the BBS has it too
  node.updateUser('W1AW', { password: Store.hashPassword('second-pw'), mustChange: false });
  assert.ok(await checkPassword(bbs.get('W1AW')!.password, 'second-pw'));
  assert.equal(bbs.get('W1AW')!.mustChange, false);

  // a node-only user is not on the BBS
  await SharedAccounts.api(bbs, 'bbs', 'POST', ['accounts'], { call: 'K1ABC', apps: ['node'], password: 'node-only' }, 'N0SYS');
  assert.equal(bbs.mayUse('K1ABC'), false);
  assert.ok(await checkPassword(node.getUser('K1ABC')!.password, 'node-only'));
  assert.equal(bbs.passwordFor('K1ABC').password, '');

  // a sysop cannot untick their own app
  const r = await SharedAccounts.api(bbs, 'bbs', 'POST', ['accounts'], { call: 'N0SYS', apps: ['node'] }, 'N0SYS');
  assert.equal(r.code, 400);

  // taking the node away stops node sign-ins
  await SharedAccounts.api(bbs, 'bbs', 'POST', ['accounts'], { call: 'W1AW', apps: ['bbs'] }, 'N0SYS');
  assert.equal(node.getUser('W1AW')!.password, '');

  node.close(); bbs.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the app menu: one-time passes follow each account’s access', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-pass-'));
  const file = path.join(dir, 'accounts.db');
  const bbs = new SharedAccounts(file, 'bbs'), node = new SharedAccounts(file, 'node'), dxc = new SharedAccounts(file, 'cluster');
  bbs.setLinks({ bbs: 'https://bbs.example.org/', node: 'http://192.168.1.5:8076', cluster: '' });
  assert.throws(() => bbs.setLinks({ cluster: 'javascript:alert(1)' }));
  bbs.setPassword('W1AW', Store.hashPassword('pw-123456'), false, 'test');
  bbs.setApps('W1AW', ['bbs', 'node'], 'test');

  // the menu lists all three, with which ones this account may use
  const menu = SharedAccounts.userApi(bbs, 'bbs', 'GET', ['apps'], {}, 'W1AW').body as any;
  assert.deepEqual(menu.apps.map((a: any) => [a.app, a.allowed]), [['bbs', true], ['cluster', false], ['node', true], ['chat', false]]);

  // going to the node: a pass in the page address, good once, only on the node
  const go = SharedAccounts.userApi(bbs, 'bbs', 'POST', ['apps', 'go'], { to: 'node' }, 'W1AW');
  assert.equal(go.code, 200);
  const url = (go.body as any).url as string;
  assert.ok(url.startsWith('http://192.168.1.5:8076/#handoff='));
  const tok = url.split('#handoff=')[1];
  assert.equal(dxc.takeHandoff(tok), null);            // not meant for the cluster (and now used up)
  const go2 = SharedAccounts.userApi(bbs, 'bbs', 'POST', ['apps', 'go'], { to: 'node' }, 'W1AW');
  const tok2 = ((go2.body as any).url as string).split('#handoff=')[1];
  assert.equal(node.takeHandoff(tok2), 'W1AW');
  assert.equal(node.takeHandoff(tok2), null);           // only once

  // no access, no pass
  assert.equal(SharedAccounts.userApi(bbs, 'bbs', 'POST', ['apps', 'go'], { to: 'cluster' }, 'W1AW').code, 403);
  bbs.close(); node.close(); dxc.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
