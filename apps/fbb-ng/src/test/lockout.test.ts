/**
 * File Name lockout.test.ts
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
 * Purpose : A sysop and a BBS with the same callsign.
 *
 * A sysop whose BPQ BBS has the same callsign (K7EK) must not lock themselves out:
 *  - a BBS flag on the sysop's own call doesn't hide the shared password (web and telnet still sign in),
 *  - the console refuses to tick "Is a BBS" on a sysop and points to Forwarding instead,
 *  - a BBS that sends an FBB SID but isn't a forwarding partner is told so and disconnected (no bare ">").
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { SharedAccounts } from '../accounts';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.FBB_QUIET = '1';
const WEB = testPorts();
const TEL = WEB + 100;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbblock-'));
const acctFile = path.join(dir, 'accounts', 'accounts.db');

// as setup does: the sysop's shared account with a password, before the BBS starts
const salt = crypto.randomBytes(16);
const sa = new SharedAccounts(acctFile, 'bbs');
sa.setPassword('K7TST', `scrypt$${salt.toString('hex')}$${crypto.scryptSync('sysop-pass-1', salt, 32).toString('hex')}`, false, 'setup', false);
sa.setApps('K7TST', ['bbs', 'node', 'cluster', 'chat'], 'setup');
sa.close();

const cfg = defaultConfig();
cfg.bbs.call = 'K7TST-1';
cfg.bbs.sysopCall = 'K7TST';
cfg.telnet = { enabled: true, bind: '127.0.0.1', port: TEL, allowNewUsers: true };
cfg.web = { enabled: true, bind: '127.0.0.1', port: WEB };
cfg.forwarding.enabled = false;
// the sysop's own BPQ BBS uses the sysop's callsign (Gary: K7EK on both)
cfg.forwarding.partners = [{ call: 'K7TST', enabled: false, intervalMin: 30, poll: false, protocol: 'auto', routes: [], bulletins: [],
  connect: { via: 'telnet', host: '127.0.0.1', port: 1, script: [] } } as any];
(cfg as any).accounts = { file: acctFile };
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(cfg));
const B = boot(dir);
after(async () => { await B.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Sign in to the web console. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  const cookie = r.headers.get('set-cookie')?.split(';')[0] ?? '';
  const call_ = (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-fbb': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() }));
  return { status: r.status, call: call_ };
}

/** A telnet user of the test BBS. */
function telnet() {
  const s = net.connect(TEL, '127.0.0.1');
  let buf = '';
  s.on('data', d => { buf += d.toString('latin1').replace(/\xff[\xfb-\xfe]./g, ''); });
  const wait = async (re: RegExp) => { const e = Date.now() + 8000; while (Date.now() < e) { if (re.test(buf)) return; await new Promise(r => setTimeout(r, 50)); } throw new Error(`no ${re} in ${JSON.stringify(buf.slice(-300))}`); };
  const closed = new Promise<void>(r => s.once('close', () => r()));
  return { s, wait, closed, send: (l: string) => s.write(l + '\r\n'), text: () => buf };
}

test('the sysop signs in with the shared password even with a BBS flag on their call', async () => {
  await new Promise(r => setTimeout(r, 300));
  const sysop = await signIn('K7TST', 'sysop-pass-1');
  assert.equal(sysop.status, 200);

  // the console refuses the flag on a sysop, with a pointer to Forwarding
  const r = await sysop.call('PATCH', '/api/users/K7TST', { is_bbs: 1 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Forwarding/);

  // an install where the flag was already ticked (as on 0.1.4): set it underneath the console
  B.bbs.store.db.prepare('UPDATE users SET is_bbs = 1 WHERE call = ?').run('K7TST');
  assert.equal((await signIn('K7TST', 'sysop-pass-1')).status, 200, 'web sign-in still works');

  const t = telnet();
  await t.wait(/Callsign : $/); t.send('K7TST');
  await t.wait(/Password : $/); t.send('sysop-pass-1');
  await t.wait(/BBS >/); // the normal prompt, not a bare ">"
  t.s.destroy();
  B.bbs.store.db.prepare('UPDATE users SET is_bbs = 0 WHERE call = ?').run('K7TST');
});

test('a partner with the sysop\'s own callsign: the sysop gets the normal prompt, the BBS forwards once its SID arrives', async () => {
  const t = telnet();
  await t.wait(/Callsign : $/); t.send('K7TST');
  await t.wait(/Password : $/); t.send('sysop-pass-1');
  await t.wait(/BBS >/); // a person: welcome and the normal prompt, not a bare ">"
  t.send('[BPQ-6.0.24.1-B1FWIHJM$]');
  t.send('FF'); // nothing from them
  await t.wait(/\nFQ\r?\n?$|FQ\r/); // nothing from us either: FBB forwarding ran and ended cleanly
  assert.doesNotMatch(t.text(), /SID is ignored|not a forwarding partner/);
  t.s.destroy();
});

test('a BBS SID from a station that is not a forwarding partner gets a clear answer, not a bare prompt', async () => {
  const sysop = await signIn('K7TST', 'sysop-pass-1');
  assert.equal((await sysop.call('PUT', '/api/users/K7BPQ', { password: 'bpq-pass-12', must_change: false, is_bbs: 1 })).status, 200);
  const t = telnet();
  await t.wait(/Callsign : $/); t.send('K7BPQ');
  await t.wait(/Password : $/); t.send('bpq-pass-12');
  await t.wait(/\n>\s*$/);
  t.send('[BPQ-6.0.24.1-B1FWIHJM$]');
  await t.wait(/not a forwarding partner of K7TST-1/);
  await t.closed;
  assert.match(t.text(), /Forwarding, Add partner/);
});
