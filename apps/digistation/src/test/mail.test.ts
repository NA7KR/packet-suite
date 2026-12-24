/**
 * File Name mail.test.ts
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
 * Purpose : Tests the mail list and downloads.
 *
 * Mini BBS: list parsing, what to download, RC blocks, and a real run against FBB-NG
 * (apps/fbb-ng in this repo, if built): personal mail always, TO and subject rules,
 * picks, compressed download, 7PLUS from mail decoded, the plain R fallback.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { killAnswer, parseListLine, parseListing, toDownload, MailStore } from '../main/maillist';
import { parseRc, MiniBbs } from '../main/minibbs';
import { lzhufEncode } from '../main/lzhuf';
import { Session } from '../main/session';
import { SevenPlusStore } from '../main/collector';
import { encode7plus } from '../main/sevenplus';
import { isPersonal, listedRows } from '../shared/mailrows';
import type { MailState, Profile, Settings } from '../shared/types';

test('list lines from FBB-NG, F6FBB and BPQ', () => {
  assert.equal(parseListLine('Msg#   TSL   Size To     @BBS   From   Date   Subject'), null);
  assert.equal(parseListLine('(123) NA7KR-1 BBS >'), null);
  const a = parseListLine('1234   B$      812 WW     WW     K7EK   23-Nov AX25 news and  notes')!;
  assert.deepEqual([a.num, a.ts, a.size, a.to, a.at, a.from, a.date, a.subject], [1234, 'B$', 812, 'WW', 'WW', 'K7EK', '23-Nov', 'AX25 news and  notes']);
  const b = parseListLine('1235   PN      120 NA7KR         K7EK   23-Nov Sked tonight')!;
  assert.deepEqual([b.ts, b.to, b.at, b.from, b.subject], ['PN', 'NA7KR', '', 'K7EK', 'Sked tonight']);
  const c = parseListLine('  4711 23-Nov B$     1834 KEPS   @AMSAT G0ABC  Weekly keps')!;
  assert.deepEqual([c.num, c.date, c.ts, c.size, c.to, c.at, c.from, c.subject], [4711, '23-Nov', 'B$', 1834, 'KEPS', 'AMSAT', 'G0ABC', 'Weekly keps']);
  const d = parseListLine('77 BF 2048 ALL @WW W1AW 1123/1200 7P file.zip 1/3')!;
  assert.deepEqual([d.to, d.at, d.from, d.subject], ['ALL', 'WW', 'W1AW', '7P file.zip 1/3']);
  assert.equal(parseListing('junk\n1 PN 10 K7ME K7EK 23-Nov hi\nmore junk\n').length, 1);
});

test('what to download: my personal mail, TO and subject rules, picks; not what we have or what is gone', () => {
  const rows = parseListing([
    '1 PN 10 K7ME K7EK 23-Nov for me',
    '2 PN 10 K7XX K7EK 23-Nov not for me',
    '3 B$ 10 WW WW K7EK 23-Nov hello',
    '4 B$ 10 ALL WW K7EK 23-Nov AX25 stuff',
    '5 B$ 10 ALL WW K7EK 23-Nov other',
    '6 BK 10 WW WW K7EK 23-Nov killed',
    '7 B$ 10 ALL WW K7EK 23-Nov picked one',
    '8 PY 10 K7ME-5 K7EK 23-Nov ssid too',
  ].join('\n'));
  const st: MailState = { profileId: 'x', title: '', lastNum: 0, rows, rules: { to: ['WW'], subjects: ['ax25'] }, picks: [7], got: { 3: { file: '', ts: 0, read: false, compressed: false } }, lastRefresh: 0, compressed: false };
  assert.deepEqual(toDownload(st, 'K7ME'), [1, 4, 7, 8]);
});

test('the list: gone messages leave it unless a copy is here; received and sent personal mail apart', () => {
  const rows = parseListing([
    '1 PF 10 N2MH N2MH K7ME 24-Dec sent',
    '2 PK 10 WP K7ME N2MH 24-Dec gone',
    '3 PY 10 K7ME-5 K7EK 24-Dec received',
    '4 PK 10 K7ME K7EK 24-Dec gone but kept here',
    '5 B$ 10 WW WW K7ME 24-Dec bulletin',
    '6 PN 10 K7XX K7EK 24-Dec for others',
  ].join('\n'));
  const got = { 4: { file: '', ts: 0, read: true, compressed: false } };
  assert.deepEqual(listedRows({ rows, got }).map(r => r.num), [1, 3, 4, 5, 6]);
  assert.deepEqual(listedRows({ rows, got: {} }).map(r => r.num), [1, 3, 5, 6]);
  const nums = (way: 'received' | 'sent', call: string) => rows.filter(r => isPersonal(r, way, call)).map(r => r.num);
  assert.deepEqual(nums('sent', 'K7ME-1'), [1]);
  assert.deepEqual(nums('received', 'K7ME'), [3, 4]);
  assert.deepEqual(nums('received', ''), []);
});

test('RC output: lines and B1 blocks decode; NONE and END', () => {
  const block = (title: string, text: string) => {
    const comp = lzhufEncode(Buffer.from(text, 'latin1'), 1);
    const parts: Buffer[] = [Buffer.from([1, title.length + 3]), Buffer.from(title, 'latin1'), Buffer.from([0, 0x30, 0])];
    let sum = 0;
    for (let i = 0; i < comp.length; i += 250) { const b = comp.subarray(i, i + 250); for (const x of b) sum = (sum + x) & 0xff; parts.push(Buffer.from([2, b.length & 0xff]), b); }
    parts.push(Buffer.from([4, (-sum) & 0xff]));
    return Buffer.concat(parts);
  };
  const raw = Buffer.concat([
    Buffer.from('junk before\r#RC# 10 PN K7EK K7ME - 10_TEST 1795000000000 21\r', 'latin1'), block('Hi', 'R:261123/1200Z @:TEST\r\n\r\nHello \xff there\r\n'),
    Buffer.from('#RC# 11 NONE\r#RC# END\r(11) TEST BBS >\r', 'latin1'),
  ]);
  const r = parseRc(raw);
  assert.equal(r.end, true);
  assert.deepEqual(r.none, [11]);
  assert.equal(r.messages[0].title, 'Hi');
  assert.equal(r.messages[0].at, '');
  assert.match(r.messages[0].text, /Hello \xff there/);
  const bad = Buffer.from(raw); bad[bad.indexOf(4, 60) + 1] ^= 1;
  assert.throws(() => parseRc(bad), /checksum/);
});

test('answers to K: killed, missing, refused, or not understood', () => {
  assert.equal(killAnswer('Msg #12 killed.\r(12) TEST BBS >'), 'killed');
  assert.equal(killAnswer('Message #12 Killed\rde N0BBS>'), 'killed');
  assert.equal(killAnswer('Msg #12 does not exist.\r>'), 'missing');
  assert.equal(killAnswer('Msg #12: you can only kill your own messages.\r>'), 'refused');
  assert.equal(killAnswer('Unknown command: K 12\rNODE>'), '');
  assert.equal(killAnswer('bash: K: command not found\r>'), '');
});

test('delete offline: only read personal mail to me is queued, it survives a restart, Keep takes it back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-kill-'));
  const store = new MailStore(() => dir);
  const st = store.get('p');
  store.merge(st, parseListing(['1 PN 10 K7ME-5 K7EK 23-Nov mine', '2 PN 10 K7ME K7EK 23-Nov unread', '3 B$ 10 WW WW K7EK 23-Nov bull', '4 PN 10 K7XX K7EK 23-Nov other'].join('\n')));
  for (const n of [1, 2, 3, 4]) store.saveText(st, n, 'text', false);
  for (const n of [1, 3, 4]) store.readText('p', n);
  store.forget('p', [1, 2, 3, 4], 'K7ME');
  const again = new MailStore(() => dir).get('p');
  assert.deepEqual(again.kills, [1]);
  assert.deepEqual(toDownload(again, 'K7ME'), [2], 'a message waiting to be killed is not downloaded again');
  store.setPicks('p', [1], true);
  assert.deepEqual(store.get('p').kills, []);
  assert.deepEqual(toDownload(store.get('p'), 'K7ME'), [1, 2]);
});

test('next connect sends K without "On connect"; an unclear answer keeps it waiting', async () => {
  const seen: string[] = [];
  let understands = false;
  const srv = net.createServer(sock => {
    sock.on('error', () => undefined);
    sock.write('Welcome\rde N0BBS>\r');
    let buf = '';
    sock.on('data', d => {
      buf += d.toString('latin1');
      for (let m = /\r\n|\r|\n/.exec(buf); m; m = /\r\n|\r|\n/.exec(buf)) {
        const l = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
        if (l) seen.push(l);
        const k = /^K (\d+)$/.exec(l);
        sock.write(`${k ? (!understands ? 'Unknown command\r' : k[1] === '2' ? 'Message 2 not found\r' : `Message #${k[1]} Killed\r`) : ''}de N0BBS>\r`);
      }
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-kill-'));
  const settings = { mycall: 'K7ME', auto7plus: false, logSessions: false } as unknown as Settings;
  const profile: Profile = { id: 'p', name: 'N0BBS', kind: 'telnet', host: '127.0.0.1', port: (srv.address() as net.AddressInfo).port, eol: 'CR', charset: 'latin1' };
  const sp = new SevenPlusStore(() => tmp, () => tmp);
  const store = new MailStore(() => path.join(tmp, 'Mail'));
  const st = store.get('p');
  store.merge(st, parseListing('1 PN 10 K7ME K7EK 23-Nov a\n2 PN 10 K7ME K7EK 23-Nov b\n'));
  for (const n of [1, 2]) { store.saveText(st, n, 'x', false); store.readText('p', n); }
  store.forget('p', [1, 2], 'K7ME');
  const mini = new MiniBbs(store, sp, () => 'K7ME');
  const connect = async () => {
    const s = new Session('s', profile, () => settings, sp, () => undefined, () => undefined, () => tmp);
    s.start();
    for (let i = 0; i < 50 && !s.connected; i++) await new Promise(r => setTimeout(r, 50));
    await mini.whenReady(s);
    s.dispose();
  };
  try {
    await connect();
    assert.deepEqual(seen, ['K 1'], 'stops at the first unclear answer');
    assert.deepEqual(store.get('p').kills, [1, 2]);
    understands = true; seen.length = 0;
    await connect();
    assert.deepEqual(seen, ['K 1', 'K 2'], 'kills only: no listing');
    assert.deepEqual(store.get('p').kills, []);
    assert.ok(store.get('p').rows.every(r => r.ts === 'PK'));
    seen.length = 0;
    await connect();
    assert.deepEqual(seen, [], 'nothing waiting, nothing sent');
  } finally { srv.close(); }
});

// ------------------------------------------------------------------ against the real FBB-NG

const fbbMain = path.resolve(__dirname, '../../../fbb-ng/dist/main.js');
const haveFbb = fs.existsSync(fbbMain);

test('a real FBB-NG: list, rules, compressed download, 7PLUS from mail, then the plain R way', { skip: !haveFbb && 'FBB-NG not built in apps/fbb-ng' }, async () => {
  process.env.FBB_QUIET = '1';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-mail-'));
  const bbsDir = path.join(tmp, 'bbs');
  fs.mkdirSync(bbsDir);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { defaultConfig } = require(path.resolve(fbbMain, '../config.js'));
  const c = defaultConfig();
  c.bbs.call = 'TEST-1'; c.bbs.hierarchy = 'TEST.#TST.XX.USA.NOAM'; c.bbs.sysopCall = 'TEST';
  c.telnet.port = 16398; c.telnet.bind = '127.0.0.1'; c.telnet.trustedHosts = ['127.0.0.1'];
  c.web.enabled = false; c.agw = []; c.forwarding.partners = []; c.satellites.celestrakGroup = '';
  fs.writeFileSync(path.join(bbsDir, 'fbb.json'), JSON.stringify(c));
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const fbb = require(fbbMain).boot(bbsDir);
  after(() => { fbb.forwarder.stop(); });
  const post = (m: object) => fbb.bbs.post(m);

  const mine = post({ type: 'P', from: 'K7EK', to: 'K7ME', subject: 'For you', body: 'Personal text, '.repeat(30) });
  post({ type: 'B', from: 'K7EK', to: 'WW', at: 'WW', subject: 'AX25 tips', body: 'about AX.25 '.repeat(40) });
  post({ type: 'B', from: 'K7EK', to: 'KEPS', at: 'WW', subject: 'Weekly keps', body: 'two-line sets' });
  post({ type: 'B', from: 'K7EK', to: 'ALL', at: 'WW', subject: 'nothing wanted', body: 'x' });
  const file = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7) & 0xff));
  const enc = encode7plus('mailtest.bin', file, 60, new Date(2026, 10, 23));
  for (const p of enc.parts) post({ type: 'B', from: 'K7EK', to: 'ALL', at: 'WW', subject: `7P mailtest.bin ${p.part}/${p.parts}`, body: p.lines.join('\n') });

  const settings = { mycall: 'K7ME', auto7plus: true, logSessions: false } as unknown as Settings;
  const profile: Profile = { id: 'p1', name: 'TEST-1', kind: 'telnet', host: '127.0.0.1', port: 16398, loginUser: 'K7ME', eol: 'CR', charset: 'latin1', mailAuto: true };
  const dl = path.join(tmp, 'dl'), inc = path.join(tmp, 'in');
  const sp = new SevenPlusStore(() => inc, () => dl);
  const notes: string[] = [];
  const s = new Session('s1', profile, () => settings, sp, e => { if (e.type === 'system') notes.push(e.text); }, () => undefined, () => tmp);
  const store = new MailStore(() => path.join(tmp, 'Mail'));
  store.setRules('p1', { to: ['KEPS'], subjects: ['AX25', '7P'] });
  const mini = new MiniBbs(store, sp, () => 'K7ME');
  s.start();
  await mini.whenReady(s);

  let st = store.get('p1');
  assert.equal(st.compressed, true, 'FBB-NG answered RC; notes: ' + notes.join(' | '));
  const subjects = Object.keys(st.got).map(n => st.rows.find(r => r.num === Number(n))!.subject).sort();
  assert.deepEqual(subjects, ['7P mailtest.bin 1/1', 'AX25 tips', 'For you', 'Weekly keps'].sort());
  assert.ok(!subjects.includes('nothing wanted'));
  assert.match(store.readText('p1', mine.num)!, /^From: K7EK\nTo  : K7ME[\s\S]*Personal text, Personal text/);
  assert.equal(fbb.bbs.store.getMessage(mine.num).status, 'Y', 'the BBS marked it read');
  assert.ok(fs.existsSync(path.join(dl, 'mailtest.bin')), '7PLUS in mail decoded to Downloads');
  assert.deepEqual(fs.readFileSync(path.join(dl, 'mailtest.bin')), file);
  assert.ok(notes.some(n => /kB on the link for/.test(n)), notes.join(' | '));

  // a pick, and only new messages listed the second time
  const later = post({ type: 'B', from: 'K7EK', to: 'ALL', at: 'WW', subject: 'Pick me', body: 'picked' });
  await mini.run(s);
  st = store.get('p1');
  assert.ok(st.rows.some(r => r.num === later.num) && !st.got[later.num]);
  store.setPicks('p1', [later.num], true);
  await mini.run(s);
  assert.ok(store.get('p1').got[later.num]);

  // the plain way, as on BPQ or JNOS: no RC, read with R
  const plain = post({ type: 'P', from: 'K7EK', to: 'K7ME', subject: 'Plain read', body: 'read with R' });
  (s as unknown as { greetingText: () => string }).greetingText = () => '';
  await mini.run(s);
  st = store.get('p1');
  assert.ok(st.got[plain.num] && !st.got[plain.num].compressed);
  assert.match(store.readText('p1', plain.num)!, /read with R/);

  // read and deleted here: killed there on the next run, and not downloaded again
  store.forget('p1', [plain.num], 'K7ME');
  await mini.run(s);
  assert.equal(fbb.bbs.store.getMessage(plain.num).status, 'K');
  assert.ok(!store.get('p1').got[plain.num] && !store.get('p1').kills?.length);
  s.dispose();
});
