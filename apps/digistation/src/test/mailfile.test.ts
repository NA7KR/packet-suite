/**
 * File Name mailfile.test.ts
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
 * Purpose : Tests the mail file: folders, deleting, old mail, a damaged file, and the text rules.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAIL_FILE, MailStore, type NewMail } from '../main/mailfile';
import { parseListing, toDownload } from '../main/maillist';
import { addresses, homeBbs, listDate, splitMail, wireLines } from '../shared/mailtext';

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ds-mailfile-'));
const open = (dir: string) => new MailStore(() => dir, () => 'K7ME-2');
const mail = (num: number, x: Partial<NewMail> = {}): NewMail => ({ num, type: 'P', from: 'K7EK', to: 'K7ME', at: '', subject: 'm' + num, date: 1_790_000_000_000 + num, text: 'text ' + num, compressed: false, ...x });
const subjects = (s: MailStore, f: Parameters<MailStore['list']>[0]) => s.list(f).map(m => m.subject);

test('the Inbox keeps mail until it is deleted here; Deleted has it until it goes for good', () => {
  const dir = folder();
  let s = open(dir);
  const st = s.get('p', 'N0BBS');
  s.merge(st, parseListing('1 PN 10 K7ME K7EK 23-Nov m1\n2 PN 10 K7ME K7EK 23-Nov m2\n3 B$ 10 WW WW K7EK 23-Nov m3\n4 PF 10 K7EK K7ME 23-Nov m4'));
  s.save(st);
  for (const m of [mail(1), mail(2), mail(3, { type: 'B', to: 'WW' }), mail(4, { from: 'K7ME', to: 'K7EK' })]) s.add('p', m);
  assert.deepEqual([subjects(s, 'inbox'), subjects(s, 'bulletins'), subjects(s, 'sent')], [['m2', 'm1'], ['m3'], ['m4']]);
  assert.equal(s.boxes().counts.inbox.unread, 2);

  // killed on the BBS by somebody else: nothing changes here
  s.merge(s.get('p'), parseListing('1 PK 10 K7ME K7EK 23-Nov m1'));
  assert.deepEqual(subjects(s, 'inbox'), ['m2', 'm1']);
  s.save(s.get('p'));

  // deleted here: only mail to me is killed there, and not what is gone there already
  s.remove([...s.list('inbox'), ...s.list('bulletins'), ...s.list('sent')].map(m => m.id));
  s.close(); s = open(dir);
  assert.deepEqual(s.kills('p'), [2]);
  assert.equal(s.list('deleted').length, 4);
  assert.deepEqual(toDownload(s.get('p'), 'K7ME'), []);

  // put back: in its own folder, not killed
  s.restore(s.list('deleted').map(m => m.id));
  assert.deepEqual([subjects(s, 'inbox'), subjects(s, 'bulletins'), subjects(s, 'sent'), s.kills('p')], [['m2', 'm1'], ['m3'], ['m4'], []]);

  // for good: still killed on the BBS, and not fetched again
  const id = s.list('inbox')[0].id;
  s.remove([id]); s.remove([id]);
  assert.equal(s.peek(id), null);
  assert.deepEqual([s.kills('p'), toDownload(s.get('p'), 'K7ME')], [[2], []]);
  s.close();
});

test('the same message over two connections is there once, and is killed on both', () => {
  const s = open(folder());
  s.add('p', mail(5, { bid: '5_N0BBS' })); s.add('q', mail(5, { bid: '5_N0BBS' }));
  assert.equal(s.list('inbox').length, 1);
  s.remove([s.list('inbox')[0].id]);
  assert.deepEqual([s.kills('p'), s.kills('q')], [[5], [5]]);
  s.close();
});

test('a BBS that counts from 1 again: the new message is fetched, and not killed for the old one', () => {
  const s = open(folder()), st = s.get('p');
  s.merge(st, parseListing('1 PN 10 K7ME K7EK 23-Nov old one'));
  s.add('p', mail(1, { subject: 'old one' }));
  s.save(st);
  s.remove([s.list('inbox')[0].id]);
  assert.deepEqual(s.kills('p'), [1]);
  s.merge(s.get('p'), parseListing('1 PN 10 K7ME W1AW 24-Dec new one'));
  assert.deepEqual([s.kills('p'), toDownload(s.get('p'), 'K7ME')], [[], [1]]);
  assert.equal(s.list('deleted').length, 1);
  s.close();
});

test('mail from before 0.1.48 comes in once, and the old files stay', () => {
  const dir = folder();
  fs.mkdirSync(path.join(dir, 'p'));
  const got: Record<number, object> = {};
  for (const n of [1, 2, 3]) { fs.writeFileSync(path.join(dir, 'p', n + '.txt'), `From: K7EK\nTo  : X\nBid        : ${n}_X\nTitle      : t\n\nbody ${n} \xe9\n`, 'latin1'); got[n] = { file: 'C:/elsewhere/' + n + '.txt', ts: 5, read: n === 1, compressed: true }; }
  got[9] = { file: 'C:/gone.txt', ts: 5, read: true, compressed: false };
  const rows = parseListing('1 PY 10 K7ME K7EK 23-Nov one\n2 PN 10 K7ME K7EK 23-Nov two\n3 B$ 10 WW WW K7EK 23-Nov three\n4 PY 10 K7ME K7EK 23-Nov four\n9 PY 10 K7ME K7EK 23-Nov lost');
  const json = JSON.stringify({ profileId: 'p', title: 'N0BBS', lastNum: 9, rows, rules: { to: ['WW'], subjects: [] }, picks: [], got, kills: [4], lastRefresh: 7, compressed: true });
  fs.writeFileSync(path.join(dir, 'p.json'), json);
  fs.writeFileSync(path.join(dir, 'broken.json'), '{');
  let s = open(dir);
  assert.deepEqual([subjects(s, 'inbox').sort(), subjects(s, 'bulletins'), s.kills('p')], [['one', 'two'], ['three'], [4]]);
  assert.match(s.boxes().notice, /broken\.json/);
  assert.equal(s.boxes().counts.inbox.unread, 1);
  assert.match(s.peek(s.list('inbox')[0].id)!.text, /body \d \xe9/);
  const st = s.get('p');
  assert.deepEqual([st.lastNum, st.rules.to, toDownload(st, 'K7ME')], [9, ['WW'], [9]], 'a text that is lost is fetched again');
  s.remove(s.list('inbox').map(m => m.id)); s.remove(s.list('deleted').map(m => m.id));
  s.close(); s = open(dir);
  assert.equal(s.list('inbox').length, 0, 'not a second time');
  assert.equal(fs.readFileSync(path.join(dir, 'p.json'), 'utf8'), json);
  assert.ok(fs.existsSync(path.join(dir, 'p', '1.txt')));
  s.close();
});

test('a damaged file is kept, and the daily copy takes its place', async () => {
  const dir = folder(), file = path.join(dir, MAIL_FILE);
  let s = open(dir);
  s.add('p', mail(1));
  s.close();
  fs.rmSync(file + '.bak', { force: true });
  s = open(dir);
  s.list('inbox');
  for (let i = 0; i < 100 && !fs.existsSync(file + '.bak'); i++) await new Promise(r => setTimeout(r, 50));
  s.close();
  fs.writeFileSync(file, 'this is no database, and long enough to be looked at. '.repeat(40));
  s = open(dir);
  assert.deepEqual(subjects(s, 'inbox'), ['m1']);
  assert.match(s.boxes().notice, /damaged/);
  assert.equal(fs.readdirSync(dir).filter(f => f.includes('.damaged-')).length, 1);
  s.close();
});

test('drafts and the Outbox: one for each address; what was being sent when the app ended is the user\'s decision', () => {
  const dir = folder();
  let s = open(dir);
  const d = { profileId: 'p', to: 'k7ek, n2mh@n2mh.nj.usa', subject: 'Hi', text: 'x' };
  const id = s.saveDraft({ ...d, text: 'half' });
  assert.equal(s.saveDraft({ ...d, id }), id);
  assert.equal(s.list('drafts').length, 1);
  assert.throws(() => s.queue({ ...d, id, to: 'not a call!' }), /no packet address/);
  assert.throws(() => s.queue({ ...d, id, subject: ' ' }), /subject/);
  assert.equal(s.list('drafts').length, 1, 'refused: the draft is still there');
  s.queue({ ...d, id });
  assert.deepEqual([s.list('drafts').length, s.waiting('p').map(m => [m.to, m.at]), s.waiting('q').length], [0, [['K7EK', ''], ['N2MH', 'N2MH.NJ.USA']], 0]);
  const [a, b] = s.waiting('p');
  assert.ok(s.startSending(a.id));
  s.remove([a.id]);
  assert.throws(() => s.saveDraft({ ...d, id: a.id }), /being sent/);
  s.close(); s = open(dir);
  assert.deepEqual([s.waiting('p').map(m => m.id), s.peek(a.id)!.head.state], [[b.id], 'unsure']);
  s.remove([b.id]);
  assert.ok(!s.startSending(b.id), 'deleted: not sent');
  s.restore([b.id]);
  assert.equal(s.list('drafts').length, 1, 'back as a draft, not on its way');
  s.close();
});

test('searching finds callsigns, subjects and texts, and takes % and _ as they are', () => {
  const s = open(folder());
  s.add('p', mail(1, { subject: '100% sure' })); s.add('p', mail(2, { from: 'W1AW', text: 'propagation' }));
  assert.deepEqual([s.list('inbox', '100%').length, s.list('inbox', '%').length, s.list('inbox', 'w1aw').length, s.list('inbox', 'PROPAG').length, s.list('inbox', '_').length], [1, 1, 1, 1, 0]);
  s.close();
});

test('mail text: the BBS header, the home BBS, addresses, dates and what goes on the wire', () => {
  const r = splitMail('From: K7EK\nTo  : K7ME\nBid        : 1_X\nTitle      : Hi\n\nR:261123/1200Z @:N0BBS.#WA.USA.NOAM\nR:261123/1100Z 77@K7EK.#WA.USA.NOAM\n\nNote: this stays\n[End of message #1 from K7EK]\n');
  assert.match(r.body, /^R:261123[\s\S]*Note: this stays$/);
  assert.equal(splitMail('Note: a\nTo do: b\n').body, 'Note: a\nTo do: b');
  assert.equal(homeBbs(r.body), 'K7EK.#WA.USA.NOAM');
  assert.equal(homeBbs('no header'), '');
  assert.deepEqual(addresses('k7ek-5; n2mh @ n2mh.nj.usa K7EK'), ['K7EK', 'N2MH@N2MH.NJ.USA']);
  for (const bad of ['', 'toolongcall', 'a@b@c', 'K7EK@;', 'K7EK@N0BBS/EX', 'é']) assert.throws(() => addresses(bad), /no packet address|Who is it for/, bad);
  const lines = wireLines('a'.repeat(100) + '\n' + 'word '.repeat(30) + '\n/ex\n ***END\nb\u0000\u001ac\n\n');
  assert.ok(lines.every(l => l.length <= 81));
  assert.deepEqual(lines.slice(-3), ['. /ex', '. ***END', 'bc']);
  const seen = Date.UTC(2026, 0, 5, 15);
  assert.equal(listDate('24-Dec', seen), new Date(2025, 11, 24).getTime(), 'the day as the BBS wrote it, in any time zone');
  assert.equal(listDate('1224/1530', seen), Date.UTC(2025, 11, 24, 15, 30));
  assert.equal(listDate('nonsense', seen), seen);
});
