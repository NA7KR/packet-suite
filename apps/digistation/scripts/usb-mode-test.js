/**
 * File Name usb-mode-test.js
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
 * Purpose : USB chosen as the radio mode stays USB: nothing switches the radio to Data.
 *
 * The real app with a pretend radio behind Hamlib. Every way to choose USB, and all that can move the radio after it:
 * the keyboard screens' own choice while they run, Settings, DX cluster spots, an older window or phone.
 * Run: npx electron scripts/usb-mode-test.js
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-usb-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(50); }
  return null;
}
const fail = m => { console.error(`USB MODE FAIL: ${m}`); app.exit(1); };

const radio = { hz: 14_070_000, mode: 'USB' };
const rigctld = net.createServer(s => {
  let buf = '';
  s.on('error', () => undefined);
  s.on('data', d => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const w = buf.slice(0, i).trim().split(' '); buf = buf.slice(i + 1);
      if (w[0] === 'f') { s.write(`${radio.hz}\n`); continue; }
      if (w[0] === 'F') radio.hz = Number(w[1]);
      if (w[0] === 'M') radio.mode = w[1];
      s.write('RPRT 0\n');
    }
  });
});

let core;
rigctld.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138, country: 'US',
    sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
    rig: { kind: 'hamlib', host: '127.0.0.1', port: rigctld.address().port, mode: 'DATA', qsy: true },
    ft8: { depth: 3, dialHz: 14074000, mode: 'FT8', saveWav: false, dataAuto: false },
  }));
  process.env.DIGISTATION_NO_DOWNLOADS = '1';
  const { Core } = require('../dist/main/core.js'), get = Core.prototype.getSettings;
  Core.prototype.getSettings = function () { core = this; return get.call(this); };
  require('../dist/main/main.js');
  app.whenReady().then(run).catch(e => fail(e.stack || e));
});

/** The test itself. */
async function run() {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 820);
  w.webContents.setBackgroundThrottling(false);
  const js = code => w.webContents.executeJavaScript(code);
  const bad = [];
  const is = (what, got, want) => { if (JSON.stringify(got) === JSON.stringify(want)) { console.log('OK  ' + what); return; } console.log(`BAD ${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); bad.push(what); };
  /** The radio gets to this mode and is still in it a little later. */
  const mode = async (what, want) => { await waitFor(() => radio.mode === want, 2500); await sleep(400); is(what, radio.mode, want); };
  const press = text => js(`[...document.querySelectorAll('.view.active button')].find(b => b.textContent === '${text}').click()`);
  const pick = (has, value) => js(`(() => { const s = [...document.querySelectorAll('.view.active .ft8-bar select')].find(x => x.title.startsWith('${has}')); s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`);
  /** Tunes to a DX cluster spot. */
  const spot = async (freqKHz, m) => { const r = await core.tune({ freqKHz, mode: m }); if (!r.ok) throw new Error(r.error); await sleep(100); return r.note; };
  /** Opens Settings, changes something in it and saves. */
  const settingsSave = async change => {
    await js("document.querySelector('#open-settings').click()");
    await waitFor(() => js("document.querySelector('#settings-dialog').open && !!document.querySelector('#settings-dialog .actions .primary')"));
    if (change) await js(change);
    await js("document.querySelector('#settings-dialog .actions .primary').click()");
    await waitFor(() => js("!document.querySelector('#settings-dialog').open"));
    await sleep(300);
  };
  const PSK = 'Radio mode set when PSK', RTTY = 'Radio mode set when RTTY';
  await waitFor(() => js("!!document.querySelector('#open-psk')?.onclick"));

  await js("document.querySelector('#open-psk').click()");
  await waitFor(() => core.rttyStatus().running || js("!!document.querySelector('.view.active .rtty-txrow')"));
  await sleep(500);
  if (!core.rttyStatus().running) await press('Start');
  await waitFor(() => core.rttyStatus().running);
  await mode('PSK starts on USB', 'USB');
  await pick(PSK, 'DATA');
  await mode('PSK running, Data chosen', 'PKTUSB');
  await pick(PSK, 'USB');
  await mode('PSK running, USB chosen again', 'USB');

  radio.mode = 'CW';
  await spot(14070.5, 'PSK31');
  await mode('a PSK31 spot, with USB chosen for PSK', 'USB');
  radio.mode = 'CW';
  await spot(7171, 'SSTV');
  await mode('an SSTV spot on 40 m is on LSB, as the SSTV screen has it', 'LSB');
  await pick(PSK, 'leave');
  await sleep(200); radio.mode = 'CW';
  await spot(14070.5, 'PSK31');
  await mode('a PSK31 spot, with Leave the radio chosen', 'CW');

  // the main window's copy of the settings is from before: Save must not bring the old choice back
  await pick(PSK, 'DATA'); await sleep(200);
  await settingsSave();
  await pick(PSK, 'USB'); await sleep(200);
  await settingsSave();
  is('USB for PSK is still chosen after Save in Settings', core.getSettings().rtty?.pskSideband, 'USB');

  await js("document.querySelector('#open-rtty').click()"); await sleep(500);
  await pick(RTTY, 'DATA');
  await mode('RTTY running, Data chosen', 'PKTUSB');
  await pick(RTTY, 'USB');
  await mode('RTTY running, USB chosen', 'USB');

  // Transmit mode: DATA until USB is chosen in Settings
  await js("document.querySelector('#open-ft8').click()"); await sleep(500);
  if (!core.ft8Status().running) await press('Start');
  await waitFor(() => core.ft8Status().running);
  await mode('FT8 starts on Data, as set', 'PKTUSB');
  const old = core.getSettings();
  await settingsSave("(() => { const s = [...document.querySelectorAll('#settings-dialog select')].find(x => [...x.options].map(o => o.value).join() === 'DATA,USB'); s.value = 'USB'; s.dispatchEvent(new Event('change')); })()");
  is('Transmit mode USB is saved', core.getSettings().rig.mode, 'USB');
  await mode('FT8 running, Transmit mode USB chosen', 'USB');
  await spot(14074.9, 'FT8');
  await mode('an FT8 spot on the usual dial, with Transmit mode USB', 'USB');
  const note = await spot(14090, 'FT8');
  await mode('an FT8 spot elsewhere, with Transmit mode USB', 'USB');
  is('and it says so', note, '14088.5 kHz FT8 (USB)');
  await core.rigTune({ dialHz: 7074000, mode: old.rig.mode });
  await mode('a phone or browser that still has the old Transmit mode', 'USB');

  if (bad.length) { fail(bad.length + ' wrong: ' + bad.join('; ')); return; }
  console.log('USB MODE OK');
  app.exit(0);
}
