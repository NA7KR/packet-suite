/**
 * File Name access.test.ts
 * NA7KR Packet Suite - Common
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
 * Purpose : Passwords (how they are kept, checked and made stronger), the lock-out, and the ports for tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { COST, LoginLimit, checkPassword, hashPassword, hashPasswordSync, signIn } from '../access';
import { testPorts } from './ports';

/** A password as it was kept before the cost was written with it. */
const old = (pw: string) => { const salt = crypto.randomBytes(16); return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 32).toString('hex')}`; };
/** One with a lower cost than today's. */
const weak = (pw: string) => { const salt = crypto.randomBytes(16); return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 32, { N: 1024, r: 8, p: 1 }).toString('hex')}$1024,8,1`; };

test('a password is kept with its cost, and old ones without it stay good', async () => {
  for (const h of [await hashPassword('right-pass'), hashPasswordSync('right-pass'), old('right-pass'), weak('right-pass')]) {
    assert.equal(await checkPassword(h, 'right-pass'), true, h);
    assert.equal(await checkPassword(h, 'wrong-pass'), false, h);
  }
  assert.ok((await hashPassword('x')).endsWith(`$${COST.N},${COST.r},${COST.p}`));
  assert.notEqual(await hashPassword('x'), await hashPassword('x'), 'a new salt each time');
});

test('versions before this one can read a new password', async () => {
  // they take the first three parts and use what Node uses when nothing is said
  const [, salt, hash] = (await hashPassword('right-pass')).split('$');
  assert.equal(crypto.scryptSync('right-pass', Buffer.from(salt, 'hex'), 32).toString('hex'), hash);
});

test('a damaged or senseless stored password lets nobody in and does no harm', async () => {
  const [k, s, h] = old('x').split('$');
  for (const bad of ['', 'scrypt$', 'scrypt$00$', 'plain$00$00', 'scrypt$00$zz', `${k}$${s}$${h}$`, `${k}$${s}$${h}$abc`, `${k}$${s}$${h}$16383,8,1`,
    `${k}$${s}$${h}$1073741824,8,1`, `${k}$${s}$${h}$16384,9999,1`, `${k}$${s}$${h}$16384,8`, undefined as any])
    assert.equal(await checkPassword(bad, 'x'), false, bad);
});

test('checking and keeping a password leaves the program running', async () => {
  const stored = await hashPassword('right-pass');
  for (const work of [() => checkPassword(stored, 'right-pass'), () => hashPassword('right-pass')]) {
    let done = false;
    const p = work().then(() => { done = true; });
    await new Promise(r => setImmediate(r));
    assert.equal(done, false, 'other work goes on meanwhile');
    await p;
  }
});

test('signing in keeps a weak password again with the cost of today', async () => {
  let kept = weak('right-pass');
  const save = (h: string) => { kept = h; };
  const before = kept;
  assert.equal(await signIn(kept, 'wrong-pass', () => kept, save), '');
  assert.equal(kept, before, 'a wrong one changes nothing');
  const now = await signIn(kept, 'right-pass', () => kept, save);
  assert.equal(now, kept);
  assert.notEqual(kept, before);
  assert.equal(await checkPassword(kept, 'right-pass'), true);
  // one that is good enough is left alone, also from before the cost was written
  for (const h of [kept, old('right-pass')]) assert.equal(await signIn(h, 'right-pass', () => h, () => assert.fail('saved')), h);
});

test('a password changed during the check is not put back', async () => {
  const stored = weak('right-pass');
  assert.equal(await signIn(stored, 'right-pass', () => 'changed by the sysop', () => assert.fail('saved')), stored);
});

test('two IPv6 stations do not share a lock-out', () => {
  assert.equal(LoginLimit.key('2001:db8::1:4711', 'k1a'), '2001:db8::1');
  assert.equal(LoginLimit.key('2001:db8::2:4711', 'k1a'), '2001:db8::2');
  assert.equal(LoginLimit.key('::1:4711', 'k1a'), '::1|K1A');
});

test('every caller gets ports of its own, out of the way of outgoing connections', () => {
  const all = Array.from({ length: 50 }, testPorts);
  assert.equal(new Set(all).size, 50);
  for (const p of all) assert.ok(p % 10 === 0 && p >= 20_000 && p + 9 < 32_768, String(p));
});
