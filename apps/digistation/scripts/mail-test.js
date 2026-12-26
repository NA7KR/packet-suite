/**
 * File Name mail-test.js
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
 * Part of : Scripts – Tests in the real app
 * Purpose : The Mail window: everything offline, and the Outbox, deletes and new mail at the next connect.
 *
 * The real app against a small BBS in this script. Old mail (before 0.1.48) is in the Inbox; a message is written offline and
 * goes out at the next connect, another with "Send now", which connects by itself; mail deleted on the BBS stays here, mail
 * deleted here is killed on the BBS, and what is put back is not. Also Drafts, a bulletin by its tick, and the size of a phone.
 *
 *   npx electron scripts/mail-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const PORT = 16397;
const shots = process.argv.slice(2).find(a => !a.startsWith('-') && !a.endsWith('.js'));
if (shots) fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-mail-'));
const userData = path.join(tmp, 'userData'), dataDir = path.join(tmp, 'data'), mailDir = path.join(dataDir, 'Mail');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(path.join(mailDir, 'k'), { recursive: true });
app.setPath('userData', userData);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir, theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false,
  profiles: [{ id: 'k', name: 'N0BBS', kind: 'telnet', host: '127.0.0.1', port: PORT, eol: 'CR', charset: 'latin1' }],
}));
// one message as version 0.1.47 kept it
fs.writeFileSync(path.join(mailDir, 'k', '1.txt'), 'From: K7EK\nTo  : N0CALL\nBid        : 1_X\nTitle      : Old mail\n\nText of the old message\n');
fs.writeFileSync(path.join(mailDir, 'k.json'), JSON.stringify({ profileId: 'k', title: 'N0BBS', lastNum: 1, lastRefresh: 1, compressed: false, picks: [], kills: [], rules: { to: [], subjects: [] },
  rows: [{ num: 1, ts: 'PY', size: 20, to: 'N0CALL', at: '', from: 'K7EK', date: '23-Nov', subject: 'Old mail', seen: Date.now() - 9e8 }], got: { 1: { file: path.join(mailDir, 'k', '1.txt'), ts: 1, read: true, compressed: false } } }));

/** The BBS's messages, what it was sent, and the messages it was given. */
const mail = new Map([[1, 'PY N0CALL K7EK Old mail'], [2, 'PN N0CALL K7EK Sked tonight'], [3, 'B$ WW W1AW Bulletin'], [4, 'PN N0CALL W1AW Second'], [5, 'PF K7EK N0CALL From another program']]);
const seen = [], got = [];
net.createServer(sock => {
  sock.on('error', () => {});
  const send = t => sock.write(t + 'de N0BBS>\r');
  send('[BPQ-6.0.24.1-B2FWIHJM$]\rWelcome to N0BBS\r');
  let buf = '', msg = null;
  sock.on('data', d => {
    buf += d.toString('latin1');
    for (let m; (m = /\r\n|\r|\n/.exec(buf));) {
      const line = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
      if (msg) {
        if (msg.title === undefined) { msg.title = line; sock.write('Enter Message Text (end with /ex or ctrl/z)\r'); } else if (line === '/EX') {
          got.push(msg); const n = 100 + got.length;
          mail.set(n, 'PN ' + msg.to.split('@')[0] + ' N0CALL ' + msg.title); msg = null;
          send('Message: ' + n + ' Bid:  ' + n + '_N0BBS Size: 20\r');
        } else msg.text.push(line);
        continue;
      }
      if (line) seen.push(line);
      const [c, n] = line.split(' '), has = mail.has(Number(n));
      if (c === 'B') { sock.end('73\r'); return; }
      if (c === 'SP') { msg = { to: n, text: [] }; sock.write('Enter Title (only):\r'); } else if (c === 'L') send([...mail].reverse().map(([i, t]) => { const [ts, to, from, ...s] = t.split(' '); return i + ' 23-Nov ' + ts + ' 20 ' + to + ' @N0BBS ' + from + ' ' + s.join(' ') + '\r'; }).join(''));
      else if (c === 'R') send(has ? 'From: ' + mail.get(Number(n)).split(' ')[2] + '\rTo: X\rBid: ' + n + '_X\rTitle: t\r\rR:261123/1200Z 7@W7BBS.#WA.USA.NOAM\r\rText of message ' + n + '\r\r[End of Message #' + n + ' from X]\r' : 'Message ' + n + ' not found\r');
      else if (c === 'K') { mail.delete(Number(n)); send(has ? 'Message #' + n + ' Killed\r' : 'Message ' + n + ' not found\r'); } else send('');
    }
  });
}).listen(PORT, '127.0.0.1');

process.env.DIGISTATION_NO_DOWNLOADS = '1';
require('../dist/main/main.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Ends the run as failed. */
const fail = msg => { console.error('MAIL FAIL:', msg, '\nBBS was sent:', seen, got); app.exit(1); };
process.on('uncaughtException', e => fail(e.stack || String(e)));
process.on('unhandledRejection', e => fail(e.stack || String(e)));
setTimeout(() => fail('timed out'), 150_000).unref();
/** Asks again and again until `cond` is true; throws with `what` if it never is. */
const until = async (what, cond, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await cond()) { console.log('OK  ' + what); return; }
  throw new Error('not seen: ' + what + ' | ' + await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript("[document.querySelector('.mail-list')?.innerText, ...[...document.querySelectorAll('.toast, .mail-warn, dialog[open] h2')].map(t => t.textContent)].join(' / ')"));
};
const S = JSON.stringify;

app.whenReady().then(async () => {
  await until('the window', () => BrowserWindow.getAllWindows().length > 0);
  const win = BrowserWindow.getAllWindows()[0];
  win.setContentSize(1280, 800);
  const js = code => win.webContents.executeJavaScript(code);
  const shot = async name => {
    if (!shots) return;
    win.show(); win.focus(); win.webContents.invalidate();   // a covered window gives its old picture
    await sleep(500);
    try { fs.writeFileSync(path.join(shots, name + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (e) { console.log('(no picture ' + name + ': ' + e.message + ')'); }
  };
  const press = (box, text) => js('(() => { const b = [...document.querySelectorAll(' + S(box + ' button') + ')].find(b => b.offsetParent && b.textContent.trim() === ' + S(text) + '); if (!b) throw new Error("no button " + ' + S(text) + '); b.click(); })()');
  const place = p => js('document.querySelector(' + S('.mail-nav button[data-place=' + p + ']') + ').click()');
  const items = () => js("[...document.querySelectorAll('.mail-item .subj')].map(x => x.textContent)");
  const has = async (...want) => S((await items()).sort()) === S(want.sort());
  const folder = async (p, ...want) => { await place(p); await until(p + ': ' + (want.join(', ') || 'empty'), () => has(...want)); };
  const openItem = async subject => {
    await js('[...document.querySelectorAll(".mail-item")].find(x => x.querySelector(".subj").textContent === ' + S(subject) + ').click()');
    await until('"' + subject + '" open', async () => (await js("document.querySelector('.mail-reader h3')?.textContent")) === subject);
  };
  const body = () => js("document.querySelector('.mail-reader pre').textContent");
  const fill = (to, subject, text) => js('(() => { const c = document.querySelector(".mail-compose"), i = c.querySelectorAll("input"); if (' + S(to) + ') i[0].value = ' + S(to) + '; if (' + S(subject) + ') i[1].value = ' + S(subject) + '; c.querySelector("textarea").value = ' + S(text) + '; })()');
  const state = cls => js('!!document.querySelector(".tab.active .status-dot")?.className.includes(' + S(cls) + ')');
  const leave = async () => {
    await js("(() => { document.querySelector('.mail-actions button:last-child')?.click(); const v = document.querySelector('.view.active'); v.querySelector('textarea').value = 'B'; v.querySelector('.inputbar .primary').click(); })()");
    await until('disconnected', () => state('closed'));
    await js("document.querySelector('#open-mail').click()");
    await until('the Mail window, offline', () => js("!!document.querySelector('.mail-dialog[open]')"));
  };
  const quiet = () => until('mail is done', () => js("!document.querySelector('.mail-sync').disabled"), 40_000);

  await until('the sidebar', () => js("!!document.querySelector('#profiles .profile')"));
  // the button works once the app has started: pressed again until then
  await until('the Mail window, never connected', async () => (await js("!!document.querySelector('.mail-dialog[open]')")) || (await js("document.querySelector('#open-mail').click()"), await sleep(700), false));
  await until('mail from the old version in the Inbox', () => has('Old mail'));
  await openItem('Old mail');
  if ((await body()) !== 'Text of the old message') throw new Error('its text: ' + (await body()));

  // written offline: a reply for the next connect, and a draft
  await press('.mail-reader', '↩ Reply');
  await until('To and Subject of the reply', () => js("(() => { const i = document.querySelectorAll('.mail-compose input'); return i[0].value === 'K7EK' && i[1].value === 'Re: Old mail'; })()"));
  await press('.mail-compose', 'Send…');
  await press('.mail-compose .mail-ask', 'At the next connect');
  await until('an empty message is not taken', () => js("/empty/.test(document.querySelector('.mail-compose .mail-warn:not(.hidden)')?.textContent)"));
  await fill('', '', 'Written with no connection.\n\n73 Kevin');
  await press('.mail-compose', 'Send…');
  await shot('mail-compose');
  await press('.mail-compose .mail-ask', 'At the next connect');
  await folder('outbox', 'Re: Old mail');
  await press('.mail-actions', '+ New message');
  await fill('n2mh', 'Later', 'Not finished');
  await press('.mail-compose', 'Save and close');
  await folder('drafts', 'Later');
  if (seen.length || got.length) throw new Error('something was sent too early');

  // connecting does it all, without a press in Mail
  await js("document.querySelector('.mail-actions button:last-child').click(); document.querySelector('#profiles .profile').click()");
  await until('the reply is on the BBS', () => got.length === 1, 30_000);
  if (got[0].to !== 'K7EK' || got[0].title !== 'Re: Old mail' || got[0].text.join('|') !== 'Written with no connection.||73 Kevin') throw new Error('what was sent: ' + S(got));
  await js("document.querySelector('.profile .icon-btn.mail').click()");
  await until('the new mail in the Inbox', () => has('Old mail', 'Sked tonight', 'Second'), 40_000);
  await quiet();
  await until('2 unread on the Mail button', async () => (await js("document.querySelector('#mail-unread').textContent")) === '2');
  await folder('outbox');
  await folder('sent', 'Re: Old mail', 'From another program');
  await folder('bulletins');
  if (seen.some(l => l.startsWith('K'))) throw new Error('something was killed');

  // a bulletin by its tick
  await place('list');
  await until('the BBS list', () => js("document.querySelectorAll('.mail-bbs tbody tr').length === 6"));
  await js("[...document.querySelectorAll('.mail-bbs tbody tr')].find(r => r.querySelector('.subj').textContent === 'Bulletin').querySelector('input').click()");
  await until('ticked', () => js("/ticked/.test(document.querySelector('.mail-bbs tbody').textContent)"));
  await shot('mail-bbs-list');
  await js("document.querySelector('.mail-sync').click()");
  await until('working', () => js("document.querySelector('.mail-sync').disabled"));
  await quiet();
  await folder('bulletins', 'Bulletin');
  await leave();

  // offline: read, delete two, put one back; the BBS loses the third by itself
  await until('the Inbox, offline', () => has('Old mail', 'Sked tonight', 'Second'));
  await openItem('Sked tonight');
  if (!/^R:261123.*\n\nText of message 2$/.test(await body())) throw new Error('text: ' + S(await body()));
  await shot('mail-inbox');
  await press('.mail-reader', '↩ Reply');
  await until('the reply goes to the home BBS', () => js("document.querySelector('.mail-compose input').value === 'K7EK@W7BBS.#WA.USA.NOAM'"));
  await press('.mail-compose', 'Discard');
  await press('.mail-reader', 'Delete');
  await until('gone from the Inbox', () => has('Old mail', 'Second'));
  await openItem('Second');
  await press('.mail-reader', 'Delete');
  await folder('deleted', 'Sked tonight', 'Second');
  await openItem('Second');
  await shot('mail-deleted');
  await press('.mail-reader', 'Put back');
  await until('only one left in Deleted', () => has('Sked tonight'));
  mail.delete(1);

  // Send now, while not connected: it connects by itself
  seen.length = 0;
  await press('.mail-actions', '+ New message');
  await fill('w1aw', 'Right away', 'Now please');
  await press('.mail-compose', 'Send…');
  await press('.mail-compose .mail-ask', 'Send now');
  await until('it connected and sent it', () => got.length === 2, 40_000);
  await until('the kill', () => !mail.has(2), 20_000);
  await quiet();
  if (seen.filter(l => l.startsWith('K')).join() !== 'K 2') throw new Error('not just "K 2"');
  await folder('sent', 'Re: Old mail', 'From another program', 'Right away');
  await folder('deleted', 'Sked tonight');
  await folder('inbox', 'Old mail', 'Second');
  console.log('OK  what the BBS lost is still in the Inbox');

  // as narrow as a phone: the list, then the message, and nothing cut off
  win.show(); win.focus();   // a covered window does not lay itself out again
  win.setMinimumSize(320, 400); win.setContentSize(375, 740);
  await until('the narrow window', () => js('innerWidth <= 400'));
  const wide = () => js("[...document.querySelectorAll('.mail-dialog button, .mail-dialog select, .mail-item')].filter(b => b.offsetParent && b.getBoundingClientRect().right > innerWidth + 1).map(b => b.textContent)");
  await shot('mail-phone-list');
  let cut = await wide();
  if (cut.length) throw new Error('cut off on a phone: ' + cut);
  await openItem('Old mail');
  await until('the message instead of the list', () => js("!document.querySelector('.mail-list').offsetParent && !!document.querySelector('.mail-reader pre').offsetParent"));
  await shot('mail-phone-message');
  cut = await wide();
  if (cut.length) throw new Error('cut off on a phone: ' + cut);
  await press('.mail-reader', '←');
  await until('the list again', () => js("!!document.querySelector('.mail-list').offsetParent"));
  if (!fs.existsSync(path.join(mailDir, 'DigiStation-Mail.db'))) throw new Error('no mail file');
  console.log('MAIL OK');
  app.exit(0);
}).catch(e => fail(e.stack || String(e)));
