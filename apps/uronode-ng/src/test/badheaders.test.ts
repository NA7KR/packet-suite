/**
 * File Name badheaders.test.ts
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
 * Purpose : Damaged request headers do not break the web server.
 */
/* Damaged cookies and suite keys, which anyone can send without signing in, are refused without an error. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.URO_QUIET = '1';
const WEB = testPorts();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uronode-ng-bad-'));
const dir = path.join(root, 'uronode-ng');
fs.mkdirSync(dir);
fs.mkdirSync(path.join(root, 'packet-suite'));
fs.writeFileSync(path.join(root, 'packet-suite', 'suite.key'), 'k'.repeat(32));
const cfg: any = defaultConfig();
cfg.node.call = 'AA7WB-3'; cfg.node.sysopCall = 'AA7WB'; cfg.ports = [];
cfg.telnet.enabled = false;
cfg.web = { ...cfg.web, enabled: true, bind: '127.0.0.1', port: WEB };
fs.writeFileSync(path.join(dir, 'uronode.json'), JSON.stringify(cfg));
const S: any = boot(dir, () => { /* no restart */ });
after(() => { setTimeout(() => process.exit(), 200).unref(); void S.stop?.(); });

/** One raw request (fetch would not send these headers): the answer, '' when the socket is only closed. */
const send = (url: string, ...headers: string[]) => new Promise<string>(resolve => {
  const s = net.connect(WEB, '127.0.0.1');
  let out = '';
  s.setTimeout(3000, () => { out += '(left open)'; s.destroy(); });
  s.on('data', d => { out += d.toString('latin1'); });
  s.on('error', () => { /* closed on us */ });
  s.on('close', () => resolve(out));
  const up = url === '/ws' ? ['Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA=='] : ['Connection: close'];
  s.write(Buffer.from([`GET ${url} HTTP/1.1`, `Host: 127.0.0.1:${WEB}`, ...up, ...headers, '', ''].join('\r\n'), 'latin1'));
});

test('a damaged cookie or suite key is refused without an error', async () => {
  const errors: string[] = [];
  process.on('uncaughtException', e => errors.push(e.message));
  await new Promise(r => setTimeout(r, 300));
  for (const h of [['Cookie: urosess=%'], [`x-packet-suite-key: ${'\xe9'.repeat(32)}`, 'x-packet-suite-user: K7ABC']]) {
    assert.equal(await send('/ws', ...h), '', h[0]);
    assert.match(await send('/api/me', ...h), /^HTTP\/1\.1 [24]/, h[0]);
  }
  assert.deepEqual(errors, []);
});

test('a damaged address is answered with "bad request", not with an error of ours', async () => {
  for (const url of ['/%', '/%E0%A4%A', '/api/users/%', '//']) assert.match(await send(url), /^HTTP\/1\.1 400/, url);
  assert.match(await send('/no%20such%20file'), /^HTTP\/1\.1 [24]/);
});
