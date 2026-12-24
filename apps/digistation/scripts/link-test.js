/**
 * File Name link-test.js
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
 * Purpose : Web links on a computer with no browser.
 *
 * The new-version note on a computer with no web browser: clicking it must open the DigiStation page in a
 * DigiStation window. Run: npx electron scripts/link-test.js   (needs the Internet for the real page)
 * DIGISTATION_NO_BROWSER=1 is set here, so it behaves like a Linux desktop with no browser installed.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-link-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(300); }
  return null;
}
const fail = m => { console.error('LINK FAIL: ' + m); app.exit(1); };

const ver = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
const next = ver.replace(/-.*$/, '').replace(/(\d+)$/, n => String(Number(n) + 1));
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'NA7KR', dataDir: path.join(tmp, 'data'), theme: 'dark', updateCheck: true, profiles: [],
}));
process.env.DIGISTATION_NO_BROWSER = '1';

const server = http.createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ version: next, date: '2026-12-04' })); });
server.listen(0, '127.0.0.1', () => {
  process.env.DIGISTATION_LATEST_URL = `http://127.0.0.1:${server.address().port}/latest.json`;
  require('../dist/main/main.js');
  app.whenReady().then(run).catch(e => fail(e.message));
});

/** The test itself. */
async function run() {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  if (!w) return fail('no main window');
  const js = code => w.webContents.executeJavaScript(code);
  if (!(await waitFor(() => js(`!document.querySelector('#update-note').classList.contains('hidden')`)))) return fail('no new-version note');
  console.log('note shown: ' + (await js(`document.querySelector('#update-note').textContent`)));
  await js(`document.querySelector('#update-note').click()`);
  const page = await waitFor(() => BrowserWindow.getAllWindows().find(x => x !== w && /packet\.na7kr\.radio\/digistation/.test(x.webContents.getURL())), 15000);
  if (!page) return fail('the click opened no DigiStation window');
  const title = await waitFor(() => { const t = page.getTitle(); return /DigiStation — ./.test(t) && t; }, 20000);
  if (!title) return fail('the page did not load: ' + page.webContents.getURL());
  console.log(`opened in a DigiStation window: ${page.webContents.getURL()} — "${title}"`);
  const dl = await page.webContents.executeJavaScript(`[...document.querySelectorAll('a')].filter(a => /\\.(exe|deb)$/.test(a.href)).length`);
  if (!dl) return fail('no download links on the page');
  console.log(`LINK OK — ${dl} download links on the page`);
  app.exit(0);
}
