/**
 * File Name send-toobig-test.js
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
 * Purpose : Send 7PLUS with a file that is too big: the warning, more lines per part, the zip and its pieces.
 *
 * A stand-in BBS keeps what it is sent; the file is put together from that and compared.
 * Run: npx electron scripts/send-toobig-test.js [folder for screenshots]
 */
const { app, BrowserWindow, dialog } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('send-toobig-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-toobig-')), userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
for (const s of ['disable-backgrounding-occluded-windows', 'disable-renderer-backgrounding', 'disable-background-timer-throttling']) app.commandLine.appendSwitch(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = m => { console.error('TOOBIG FAIL: ' + m); app.exit(1); };
process.on('unhandledRejection', e => fail(e.stack || e));
setTimeout(() => fail('timed out'), 90_000).unref();
const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); console.log('ok  ' + what); };
const has = (what, got, re) => { if (!re.test(got)) throw new Error(`${what}: ${got}`); console.log('ok  ' + what); };

const got = [];
const bbs = net.createServer(s => { s.on('error', () => {}); s.on('data', d => got.push(d)); s.write('Welcome\rde N0BBS>\r'); });
bbs.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138, sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, clock: { enabled: false },
    profiles: [{ id: 't', name: 'N0BBS', kind: 'telnet', host: '127.0.0.1', port: bbs.address().port, eol: 'CR', charset: 'latin1', mailAuto: false }],
  }));
  require('../dist/main/main.js');
});

app.whenReady().then(async () => {
  const { decode7plus, parseAllParts } = require('../dist/main/sevenplus.js');
  const data = require('crypto').randomBytes(300_000), file = path.join(tmp, 'photo.jpg'), huge = path.join(tmp, 'huge.bin');
  fs.writeFileSync(file, data);
  fs.writeFileSync(huge, Buffer.alloc(9_000_000));
  let pick = file;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [pick] });
  let win;
  for (let i = 0; i < 100 && !win; i++) { await sleep(100); for (const w of BrowserWindow.getAllWindows()) if (await w.webContents.executeJavaScript("!!document.querySelector('.profile')").catch(() => false)) win = w; }
  if (!win) throw new Error('no window');
  const js = c => win.webContents.executeJavaScript(`(async () => { const w = ms => new Promise(r => setTimeout(r, ms)), d = document.querySelector('#send-dialog'),
    box = n => [...d.querySelectorAll('label, .field')].find(x => x.textContent.startsWith(n))?.querySelector('input, select'), put = (n, v) => { const e = box(n); e.value = v; e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); },
    btn = t => [...d.querySelectorAll('button')].find(b => b.textContent.startsWith(t)), seen = e => !!e?.checkVisibility(); ${c} })()`);
  const shot = async n => { if (!shots) return; await sleep(200); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const open = () => js("[...document.querySelectorAll('.view.active button')].find(b => /Send 7PLUS/.test(b.textContent)).click(); await w(600);");
  await js("document.querySelector('.profile').click(); await w(2000);");
  const state = () => js("return [seen(d.querySelector('.send-fit')), seen(btn('Use ')), seen(btn('Zip it')), btn('Send').disabled]");

  await open();
  await js("put('To', 'W1AW'); put('Lines per part', '60');");
  is('a file that fits: no warning', await state(), [false, false, false, false]);
  has('how much and how long', await js('return d.textContent'), /About \d+ KB to send\. Very roughly .* at 1200 baud/);
  await shot('fits');
  await js("put('Lines per part', '10');");
  is('too big: a warning, two ways out, no Send', await state(), [true, true, true, true]);
  await shot('too-big');
  await js("btn('Use ').click();");
  is('more lines per part: it fits', [await js("return box('Lines per part').value"), ...await state()], ['19', false, false, false, false]);
  await js("put('Lines per part', '10'); btn('Zip it').click(); await w(1500);");
  is('zipped: Send works', await state(), [false, false, false, false]);
  has('zipped: in two files', await js('return d.textContent'), /photo\.jpg.*→ zip in 2 files/);
  is('one or all', await js("return [seen(box('Files to send')), [...box('Files to send').options].map(o => o.textContent), box('Send parts').disabled]"), [true, ['All 2, one after the other', 'Only photo.zip.001', 'Only photo.zip.002'], true]);
  await shot('zipped');
  await js("put('Files to send', '2');");
  is('one of them: parts can be chosen', await js("return box('Send parts').disabled"), false);
  await js("put('Files to send', ''); btn('Send').click();");
  let all = '';
  for (let i = 0; i < 300 && !/photo\.zip\.002 sent/.test(all); i++) { await sleep(100); all = await js("return document.querySelector('.view.active .term').innerText"); }
  await sleep(500);
  const parts = parseAllParts(Buffer.concat(got).toString('latin1').replace(/\xff\xff/g, '\xff').replace(/\r/g, '\n'));
  const files = ['001', '002'].map(x => decode7plus(parts.filter(p => p.header.hdrName.endsWith(x))));
  is('the BBS has both files whole', files.map(f => [f.ok, f.name]), [[true, 'photo.zip.001'], [true, 'photo.zip.002']]);
  const zip = Buffer.concat(files.map(f => f.data)), at = 30 + zip.readUInt16LE(26);
  is('put together: the same picture', zip.subarray(at, at + data.length).equals(data), true);
  fs.writeFileSync(path.join(shots || tmp, 'joined.zip'), zip);

  pick = huge;
  await open();
  is('bigger than 7PLUS can carry: only the zip is offered', await state(), [true, false, true, true]);
  await shot('huge');
  await js("btn('Zip it').click(); await w(1500);");
  has('it zips to one small file', await js('return d.textContent'), /huge\.bin.*→ huge\.zip · /);
  is('… which can be sent', await state(), [false, false, false, false]);
  win.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width: 375, height: 812 }, viewSize: { width: 375, height: 812 }, deviceScaleFactor: 1, viewPosition: { x: 0, y: 0 }, scale: 1 });
  pick = file; await js('d.close()'); await open(); await js("put('Lines per part', '10');");
  is('on a phone nothing sticks out', await js('return d.scrollWidth <= d.clientWidth'), true);
  await shot('phone');
  console.log('TOOBIG OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
