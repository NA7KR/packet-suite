/**
 * File Name mail-kill-test.js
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
 * Purpose : Personal mail deleted offline is killed on the BBS at the next connect.
 *
 * The Mail window of the real app against a small BBS in this script: download, disconnect,
 * read and delete offline, take one back with Keep, then connect again ("On connect" is off).
 *
 * The killed message leaves the list, Received and Sent show the right mail, and all filters fit on a phone.
 *
 *   npx electron scripts/mail-kill-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const PORT = 16397;
const shots = process.argv.slice(2).find(a => !a.startsWith('-') && !a.endsWith('.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-mailkill-'));
const userData = path.join(tmp, 'userData');
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir, theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false,
  profiles: [{ id: 'k', name: 'N0BBS', kind: 'telnet', host: '127.0.0.1', port: PORT, eol: 'CR', charset: 'latin1' }],
}));

/** The BBS's messages, and every command it was sent. */
const mail = new Map([[1, 'P N0CALL first'], [2, 'P N0CALL second'], [3, 'B WW bulletin'], [4, 'P N2MH third N0CALL']]);
const seen = [];
net.createServer(sock => {
  sock.on('error', () => {});
  const send = t => sock.write(`${t}de N0BBS>\r`);
  send('Welcome to N0BBS\r');
  let buf = '';
  sock.on('data', d => {
    buf += d.toString('latin1');
    for (let m; (m = /\r\n|\r|\n/.exec(buf));) {
      const line = buf.slice(0, m.index).trim(); buf = buf.slice(m.index + m[0].length);
      if (line) seen.push(line);
      const [c, n] = line.split(' ');
      const has = mail.has(Number(n));
      if (c === 'B') { sock.end('73\r'); return; }
      if (c === 'L') send([...mail].map(([i, t]) => { const [type, to, subject, from = 'K7EK'] = t.split(' '); return `${i} ${type}N 20 ${to} ${from} 23-Nov ${subject}\r`; }).join(''));
      else if (c === 'R') send(has ? `From: K7EK\rText of message ${n}\r` : `Message ${n} not found\r`);
      else if (c === 'K') { mail.delete(Number(n)); send(has ? `Message #${n} Killed\r` : `Message ${n} not found\r`); }
      else send('');
    }
  });
}).listen(PORT, '127.0.0.1');

process.env.DIGISTATION_NO_DOWNLOADS = '1';
require('../dist/main/main.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Ends the run as failed. */
const fail = msg => { console.error('MAIL KILL FAIL:', msg, '\nBBS was sent:', seen); app.exit(1); };
process.on('uncaughtException', e => fail(e.stack || String(e)));
process.on('unhandledRejection', e => fail(e.stack || String(e)));
setTimeout(() => fail('timed out'), 100_000).unref();
/** Asks again and again until `cond` is true; throws with `what` if it never is. */
const until = async (what, cond, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await cond()) return;
  throw new Error(`not seen: ${what}`);
};

app.whenReady().then(async () => {
  await until('the window', () => BrowserWindow.getAllWindows().length > 0);
  const win = BrowserWindow.getAllWindows()[0];
  const js = code => win.webContents.executeJavaScript(code);
  const shot = async name => {
    if (!shots) return;
    win.show(); win.focus(); win.webContents.invalidate();
    await sleep(400);
    try { fs.writeFileSync(path.join(shots, name), (await win.webContents.capturePage()).toPNG()); }
    catch (e) { console.log(`(screenshot ${name} skipped: ${e.message})`); }
  };
  const button = text => `[...document.querySelectorAll('.mail-dialog button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
  const row = subject => `[...document.querySelectorAll('.mail-dialog tbody tr')].find(r => r.querySelector('.subj').textContent === ${JSON.stringify(subject)})`;
  const rowText = subject => js(`${row(subject)}?.lastElementChild.textContent ?? ''`);
  const state = cls => js(`!!document.querySelector('.tab.active .status-dot')?.className.includes('${cls}')`);
  const openMail = () => js(`document.querySelector('.profile .icon-btn.mail').click()`);
  const connect = async () => { await js(`document.querySelector('.profile').click()`); await until('connected', () => state('connected')); };
  const disconnect = async () => {
    await js(`(() => { document.querySelector('.mail-dialog')?.close(); const v = document.querySelector('.view.active'); v.querySelector('textarea').value = 'B'; v.querySelector('.inputbar .primary').click(); })()`);
    await until('disconnected', () => state('closed'));
  };
  /** Reads a message, checks the name of the delete button, and presses it. */
  const readAndDelete = async (subject, label) => {
    await js(`${row(subject)}.click()`);
    await until(`the text of "${subject}"`, () => js(`/Text of message/.test(document.querySelector('.mail-reader:not(.hidden) pre')?.textContent ?? '')`));
    if (!(await js(`!!${button(label)}`))) throw new Error(`no "${label}" button on "${subject}"`);
    await js(`${button(label)}.click()`);
    await until('the list again', () => js(`!document.querySelector('.mail-table').classList.contains('hidden')`));
  };
  await until('the sidebar', () => js(`!!document.querySelector('.profile')`));

  // download everything, then go offline
  await connect();
  await openMail();
  await until('the Mail window', () => js(`!!document.querySelector('.mail-dialog[open]')`));
  await js(`${button('⇣ List & download')}.click()`);
  await until('the mail', async () => /new/.test(await rowText('second')) && !!(await rowText('first')), 40_000);
  await disconnect();
  if (seen.some(l => l.startsWith('K'))) throw new Error('something was killed too early');

  // offline: delete both, take the second back
  await openMail();
  await until('the list', () => js(`!!${row('first')}`));
  await readAndDelete('first', 'Delete');
  await readAndDelete('second', 'Delete');
  await until('"deleting"', async () => /deleting/.test(await rowText('first')) && /deleting/.test(await rowText('second')));
  await shot('mail-deleting.png');
  await js(`${row('second')}.querySelector('td:last-child button').click()`);
  await until('Keep to work', async () => !/deleting/.test(await rowText('second')));
  await js(`document.querySelector('.mail-dialog').close()`);
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'Mail', 'k.json'), 'utf8')).kills;
  if (JSON.stringify(saved) !== '[1]') throw new Error(`on disk: ${JSON.stringify(saved)}`);

  // connect again: only the first is killed, nothing is listed
  seen.length = 0;
  await connect();
  await until('the kill', () => !mail.has(1), 30_000);
  await sleep(2500);
  if (seen.join() !== 'K 1' || !mail.has(2) || !mail.has(3)) throw new Error('not just "K 1"');
  await openMail();
  await until('the list', () => js(`!!${row('second')}`));
  // the open window takes it out by itself once the BBS has answered
  await until('the message deleted on the BBS to leave the list', () => js(`!${row('first')}`));
  // Received has the mail to this station, Sent has the mail from it
  await js(`${button('Received')}.click()`);
  if (!(await js(`!!${row('second')} && !${row('third')} && !${row('bulletin')}`))) throw new Error('wrong messages under Received');
  await js(`${button('Sent')}.click()`);
  if (!(await js(`!!${row('third')} && !${row('second')} && !${row('bulletin')}`))) throw new Error('wrong messages under Sent');
  await js(`${button('All')}.click()`);
  // as narrow as a phone: every filter is still inside the row
  win.setMinimumSize(320, 400); win.setContentSize(375, 740);
  await until('the narrow window', () => js('innerWidth <= 400'));
  const cut = await js(`(() => { const s = document.querySelector('.mail-dialog .seg'), r = s.getBoundingClientRect(); return [...s.children].filter(b => { const c = b.getBoundingClientRect(); return c.right > Math.min(r.right, innerWidth) + 1 || c.bottom > r.bottom + 1; }).map(b => b.textContent); })()`);
  await shot('mail-phone.png');
  if (cut.length) throw new Error(`cut off on a phone: ${cut}`);
  await shot('mail-gone.png');
  console.log('MAIL KILL OK');
  app.exit(0);
}).catch(e => fail(e.stack || String(e)));
