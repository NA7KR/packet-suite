/**
 * File Name copy-delete-test.js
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
 * Purpose : Marking and copying text with the mouse and the keys, and deleting a long list of bulletins.
 *
 * The real app with real mouse and key events, 2500 bulletins in the mail file and a small BBS in this script. Every check is
 * made, also after one has failed; the end code is 1 if any did. What was on the clipboard is put back.
 *
 *   npx electron scripts/copy-delete-test.js [screenshot folder]
 */
const { app, BrowserWindow, clipboard, Menu } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const PORT = 16398, MANY = 2500;
const shots = process.argv.slice(2).find(a => !a.startsWith('-') && !a.endsWith('.js'));
if (shots) fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-copydel-'));
const userData = path.join(tmp, 'userData'), dataDir = path.join(tmp, 'data');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir, theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false,
  profiles: [{ id: 'k', name: 'N0BBS', kind: 'telnet', host: '127.0.0.1', port: PORT, eol: 'CR', charset: 'latin1', mailAuto: false }],
}));
const { MailStore } = require('../dist/main/mailfile.js');
const store = new MailStore(() => path.join(dataDir, 'Mail'), () => 'N0CALL');
store.addAll('k', Array.from({ length: MANY }, (_, i) => ({ num: i + 1, type: 'B', from: 'W1AW', to: 'WW', at: 'WW', subject: 'Bulletin ' + (i + 1), date: Date.UTC(2026, 0, 1) + i * 60_000, text: 'First line of ' + (i + 1) + '\nSecond line here\nThird line\n', compressed: false })));
store.setRules('k', { to: ['WW'], subjects: [] });
store.close();

/** The BBS: lists the newest 40 bulletins and one new one, and says what it was asked for. */
const seen = [], NEW = MANY + 1;
let sock = null;
net.createServer(s => {
  sock = s;
  s.on('error', () => {});
  const send = t => s.write(t + 'de N0BBS>\r');
  send('[BPQ-6.0.24.1-B2FWIHJM$]\rWelcome to N0BBS\r');
  let buf = '';
  s.on('data', d => {
    buf += d.toString('latin1');
    for (let m; (m = /\r\n|\r|\n/.exec(buf));) {
      const line = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
      if (line) seen.push(line);
      const [c, n] = line.split(' ');
      if (c === 'L') send(Array.from({ length: 41 }, (_, i) => (NEW - i) + ' 23-Nov B$ 20 WW @WW W1AW Bulletin ' + (NEW - i) + '\r').join(''));
      else if (c === 'R') send('From: W1AW\rTo: WW\rBid: ' + n + '_X\rTitle: t\r\rText of message ' + n + '\r\r[End of Message #' + n + ' from W1AW]\r');
      else send('');
    }
  });
}).listen(PORT, '127.0.0.1');

// the right-click menu is the system's own and would wait for the user: kept here instead of shown
let menu = null;
const popup = Menu.prototype.popup;
Menu.prototype.popup = function () { menu = this; };

process.env.DIGISTATION_NO_DOWNLOADS = '1';
require('../dist/main/main.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const S = JSON.stringify;
const before = Promise.resolve(clipboard.readText());
let bad = 0;
const end = async code => { try { await clipboard.writeText((await before) || ' '); } finally { app.exit(code); } };
const crash = e => { console.error('STOPPED:', e?.stack || e, '\nBBS was sent:', seen.slice(-10)); end(1); };
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);
setTimeout(() => crash('timed out'), 110_000).unref();
const check = (what, ok, more = '') => { if (!ok) bad++; console.log((ok ? 'OK    ' : 'FAIL  ') + what + (more !== '' ? '  [' + more + ']' : '')); return ok; };
const until = async (cond, ms = 10_000) => { for (const t = Date.now() + ms; Date.now() < t; await sleep(50)) if (await cond()) return true; return false; };
const need = async (what, cond, ms) => { if (!await until(cond, ms)) throw new Error('not seen: ' + what); };

app.whenReady().then(async () => {
  await need('the window', () => BrowserWindow.getAllWindows().length > 0);
  const win = BrowserWindow.getAllWindows()[0], wc = win.webContents;
  win.setContentSize(1280, 800); win.show(); win.focus();
  const js = code => wc.executeJavaScript(code);
  const shot = async name => { if (shots) { await sleep(300); fs.writeFileSync(path.join(shots, name + '.png'), (await wc.capturePage()).toPNG()); } };
  const mouse = (type, x, y, o = {}) => wc.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...o });
  const click = async (x, y, o) => { mouse('mouseMove', x, y); mouse('mouseDown', x, y, o); mouse('mouseUp', x, y, o); await sleep(120); };
  const drag = async (a, b) => {
    mouse('mouseMove', ...a); mouse('mouseDown', ...a);
    for (let i = 1; i <= 8; i++) { mouse('mouseMove', a[0] + (b[0] - a[0]) * i / 8, a[1] + (b[1] - a[1]) * i / 8, { modifiers: ['leftButtonDown'] }); await sleep(15); }
    mouse('mouseUp', ...b); await sleep(150);
  };
  const key = async (keyCode, ...modifiers) => { wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); await sleep(150); };
  /** Where some text is on the screen: its left and right ends, half way down the line. */
  const where = (sel, text) => js(`(() => { for (const box of document.querySelectorAll(${S(sel)})) { const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) { const i = n.data.indexOf(${S(text)}); if (i < 0 || !n.parentElement.offsetParent) continue; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + ${text.length}); const b = r.getBoundingClientRect(); return [[b.left + 1, b.top + b.height / 2], [b.right + 1, b.top + b.height / 2]]; } } throw new Error('no text ' + ${S(text)}); })()`);
  const mark = async (sel, text) => { await js('getSelection().removeAllRanges()'); const [a, b] = await where(sel, text); await drag(a, b); };
  const marked = () => js('getSelection().toString()');
  const copy = async () => { await clipboard.writeText('(nothing)'); await key('C', 'control'); await until(async () => (await clipboard.readText()) !== '(nothing)', 800); return clipboard.readText(); };
  const right = async p => { menu = null; mouse('mouseDown', ...p, { button: 'right' }); mouse('mouseUp', ...p, { button: 'right' }); await until(() => menu, 800); return menu ? menu.items.filter(i => i.visible && i.type !== 'separator') : []; };
  const item = (items, role) => items.find(i => (i.role || i.id || '').toLowerCase() === role.toLowerCase());
  const place = async p => { await js(`document.querySelector('.mail-nav button[data-place=${p}]').click()`); await sleep(300); };
  const total = f => js(`window.packet.mailBoxes().then(b => b.counts.${f}.total)`);
  const count = () => js("document.querySelectorAll('.mail-item').length");
  const row = i => js(`(() => { const e = document.querySelectorAll('.mail-item')[${i}]; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return [b.left + 60, b.top + 10]; })()`);
  const clickRow = async (i, ...modifiers) => { await click(...await row(i), { modifiers }); await sleep(150); };

  // ------------------------------------------------ the terminal
  await need('the sidebar', () => js("!!document.querySelector('#profiles .profile')"));
  await sleep(700);
  await js("window.packet.openSession('k')");
  await need('the BBS text', () => js("!!document.querySelector('.view.active .term')?.textContent.includes('Welcome to N0BBS')"));
  await sleep(300);
  await mark('.view.active .term', 'Welcome to N0BBS');
  check('terminal: marked with the mouse', (await marked()).trim() === 'Welcome to N0BBS', await marked());
  sock.write('More text comes in\r'); await sleep(400);
  check('terminal: still marked when text comes in', (await marked()).trim() === 'Welcome to N0BBS', await marked());
  check('terminal: Ctrl+C', (await copy()).trim() === 'Welcome to N0BBS', await clipboard.readText());
  await clipboard.writeText('pasted text');
  await key('V', 'control');
  check('terminal: Ctrl+V after marking goes in the input line', (await js("document.querySelector('.view.active .inputbar textarea').value")) === 'pasted text');
  await mark('.view.active .term', 'Welcome to N0BBS');
  let m = await right((await where('.view.active .term', 'to N0BBS'))[0]);
  check('terminal: right click has Copy', !!item(m, 'copy')?.enabled, m.map(i => i.label).join(', '));
  check('terminal: right click has Paste and Select all', !!item(m, 'paste')?.enabled && !!item(m, 'selectAll'));
  const line = () => js("document.querySelector('.view.active .inputbar textarea').value");
  const choose = async role => { const i = item(m, role); i?.click({}, win, wc); await sleep(300); };
  await clipboard.writeText('(nothing)'); await choose('copy');
  check('terminal: Copy in the menu', (await clipboard.readText()).trim() === 'Welcome to N0BBS', await clipboard.readText());
  await js("document.querySelector('.view.active .inputbar textarea').value = ''");
  await clipboard.writeText('pasted text'); await choose('paste');
  check('terminal: Paste in the menu goes in the input line', (await line()) === 'pasted text', await line());
  await choose('selectAll');
  check('terminal: Select all in the menu marks the terminal only', (await marked()).includes('Welcome to N0BBS') && !(await marked()).includes('Settings'));
  const real = menu; let opened = false;
  real.once('menu-will-show', () => { opened = true; });
  popup.call(real, { window: win }); await until(() => opened, 2000); real.closePopup(win);
  check('the menu opens on the screen', opened);
  await js("document.querySelector('.view.active .inputbar textarea').value = ''; document.querySelector('.view.active .inputbar textarea').focus()");
  await key('V', 'control');
  check('input line: Ctrl+V', (await js("document.querySelector('.view.active .inputbar textarea').value")) === 'pasted text');
  await shot('terminal');

  // ------------------------------------------------ mail: copying
  await js("document.querySelector('.view.active .toolbar button').click()");
  await need('the Mail window', () => js("!!document.querySelector('.mail-dialog[open]')"));
  await place('bulletins');
  await clickRow(0);
  await need('a bulletin open', () => js("!!document.querySelector('.mail-reader pre')"));
  await mark('.mail-reader pre', 'Second line here');
  check('mail reader: Ctrl+C', (await copy()) === 'Second line here', await clipboard.readText());
  await mark('.mail-reader pre', 'Second line here');
  await js("window.packet.mailMark([1], true)"); await sleep(500);
  check('mail reader: still marked after a change in the mail file', (await marked()) === 'Second line here', await marked());
  await key('A', 'control');
  const all = await marked();
  check('mail reader: Ctrl+A marks the message only', all.startsWith('First line of') && all.trim().endsWith('Third line'), S(all.slice(0, 40)) + ' … ' + all.length);
  m = await right((await where('.mail-reader pre', 'Second'))[0]);
  check('mail reader: right click has Copy', !!item(m, 'copy')?.enabled, m.map(i => i.label).join(', '));

  await js("document.querySelector('.mail-actions .primary').click()"); await sleep(300);
  await js("document.querySelector('.mail-compose textarea').focus()");
  await wc.insertText('Hello there'); await key('A', 'control');
  check('compose: Ctrl+A, Ctrl+C', (await copy()) === 'Hello there', await clipboard.readText());
  await key('End'); await key('V', 'control');
  check('compose: Ctrl+V', (await js("document.querySelector('.mail-compose textarea').value")) === 'Hello thereHello there');
  m = await right(await js("(() => { const b = document.querySelector('.mail-compose textarea').getBoundingClientRect(); return [b.left + 30, b.top + 12]; })()"));
  check('compose: right click has Paste', !!item(m, 'paste')?.enabled, m.map(i => i.label).join(', '));
  await js("window.confirm = () => true; [...document.querySelectorAll('.mail-compose button')].find(b => b.textContent === 'Discard').click()");

  // ------------------------------------------------ mail: deleting
  const first = await total('bulletins');
  check('bulletins: all are there', first === MANY, first);
  await clickRow(0); await clickRow(1, 'control'); await clickRow(3, 'control');
  await key('Delete');
  check('Ctrl+click and the Delete key: 3 deleted', first - await total('bulletins') === 3, first - await total('bulletins'));
  let n = await total('bulletins');
  await clickRow(0);
  await js("[...document.querySelectorAll('.mail-reader button')].find(b => b.textContent === 'Delete').click()"); await sleep(500);
  await key('Delete');
  check('the Delete button, then the Delete key for the next one', n - await total('bulletins') === 2, n - await total('bulletins'));
  n = await total('bulletins');
  await clickRow(0); await clickRow(9, 'shift');
  check('Shift+click marks no text', (await marked()) === '', S((await marked()).slice(0, 40)));
  await js("[...document.querySelectorAll('.mail-tools button')].find(b => /^Delete/.test(b.textContent)).click()"); await sleep(500);
  check('Shift+click and Delete 10', n - await total('bulletins') === 10, n - await total('bulletins'));
  n = await total('bulletins');
  await clickRow(2, 'control'); await clickRow(6, 'shift'); await key('Delete');
  check('Ctrl+click, then Shift+click: 5 deleted', n - await total('bulletins') === 5, n - await total('bulletins'));
  await shot('bulletins');

  const find = async q => { await js(`(() => { const i = document.querySelector('.mail-tools input[type=search]'); i.value = ${S(q)}; i.dispatchEvent(new Event('input')); })()`); await sleep(500); };
  const tool = re => js(`(() => { const b = [...document.querySelectorAll('.mail-tools button')].find(b => ${re}.test(b.textContent)); b?.click(); return b?.textContent ?? ''; })()`);
  n = await total('bulletins');
  await tool(/^Select all/); await find('Bulletin 12');
  const hits = await count();
  check('a new search after Select all: nothing is marked', (await js("document.querySelectorAll('.mail-item.sel').length")) === 0 && !(await tool(/^Delete/)));
  await sleep(500);
  check('a new search after Select all: nothing is deleted', (await total('bulletins')) === n, n - await total('bulletins'));
  await tool(/^Select all/); await shot('search-select-all');
  const label = await tool(/^Delete/); await sleep(700);
  check('search, Select all, Delete: only what was found', hits > 100 && label === 'Delete ' + hits && n - await total('bulletins') === hits && (await count()) === 0, label + ', deleted ' + (n - await total('bulletins')) + ' of ' + n);
  await find('');
  check('the others are still there', (await total('bulletins')) === n - hits && (await count()) > 0, await total('bulletins'));
  n = await total('bulletins');
  await clickRow(0); await key('A', 'control');
  await shot('select-all');
  let t0 = Date.now();
  await key('Delete'); await until(async () => (await count()) < 2000 && (await total('bulletins')) < n, 15_000);
  check('Ctrl+A and Delete: the whole folder is empty', (await total('bulletins')) === 0, (await total('bulletins')) + ' left, ' + (Date.now() - t0) + ' ms');
  for (let i = 0; i < 3 && await total('bulletins'); i++) { await js("window.packet.mailList('bulletins', '').then(l => window.packet.mailDelete(l.map(x => x.id)))"); }
  await sleep(500);

  await place('deleted');
  await clickRow(0); await clickRow(2, 'shift');
  const back = await js("(() => { const b = [...document.querySelectorAll('.mail-tools button')].find(b => /^Put back/.test(b.textContent)); b?.click(); return !!b; })()"); await sleep(500);
  check('Put back for 3 marked messages', back && (await total('bulletins')) === 3, await total('bulletins'));
  if (!back) { await js("[...document.querySelectorAll('.mail-reader button')].find(b => b.textContent === 'Put back')?.click()"); await sleep(500); }
  check('Put back works', (await total('bulletins')) > 0);
  t0 = Date.now();
  await js("window.asks = []; window.confirm = q => { window.asks.push(q); return true; }; [...document.querySelectorAll('.mail-tools button')].find(b => b.textContent === 'Empty Deleted').click()");
  await until(async () => (await count()) === 0, 15_000);
  check('Empty Deleted: everything is gone in one go', (await total('deleted')) === 0, (await total('deleted')) + ' left, ' + (Date.now() - t0) + ' ms, asked: ' + (await js('window.asks[0]')));

  // ------------------------------------------------ do deleted ones come back, and the BBS list
  await js("document.querySelector('.mail-sync').click()"); await sleep(500);
  await need('Send / Receive is done', () => js("!document.querySelector('.mail-sync').disabled"), 30_000);
  await sleep(300);
  const asked = seen.filter(l => /^R /.test(l));
  check('after Send / Receive only the new bulletin is fetched', S(asked) === S(['R ' + NEW]), asked.slice(0, 5).join(', '));
  await place('list'); await sleep(300);
  await mark('.mail-table td.subj', 'Bulletin ' + NEW);
  check('BBS list: marking a line that is here does not open it', await js("document.querySelector('.mail-main').classList.contains('bbs-list')"));
  await place('list'); await sleep(200);
  await mark('.mail-table td.subj', 'Bulletin ' + (NEW - 10));
  check('BBS list: Ctrl+C', (await copy()) === 'Bulletin ' + (NEW - 10), await clipboard.readText());
  await js("window.packet.mailMark([1], true)"); await sleep(500);
  check('BBS list: still marked after a change in the mail file', (await marked()) === 'Bulletin ' + (NEW - 10), await marked());
  await shot('bbs-list');

  console.log(bad ? `\n${bad} FAILED` : '\nCOPY AND DELETE OK');
  end(bad ? 1 : 0);
});
