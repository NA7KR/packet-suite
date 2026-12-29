/**
 * File Name email.test.ts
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
 * Purpose : The email gateway against a stand-in mail server.
 *
 * Email gateway: ask / confirm / approve, personal mail out, replies and new personal mail back,
 * and everything that must be refused (spoofed sender, no In-Reply-To, bulletins, automatic mail,
 * forged DKIM results). A fake SMTP relay and a fake IMAP server stand in for the mail server.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Store } from '../db';
import { parseMail, header, replyText, decodeWords } from '../email/mime';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.FBB_QUIET = '1';

// ---- fake SMTP relay: keeps every message
const sent: { to: string; raw: string }[] = [];
const smtp = net.createServer(sock => {
  let data = false, buf = '', rcpt = '';
  sock.write('220 fake ESMTP\r\n');
  sock.on('data', d => {
    buf += d.toString('utf8');
    for (;;) {
      if (data) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        sent.push({ to: rcpt, raw: buf.slice(0, end).replace(/\r\n\.\./g, '\r\n.') });
        buf = buf.slice(end + 5); data = false; sock.write('250 queued\r\n'); continue;
      }
      const i = buf.indexOf('\r\n');
      if (i < 0) return;
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (/^EHLO/i.test(line)) sock.write('250-fake\r\n250 OK\r\n');
      else if (/^MAIL/i.test(line)) sock.write('250 OK\r\n');
      else if (/^RCPT TO:<(.*)>/i.test(line)) { rcpt = /<(.*)>/.exec(line)![1]; sock.write('250 OK\r\n'); }
      else if (/^DATA/i.test(line)) { data = true; sock.write('354 go\r\n'); }
      else if (/^QUIT/i.test(line)) { sock.write('221 bye\r\n'); sock.end(); }
      else sock.write('500 ?\r\n');
    }
  });
});

// ---- fake IMAP server: one mailbox, messages by UID
const box = new Map<number, { raw: Buffer; seen: boolean }>();
const imapLog: string[] = [];
const imap = net.createServer(sock => {
  sock.write('* OK fake IMAP ready\r\n');
  let buf = '';
  sock.on('data', d => {
    buf += d.toString('latin1');
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      const [tag, ...rest] = line.split(' ');
      const cmd = rest.join(' ');
      imapLog.push(cmd.replace(/^LOGIN .*/, 'LOGIN ***'));
      if (/^LOGIN "box@test\.example" "pw\\"x"$/.test(cmd)) sock.write(`${tag} OK logged in\r\n`);
      else if (/^LOGIN/.test(cmd)) sock.write(`${tag} NO bad login\r\n`);
      else if (/^SELECT/.test(cmd)) sock.write(`* ${box.size} EXISTS\r\n${tag} OK [READ-WRITE] done\r\n`);
      else if (/^UID SEARCH UNSEEN/.test(cmd)) sock.write(`* SEARCH ${[...box].filter(([, m]) => !m.seen).map(([u]) => u).join(' ')}\r\n${tag} OK\r\n`);
      else if (/^UID SEARCH/.test(cmd)) sock.write(`* SEARCH\r\n${tag} OK\r\n`);
      else if (/^UID FETCH (\d+)/.test(cmd)) {
        const uid = Number(/^UID FETCH (\d+)/.exec(cmd)![1]), m = box.get(uid)!;
        sock.write(Buffer.concat([Buffer.from(`* 1 FETCH (UID ${uid} BODY[] {${m.raw.length}}\r\n`, 'latin1'), m.raw, Buffer.from(`)\r\n${tag} OK\r\n`)]));
      } else if (/^UID STORE (\d+) \+FLAGS\.SILENT \(\\Seen\)/.test(cmd)) { box.get(Number(/(\d+)/.exec(cmd)![1]))!.seen = true; sock.write(`${tag} OK\r\n`); }
      else if (/^LOGOUT/.test(cmd)) { sock.write(`* BYE\r\n${tag} OK\r\n`); sock.end(); }
      else sock.write(`${tag} OK\r\n`);
    }
  });
});

const SMTP_PORT = testPorts(), IMAP_PORT = SMTP_PORT + 1;
smtp.listen(SMTP_PORT, '127.0.0.1');
imap.listen(IMAP_PORT, '127.0.0.1');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbng-email-'));
const c: any = defaultConfig();
c.bbs.call = 'AA1AAA'; c.bbs.hierarchy = 'AA1AAA.#TST.XX.USA.NOAM'; c.bbs.sysopCall = 'AA1AAA';
c.telnet.enabled = false; c.web.enabled = false; c.agw = []; c.forwarding.partners = [];
c.satellites.celestrakGroup = '';
c.email = {
  enabled: true, address: 'box@test.example', fromName: '$C BBS', smtp: { host: '127.0.0.1', port: SMTP_PORT },
  imap: { host: '127.0.0.1', port: IMAP_PORT, tls: false, user: '', pass: 'pw"x' }, pollSec: 3600, allowNew: true,
  repliesPerEmail: 2, perUserPerDay: 30, keepDays: 30, webUrl: 'https://bbs.test.example', telnetHint: 'bbs.test.example 6300',
};
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(c, null, 2));
const { bbs, forwarder } = boot(dir);
const g = bbs.email!;
g.stop();
after(() => { forwarder.stop(); smtp.close(); imap.close(); setTimeout(() => process.exit(0), 200).unref(); });

for (const call of ['K7AAA', 'K7BBB', 'K7EVE']) { bbs.store.ensureUser(call); bbs.store.updateUser(call, { password: Store.hashPassword('secret-' + call) }); }

/** Wait until something is true; fail with `what` when it takes too long. */
async function until(fn: () => boolean, ms = 5000, what = 'condition') {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await new Promise(r => setTimeout(r, 20)); }
}
const lastTo = (to: string) => [...sent].reverse().find(s => s.to === to)!;

/** An email as the mail server would have it. */
function mail(o: { from: string; subject: string; body: string; inReplyTo?: string; extra?: string[] }): Buffer {
  return Buffer.from([
    ...(o.extra ?? []),
    `From: Pat <${o.from}>`, 'To: box@test.example', `Subject: ${o.subject}`, `Message-ID: <${Math.random().toString(36).slice(2)}@x.org>`,
    ...(o.inReplyTo ? [`In-Reply-To: ${o.inReplyTo}`, `References: ${o.inReplyTo}`] : []),
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', o.body,
  ].join('\r\n'), 'utf8');
}

test('MIME: a Gmail-style reply comes down to the new text', () => {
  const raw = Buffer.from([
    'From: =?UTF-8?Q?P=C3=A4t?= <a@x.org>', 'Subject: =?UTF-8?B?UmU6IFtBQTFBQUEgIzVdW0s3QkJCXVtIw6lsbG9d?=',
    'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="b1"', '',
    '--b1', 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: quoted-printable', '',
    'Thanks =E2=80=9Cfor=E2=80=9D the info=E2=80=A6', 'See you on 2m.', '',
    'On Mon, Nov 23, 2026 at 9:00 AM AA1AAA BBS <box@test.example>', 'wrote:', '', '> From: K7BBB', '> old text', '',
    '--b1', 'Content-Type: text/html; charset="UTF-8"', '', '<div>Thanks</div>', '--b1--', '',
  ].join('\r\n'), 'latin1');
  const p = parseMail(raw);
  assert.equal(header(p, 'subject'), 'Re: [AA1AAA #5][K7BBB][Héllo]');
  assert.equal(header(p, 'from'), 'Pät <a@x.org>');
  assert.equal(replyText(p.text), 'Thanks “for” the info…\nSee you on 2m.');
  assert.equal(decodeWords('=?iso-8859-1?Q?caf=E9?='), 'café');
});

let token = '';
test('ask, confirm by link, sysop approves', async () => {
  await g.request('K7AAA', 'A@X.org');
  const conf = lastTo('a@x.org');
  token = /\/api\/email\/confirm\?t=([A-Za-z0-9_-]+)/.exec(conf.raw)![1];
  assert.equal(g.get('K7AAA')!.status, 'unconfirmed');
  await assert.rejects(g.decide('K7AAA', true, 'AA1AAA'), /not confirmed/);
  assert.equal(g.confirm('wrong-token-wrong-token-xx'), null);
  assert.equal(g.confirm(token)!.status, 'requested');
  assert.equal(g.confirm(token), null, 'a link works once');
  assert.ok(bbs.store.listMessages({ to: 'AA1AAA', type: 'P' }).some(m => m.subject === 'Email request from K7AAA'), 'sysop told by BBS mail');
  await g.decide('K7AAA', true, 'AA1AAA');
  assert.equal(g.get('K7AAA')!.status, 'approved');
  assert.match(lastTo('a@x.org').raw, /Subject: \[AA1AAA\] Email for K7AAA is on/);
  await assert.rejects(g.request('K7EVE', 'a@x.org'), /already used/);
  await assert.rejects(g.request('NOBODY', 'n@x.org'), /registered/);
});

let code = '', num = 0;
test('personal mail for an approved user goes to their email with a one-email code; bulletins and others do not', async () => {
  const before = sent.length;
  bbs.post({ type: 'B', from: 'K7BBB', to: 'ALL', at: 'WW', subject: 'bulletin', body: 'b' });
  bbs.post({ type: 'P', from: 'K7AAA', to: 'K7BBB', subject: 'no email for K7BBB', body: 'x' });
  const m = bbs.post({ type: 'P', from: 'K7BBB', to: 'K7AAA', subject: 'Packet', body: 'Hello Pat,\n.dot line\n73' });
  num = m.num;
  await until(() => sent.length > before, 3000, 'email');
  await new Promise(r => setTimeout(r, 200));
  assert.equal(sent.length, before + 1, 'only the personal mail for K7AAA');
  const e = parseMail(Buffer.from(lastTo('a@x.org').raw, 'utf8'));
  const s = /^\[AA1AAA #(\d+):([A-Z0-9]{6})\]\[K7BBB\]\[Packet\]$/.exec(header(e, 'subject'));
  assert.ok(s, header(e, 'subject'));
  assert.equal(Number(s![1]), num);
  code = s![2];
  assert.equal(header(e, 'reply-to'), '<box@test.example>');
  assert.match(e.text, /Hello Pat,\n\.dot line\n73/);
  assert.ok(g.get('K7AAA')!.mailkey.length === 6, 'approved user has a personal key');
});

test('a reply from the approved address with the code becomes personal mail to the sender', async () => {
  // no In-Reply-To needed: the code is the password
  const r = await g.handleIncoming(mail({ from: 'a@x.org', subject: `Re: [AA1AAA #${num}:${code.toLowerCase()}][K7BBB][Packet]`,
    body: 'Got it, thanks!\n\nOn Mon, Nov 23, 2026 AA1AAA BBS wrote:\n> Hello Pat,' }));
  assert.match(r, /^posted #\d+/);
  const m = bbs.store.getMessage(Number(/#(\d+)/.exec(r)![1]))!;
  assert.deepEqual([m.type, m.from_call, m.to_call, m.subject, m.body], ['P', 'K7AAA', 'K7BBB', 'Re: Packet', 'Got it, thanks!']);
  assert.match(lastTo('a@x.org').raw, /Posted as personal mail/);
});

test('replies that must be refused or ignored', async () => {
  const good = `Re: [AA1AAA #${num}:${code}][K7BBB][Packet]`;
  assert.match(await g.handleIncoming(mail({ subject: good, body: 'spoof', from: 'eve@evil.example' })), /ignored: not an approved address/);
  assert.match(await g.handleIncoming(mail({ subject: `Re: [AA1AAA #${num}][K7BBB][Packet]`, body: 'x', from: 'a@x.org' })), /refused: the code .* missing or wrong/);
  assert.match(await g.handleIncoming(mail({ subject: `Re: [AA1AAA #${num}:ZZZZZZ][K7BBB][Packet]`, body: 'x', from: 'a@x.org' })), /refused: the code .* missing or wrong/);
  assert.match(lastTo('a@x.org').raw, /someone may be trying to post in your name/);
  assert.match(await g.handleIncoming(mail({ subject: `Re: [AA1AAA #1:${code}][K7BBB][Packet]`, body: 'x', from: 'a@x.org' })), /never emailed to you/);
  assert.match(await g.handleIncoming(mail({ subject: good, body: 'x', from: 'a@x.org', extra: ['Auto-Submitted: auto-replied'] })), /ignored: automatic/);
  assert.match(await g.handleIncoming(mail({ subject: `Automatic reply: ${good}`, body: 'x', from: 'a@x.org' })), /ignored: automatic/);
  assert.match(await g.handleIncoming(mail({ subject: good, from: 'a@x.org', body: '> only quoted' })), /refused: there was no text/);
  // repliesPerEmail = 2: one used above, one more allowed, then refused
  assert.match(await g.handleIncoming(mail({ subject: good, from: 'a@x.org', body: 'second' })), /^posted/);
  assert.match(await g.handleIncoming(mail({ subject: good, from: 'a@x.org', body: 'third' })), /already answered 2 times/);
});

test('new personal mail by email needs the personal key and a callsign', async () => {
  const key = g.get('K7AAA')!.mailkey;
  const r1 = await g.handleIncoming(mail({ from: 'a@x.org', subject: `[AA1AAA:${key}][K7BBB][New one]`, body: 'Fresh text' }));
  assert.match(r1, /^posted #\d+/);
  const m = bbs.store.getMessage(Number(/#(\d+)/.exec(r1)![1]))!;
  assert.deepEqual([m.from_call, m.to_call, m.subject, m.at_bbs], ['K7AAA', 'K7BBB', 'New one', '']);
  const r2 = await g.handleIncoming(mail({ from: 'a@x.org', subject: `[AA1AAA:${key}][W7XYZ@W7XYZ.#WOR.WA.USA.NOAM][Far away]`, body: 'Hi' }));
  assert.equal(bbs.store.getMessage(Number(/#(\d+)/.exec(r2)![1]))!.at_bbs, 'W7XYZ.#WOR.WA.USA.NOAM');
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: `[AA1AAA:${key}][W7XYZ@W7XYZ, WA][Bad address]`, body: 'Hi' })), /refused: "W7XYZ,WA" is not a BBS address: only letters, digits/);
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: '[AA1AAA][K7BBB][No key]', body: 'x' })), /refused: the key .* missing or wrong/);
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: '[AA1AAA:AAAAAA][K7BBB][Wrong key]', body: 'x' })), /refused: the key .* missing or wrong/);
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: `[AA1AAA:${key}][ALL][Bulletin?]`, body: 'x' })), /not a callsign/);
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: 'Hello BBS', body: 'x' })), /refused: the subject/);
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: `[ZZ9ZZZ:${key}][K7BBB][Other BBS]`, body: 'x' })), /refused: the subject/);
  // a new key: the old one stops working
  const k2 = await g.newKey('K7AAA');
  assert.notEqual(k2, key);
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: `[AA1AAA:${key}][K7BBB][Old key]`, body: 'x' })), /missing or wrong/);
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: `[AA1AAA:${k2}][K7BBB][New key]`, body: 'x' })), /^posted/);
});

test('mail from another BBS shows the sender with its BBS, and the reply goes back there', async () => {
  const m = bbs.post({ type: 'P', from: 'W7XYZ', to: 'K7AAA', subject: 'From afar', body: 'hi',
    headers: 'R:261123/1200Z @:W7XYZ.#WOR.WA.USA.NOAM #:77 FBB-NG0.1 $:77_W7XYZ', source: 'W7XYZ', bid: '77_W7XYZ' });
  await until(() => /From afar/.test(lastTo('a@x.org').raw), 3000, 'email');
  const e = parseMail(Buffer.from(lastTo('a@x.org').raw, 'utf8'));
  assert.match(header(e, 'subject'), new RegExp(`^\\[AA1AAA #${m.num}:[A-Z0-9]{6}\\]\\[W7XYZ@W7XYZ\\.#WOR\\.WA\\.USA\\.NOAM\\]\\[From afar\\]$`));
  const r = await g.handleIncoming(mail({ from: 'a@x.org', subject: `RE: ${header(e, 'subject')}`, body: 'back at you' }));
  const back = bbs.store.getMessage(Number(/#(\d+)/.exec(r)![1]))!;
  assert.deepEqual([back.to_call, back.at_bbs, back.subject], ['W7XYZ', 'W7XYZ.#WOR.WA.USA.NOAM', 'Re: From afar']);
});

test('the mailbox is read over IMAP and handled mail is marked read', async () => {
  const key = g.get('K7AAA')!.mailkey;
  box.set(41, { raw: mail({ from: 'a@x.org', subject: `Re: [AA1AAA #${num}:WRONG7][K7BBB][Packet]`, body: 'x' }), seen: false });
  box.set(42, { raw: mail({ from: 'a@x.org', subject: `[AA1AAA:${key}][K7BBB][By IMAP]`, body: 'via the mailbox' }), seen: false });
  assert.equal(await g.poll(), '2 new');
  assert.ok(box.get(41)!.seen && box.get(42)!.seen);
  assert.ok(bbs.store.listMessages({ type: 'P', to: 'K7BBB' }).some(m => m.subject === 'By IMAP'));
  assert.equal(await g.poll(), '0 new');
  assert.ok(imapLog.includes('LOGIN ***'));
  assert.ok(g.recentLog().some(l => /refused: the code/.test(l.result)));
});

test('10 wrong keys in a day pause email posting for that user', async () => {
  const key = g.get('K7AAA')!.mailkey;
  for (let i = 0; i < 10; i++) await g.handleIncoming(mail({ from: 'a@x.org', subject: `[AA1AAA:BAD${i}XX][K7BBB][guess]`, body: 'x' }));
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: `[AA1AAA:${key}][K7BBB][Right key]`, body: 'x' })), /too many wrong keys/);
});

test('turning email off stops it', async () => {
  g.remove('K7AAA');
  const before = sent.length;
  bbs.post({ type: 'P', from: 'K7BBB', to: 'K7AAA', subject: 'after off', body: 'x' });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(sent.length, before);
  assert.match(await g.handleIncoming(mail({ from: 'a@x.org', subject: '[AA1AAA:X][K7BBB][x]', body: 'x' })), /not an approved address/);
});
