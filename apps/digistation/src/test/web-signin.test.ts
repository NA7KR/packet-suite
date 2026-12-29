/**
 * File Name web-signin.test.ts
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
 * Purpose : Tests the web interface's sign-in lists and error page, and how secrets are kept.
 *
 * The real web server and settings store; Electron is not here, so a stand-in is.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Core } from '../main/core';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-websignin-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
/** what the system's key store does: the mark on what it encrypts, and whether it can read it again */
const box = { mark: 'v11', readable: true, locked: false };
const electron = {
  app: { getPath: () => folder, getVersion: () => '0' },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true, encryptStringAsync: async (s: string) => { if (box.locked) await new Promise(() => undefined); return Buffer.from(box.mark + s); },
    decryptStringAsync: async (b: Buffer) => { if (!box.readable) throw new Error('another computer'); return { result: b.toString().slice(3), shouldReEncrypt: false }; },
  },
};
const loader = Module as unknown as { _load(name: string, ...a: unknown[]): unknown }, load = loader._load;
loader._load = function (name, ...a) { return name === 'electron' ? electron : load.call(this, name, ...a); };
/* eslint-disable @typescript-eslint/no-require-imports */
const { WebServer } = require('../main/web') as typeof import('../main/web');
const { aiSecret, getSettings, hrdLogSecret, lotwSecret, openSecrets, profileSecret, saveSettings, sealSecrets, secretsEncrypted, wrlSecret } = require('../main/settings') as typeof import('../main/settings');

/** What is written to the log while f runs. */
async function logged(f: () => unknown) {
  const out: string[] = [], was = console.error;
  console.error = (...a: unknown[]) => { out.push(a.join(' ')); };
  try { await f(); } finally { console.error = was; }
  return out;
}

test('old sign-ins and wrong tries are forgotten; an error page tells nothing about this computer', async () => {
  const free = net.createServer();
  await new Promise<void>(r => free.listen(0, '127.0.0.1', r));
  const port = (free.address() as net.AddressInfo).port;
  await new Promise(r => free.close(r));
  saveSettings({ ...getSettings(), mycall: 'K7ME', web: { enabled: true, port, bindAll: false, username: 'K7ME', newPassword: 'example-pass-1' } });
  const web = new WebServer(new EventEmitter() as unknown as Core, path.join(folder, 'no-such-folder'));
  await web.apply();
  assert.equal(web.error, undefined);
  const { tokens, fails } = web as unknown as { tokens: Map<string, number>; fails: Map<string, { n: number; first: number; until: number }> };
  const now = Date.now(), MIN = 60_000, url = `http://127.0.0.1:${port}`;
  tokens.set('old', now - 1).set('good', now + MIN);
  fails.set('old', { n: 2, first: now - 11 * MIN, until: 0 }).set('ran out', { n: 5, first: now - 20 * MIN, until: now - MIN });
  fails.set('counting', { n: 2, first: now - MIN, until: 0 }).set('locked', { n: 5, first: now - 11 * MIN, until: now + 5 * MIN });
  try {
    const r = await fetch(url + '/login', { method: 'POST', body: 'user=K7ME&pass=wrong', redirect: 'manual' });
    assert.equal(r.status, 401);
    assert.deepEqual([...tokens.keys()], ['good']);
    assert.deepEqual([...fails.keys()].filter(k => !k.includes('127.0.0.1')), ['counting', 'locked']);

    let body = '', status = 0;
    const log = await logged(async () => { const x = await fetch(url + '/styles.css'); status = x.status; body = await x.text(); });
    assert.equal(status, 500);
    assert.doesNotMatch(body, /[\\/]|ENOENT|no-such-folder/);
    assert.match(log.join('\n'), /no-such-folder/, 'the log has the details');
  } finally { await web.stop(); }
});

const bbs = (id: string, loginPassword?: string) => ({ id, name: 'My BBS', kind: 'telnet' as const, host: 'h', port: 23, eol: 'CR' as const, charset: 'latin1' as const, loginPassword });
/** Saves as the Settings window does. */
async function save(p: Partial<ReturnType<typeof getSettings>>) { const s = { ...getSettings(), ...p }; await sealSecrets(s); return saveSettings(s); }

test('every secret is saved encrypted, and read again after a restart; the same one twice too', async () => {
  await save({
    profiles: [bbs('a', 'example-pass-3'), bbs('b', 'example-pass-3')], scanAi: { provider: 'claude', key: ' example-key-4 ' } as never,
    logging: { wrlKey: 'example-key-5 ', lotwPassword: 'example-pass-6', hrdLogPassword: 'example-pass-7' } as never,
  });
  const all = () => [profileSecret('a'), profileSecret('b'), aiSecret(), wrlSecret(), lotwSecret(), hrdLogSecret()];
  const want = ['example-pass-3', 'example-pass-3', 'example-key-4', 'example-key-5', 'example-pass-6', 'example-pass-7'];
  assert.deepEqual(all(), want);
  await openSecrets();
  assert.deepEqual(all(), want);
  const file = fs.readFileSync(path.join(folder, 'settings.json'), 'utf8');
  assert.doesNotMatch(file, /example-|Plain/);
  assert.doesNotMatch(JSON.stringify(getSettings()), /example-|Enc"/, 'a window never gets them');
  await save({ fontSize: 15 });
  assert.deepEqual(all(), want, 'saving something else keeps them');
  assert.throws(() => saveSettings({ ...getSettings(), profiles: [bbs('a', 'never-sealed')] }), /sealSecrets/);
  await save({ logging: undefined, scanAi: undefined });
});

test('the web page can use Tune and the level slider', async () => {
  const did: unknown[] = [];
  const web = new WebServer(Object.assign(new EventEmitter(), { tuneCarrier: async (on: boolean) => { did.push(on); }, setTxGain: (g: number) => { did.push(g); } }) as unknown as Core, folder);
  await web.call('tune', [true]); await web.call('setTxGain', [0.4]); await web.call('tune', [false]);
  assert.deepEqual(did, [true, 0.4, false]);
});

/** Signs in with the headers sent first and the password held back until `go`; gives the answer's status. */
async function held(port: number, body: string) {
  const s = net.connect(port, '127.0.0.1');
  await new Promise<void>(r => s.once('connect', () => r()));
  s.write(`POST /login HTTP/1.1\r\nHost: x\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`);
  let got = '';
  s.on('data', d => { got += d.toString('latin1'); });
  const status = new Promise<number>(r => s.on('close', () => r(Number(got.slice(9, 12)))));
  return { go: () => { s.write(body); return status; } };
}

test('wrong passwords sent together count one by one, and lock the address', async () => {
  const web = new WebServer(new EventEmitter() as unknown as Core, folder);
  await web.apply();
  assert.equal(web.error, undefined);
  const port = getSettings().web!.port, WRONG = 'user=K7ME&pass=x', RIGHT = 'user=K7ME&pass=example-pass-1';
  const { fails } = web as unknown as { fails: Map<string, unknown> };
  const together = async (bodies: string[]) => {
    const all = await Promise.all(bodies.map(b => held(port, b)));
    await new Promise(r => setTimeout(r, 300));   // all of them wait for their password now
    return Promise.all(all.map(x => x.go()));
  };
  try {
    const codes = await together(Array.from({ length: 50 }, () => WRONG));
    assert.equal(codes.filter(c => c === 401).length, 5, 'no more than five are checked');
    assert.equal(codes.filter(c => c === 429).length, 45);
    assert.deepEqual(await together([RIGHT]), [429], 'locked, also for the right password');

    fails.clear();
    assert.deepEqual(await together([WRONG]), [401]);
    assert.deepEqual(await together([RIGHT]), [303]);
    assert.equal(fails.size, 0, 'a right one starts the count again');
    for (let i = 0; i < 4; i++) await together([WRONG]);
    assert.deepEqual(await together([RIGHT]), [303], 'the fifth try, right: in');
  } finally { await web.stop(); }
});

test('a secret that cannot be read here is named in the log, once and without its value', async () => {
  await save({ profiles: [bbs('x', 'example-pass-2')] });
  box.readable = false;
  await openSecrets();   // started again, on another computer
  box.readable = true;
  const log = await logged(() => { assert.equal(profileSecret('x'), undefined); assert.equal(profileSecret('x'), undefined); });
  assert.equal(log.length, 1);
  assert.match(log[0], /My BBS/);
  assert.doesNotMatch(log[0], /example-pass-2/);
});

test('a locked keyring: a new password is refused after a while, other settings are saved', async () => {
  box.locked = true;
  try {
    await assert.rejects(sealSecrets({ ...getSettings(), profiles: [bbs('x', 'example-pass-9')] }, 50), /keyring does not answer/);
    assert.equal((await save({ fontSize: 17 })).fontSize, 17);
  } finally { box.locked = false; }
});

test('without a keyring on Linux secrets are saved as plain text, and DigiStation says so', async t => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  t.after(() => { Object.defineProperty(process, 'platform', real); box.mark = 'v11'; });
  const at = async (platform: string, mark: string) => {
    Object.defineProperty(process, 'platform', { ...real, value: platform });
    box.mark = mark;
    await openSecrets();
    await save({ profiles: [bbs('x', 'example-pass-8')] });
    assert.equal(profileSecret('x'), 'example-pass-8');
    const plain = fs.readFileSync(path.join(folder, 'settings.json'), 'utf8').includes('"loginPassPlain": "example-pass-8"');
    assert.equal(secretsEncrypted(), !plain);
    return plain;
  };
  assert.deepEqual([await at('linux', 'v11'), await at('linux', 'v10'), await at('win32', 'v10')], [false, true, false]);
});
