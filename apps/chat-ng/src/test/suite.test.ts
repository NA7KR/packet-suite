/**
 * File Name suite.test.ts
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
 * Purpose : The Settings screen: one app reaching another with the suite key.
 *
 * Settings for the whole station, through two real apps on one computer: the chat's console shows and saves the
 * node's settings (forwarded with the suite key), only for a sysop of both, and Save on Station writes the station
 * file and asks for the apply step. (Runs last in the suite's tests, so URONode-NG is already built.)
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../store';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.CHAT_QUIET = '1';
process.env.PACKET_SUITE_NO_APPLY = '1';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const uro = require(path.resolve(__dirname, '..', '..', '..', 'uronode-ng', 'dist', 'main'));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const uroCfg = require(path.resolve(__dirname, '..', '..', '..', 'uronode-ng', 'dist', 'config'));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const uroStore = require(path.resolve(__dirname, '..', '..', '..', 'uronode-ng', 'dist', 'store'));

const base = testPorts();
const P = { chat: base, chatWeb: base + 1, node: base + 2, nodeWeb: base + 3, axudp: base + 4 };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-console-'));
for (const d of ['chat-ng', 'uronode-ng', 'packet-suite']) fs.mkdirSync(path.join(root, d));
const key = crypto.randomBytes(32).toString('hex');
fs.writeFileSync(path.join(root, 'packet-suite', 'suite.key'), key);
const station = {
  call: 'N0CALL', name: 'Pat', qth: 'Testville', locator: 'CN84lv', zip: '', hierarchy: 'N0CALL.#XX.OR.USA.NOAM',
  apps: ['node', 'chat'], ssid: { bbs: 1, cluster: 2, node: 3, chat: 4 }, nodeAlias: 'LOCND', bbsAlias: 'LOCBBS', clusterAlias: 'LOCDX', chatAlias: 'LOCCHT',
  hostName: 'localhost', webOnLan: false, accountsFile: '',
  ports: { bbs: 6300, bbsWeb: 8088, node: P.node, nodeWeb: P.nodeWeb, axudp: P.axudp, cluster: 7300, clusterWeb: 8074, chat: P.chat, chatWeb: P.chatWeb },
};
fs.writeFileSync(path.join(root, 'packet-suite', 'setup.json'), JSON.stringify({ ...station, applied: station }));

const c: any = defaultConfig();
c.chat.call = 'N0CALL-4'; c.chat.alias = 'LOCCHT'; c.chat.sysopCall = 'N0CALL';
c.telnet.port = P.chat; c.telnet.bind = '127.0.0.1';
c.web = { enabled: true, bind: '127.0.0.1', port: P.chatWeb, trustProxy: [] };
fs.writeFileSync(path.join(root, 'chat-ng', 'chat.json'), JSON.stringify(c, null, 2));
const n: any = uroCfg.defaultConfig();
n.node.call = 'N0CALL-3'; n.node.alias = 'LOCND'; n.node.sysopCall = 'N0CALL';
n.telnet.port = P.node; n.telnet.bind = '127.0.0.1';
n.web = { enabled: true, bind: '127.0.0.1', port: P.nodeWeb, trustProxy: [] };
n.ports = []; n.applications = [];
fs.writeFileSync(path.join(root, 'uronode-ng', 'uronode.json'), JSON.stringify(n, null, 2));

const CHAT = boot(path.join(root, 'chat-ng'), () => {});
const NODE = uro.boot(path.join(root, 'uronode-ng'), () => {});
after(async () => { await CHAT.stop?.(); await NODE.stop?.(); fs.rmSync(root, { recursive: true, force: true }); });

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Sign in to a web page; gives back the cookie. */
async function signIn(call: string, pw: string) {
  CHAT.chat.store.ensureUser(call);
  CHAT.chat.store.updateUser(call, { password: Store.hashPassword(pw) });
  const r = await fetch(`http://127.0.0.1:${P.chatWeb}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password: pw }) });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie')!.split(';')[0];
}
const chatApi = (cookie: string, method: string, p: string, body?: unknown) => fetch(`http://127.0.0.1:${P.chatWeb}${p}`, {
  method, headers: { cookie, 'x-chat': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });

test('the chat console shows the whole station: both running apps with their settings, the others not running', async () => {
  await wait(500);
  const cookie = await signIn('N0CALL', 'sysop-pass-1');
  const r = await chatApi(cookie, 'GET', '/api/suite');
  assert.equal(r.status, 200);
  const d: any = await r.json();
  assert.equal(d.self, 'chat');
  assert.equal(d.stationFile, true);
  const app = (k: string) => d.apps.find((a: any) => a.key === k);
  assert.equal(app('chat').running, true);
  assert.equal(app('chat').config.chat.call, 'N0CALL-4');
  assert.equal(app('node').running, true, 'the node answered through the suite key');
  assert.equal(app('node').config.node.call, 'N0CALL-3');
  assert.equal(app('bbs').on, false);
  assert.equal(app('bbs').running, false);
  assert.ok(d.owned.node.some((o: any) => o.path === 'node.call'));
});

test('saving the node’s own settings from the chat console goes to the node, which saves them', async () => {
  const cookie = await signIn('N0CALL', 'sysop-pass-1');
  const cfg: any = await (await chatApi(cookie, 'GET', '/api/suite/to/node/config')).json();
  cfg.node.motd = 'Hello from the chat console';
  const r = await chatApi(cookie, 'POST', '/api/suite/to/node/config', cfg);
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(NODE.node.cfg.node.motd, 'Hello from the chat console');
  await wait(200);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'uronode-ng', 'uronode.json'), 'utf8')).node.motd, 'Hello from the chat console');
});

test('only a sysop: a chat user gets nothing, a wrong key or a call that is not the node’s sysop is refused', async () => {
  const cookie = await signIn('K7USR', 'user-pass-1');
  assert.equal((await chatApi(cookie, 'GET', '/api/suite')).status, 403);
  const node = (k: string, user: string) => fetch(`http://127.0.0.1:${P.nodeWeb}/api/config`, { headers: { 'x-packet-suite-key': k, 'x-packet-suite-user': user } });
  assert.equal((await node('0'.repeat(64), 'N0CALL')).status, 401, 'wrong key');
  assert.equal((await node(key, 'K7USR')).status, 401, 'not a sysop of the node');
  NODE.node.store.ensureUser('K7OPS');
  NODE.node.store.updateUser('K7OPS', { sysop: true });
  assert.equal((await node(key, 'K7OPS')).status, 200, 'a sysop of the node');
  assert.ok(uroStore, 'store module loaded');
  // nor may a forwarded request forward again
  const again = await fetch(`http://127.0.0.1:${P.chatWeb}/api/suite`, { headers: { 'x-packet-suite-key': key, 'x-packet-suite-user': 'N0CALL' } });
  assert.equal(again.status, 403);
});

test('Save on Station: the station file is written (applied kept, a copy made) and the apply step is asked for', async () => {
  const cookie = await signIn('N0CALL', 'sysop-pass-1');
  const d: any = await (await chatApi(cookie, 'GET', '/api/suite')).json();
  const st = { ...d.station, qth: 'Newtown', apps: ['node', 'chat', 'cluster'] };
  st.connect.chat.command = 'TALK';
  const bad = await chatApi(cookie, 'PUT', '/api/suite/station', { station: { ...st, apps: [] } });
  assert.equal(bad.status, 400);
  const r = await chatApi(cookie, 'PUT', '/api/suite/station', { station: st });
  assert.equal(r.status, 200, await r.clone().text());
  const file = JSON.parse(fs.readFileSync(path.join(root, 'packet-suite', 'setup.json'), 'utf8'));
  assert.equal(file.qth, 'Newtown');
  assert.deepEqual(file.apps, ['node', 'cluster', 'chat']);
  assert.equal(file.connect.chat.command, 'TALK');
  assert.equal(file.applied.qth, 'Testville', 'what was last applied is kept for the apply step');
  assert.ok(fs.existsSync(path.join(root, 'packet-suite', 'setup.json.bak')));
  assert.match(fs.readFileSync(path.join(root, 'packet-suite', 'apply.request'), 'utf8'), /"by":"N0CALL"/);
});

test('an app on its own (no suite key, no station file) still gets its own settings, with the sysop’s own sign-in', async () => {
  const cookie = await signIn('N0CALL', 'sysop-pass-1');
  const dir = path.join(root, 'packet-suite');
  fs.renameSync(dir, dir + '.away');
  try {
    const d: any = await (await chatApi(cookie, 'GET', '/api/suite')).json();
    assert.equal(d.hasKey, false);
    assert.equal(d.stationFile, false);
    const chat = d.apps.find((a: any) => a.key === 'chat');
    assert.equal(chat.running, true);
    assert.equal(chat.config.chat.call, 'N0CALL-4');
    assert.equal(d.apps.find((a: any) => a.key === 'node').running, false, 'the others need the key');
    const cfg: any = await (await chatApi(cookie, 'GET', '/api/suite/to/chat/config')).json();
    cfg.chat.signoff = 'Bye from a chat on its own';
    assert.equal((await chatApi(cookie, 'POST', '/api/suite/to/chat/config', cfg)).status, 200);
    assert.equal(CHAT.chat.cfg.chat.signoff, 'Bye from a chat on its own');
  } finally {
    fs.renameSync(dir + '.away', dir);
  }
});
