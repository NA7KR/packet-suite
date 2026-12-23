/**
 * File Name sidebar-test.js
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
 * Purpose : The sidebar in a short window.
 *
 * The sidebar in a short window, with the "new version" note showing: nothing in it is drawn over anything else
 * (the 7PLUS buttons were under the note), the 7PLUS buttons are whole, and the long Digital list scrolls instead.
 * Run: npx electron scripts/sidebar-test.js [folder for screenshots]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('sidebar-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-side-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(250); }
  return null;
}
const fail = m => { console.error('SIDEBAR FAIL: ' + m); app.exit(1); };

fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
}));

require('../dist/main/main.js');

app.whenReady().then(async () => {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  const js = code => w.webContents.executeJavaScript(code);
  await waitFor(() => js(`!!document.querySelector('#open-sstv')?.onclick`));
  // the note as it shows when a new version is out
  await js(`(() => { const a = document.getElementById('update-note'); a.classList.remove('hidden');
    a.innerHTML = '<b>DigiStation 9.9.9 is available</b><br>You have 0.0.1. What\\'s new and download ›'; })()`);
  for (const height of [860, 700, 600]) {
    w.setContentSize(1280, height);
    await sleep(600);
    const r = await js(`(() => {
      const bar = document.querySelector('#sidebar'); bar.scrollTop = bar.scrollHeight;   // on a low window the sidebar scrolls as one: its end
      const box = s => { const e = document.querySelector(s); const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
      const side = box('#sidebar'), note = box('#update-note'), foot = box('.side-foot');
      const parts = { '7PLUS heading': box('#auto7-badge'), 'Open files': box('#decode-files'), 'Encode file': box('#encode-files') };
      const digital = document.querySelectorAll('.side-section')[1].querySelector('.profile-list');
      return { side, note, foot, parts, digital: { ...box('.side-section:nth-of-type(2)'), scrolls: digital.scrollHeight > digital.clientHeight } };
    })()`);
    for (const [name, b] of Object.entries(r.parts)) {
      if (b.bottom > r.note.top + 0.5) return fail(`${height} px: ${name} (bottom ${b.bottom}) runs under the update note (top ${r.note.top})`);
    }
    if (r.note.bottom > r.foot.top + 0.5) return fail(`${height} px: the update note runs under the footer`);
    if (r.foot.bottom > r.side.bottom + 0.5) return fail(`${height} px: the footer is cut off`);
    console.log(`${height} px OK — 7PLUS buttons end at ${Math.round(r.parts['Encode file'].bottom)}, note ${Math.round(r.note.top)}–${Math.round(r.note.bottom)}, footer at ${Math.round(r.foot.top)}; Digital list ${r.digital.scrolls ? 'scrolls' : 'fits'}`);
    if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `sidebar-${height}.png`), (await w.webContents.capturePage()).toPNG()); }
  }
  console.log('SIDEBAR OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
