/**
 * File Name web-layout-test.js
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
 * Purpose : The web interface's layout.
 *
 * The web interface in a browser window, at the sizes it is used at: the sidebar's modes can be reached, the FT8
 * screen's Log QSO box is in sight, nothing runs off the side, and the theme is the one set in Settings.
 * Run: npx electron scripts/web-layout-test.js [folder for screenshots]
 */
const { app, BrowserWindow, nativeTheme, session } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('web-layout-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-web-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const PORT = 18090, base = `http://127.0.0.1:${PORT}`;
const pass = crypto.randomBytes(12).toString('hex'), salt = crypto.randomBytes(16);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
  web: { enabled: true, port: PORT, bindAll: false, username: 'N0CALL', passwordSalt: salt.toString('hex'), passwordHash: crypto.scryptSync(pass, salt, 32).toString('hex') },
}));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = m => { console.error('WEB LAYOUT FAIL: ' + m); app.exit(1); };
const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); console.log('ok  ' + what); };
process.env.DIGISTATION_NO_DOWNLOADS = '1';   // the FT8 screen would fetch the FCC's list
require('../dist/main/main.js');
app.whenReady().then(run).catch(e => fail(e.stack || e));

/** The test itself. */
async function run() {
  let r;
  for (let i = 0; i < 100 && !r; i++) { r = await fetch(base + '/login').catch(() => null); if (!r) await sleep(200); }
  r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ user: 'N0CALL', pass }).toString() });
  const [name, value] = (r.headers.get('set-cookie') || '').split(';')[0].split('=');
  const ses = session.fromPartition('web-layout');
  await ses.cookies.set({ url: base, name, value });
  const w = new BrowserWindow({ width: 1280, height: 820, useContentSize: true, webPreferences: { session: ses } });
  const js = code => w.webContents.executeJavaScript(`(async () => { const w = ms => new Promise(r => setTimeout(r, ms)); ${code} })()`);
  const shot = async n => { if (shots) { await sleep(300); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, n + '.png'), (await w.webContents.capturePage()).toPNG()); } };
  const size = async (x, y) => { w.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width: x, height: y }, viewSize: { width: x, height: y }, deviceScaleFactor: 1, viewPosition: { x: 0, y: 0 }, scale: 1 }); await sleep(400); };
  const load = async () => { await w.loadURL(base + '/'); await sleep(1200); };
  const bg = () => js("return getComputedStyle(document.body).backgroundColor");

  // rows as the FT8 screen makes them: a call to us, the station we work, one not worked yet, one worked
  const rows = () => js(`document.querySelector('#open-ft8').click(); await w(400); const l = document.querySelector('.ft8-view.active .ft8-list');
    const row = (c, m) => '<div class="ft8-row ' + c + '"><span>120000</span><span>-10</span><span>0.1</span><span>1500</span><span class="msg">' + m + '</span><span class="b4 yes">✓</span><span class="b4 no">✗</span><span class="b4 conf">✓</span><span class="b4 na col-cty">–</span><span class="b4 yes">✓</span><span class="ctry"><span class="lotw">LoTW</span><span class="name">United States</span><span class="dist"> [900mi]</span></span></div>';
    l.innerHTML = row('cq dx-new', 'CQ W1AW FN31') + row('me dx-new', 'N0CALL W1AW FN31') + row('me qso dx-done', 'K1ABC W1AW -12') + row('me doubtful', 'N0CALL K1ABC R-08') + row('cq dx-done', 'CQ K1ABC FN42');
    return [...l.querySelectorAll('.ft8-row.me')].map(e => { const s = getComputedStyle(e); return s.color + ' on ' + s.backgroundColor; });`);

  // the theme is the app's, whatever the browser's own is
  nativeTheme.themeSource = 'light';
  await load();
  is('Tune and the level slider are answered', await js("await packet.setTxGain(0.2); await packet.tune(false); const said = new Promise(r => packet.onRadio(e => { if (e.type === 'notice') r(e.text); })); await packet.tune(true); return Promise.race([said, w(3000)])"), 'Tune needs radio control (Settings → Radio).');
  is('dark in Settings, a light browser: dark', await bg(), 'rgb(11, 17, 32)');
  await js(`const s = await packet.getSettings(); await packet.saveSettings({ ...s, theme: 'light' });`);
  nativeTheme.themeSource = 'dark';
  await sleep(500);
  is('saving settings keeps the browser connected', await js("return (await packet.getSettings()).theme"), 'light');
  await load();
  is('light in Settings, a dark browser: light', await bg(), 'rgb(241, 245, 249)');
  is('light: calls to us are dark red', (await rows()).every(c => c.startsWith('rgb(185, 28, 28) on ') && !c.endsWith('rgb(255, 255, 255)')), true);
  await shot('rows-light');
  await js(`const s = await packet.getSettings(); await packet.saveSettings({ ...s, theme: 'dark' });`);
  await load();
  is('dark: calls to us are red on white', await rows(), Array(3).fill('rgb(200, 0, 0) on rgb(255, 255, 255)'));
  await shot('rows-dark');

  for (const [n, x, y] of [['phone', 375, 812], ['phone-sideways', 812, 375], ['small-laptop', 1024, 600], ['laptop', 1280, 720]]) {
    await size(x, y);
    is(`${n}: size`, await js('return [innerWidth, innerHeight]'), [x, y]);
    const last = await js(`document.body.classList.add('nav-open'); const e = document.querySelector('#open-wefax'), bar = document.querySelector('#sidebar'); e.scrollIntoView({ block: 'center' }); await w(300);
      const b = e.getBoundingClientRect(), hit = document.elementFromPoint(b.left + 30, b.top + b.height / 2); const ok = !!hit && e.contains(hit); bar.scrollTop = 0; return ok;`);
    is(`${n}: the last of the modes can be picked`, last, true);
    await shot(`${n}-menu`);
    const log = await js(`document.querySelector('#open-ft8').click(); document.body.classList.remove('nav-open'); await w(400);
      const c = document.querySelector('.ft8-view.active .tx-log'); c.innerHTML = '<div>QSO with W1AW (FN31) complete · sent -10 · rcvd -12</div><div class="row"><button class="primary">Log QSO</button><button class="ghost">Discard</button></div>'; if (!c.open) c.show(); await w(200);
      const q = c.querySelector('button'), b = q.getBoundingClientRect(); return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === q;`);
    is(`${n}: Log QSO is in sight`, log, true);
    const heads = await js(`const h = document.querySelectorAll('.ft8-view.active .ft8-head span'); return h[4].getBoundingClientRect().left + 55 <= h[5].getBoundingClientRect().left;`);
    is(`${n}: the list's headings are apart`, heads, true);
    await shot(`${n}-log`);
    const list = await js(`const l = document.querySelector('.ft8-view.active .ft8-list'); l.scrollIntoView({ block: 'nearest' }); await w(200); const b = l.getBoundingClientRect(); document.querySelector('.ft8-view.active').scrollTop = 0; return Math.min(b.bottom, innerHeight) - Math.max(b.top, 0) >= 70;`);
    is(`${n}: the decodes can be read`, list, true);
    const wide = await js(`document.querySelector('#open-freedv').click(); document.body.classList.remove('nav-open'); await w(400); const v = document.querySelector('.freedv-view.active');
      return [...v.querySelectorAll('.freedv-row, .freedv-row *')].filter(e => e.getBoundingClientRect().right > innerWidth).length;`);
    is(`${n}: the Voice screen fits`, wide, 0);
    await shot(`${n}-voice`);
    const set = await js(`document.querySelector('#open-settings').click(); const d = document.querySelector('#settings-dialog'); for (let i = 0; i < 100 && !d.open; i++) await w(50); await w(300);
      const pick = d.querySelector('.set-pick'), bad = []; for (const o of pick.options) { pick.value = o.value; pick.dispatchEvent(new Event('change')); await w(20); if ([...d.querySelectorAll('*')].some(e => e.getBoundingClientRect().right > innerWidth + 1)) bad.push(o.value); }
      const b = d.querySelector('button[type=submit]').getBoundingClientRect(); if (b.bottom > innerHeight) bad.push('Save'); pick.value = 'radio'; pick.dispatchEvent(new Event('change')); return [pick.options.length, bad];`);
    is(`${n}: every page of Settings fits, without Remote access`, set, [11, []]);
    await shot(`${n}-settings`);
    await js("document.querySelector('#settings-dialog').close()");
  }
  console.log('WEB LAYOUT OK');
  app.exit(0);
}
