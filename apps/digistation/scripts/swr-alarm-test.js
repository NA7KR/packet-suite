/**
 * File Name swr-alarm-test.js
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
 * Purpose : The SWR alarm.
 *
 * SWR alarm check in the real app: a stand-in rigctld reads SWR 3.5 while DigiStation transmits RTTY
 * (no radio), the alarm sounds on the default output at low volume and lights a Blynclight if one is on USB.
 *
 * Run: npm run build && npx electron scripts/swr-alarm-test.js [folder for screenshots]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('swr-alarm-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-alarm-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(50); }
  return null;
}
const fail = m => { console.error('SWR ALARM FAIL: ' + m); app.exit(1); };

const rig = { ptt: 0, swr: '3.50' };
const rigctld = net.createServer(s => {
  s.on('error', () => undefined);
  s.on('data', d => {
    for (const q of d.toString().split('\n').filter(Boolean)) {
      if (q === 'l SWR') s.write(rig.swr + '\n');
      else if (q === 'f') s.write('14074000\n');
      else { if (/^T /.test(q)) rig.ptt = Number(q[2]); s.write('RPRT 0\n'); }
    }
  });
});
rigctld.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
    sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
    rig: { kind: 'hamlib', host: '127.0.0.1', port: rigctld.address().port }, swr: { source: 'rig', limit: 2.5 },
    swrAlarm: { sound: true, tone: 'beep', volume: 15, light: true, color: '#ff0000', flash: 'fast', tune: 0 },
  }));
  require('../dist/main/main.js');
  app.whenReady().then(run).catch(e => fail(e.stack || e));
});

/** The test itself. */
async function run() {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 820);
  const js = code => w.webContents.executeJavaScript(code);
  const shot = async name => { if (shots) { await sleep(300); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name + '.png'), (await w.webContents.capturePage()).toPNG()); } };
  const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ': ' + JSON.stringify(got) + ', not ' + JSON.stringify(want)); console.log('OK  ' + what); };
  const chip = () => js("(() => { const e = document.querySelector('#swr'); return e.hidden ? '' : e.textContent + (e.classList.contains('alarm') ? ' alarm' : ''); })()");
  const see = async (what, want) => { let got; await waitFor(async () => (got = await chip()) === want, 8000); is(what, got, want); };
  await waitFor(() => js("!!document.querySelector('#open-freedv')?.onclick"));
  const toasts = () => js("[...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ')");

  // Test button, as in Settings: green, steady, 1.5 s
  const t = await js("packet.alarmTest({ sound: true, volume: 15, light: true, color: '#00ff00', flash: 'steady' })");
  console.log('    test result: ' + JSON.stringify(t));
  if (!t.sound) throw new Error('no sound: ' + JSON.stringify(t));
  is('Test: no sound or light error', [t.error ?? '', !!t.light], ['', !!t.light]);
  console.log(t.light ? 'OK  light found: ' + t.light : '--  no Blynclight on USB: the light was not tried');
  await sleep(4500);

  // a transmission with SWR 3.5: alarm after the warning, silence by clicking the chip, again next time
  await js("packet.rttyStart().then(() => packet.rttySend('TEST TEST TEST TEST TEST TEST TEST TEST DE N0CALL N0CALL N0CALL N0CALL'))");
  await see('SWR high: the alarm sounds', 'SWR 3.50 · 🔔 alarm');
  await shot('swr-alarm');
  await sleep(2000);
  await js("document.querySelector('#swr').click()");
  await see('clicked: silenced for this transmission', 'SWR 3.50');
  await js('packet.rttyAbort()');
  await see('gone in receive', '');
  rig.swr = '1.30';
  await js("packet.rttySend('TEST TEST TEST TEST TEST TEST DE N0CALL')");
  await see('next transmission, SWR fine: no alarm', 'SWR 1.30');
  rig.swr = '3.50';
  await see('SWR goes high: alarm again', 'SWR 3.50 · 🔔 alarm');
  rig.swr = '1.40';
  await see('SWR drops: alarm stops', 'SWR 1.40');
  await js('packet.rttyAbort()');
  await see('receive', '');
  await js('packet.rttyStop()');
  const tt = await toasts();
  if (/SWR alarm:/.test(tt)) throw new Error('alarm error: ' + tt);

  // the settings
  await js("document.querySelector('#open-settings').click()");
  await sleep(800);
  await js("[...document.querySelectorAll('#settings-dialog .tab-btn')].find(b => b.textContent === 'Radio').click()");
  await sleep(500);
  is('Settings shows the SWR alarm', await js("[...document.querySelectorAll('#settings-dialog .section-title')].some(x => x.textContent === 'SWR alarm')"), true);
  await js("[...document.querySelectorAll('#settings-dialog .section-title')].find(x => x.textContent === 'SWR alarm').scrollIntoView()");
  await shot('settings-alarm');
  console.log('SWR ALARM OK');
  app.exit(0);
}
process.on('unhandledRejection', e => fail(e.stack || e));
