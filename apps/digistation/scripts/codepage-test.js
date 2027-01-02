/**
 * File Name codepage-test.js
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
 * Purpose : DOS line drawings in the mail reader and the terminal.
 *
 * The real app with one bulletin in the mail file and a small BBS in this script. The end code is 1 if a check failed.
 *
 *   npx electron scripts/codepage-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const PORT = 16417;
const shots = process.argv.slice(2).find(a => !a.startsWith('-') && !a.endsWith('.js'));
if (shots) fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-codepage-'));
const userData = path.join(tmp, 'userData'), dataDir = path.join(tmp, 'data');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir, theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false,
  profiles: [{ id: 'k', name: 'N0BBS', kind: 'telnet', host: '127.0.0.1', port: PORT, eol: 'CR', charset: 'cp437', mailAuto: false }],
}));
const DRAWING = ['   \xda\xc4\xc4\xc4\xc4\xc2\xc4\xc4\xc4\xc4\xbf', '   \xb3 R1 \xb3 Q3 \xb3', '   \xb3    \xc3\xc4\xc4\xc4\xc4\xb4', '   \xb3 C1 \xb3 D2 \xb3', '   \xc0\xc4\xc4\xc4\xc4\xc1\xc4\xc4\xc4\xc4\xd9'];
const { MailStore } = require('../dist/main/mailfile.js');
const store = new MailStore(() => path.join(dataDir, 'Mail'), () => 'N0CALL');
store.addAll('k', [{ num: 1, type: 'B', from: 'N0CAL', to: 'TECH', at: 'WW', subject: 'Simple PSU', date: Date.UTC(2026, 0, 1), text: '(8 Bit ASCII graphics use code page 437 or 850, Terminal Font)\n\n' + DRAWING.join('\n') + '\n', compressed: false }]);
store.close();
net.createServer(s => { s.on('error', () => {}); s.write(Buffer.from('Welcome\r\n' + DRAWING.join('\r\n') + '\r\nde N0BBS>\r\n', 'latin1')); }).listen(PORT, '127.0.0.1');

process.env.DIGISTATION_NO_DOWNLOADS = '1';
require('../dist/main/main.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0;
const crash = e => { console.error('STOPPED:', e?.stack || e); app.exit(1); };
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);
setTimeout(() => crash('timed out'), 50_000).unref();
const check = (what, ok, more = '') => { if (!ok) bad++; console.log((ok ? 'OK    ' : 'FAIL  ') + what + (more ? '  [' + more + ']' : '')); };
const need = async (what, cond) => { for (const t = Date.now() + 10_000; Date.now() < t; await sleep(50)) if (await cond()) return; throw new Error('not seen: ' + what); };

app.whenReady().then(async () => {
  await need('the window', () => BrowserWindow.getAllWindows().length > 0);
  const win = BrowserWindow.getAllWindows()[0], wc = win.webContents;
  win.setContentSize(1280, 800); win.show();
  const js = code => wc.executeJavaScript(code);
  const shot = async name => { if (shots) { await sleep(300); fs.writeFileSync(path.join(shots, name + '.png'), (await wc.capturePage()).toPNG()); } };
  const press = text => js(`(() => { const b = [...document.querySelectorAll('button, .profile, .mail-item, [role=button], .mail-folder, li, a')].filter(x => x.offsetParent && x.textContent.includes(${JSON.stringify(text)})).pop(); if (!b) return false; b.click(); return true; })()`);
  const line = '┌────┬────┐';

  await need('the connection', () => js(`!!document.querySelector('.profile')`));
  await js(`(() => { const p = document.querySelector('.profile'); p.click(); p.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); })()`);
  await need('the terminal text', () => js(`(document.querySelector('.term')?.textContent ?? '').includes('de N0BBS')`));
  check('terminal: the drawing has lines', await js(`document.querySelector('.term').textContent.includes('${line}')`));
  await shot('terminal');

  await need('Mail', () => press('Mail'));
  await need('Bulletins', () => press('Bulletins'));
  await need('the bulletin', () => press('Simple PSU'));
  await need('the text', () => js(`!!document.querySelector('.mail-reader pre')`));
  const pre = () => js(`document.querySelector('.mail-reader pre').textContent`);
  check('mail: the drawing has lines by itself', (await pre()).includes(line));
  check('mail: says which character set it took', (await js(`document.querySelector('.mail-who select').selectedOptions[0].textContent`)) === 'Auto: CP437');
  check('mail: letters and lines are equally wide', await js(`(() => { const c = document.createElement('canvas').getContext('2d'); c.font = getComputedStyle(document.querySelector('.mail-reader pre')).font; const w = [...'M─│┌┘┼'].map(x => c.measureText(x).width); return w.every(x => Math.abs(x - w[0]) < 0.05); })()`));
  await shot('mail');
  await js(`(() => { const s = document.querySelector('.mail-who select'); s.value = 'latin1'; s.dispatchEvent(new Event('change')); })()`);
  check('mail: another character set can be chosen', (await pre()).includes('ÚÄÄÄÄÂ'));
  console.log(bad ? bad + ' FAILED' : 'ALL OK');
  app.exit(bad ? 1 : 0);
});
