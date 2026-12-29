/**
 * File Name alerts.test.ts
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
 * Purpose : Watch lists and the alerts they send.
 *
 * Spot modes, watch-list matching, and alert delivery (email to a fake SMTP server, ntfy and
 * webhook to a fake HTTP server). Also: secrets come back masked, user webhooks need the sysop's OK.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../db';
import { spotMode } from '../mode';
import { callMatches, WatchService } from '../watch';
import { cty } from '../prefix';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.DXC_QUIET = '1';
cty.load(path.join(__dirname, '..', '..', 'data-default', 'cty.dat'));

test('spot mode from the comment, else the band plan', () => {
  assert.equal(spotMode(14074, ''), 'FT8');
  assert.equal(spotMode(14025, ''), 'CW');
  assert.equal(spotMode(14250, ''), 'SSB');
  assert.equal(spotMode(7047.5, ''), 'FT4');
  assert.equal(spotMode(14025, 'tnx FT8 -12'), 'FT8');
  assert.equal(spotMode(14200, 'USB up 5'), 'SSB');
  assert.equal(spotMode(10136, 'JS8 call'), 'DIGI');
  assert.equal(spotMode(14083, 'RTTY contest'), 'RTTY');
  assert.equal(spotMode(13000, ''), '');
});

test('call patterns', () => {
  assert.ok(callMatches('VP8*', 'VP8LP'));
  assert.ok(callMatches('3B8XX,3Y0K', '3Y0K'));
  assert.ok(callMatches('3Y0K', '3Y0K/P'));
  assert.ok(!callMatches('VP8*', 'VK2ABC'));
  const w = { id: 1, owner: 'X', kind: 'country', value: 'VP8', bands: '20m', modes: 'CW', email: 1, push: 1, active: 1, created: 0, hits: 0, last_hit: 0 } as const;
  const vp8 = cty.lookup('VP8LP')!.prefix;
  assert.ok(WatchService.matches({ ...w, value: vp8 } as any, { call: 'VP8LP', freq: 14025, comment: '' }));
  assert.ok(!WatchService.matches({ ...w, value: vp8 } as any, { call: 'VP8LP', freq: 14250, comment: '' }), 'SSB is not CW');
  assert.ok(!WatchService.matches({ ...w, value: vp8 } as any, { call: 'VP8LP', freq: 7025, comment: '' }), '40m is not 20m');
});

// ---------------------------------------------------------------- delivery

const mails: { to: string; data: string }[] = [];
const smtp = net.createServer(c => {
  let data = '', inData = false, to = '';
  c.write('220 test ESMTP\r\n');
  c.on('data', d => {
    for (const line of d.toString().split('\r\n')) {
      if (inData) { if (line === '.') { inData = false; mails.push({ to, data }); data = ''; c.write('250 ok\r\n'); } else data += line + '\n'; continue; }
      if (/^EHLO/i.test(line)) c.write('250-test\r\n250 OK\r\n');
      else if (/^MAIL FROM/i.test(line)) c.write('250 ok\r\n');
      else if (/^RCPT TO:<(.*)>/i.test(line)) { to = /<(.*)>/.exec(line)![1]; c.write('250 ok\r\n'); }
      else if (/^DATA/i.test(line)) { inData = true; c.write('354 go\r\n'); }
      else if (/^QUIT/i.test(line)) { c.write('221 bye\r\n'); c.end(); }
    }
  });
});
const posts: { url: string; body: string; title?: string }[] = [];
const web = http.createServer((req, res) => {
  let b = '';
  req.on('data', d => { b += d; });
  req.on('end', () => { posts.push({ url: req.url ?? '', body: b, title: req.headers.title as string }); res.end('ok'); });
});
const SMTP = testPorts(), HOOK = SMTP + 1, WEB = SMTP + 2;
smtp.listen(SMTP, '127.0.0.1');
web.listen(HOOK, '127.0.0.1');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dxcalert-'));
const cfg = defaultConfig();
cfg.node.call = 'AA7AL-2';
cfg.node.sysopCall = 'AA7AL';
cfg.telnet.enabled = false;
cfg.web = { enabled: true, bind: '127.0.0.1', port: WEB, trustProxy: [] };
cfg.alerts = { enabled: true, smtpHost: '127.0.0.1', smtpPort: SMTP, from: 'dx@test.invalid', ntfyServer: `http://127.0.0.1:${HOOK}`, repeatMinutes: 30, userWebhooks: false };
fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
const N = boot(dir);
after(() => { N.web?.close(); smtp.close(); web.close(); N.node.store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Sign in to the web console; gives back the cookie. */
async function signIn(call: string, password: string) {
  const r = await fetch(`http://127.0.0.1:${WEB}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, password }) });
  const cookie = r.headers.get('set-cookie')?.split(';')[0] ?? '';
  return (m: string, p: string, b?: unknown) => fetch(`http://127.0.0.1:${WEB}${p}`, {
    method: m, headers: { cookie, 'x-dxc': '1', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined,
  }).then(async x => ({ status: x.status, body: await x.json() }));
}
const wait = async (f: () => boolean, ms = 5000) => { const e = Date.now() + ms; while (Date.now() < e) { if (f()) return; await new Promise(r => setTimeout(r, 50)); } };

test('watch list: email + ntfy on a match, once per station/band/mode; secrets masked; user webhooks need OK', async () => {
  await new Promise(r => setTimeout(r, 300));
  const st = N.node.store;
  st.ensureUser('K7USR');
  st.updateUser('K7USR', { password: Store.hashPassword('user-pass-1'), email: 'k7usr@test.invalid' });
  const u = await signIn('K7USR', 'user-pass-1');

  // pick ntfy, then try a webhook (refused for a user)
  assert.equal((await u('POST', '/api/prefs', { push: { type: 'ntfy', ntfyTopic: 'k7usr-dx-abc123' } })).status, 200);
  assert.equal((await u('POST', '/api/prefs', { push: { type: 'webhook', webhookUrl: 'http://10.0.0.1/x' } })).status, 400);
  // pushover secrets come back masked, and an empty field keeps them
  await u('POST', '/api/prefs', { push: { type: 'pushover', pushoverUser: 'uQiRzpo4DXghDmr9QzzfQu27cmVRsG', pushoverToken: 'azGDORePK8gMaC0QOYAMyEEuzJnyUi' } });
  let pr = (await u('GET', '/api/prefs')).body;
  assert.equal(pr.push.type, 'pushover');
  assert.match(pr.push.pushoverToken, /^••••nyUi$/);
  await u('POST', '/api/prefs', { push: { type: 'ntfy', pushoverToken: '' } });
  assert.equal(st.prefs('K7USR').push!.pushoverToken, 'azGDORePK8gMaC0QOYAMyEEuzJnyUi');

  // watch a country on 20 m CW
  const vp8 = cty.lookup('VP8LP')!.prefix;
  const w = await u('POST', '/api/watch', { kind: 'country', value: vp8, bands: ['20m'], modes: ['CW'] });
  assert.equal(w.status, 200);
  const countries = (await u('GET', '/api/countries')).body;
  assert.ok(countries.length > 300 && countries.some((c: any) => c.prefix === vp8));

  // a non-matching spot, a matching one, and the same again (no second alert)
  N.node.spot({ freq: 14250, call: 'VP8LP', comment: 'ssb', spotter: 'W1AAA', origin: 'X' });
  N.node.spot({ freq: 14025, call: 'VP8LP', comment: 'up 1', spotter: 'W1BBB', origin: 'X' });
  N.node.spot({ freq: 14026, call: 'VP8LP', comment: 'up 2', spotter: 'W1CCC', origin: 'X' });
  await wait(() => mails.length >= 1 && posts.length >= 1);
  await new Promise(r => setTimeout(r, 500));
  assert.equal(mails.length, 1, 'one email');
  assert.equal(mails[0].to, 'k7usr@test.invalid');
  assert.match(mails[0].data, /Subject: DX alert: VP8LP 14025\.0 CW/);
  assert.equal(posts.length, 1, 'one ntfy push');
  assert.equal(posts[0].url, '/k7usr-dx-abc123');
  assert.match(posts[0].body, /VP8LP .* on 14025\.0 kHz 20m CW/);
  assert.equal((await u('GET', '/api/watch')).body[0].hits, 1);

  // Export, then import that file plus new and bad entries: duplicates update, bad ones are skipped
  const ex = (await u('GET', '/api/watch/export')).body;
  assert.equal(ex.format, 'dxcluster-ng-watch-list');
  assert.deepEqual(ex.watches, [{ kind: 'country', value: vp8, bands: ['20m'], modes: ['CW'], email: true, push: true, active: true }]);
  const imp = (await u('POST', '/api/watch/import', { watches: [
    { ...ex.watches[0], modes: ['CW', 'SSB'] },
    { kind: 'call', value: 'k1abc, w9xyz', bands: ['40m', 'bogus'], email: 'no' },
    { kind: 'country', value: 'NOT-A-PREFIX' },
    { kind: 'grid', value: 'CN84' },
  ] })).body;
  assert.equal(imp.added, 1);
  assert.equal(imp.updated, 1);
  assert.deepEqual(imp.skipped.map((x: any) => x.error), ['Unknown country.', 'Choose a country or type a call.']);
  const after = (await u('GET', '/api/watch')).body;
  assert.equal(after.length, 2);
  assert.equal(after[0].modes, 'CW,SSB');
  assert.equal(after[0].hits, 1, 'an update keeps the hit count');
  assert.deepEqual([after[1].value, after[1].bands, after[1].email], ['K1ABC,W9XYZ', '40m', 0]);
  await u('DELETE', `/api/watch/${after[1].id}`);

  // Send test
  const t = (await u('POST', '/api/watch/test', {})).body;
  assert.match(t.email, /^sent/);
  assert.match(t.push, /^sent by ntfy/);

  // the sysop allows user webhooks: now it works, with the spot as JSON
  N.node.cfg.alerts.userWebhooks = true;
  assert.equal((await u('POST', '/api/prefs', { push: { type: 'webhook', webhookUrl: `http://127.0.0.1:${HOOK}/hook` } })).status, 200);
  await u('POST', '/api/watch', { kind: 'call', value: '3Y0*' });
  posts.length = 0;
  N.node.spot({ freq: 21074, call: '3Y0K', comment: 'FT8', spotter: 'W1DDD', origin: 'X' });
  await wait(() => posts.length >= 1);
  const j = JSON.parse(posts[0].body);
  assert.equal(posts[0].url, '/hook');
  assert.equal(j.call, '3Y0K');
  assert.equal(j.mode, 'FT8');
  assert.equal(j.band, '15m');

  // spots API: mode filter
  const ft8 = (await u('GET', '/api/spots?modes=FT8')).body;
  assert.ok(ft8.length >= 1 && ft8.every((s: any) => s.mode === 'FT8'));
  const cw20 = (await u('GET', '/api/spots?bands=20m&modes=CW')).body;
  assert.ok(cw20.every((s: any) => s.band === '20m' && s.mode === 'CW'));
});
