/* Shared accounts: a password set in one app works in the others; access per app. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SharedAccounts } from '../accounts';
import { Store } from '../store';

process.env.URO_QUIET = '1';

test('one password for all apps, and which apps each call may use', () => {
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
  SharedAccounts.api(bbs, 'bbs', 'POST', ['accounts'], { call: 'W1AW', apps: ['bbs', 'node'] }, 'N0SYS', Store.hashPassword);
  const u = node.getUser('W1AW')!;
  assert.ok(Store.checkPassword(u.password, 'first-pw'));
  assert.equal(u.mustChange, true);

  // the user changes their password on the node: the BBS has it too
  node.updateUser('W1AW', { password: Store.hashPassword('second-pw'), mustChange: false });
  assert.ok(Store.checkPassword(bbs.get('W1AW')!.password, 'second-pw'));
  assert.equal(bbs.get('W1AW')!.mustChange, false);

  // a node-only user is not on the BBS
  SharedAccounts.api(bbs, 'bbs', 'POST', ['accounts'], { call: 'K1ABC', apps: ['node'], password: 'node-only' }, 'N0SYS', Store.hashPassword);
  assert.equal(bbs.mayUse('K1ABC'), false);
  assert.ok(Store.checkPassword(node.getUser('K1ABC')!.password, 'node-only'));
  assert.equal(bbs.passwordFor('K1ABC').password, '');

  // a sysop cannot untick their own app
  const r = SharedAccounts.api(bbs, 'bbs', 'POST', ['accounts'], { call: 'N0SYS', apps: ['node'] }, 'N0SYS', Store.hashPassword);
  assert.equal(r.code, 400);

  // taking the node away stops node sign-ins
  SharedAccounts.api(bbs, 'bbs', 'POST', ['accounts'], { call: 'W1AW', apps: ['bbs'] }, 'N0SYS', Store.hashPassword);
  assert.equal(node.getUser('W1AW')!.password, '');

  node.close(); bbs.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
