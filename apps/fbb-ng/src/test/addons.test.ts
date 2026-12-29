/**
 * File Name addons.test.ts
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
 * Purpose : Connection filter, message filter and satellites.
 *
 * The FBB add-ons: connection filter (C_FILTER), message filter (M_FILTER)
 * and the satellite server (SATUPDAT, REQKEP, F → T menu).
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
import { verdict, makeChallenge, checkAnswer } from '../bbs/access';
import { ruleMatches } from '../msgfilter';
import { parseTle, passes, locatorToLatLon, tleOk, catalogNumber } from '../satellites';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.FBB_QUIET = '1';
const PORT = testPorts();

const ISS = 'ISS (ZARYA)\n1 25544U 98067A   19156.50900463  .00003075  00000-0  59442-4 0  9992\n2 25544  51.6433  59.2583 0008217  16.4489 347.6017 15.51174618173442';
const ISS_EPOCH = Date.UTC(2019, 0, 1) + (156.50900463 - 1) * 86400_000;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbng-addons-'));
const c: any = defaultConfig();
c.bbs.call = 'AA1AAA'; c.bbs.hierarchy = 'AA1AAA.#TST.XX.USA.NOAM'; c.bbs.sysopCall = 'AA1AAA'; c.bbs.locator = 'CN84KW';
c.telnet.port = PORT; c.telnet.bind = '127.0.0.1'; c.telnet.trustedHosts = ['127.0.0.1'];
c.web.enabled = false; c.agw = []; c.forwarding.partners = [];
c.connectFilter = { mode: 'closed', program: '', calls: [{ call: 'K7PWD', flag: 1, password: 'SECRET-PASS-42' }, { call: 'K7OK', flag: 0, password: '' }] };
c.messageFilter = { program: '', rules: [
  { enabled: true, name: 'no sale', type: 'B', from: '', to: 'SALE', at: '', subject: '', text: '', action: 'kill' },
  { enabled: true, name: 'spammer', type: '', from: 'N0SPAM*', to: '', at: '', subject: '', text: '', action: 'hold' },
  { enabled: true, name: 'old news', type: 'B', from: '', to: '', at: '', subject: '/^old\\b/', text: '', action: 'archive' },
] };
c.satellites = { enabled: true, fromBulletins: true, celestrakGroup: '', updateHours: 24, dropAfterDays: 100000, minElevation: 0, reqkep: true };
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(c, null, 2));
const { bbs, forwarder } = boot(dir);
after(() => { forwarder.stop(); setTimeout(() => process.exit(0), 200).unref(); });

/** A telnet user: send() types a line, waitFor() waits for a text. */
class Term {
  buf = '';
  sock = net.connect({ host: '127.0.0.1', port: PORT });
  constructor() { this.sock.on('data', d => { this.buf += d.toString('latin1').replace(/\xff[\xfb-\xfe]./gs, ''); }); }
  /** Wait until this text has come; gives everything up to there. */
  async waitFor(s: string | RegExp, ms = 5000) {
    const t0 = Date.now();
    for (;;) {
      const m = typeof s === 'string' ? (this.buf.includes(s) ? [s] : null) : s.exec(this.buf);
      if (m) { const out = this.buf; this.buf = this.buf.slice(this.buf.indexOf(m[0]) + m[0].length); return out; }
      if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${s}; got: ${JSON.stringify(this.buf.slice(-300))}`);
      await new Promise(r => setTimeout(r, 20));
    }
  }
  /** One line and Enter. */
  send(line: string) { this.sock.write(line + '\r\n'); }
  /** Hang up. */
  close() { this.sock.destroy(); }
}

// ------------------------------------------------------------------ connection filter

test('connection filter modes, as FBB CON_FILT', () => {
  const calls = [{ call: 'K7X', flag: 0 as const, password: '' }, { call: 'K7Y', flag: 1 as const, password: 'pw' }];
  assert.equal(verdict({ mode: 'open', calls, program: '' }, 'W1ANY', false).v, 'ok');
  assert.equal(verdict({ mode: 'open', calls, program: '' }, 'K7X-3', false).v, 'deny');
  assert.equal(verdict({ mode: 'open', calls, program: '' }, 'K7Y', false).v, 'challenge');
  assert.equal(verdict({ mode: 'open', calls, program: '' }, 'K7Y', true).v, 'ok');
  assert.equal(verdict({ mode: 'closed', calls, program: '' }, 'W1ANY', false).v, 'deny');
  assert.equal(verdict({ mode: 'closed', calls, program: '' }, 'K7X', false).v, 'ok');
  assert.equal(verdict({ mode: 'readonly', calls, program: '' }, 'W1ANY', false).v, 'readonly');
  assert.equal(verdict({ mode: 'readonly', calls, program: '' }, 'K7Y', false).v, 'challenge');
});

test('FBB challenge: five letters anywhere in the answer, or MD5 of stamp + password', () => {
  const pw = 'ABCDEFGHIJKLMNOP';
  const ch = makeChallenge('AA1AAA', pw, 1763876543);
  const m = /^AA1AAA> (\d+) (\d+) (\d+) (\d+) (\d+) \[1763876543\]$/.exec(ch.line)!;
  assert.ok(m, ch.line);
  const letters = m.slice(1).map(n => pw[Number(n) - 1]).join('');
  assert.ok(checkAnswer(`xyz${letters.toLowerCase()}qq`, pw, ch));
  assert.ok(!checkAnswer('nothing like it', pw, ch));
  const md5 = crypto.createHash('md5').update('1763876543' + pw).digest('hex');
  assert.ok(checkAnswer(md5.toUpperCase(), pw, ch));
  // a short password: "0 0 0 0 0" and only MD5 works, as in FBB
  const short = makeChallenge('AA1AAA', 'abc', 1763876543);
  assert.match(short.line, /> 0 0 0 0 0 \[1763876543\]$/);
  assert.ok(checkAnswer(crypto.createHash('md5').update('1763876543abc').digest('hex'), 'abc', short));
});

test('through the node: a listed call answers the challenge, an unlisted one is shut out', async () => {
  const t = new Term();
  await t.waitFor('Callsign :'); t.send('K7PWD');
  const out = await t.waitFor(/AA1AAA> [\d ]+ \[\d{10}\]/);
  const m = /AA1AAA> (\d+) (\d+) (\d+) (\d+) (\d+) \[(\d{10})\]/.exec(out)!;
  const pw = 'SECRET-PASS-42';
  t.send('blah' + m.slice(1, 6).map(n => pw[Number(n) - 1]).join('') + 'blah');
  await t.waitFor('AA1AAA BBS >');
  t.close();

  const u = new Term();
  await u.waitFor('Callsign :'); u.send('W9NOPE');
  await u.waitFor('not open to you');
  u.close();

  const ok = new Term();
  await ok.waitFor('Callsign :'); ok.send('K7OK');
  await ok.waitFor('AA1AAA BBS >');
  ok.close();
});

test('read-only mode: list and read yes, send no', async () => {
  bbs.cfg.connectFilter.mode = 'readonly';
  const t = new Term();
  await t.waitFor('Callsign :'); t.send('W9READ');
  await t.waitFor('read-only access');
  await t.waitFor('AA1AAA BBS >');
  t.send('SP AA1AAA');
  await t.waitFor('Sorry, you have read-only access');
  t.close();
  bbs.cfg.connectFilter.mode = 'closed';
});

// ------------------------------------------------------------------ message filter

test('message filter rules kill, hold and archive; held mail is not forwarded', () => {
  const k = bbs.post({ type: 'B', from: 'W1ABC', to: 'SALE', at: 'WW', subject: 'Radio for sale', body: 'x' });
  assert.equal(k.status, 'K');
  const hm = bbs.post({ type: 'P', from: 'N0SPAMMER', to: 'AA1AAA', subject: 'buy now', body: 'x' });
  assert.equal(hm.status, 'H');
  assert.deepEqual(bbs.queueForward(hm), []);
  const a = bbs.post({ type: 'B', from: 'W1ABC', to: 'ALL', at: 'WW', subject: 'Old news from last year', body: 'x' });
  assert.equal(a.status, 'A');
  const n = bbs.post({ type: 'B', from: 'W1ABC', to: 'ALL', at: 'WW', subject: 'Fresh news', body: 'x' });
  assert.equal(n.status, '$');
  assert.ok(ruleMatches({ enabled: true, name: '', type: '', from: '', to: '', at: '#WOR', subject: '', text: '', action: 'hold' },
    { type: 'B', from: 'X', to: 'Y', at: '#WOR', subject: '', body: '', headers: '' }));
});

// ------------------------------------------------------------------ satellites

test('two-line sets: checksums, locator, passes', () => {
  const sets = parseTle(ISS);
  assert.equal(sets.length, 1);
  assert.equal(sets[0].name, 'ISS (ZARYA)');
  assert.equal(sets[0].catnr, 25544);
  const bad = ISS.replace('9992', '9993');
  assert.equal(parseTle(bad).length, 0);
  assert.ok(tleOk(sets[0].line2));
  const ll = locatorToLatLon('CN84kw')!;
  assert.ok(Math.abs(ll.lat - 44.94) < 0.1 && Math.abs(ll.lon - -123.13) < 0.1, JSON.stringify(ll));
  const ps = passes(sets[0], ll.lat, ll.lon, ISS_EPOCH, 24, 0);
  assert.ok(ps.length >= 3, `passes: ${ps.length}`);
  for (const p of ps) { assert.ok(p.los > p.aos && p.maxEl >= 0 && p.maxEl <= 90); assert.ok((p.los - p.aos) / 60000 < 15); }
});

test('catalogue numbers from 100000 up (Alpha-5) are read, listed and found', () => {
  assert.equal(catalogNumber('25544'), 25544);
  assert.equal(catalogNumber(' 7530'), 7530);
  assert.equal(catalogNumber('A0000'), 100000);
  assert.equal(catalogNumber('H9999'), 179999);
  assert.equal(catalogNumber('J0000'), 180000);
  assert.equal(catalogNumber('P0000'), 230000);
  assert.equal(catalogNumber('Z9999'), 339999);
  for (const bad of ['I0000', 'O0000', '', 'AB000', 'A000', '-1234', '1.5']) assert.equal(catalogNumber(bad), 0, bad);

  const sum = (l: string) => { let s = 0; for (const c of l) { if (c >= '0' && c <= '9') s += Number(c); else if (c === '-') s++; } return l + (s % 10); };
  const [, l1, l2] = ISS.split('\n');
  const a5 = (l: string) => sum((l.slice(0, 2) + 'A0001' + l.slice(7)).slice(0, 68));
  const sets = parseTle(`TESTSAT\n${a5(l1)}\n${a5(l2)}`);
  assert.equal(sets.length, 1);
  assert.equal(sets[0].catnr, 100001);
  assert.ok(passes(sets[0], 44.94, -123.13, ISS_EPOCH, 24, 0).length >= 3);
  bbs.satellites!.upsert(sets, 'test');
  assert.equal(bbs.satellites!.find('A0001')?.name, 'TESTSAT');
  assert.equal(bbs.satellites!.find('100001')?.name, 'TESTSAT');
  bbs.satellites!.remove(100001);
});

test('keps bulletin updates the database; REQKEP answers by mail; SAT lists them', async () => {
  bbs.post({ type: 'B', from: 'W1AMSAT', to: 'KEPS', at: 'WW', subject: 'Orbital elements', body: `Some text\n\n${ISS}\n\n/EX` });
  const row = bbs.satellites!.find('iss');
  assert.equal(row?.catnr, 25544);
  // an older set does not replace it
  const r = bbs.satellites!.upsert(parseTle(ISS), 'again');
  assert.equal(r.old, 1);

  bbs.post({ type: 'P', from: 'K7REQ', to: 'REQKEP', at: 'AA1AAA', subject: 'ISS', body: 'please' });
  const listed = bbs.store.listMessages({ to: 'K7REQ' })[0];
  const reply = listed && bbs.store.getMessage(listed.num)!;
  assert.ok(reply, 'REQKEP reply');
  assert.match(reply.body, /1 25544U/);

  const t = new Term();
  await t.waitFor('Callsign :'); t.send('K7OK');
  await t.waitFor('AA1AAA BBS >');
  t.send('SAT');
  await t.waitFor(/ISS \(ZARYA\)\s+25544/);
  t.send('F');
  await t.waitFor('files');
  t.send('P 1');
  await t.waitFor('2 25544  51.6433');
  t.close();
});
