/**
 * File Name terminal.test.ts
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
 * Purpose : The Terminal page.
 *
 * The web page's Terminal: a signed-in user gets the same chat session as telnet in the browser, and is in
 * the chat from either the Terminal or the Chat page, not both.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { WebSocket } from 'ws';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../store';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.CHAT_QUIET = '1';
const WEB = testPorts(), TEL = WEB + 1;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatng-term-'));
const cfg: any = defaultConfig();
cfg.chat.call = 'AA1AA-4'; cfg.chat.alias = 'ACHAT'; cfg.chat.sysopCall = 'AA1AA';
cfg.telnet.port = TEL; cfg.telnet.bind = '127.0.0.1'; cfg.telnet.trustedHosts = ['127.0.0.1'];
cfg.web = { enabled: true, bind: '127.0.0.1', port: WEB, trustProxy: [] };
fs.writeFileSync(path.join(dir, 'chat.json'), JSON.stringify(cfg, null, 2));
const N = boot(dir, () => {});
after(async () => { await N.stop?.(); fs.rmSync(dir, { recursive: true, force: true }); });

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(f: () => boolean, ms = 4000) { const end = Date.now() + ms; while (!f() && Date.now() < end) await wait(50); return f(); }

test('the Terminal page runs a telnet-style chat session for the signed-in user', async () => {
  await wait(300);
  N.chat.store.ensureUser('K7WEB');
  N.chat.store.updateUser('K7WEB', { password: Store.hashPassword('web-pass-1'), name: 'Webby' });
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call: 'K7WEB', password: 'web-pass-1' }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie')!.split(';')[0];
  const ws = new WebSocket(`ws://127.0.0.1:${WEB}/ws`, { headers: { cookie } });
  let term = '', closed = 0, chatClosed = 0;
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString());
    if (m.type === 'term') term += m.data;
    if (m.type === 'term-closed') closed++;
    if (m.type === 'chat-closed') chatClosed++;
  });
  await new Promise(res => ws.on('open', res));

  // a telnet user to talk to
  const tel = net.connect(TEL, '127.0.0.1');
  let telText = '';
  tel.on('data', d => { telText += d.toString('latin1'); });
  await until(() => telText.includes('Callsign'));
  tel.write('K7TEL\r');
  await until(() => telText.includes('Please enter your Name'));
  tel.write('Tel\r');
  await until(() => /K7TEL|Tel/.test(telText) && telText.length > 50);

  // first the Chat page, then the Terminal: the Terminal takes over
  ws.send(JSON.stringify({ type: 'chat-join' }));
  await until(() => N.chat.userList().some(u => u.call === 'K7WEB'));
  ws.send(JSON.stringify({ type: 'term-open' }));
  assert.ok(await until(() => chatClosed > 0), 'the Chat page session was closed');
  assert.ok(await until(() => term.length > 0), 'the Terminal got the welcome');
  assert.equal(N.chat.userList().filter(u => u.call === 'K7WEB').length, 1, 'in the chat once');
  assert.equal(N.chat.userList().find(u => u.call === 'K7WEB')?.member?.kind, 'telnet', 'through the Terminal session');

  // text goes to the others, theirs comes back, /commands work
  ws.send(JSON.stringify({ type: 'term', text: 'hello from the browser' }));
  assert.ok(await until(() => telText.includes('hello from the browser')), 'telnet user saw it');
  tel.write('hi back\r');
  assert.ok(await until(() => term.includes('hi back')), 'Terminal saw the reply');
  const before = term.length;
  ws.send(JSON.stringify({ type: 'term', text: '/u' }));
  assert.ok(await until(() => /Station\(s\) connected:[\s\S]*K7TEL/.test(term.slice(before - 1))), '/u lists the users: ' + JSON.stringify(term.slice(-400)));

  // the Chat page again: the Terminal session closes
  ws.send(JSON.stringify({ type: 'chat-join' }));
  assert.ok(await until(() => closed > 0), 'Terminal closed');
  assert.ok(await until(() => N.chat.userList().find(u => u.call === 'K7WEB')?.member?.kind === 'web'));

  // and /b (bye) from the Terminal leaves the chat
  ws.send(JSON.stringify({ type: 'term-open' }));
  await until(() => N.chat.userList().find(u => u.call === 'K7WEB')?.member?.kind === 'telnet');
  ws.send(JSON.stringify({ type: 'term', text: '/b' }));
  assert.ok(await until(() => closed > 1 && !N.chat.userList().some(u => u.call === 'K7WEB')), '/b ends the session');
  ws.close(); tel.destroy();
});
