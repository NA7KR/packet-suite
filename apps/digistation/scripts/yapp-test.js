/**
 * File Name yapp-test.js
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
 * Purpose : YAPP against a real BBS.
 *
 * YAPP against a real FBB-NG BBS, through the real app over telnet: YD a file (received
 * automatically into Downloads) and YU it back (the ⇡ YAPP send).
 *   DS_YAPP_BBS=host:port:call:password DS_YAPP_FILE=/public/x.bin DS_YAPP_LOCAL=<same file here>
 *   npx electron scripts/yapp-test.js [screenshot folder]
 * Prints UPLOADED=<name> so the caller can check the BBS's copy.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const shots = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('yapp-test.js')) || os.tmpdir());
const [host, port, call, pw] = (process.env.DS_YAPP_BBS || '').split(':');
const remote = process.env.DS_YAPP_FILE, local = process.env.DS_YAPP_LOCAL;
if (!host || !remote || !local) { console.error('set DS_YAPP_BBS, DS_YAPP_FILE and DS_YAPP_LOCAL'); process.exit(2); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-yapp-'));
const userData = path.join(tmp, 'userData'), dataDir = path.join(tmp, 'data');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: call, dataDir, theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false,
  profiles: [{ id: 'b', name: `${call} BBS`, kind: 'telnet', host, port: Number(port), loginUser: call, loginPassPlain: pw, eol: 'CR', charset: 'latin1' }],
}));
require('../dist/main/main.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = m => { console.error('YAPP FAIL: ' + m); app.exit(1); };
process.on('uncaughtException', e => fail(e.stack || String(e)));
setTimeout(() => fail('timed out'), 240_000).unref();
const waitFor = async (cond, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await cond()) return true; return false; };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  const js = code => win.webContents.executeJavaScript(code);
  const term = () => js(`document.querySelector('.view.active .term')?.innerText ?? ''`);
  const type = text => js(`(() => { const v = document.querySelector('.view.active'); const t = v.querySelector('textarea'); t.value = ${JSON.stringify(text)}; v.querySelector('.inputbar .primary').click(); })()`);
  await waitFor(() => js(`!!document.querySelector('.profile')`));
  await js(`document.querySelector('.profile').click()`);
  if (!(await waitFor(async () => />\s*$/.test((await term()).trimEnd() + ' ') || /BBS >/.test(await term())))) return fail('no BBS prompt: ' + (await term()).slice(-300));
  await sleep(800);

  // download: the BBS starts YAPP, DigiStation takes it into Downloads
  const want = fs.readFileSync(local);
  const t0 = Date.now();
  await type('YD ' + remote);
  const dl = path.join(dataDir, 'Downloads', path.basename(remote));
  if (!(await waitFor(() => fs.existsSync(dl) && fs.statSync(dl).size === want.length, 120000))) return fail('download did not arrive: ' + (await term()).slice(-400));
  if (!fs.readFileSync(dl).equals(want)) return fail('downloaded file differs');
  if (!(await waitFor(async () => /YAPP received/.test(await term()) && /transfer complete/i.test(await term())))) return fail('no completion lines: ' + (await term()).slice(-400));
  console.log(`YD OK — ${path.basename(remote)}, ${want.length} bytes in ${((Date.now() - t0) / 1000).toFixed(1)} s, identical; ` + (await term()).split('\n').filter(l => /YAPP received/.test(l)).pop().trim());
  try { fs.writeFileSync(path.join(shots, 'yapp.png'), (await win.webContents.capturePage()).toPNG()); } catch { /* */ }

  // upload: YU on the BBS, then ⇡ YAPP
  const up = path.join(tmp, 'up-' + crypto.randomBytes(2).toString('hex') + '.bin');
  fs.writeFileSync(up, want.subarray(0, Math.min(want.length, 400000)));
  await type('YU');
  await sleep(700);
  const id = await js(`window.packet.listSessions().then(l => l[0].info.id)`);
  await js(`window.packet.sendYapp(${JSON.stringify(id)}, ${JSON.stringify(up)})`);
  if (!(await waitFor(async () => /YAPP sent|YAPP send of/.test(await term()), 120000))) return fail('upload did not finish: ' + (await term()).slice(-400));
  const t = await term();
  if (!/✔ YAPP sent/.test(t)) return fail('upload failed: ' + t.slice(-400));
  if (!(await waitFor(async () => new RegExp(path.basename(up) + ' received').test(await term()), 15000))) return fail('BBS did not confirm: ' + (await term()).slice(-300));
  console.log(`YU OK — ${path.basename(up)}, ${fs.statSync(up).size} bytes; BBS: ` + (await term()).split('\n').filter(l => / received, /.test(l)).pop().trim());
  console.log('UPLOADED=' + path.basename(up));
  console.log('UPSHA=' + crypto.createHash('sha256').update(fs.readFileSync(up)).digest('hex'));
  await type('B');
  await sleep(800);
  console.log('YAPP OK');
  app.exit(0);
});
