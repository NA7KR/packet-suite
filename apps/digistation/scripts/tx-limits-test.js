/**
 * File Name tx-limits-test.js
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
 * Purpose : The two limits on calling, in Settings.
 *
 * The two limits on calling in Settings → Digital modes: 10 calls and 60 minutes at first (an old watchdog time is
 * not taken over), a change is kept, 0 is kept as "no limit", and a box left empty means the usual limit.
 * Run: npx electron scripts/tx-limits-test.js [folder for screenshots]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('tx-limits-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-limits-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); }
  return null;
}
const fail = m => { console.error('TX LIMITS FAIL: ' + m); app.exit(1); };
const file = path.join(userData, 'settings.json');
fs.writeFileSync(file, JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [], ft8: { depth: 3, myGrid: 'CN84', watchdogMin: 6 },
}));

require('../dist/main/main.js');

app.whenReady().then(async () => {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  const js = code => w.webContents.executeJavaScript(code);
  await waitFor(() => js(`!!document.querySelector('#open-settings')?.onclick`));
  const box = text => `[...document.querySelectorAll('#settings-dialog label')].find(l => l.textContent.includes(${JSON.stringify(text)})).querySelector('input')`;
  const calls = box('Stop after calls without an answer'), mins = box('Auto: stop after minutes without an answer');
  /** Opens Settings on Digital modes and gives what the two boxes show. */
  const open = async () => {
    await js(`document.querySelector('#open-settings').click()`);
    await waitFor(() => js(`!!document.querySelector('#settings-dialog[open] .tab-btn')`));
    await js(`[...document.querySelectorAll('#settings-dialog .tab-btn')].find(b => b.textContent === 'Digital modes').click()`);
    return js(`[${calls}.value, ${mins}.value].join('/')`);
  };
  /** Fills in the two boxes, saves, and gives what is in the settings file. */
  const save = async (c, m) => {
    await js(`${calls}.value = '${c}'; ${mins}.value = '${m}'; document.querySelector('#settings-dialog button[type=submit].primary').click()`);
    if (!await waitFor(() => js(`!document.querySelector('#settings-dialog').open`))) return 'the window stayed open';
    await sleep(300);
    const f = JSON.parse(fs.readFileSync(file, 'utf8')).ft8;
    return `${f.stopCalls}/${f.autoStopMin}`;
  };
  /** Compares, and ends the test when they differ. */
  const same = (what, got, want) => { if (got !== want) throw new Error(`${what}: ${got}, not ${want}`); console.log(`${what}: ${got} OK`); };
  same('at first', await open(), '10/60');
  if (shots) {
    await js(`${calls}.scrollIntoView({ block: 'center' })`);
    await sleep(400);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, 'tx-limits.png'), (await w.webContents.capturePage()).toPNG());
  }
  same('changed', await save('15', '90'), '15/90');
  same('opened again', await open(), '15/90');
  same('no limit', await save('0', '0'), '0/0');
  same('opened again', await open(), '0/0');
  same('left empty', await save('', ''), '10/60');
  console.log('TX LIMITS OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
