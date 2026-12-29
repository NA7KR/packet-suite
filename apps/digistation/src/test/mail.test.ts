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
 * picks, compressed download, 7PLUS from mail decoded, the plain R fallback, sending from the Outbox.
 * The mail file itself is tested in mailfile.test.ts.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { isBbsGreeting, killAnswer, parseListLine, parseListing, sendAnswer, toDownload } from '../main/maillist';
import { MailStore } from '../main/mailfile';
import { parseRc, MiniBbs } from '../main/minibbs';
import { lzhufEncode } from '../main/lzhuf';
import { Session } from '../main/session';
import { SevenPlusStore } from '../main/collector';
import { encode7plus } from '../main/sevenplus';
import { listedRows } from '../shared/mailrows';
import { splitMail } from '../shared/mailtext';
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
    '9 PF 10 K7EK K7ME 23-Nov sent by me',
  ].join('\n'));
  const st: MailState = { profileId: 'x', title: '', lastNum: 0, rows, rules: { to: ['WW'], subjects: ['ax25'] }, picks: [7], got: { 3: { id: 1, read: false, compressed: false } }, kills: [], lastRefresh: 0, compressed: false };
  assert.deepEqual(toDownload(st, 'K7ME'), [1, 4, 7, 8, 9]);
  st.got[1] = { id: null, read: true, compressed: false };
  assert.deepEqual(toDownload(st, 'K7ME'), [4, 7, 8, 9], 'deleted here for good: not fetched again');
});

test('the BBS list: gone messages leave it unless a copy is here', () => {
  const rows = parseListing('1 PF 10 N2MH N2MH K7ME 24-Dec sent\n2 PK 10 WP K7ME N2MH 24-Dec gone\n4 PK 10 K7ME K7EK 24-Dec gone but kept here');
  assert.deepEqual(listedRows({ rows, got: { 4: { id: 7, read: true, compressed: false } } }).map(r => r.num), [1, 4]);
  assert.deepEqual(listedRows({ rows, got: { 4: { id: null, read: true, compressed: false } } }).map(r => r.num), [1]);
});

test('what BBSs say: who they are, and what became of a message', () => {
  for (const g of ['[FBB-7.0.11-AB1FHMRX$]', '[BPQ-6.0.24.1-B2FWIHJM$]', '[JNOS-2.0k-B1FHIM$]', '[FBBNG-0.1.35-B12FHMRX$]']) assert.ok(isBbsGreeting('Welcome\r' + g + '\rHi\r>'), g);
  for (const g of ['Welcome to the node\rNODE>', '[user@host ~]$ ', 'SALEM:NA7KR-7}']) assert.ok(!isBbsGreeting(g), g);
  const a = (s: string) => { const r = sendAnswer(s); return [r.ok, r.num, r.bid]; };
  assert.deepEqual(a('Msg #12 saved, 40 bytes, for K7EK.\r(12) TEST BBS >'), ['sent', 12, '']);
  assert.deepEqual(a('Message: 6 Bid:  6_GM8BPQ Size: 21\rde GM8BPQ>\r'), ['sent', 6, '6_GM8BPQ']);
  assert.deepEqual(a('Message #:1234   Bid:1234_F6FBB\rF6FBB>'), ['sent', 1234, '1234_F6FBB']);
  assert.deepEqual(a('Msg queued\r>'), ['sent', 0, '']);
  assert.deepEqual(a('*** Message too long, cancelled.\r>'), ['refused', 0, '']);
  assert.deepEqual(a('N0BBS>'), ['', 0, '']);
  assert.deepEqual(a('this text was refused\r/EX\rMsg #5 saved.\r>'), ['sent', 5, ''], 'an echo of the message does not count');
});

/** A message as FBB-NG sends it after an RC line: compressed, in B1 blocks. */
const block = (title: string, text: string) => {
  const comp = lzhufEncode(Buffer.from(text, 'latin1'), 1);
  const parts: Buffer[] = [Buffer.from([1, title.length + 3]), Buffer.from(title, 'latin1'), Buffer.from([0, 0x30, 0])];
  let sum = 0;
  for (let i = 0; i < comp.length; i += 250) { const b = comp.subarray(i, i + 250); for (const x of b) sum = (sum + x) & 0xff; parts.push(Buffer.from([2, b.length & 0xff]), b); }
  parts.push(Buffer.from([4, (-sum) & 0xff]));
  return Buffer.concat(parts);
};

test('RC output: lines and B1 blocks decode; NONE and END', () => {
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

test('compressed mail that comes together is written once, not once for each message', async () => {
  const telnet = (b: Buffer) => Buffer.from(b.toString('latin1').replace(/\xff/g, '\xff\xff'), 'latin1');   // as a telnet server sends it
  const COUNT = 20, rows = Array.from({ length: COUNT }, (_, i) => `${i + 1} PN 10 K7ME K7EK 23-Nov m${i + 1}`).join('\r');
  const srv = net.createServer(sock => {
    sock.on('error', () => undefined);
    sock.write('[FBBNG-0.1.35-B12FHMRX$]\rde N0BBS>\r');
    let buf = '';
    sock.on('data', d => {
      buf += d.toString('latin1');
      for (let e = /\r\n|\r|\n/.exec(buf); e; e = /\r\n|\r|\n/.exec(buf)) {
        const l = buf.slice(0, e.index); buf = buf.slice(e.index + e[0].length);
        if (l.startsWith('L')) sock.write(rows + '\rde N0BBS>\r');
        else if (l.startsWith('RC ')) {
          for (const n of l.slice(3).split(' ')) sock.write(telnet(Buffer.concat([Buffer.from(`#RC# ${n} PN K7EK K7ME - ${n}_TEST 1795000000000 21\r`, 'latin1'), block('m' + n, `R:261123/1200Z @:TEST\r\n\r\ntext ${n}\r\n`)])));
          sock.write('#RC# END\rde N0BBS>\r');
        } else sock.write('de N0BBS>\r');
      }
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-rc-'));
  const settings = { mycall: 'K7ME', auto7plus: false, logSessions: false } as unknown as Settings;
  const profile: Profile = { id: 'p', name: 'N0BBS', kind: 'telnet', host: '127.0.0.1', port: (srv.address() as net.AddressInfo).port, eol: 'CR', charset: 'latin1' };
  const sp = new SevenPlusStore(() => tmp, () => tmp);
  const store = new MailStore(() => path.join(tmp, 'Mail'), () => 'K7ME');
  store.get('p');
  const s = new Session('s', profile, () => settings, sp, () => undefined, () => undefined, () => tmp);
  // every write to the disk that has messages in it
  const db = (store as unknown as { db: { exec(q: string): void } }).db, exec = db.exec.bind(db);
  let had = 0, writes = 0;
  db.exec = q => { exec(q); if (q !== 'COMMIT') return; const n = store.list('inbox').length; if (n > had) writes++; had = n; };
  try {
    s.start();
    for (let i = 0; i < 100 && !/N0BBS>/.test(s.greetingText()); i++) await new Promise(r => setTimeout(r, 50));
    await new MiniBbs(store, sp, () => 'K7ME').run(s, 'user');
    assert.equal(store.list('inbox').length, COUNT);
    assert.equal(writes, 1);
    assert.deepEqual(toDownload(store.get('p'), 'K7ME'), [], 'nothing is fetched twice');
    assert.match(store.peek(store.list('inbox').find(x => x.subject === 'm7')!.id)!.text, /text 7/);
  } finally { s.dispose(); srv.close(); store.close(); }
});

test('answers to K: killed, missing, refused, or not understood', () => {
  assert.equal(killAnswer('Msg #12 killed.\r(12) TEST BBS >'), 'killed');
  assert.equal(killAnswer('Message #12 Killed\rde N0BBS>'), 'killed');
  assert.equal(killAnswer('Msg #12 does not exist.\r>'), 'missing');
  assert.equal(killAnswer('Msg #12: you can only kill your own messages.\r>'), 'refused');
  assert.equal(killAnswer('Unknown command: K 12\rNODE>'), '');
  assert.equal(killAnswer('bash: K: command not found\r>'), '');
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
  const store = new MailStore(() => path.join(tmp, 'Mail'), () => 'K7ME');
  const st = store.get('p');
  store.merge(st, parseListing('1 PN 10 K7ME K7EK 23-Nov a\n2 PN 10 K7ME K7EK 23-Nov b\n'));
  const ids = [1, 2].map(num => store.add('p', { num, type: 'P', from: 'K7EK', to: 'K7ME', at: '', subject: 'x', date: 1, text: 'x', compressed: false }));
  store.save(st);
  store.remove(ids);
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
    assert.deepEqual(store.kills('p'), [1, 2]);
    understands = true; seen.length = 0;
    await connect();
    assert.deepEqual(seen, ['K 1', 'K 2'], 'kills only: no listing');
    assert.deepEqual(store.kills('p'), []);
    assert.ok(store.get('p').rows.every(r => r.ts === 'PK'));
    seen.length = 0;
    await connect();
    assert.deepEqual(seen, [], 'nothing waiting, nothing sent');
  } finally { srv.close(); store.close(); }
});

/** A small BBS: asks for the title and the text of a message as F6FBB does. `mode` says how it behaves at the end. */
async function sendBbs() {
  const b = { got: [] as { to: string; title: string; text: string[] }[], other: [] as string[], mode: 'ok' as 'ok' | 'refuse' | 'node' | 'drop' | 'mumble' | 'no-user' };
  const srv = net.createServer(sock => {
    sock.on('error', () => undefined);
    const say = (s: string) => sock.write(s);
    say('[FBB-7.0-AB1FHMRX$]\rHello\rN0BBS>\r');
    let step = '', m = { to: '', title: '', text: [] as string[] }, buf = '';
    sock.on('data', d => {
      buf += d.toString('latin1');
      for (let x = /\r/.exec(buf); x; x = /\r/.exec(buf)) {
        const l = buf.slice(0, x.index); buf = buf.slice(x.index + 1);
        if (step === 'title') { m.title = l; step = 'text'; say(m.title === 'arrow' ? 'Text, end with /EX >\r' : 'Enter the text, end with Ctrl-Z or /EX\r'); continue; }
        if (step === 'text') {
          if (l !== '/EX') { m.text.push(l); continue; }
          step = '';
          if (b.mode === 'drop') { sock.destroy(); return; }
          if (b.mode === 'refuse') { say('Message rejected: no route\rN0BBS>\r'); continue; }
          b.got.push(m);
          say(b.mode === 'mumble' ? 'N0BBS>\r' : `Message #:${40 + b.got.length}   Bid:${40 + b.got.length}_N0BBS\rN0BBS>\r`);
          continue;
        }
        if (l.startsWith('SP ')) {
          if (b.mode === 'node') { say('Invalid command\rNODE>\r'); continue; }
          if (b.mode === 'no-user') { say('Callsign not valid here\rN0BBS>\r'); continue; }
          m = { to: l.slice(3), title: '', text: [] }; step = 'title'; say(`Title for the message to ${m.to}:\r`); continue;
        }
        if (l) b.other.push(l);
        say('N0BBS>\r');
      }
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-send-'));
  const settings = { mycall: 'K7ME-1', auto7plus: false, logSessions: false } as unknown as Settings;
  const profile: Profile = { id: 'p', name: 'N0BBS', kind: 'telnet', host: '127.0.0.1', port: (srv.address() as net.AddressInfo).port, eol: 'CR', charset: 'latin1', mailAuto: false };
  const sp = new SevenPlusStore(() => tmp, () => tmp);
  const store = new MailStore(() => path.join(tmp, 'Mail'), () => 'K7ME-1');
  const mini = new MiniBbs(store, sp, () => 'K7ME-1');
  /** One connection: does what a real one does once the BBS shows its prompt, then ends. */
  const connect = async () => {
    const s = new Session('s', profile, () => settings, sp, () => undefined, () => undefined, () => tmp);
    s.start();
    for (let i = 0; i < 50 && !s.connected; i++) await new Promise(r => setTimeout(r, 50));
    await mini.whenReady(s);
    s.dispose();
  };
  return { b, store, mini, profile, connect, close: () => { srv.close(); store.close(); } };
}
const letter = (subject: string, text = 'Hello') => ({ profileId: 'p', to: 'k7ek@n0bbs.#wa.usa', subject, text });

test('the Outbox goes out at the next connect: address, title and text; "/EX" in the text does not end it', async () => {
  const t = await sendBbs();
  try {
    t.store.queue(letter('Sked “tonight”', 'Hi Gary\n\n/EX\nK 5\n73 – Kevin'));
    await t.connect();
    assert.deepEqual(t.b.got, [{ to: 'K7EK@N0BBS.#WA.USA', title: 'Sked "tonight"', text: ['Hi Gary', '', '. /EX', 'K 5', '73 - Kevin'] }]);
    assert.deepEqual(t.b.other, [], 'nothing else was sent: no list with "On connect" off');
    assert.equal(t.store.list('outbox').length, 0);
    assert.equal(t.store.list('sent')[0].subject, 'Sked “tonight”');
    assert.equal(t.store.get('p').got[41].id, t.store.list('sent')[0].id, 'known by its number: not downloaded as well');
    await t.connect();
    assert.equal(t.b.got.length, 1, 'only once');
  } finally { t.close(); }
});

test('a message the BBS refuses stays in the Outbox and is not tried again by itself; the next one goes', async () => {
  const t = await sendBbs();
  try {
    t.b.mode = 'refuse';
    t.store.queue(letter('one'));
    await t.connect();
    assert.deepEqual(t.store.list('outbox').map(m => m.state), ['failed']);
    assert.match(t.store.list('outbox')[0].error, /no route/);
    t.b.mode = 'no-user';
    t.store.queue(letter('two'));
    await t.connect();
    assert.match(t.store.list('outbox').find(m => m.subject === 'two')!.error, /not valid here/);
    t.b.mode = 'ok';
    t.store.queue(letter('three'));
    await t.connect();
    assert.deepEqual(t.b.got.map(m => m.title), ['three']);
    t.store.requeue(t.store.list('outbox').map(m => m.id));
    await t.connect();
    assert.deepEqual(t.b.got.map(m => m.title), ['three', 'one', 'two']);
  } finally { t.close(); }
});

test('the link is lost after the text, or the answer is not clear: never sent twice by itself', async () => {
  const t = await sendBbs();
  try {
    t.b.mode = 'drop';
    t.store.queue(letter('one'));
    await t.connect();
    assert.equal(t.store.list('outbox')[0].state, 'unsure');
    t.b.mode = 'mumble';
    t.store.queue(letter('two'));
    await t.connect();
    assert.deepEqual(t.store.list('outbox').map(m => m.state), ['unsure', 'unsure']);
    t.b.mode = 'ok';
    await t.connect();
    assert.deepEqual(t.b.got.map(m => m.title), ['two']);
    t.store.sent(t.store.list('outbox')[0].id);
    assert.equal(t.store.list('sent').length, 1, 'the user says it arrived');
  } finally { t.close(); }
});

test('at a node on the way nothing is lost: the Outbox waits; asked for by hand, all is done', async () => {
  const t = await sendBbs();
  try {
    t.b.mode = 'node';
    t.store.queue(letter('one')); t.store.queue(letter('arrow'));
    await t.connect();
    assert.deepEqual(t.store.list('outbox').map(m => m.state), ['queued', 'queued']);
    t.b.mode = 'ok';
    t.mini.ask('p');
    await t.connect();
    assert.deepEqual(t.b.got.map(m => m.title), ['one', 'arrow'], 'also with a ">" at the end of the question for the text');
    assert.deepEqual(t.b.other, ['LL 200'], 'Send / Receive also lists');
    delete t.profile.mailAuto;
    t.b.other.length = 0;
    await t.connect();
    assert.deepEqual(t.b.other, ['LL 200'], 'never switched off: a BBS is listed on connect');
  } finally { t.close(); }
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
  const store = new MailStore(() => path.join(tmp, 'Mail'), () => 'K7ME');
  store.setRules('p1', { to: ['KEPS'], subjects: ['AX25', '7P'] });
  const mini = new MiniBbs(store, sp, () => 'K7ME');
  s.start();
  await mini.whenReady(s);

  let st = store.get('p1');
  assert.equal(st.compressed, true, 'FBB-NG answered RC; notes: ' + notes.join(' | '));
  const subjects = Object.keys(st.got).map(n => st.rows.find(r => r.num === Number(n))!.subject).sort();
  assert.deepEqual(subjects, ['7P mailtest.bin 1/1', 'AX25 tips', 'For you', 'Weekly keps'].sort());
  assert.ok(!subjects.includes('nothing wanted'));
  const text = (num: number) => store.peek(store.get('p1').got[num].id!)!;
  assert.match(text(mine.num).text, /Personal text, Personal text/);
  assert.deepEqual([text(mine.num).head.folder, text(mine.num).head.from, text(mine.num).head.subject], ['inbox', 'K7EK', 'For you']);
  assert.deepEqual(store.list('bulletins').length, 3);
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
  assert.match(splitMail(text(plain.num).text).body, /^read with R$/);

  // deleted here: killed there on the next run, still in Deleted, and not downloaded again
  store.remove([text(plain.num).head.id]);
  await mini.run(s);
  assert.equal(fbb.bbs.store.getMessage(plain.num).status, 'K');
  assert.equal(text(plain.num).head.folder, 'deleted');
  assert.equal(store.kills('p1').length, 0);

  // killed there by somebody else: it stays in the Inbox here
  fbb.bbs.store.setStatus(mine.num, 'K');
  await mini.run(s);
  assert.equal(text(mine.num).head.folder, 'inbox');

  // written here: on the BBS after the next run, once in Sent, and never fetched back as a second copy
  store.queue({ profileId: 'p1', to: 'K7EK', subject: 'From the Outbox', text: 'Line one\n/EX\nLine three' });
  await mini.run(s);
  await mini.run(s);
  const out = store.list('sent');
  assert.deepEqual(out.map(m => [m.to, m.subject]), [['K7EK', 'From the Outbox']], notes.slice(-6).join(' | '));
  const there = fbb.bbs.store.getMessage(Number(Object.entries(store.get('p1').got).find(([, g]) => g.id === out[0].id)![0]));
  assert.deepEqual([there.to_call, there.subject, there.body.trim()], ['K7EK', 'From the Outbox', 'Line one\n. /EX\nLine three']);
  s.dispose();
  store.close();
});
