/**
 * File Name remoteauth.test.ts
 * DigiStation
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
 * Part of : Tests – npm test
 * Purpose : Tests passwords, devices and codes for remote access.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Gate, deviceName, makePassword, proofOk, prove } from '../main/remoteauth';
import { qr } from '../shared/qr';

const FEW = 1000; // rounds: enough for a test

test('remote sign-in: only the password gives the answer, and an answer fits one number only', () => {
  const p = makePassword('correct horse battery', FEW), yes = prove('correct horse battery', p.salt, FEW, 'n1');
  assert.ok(proofOk(p, 'n1', yes));
  assert.ok(!proofOk(p, 'n2', yes), 'heard once, it is of no use for the next sign-in');
  assert.ok(!proofOk(p, 'n1', prove('correct horse batterY', p.salt, FEW, 'n1')));
  for (const x of [undefined, null, '', 'zz', {}, yes.slice(1), yes + '0', '0'.repeat(64), p.stored]) assert.ok(!proofOk(p, 'n1', x));
  assert.ok(!proofOk(p, 'n1', prove(p.stored, p.salt, FEW, 'n1')), 'what is kept on the disk does not sign in');
  assert.ok(!JSON.stringify(p).includes('horse'));
});

test('remote: who is let in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-gate-')), file = path.join(dir, 'devices.json');
  let now = 1e12;
  const g = new Gate(file, () => now);
  assert.ok(!g.byCode('') && !g.byCode('00000000'), 'no code while none is shown');
  const c = g.freshCode();
  assert.match(c, /^\d{8}$/); assert.equal(g.freshCode(), c);
  assert.ok(!g.byCode(String((Number(c) + 1) % 1e8).padStart(8, '0')));
  assert.ok(g.byCode(c)); assert.ok(!g.byCode(c), 'it works once');
  const old = g.freshCode(); now += 16 * 60_000; assert.ok(!g.byCode(old), 'and for 15 minutes');
  g.freshCode(); g.endCode(); assert.ok(!g.byCode(''));

  const a = g.add('iPhone, Safari<script>'), b = g.add('Windows PC, Edge');
  assert.equal(g.list()[0].name, 'iPhone, Safariscript'); assert.equal(deviceName({}), 'object Object'); assert.equal(deviceName('\u0000'), 'A device');
  assert.equal(g.byPass(a.pass), a.id); assert.equal(g.byPass(''), undefined); assert.equal(g.byPass(a.id), undefined);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(a.pass) && !JSON.stringify(g.list()).includes('pass'), 'only a hash is kept, and not shown');
  assert.equal(new Gate(file).byPass(b.pass), b.id, 'still let in after a restart');
  g.remove(a.id); assert.equal(g.byPass(a.pass), undefined); assert.equal(g.byPass(b.pass), b.id);

  const codes = g.newBackup(); assert.equal(new Set(codes).size, 8); assert.match(codes[0], /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.ok(g.useBackup(codes[0].toLowerCase().replace('-', ' '))); assert.ok(!g.useBackup(codes[0]), 'once each'); assert.equal(g.backupLeft(), 7);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(codes[1].replace('-', '')));
  g.newBackup(); assert.ok(!g.useBackup(codes[1]), 'new ones replace the old'); assert.ok(!g.useBackup('') && !g.useBackup(undefined));

  for (let i = 0; i < 5; i++) { assert.ok(!g.locked()); g.failed(); }
  assert.ok(g.locked()); now += 11 * 60_000; assert.ok(!g.locked());
  fs.rmSync(dir, { recursive: true, force: true });
});

test('QR codes: as npm\'s qrcode-terminal draws them', () => {
  const sum = (t: string, mask: number) => createHash('sha256').update(qr(t, mask).map(r => r.map(x => (x ? 1 : 0)).join('')).join('\n')).digest('hex').slice(0, 16);
  assert.equal(qr('x').length, 21); assert.equal(qr('x'.repeat(106)).length, 41); assert.throws(() => qr('x'.repeat(107)));
  assert.equal(sum('https://remote.na7kr.radio:8443/#N0CALL/12345678', 3), '5e4da9c333c7151b'); assert.equal(sum('x'.repeat(100), 5), '103b849692b0e6f9');
});

test('remote: the list is saved also when another program holds the file for a moment', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-gate-')), file = path.join(dir, 'devices.json'), rename = fs.renameSync;
  t.after(() => { fs.renameSync = rename; fs.rmSync(dir, { recursive: true, force: true }); });
  const held = (times: number) => { let n = 0; fs.renameSync = ((a, b) => { if (n++ < times) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }); rename(a, b); }) as typeof rename; };
  const g = new Gate(file), a = g.add('iPhone'), b = g.add('Lost phone');
  held(3); assert.equal(g.byPass(a.pass), a.id, 'let in all the same'); assert.ok(new Gate(file).byPass(a.pass));
  held(Infinity); g.remove(b.id); fs.renameSync = rename;
  assert.equal(new Gate(file).byPass(b.pass), undefined, 'a removed phone stays out after a restart, however long the file was held');
  assert.equal(new Gate(file).byPass(a.pass), a.id);
});
