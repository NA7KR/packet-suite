/**
 * File Name radio-share-test.js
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
 * Purpose : Radio sharing and the SWR meter.
 *
 * The SWR meter and radio sharing in the real app, with a simulated FTDX10 in place of the COM port, a stand-in for HRD
 * and one for rigctld. Ends by closing DigiStation while HRD has the radio keyed: it must be put back to receive.
 * Run: npx electron scripts/radio-share-test.js [folder for screenshots]
 */
const { app, BrowserWindow } = require('electron');
const { EventEmitter } = require('events');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('radio-share-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-share-'));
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
const fail = m => { console.error('RADIO SHARE FAIL: ' + m); app.exit(1); };

// the radio, behind the serialport module
const radio = { tx: false, rm6: 39, log: [], open: false };
/** Stands in for the serial port, with a radio behind it. */
class SimPort extends EventEmitter {
  /** The ports to choose from. */
  static async list() { return [{ path: 'COM91', friendlyName: 'CP2105: Enhanced COM Port (COM91)' }, { path: 'COM92', friendlyName: 'CP2105: Standard COM Port (COM92)' }]; }
  isOpen = false;
  /** Opens it. */
  open(cb) { this.isOpen = radio.open = true; setImmediate(cb, null); }
  /** Sets its control lines: nothing to do. */
  set(_o, cb) { setImmediate(cb, null); }
  /** Everything is sent at once. */
  drain(cb) { setImmediate(cb, null); }
  /** Closes it. */
  close(cb) { this.isOpen = radio.open = false; setImmediate(() => { cb?.(null); this.emit('close'); }); }
  /** Answers a CAT command as the radio would. */
  write(b, cb) {
    for (const c of b.toString('latin1').match(/[^;]*;/g) ?? []) {
      radio.log.push(c);
      const a = c === 'TX;' ? `TX${radio.tx ? 1 : 0};` : c === 'RM6;' ? `RM6${String(radio.rm6).padStart(3, '0')}000;` : c === 'FA;' ? 'FA014074000;' : null;
      if (c === 'TX1;') radio.tx = true;
      if (c === 'TX0;') radio.tx = false;
      if (a) setTimeout(() => this.emit('data', Buffer.from(a)), 5);
    }
    setImmediate(cb, null);
  }
}
const real = require('serialport');
require.cache[require.resolve('serialport')].exports = { ...real, SerialPort: SimPort };

// rigctld for DigiStation's own keying
const rig = { ptt: 0, swr: '1.80', asked: 0, askedInRx: 0 };
const rigctld = net.createServer(s => {
  s.on('error', () => undefined);
  s.on('data', d => {
    for (const q of d.toString().split('\n').filter(Boolean)) {
      if (q === 'l SWR') { rig.asked++; if (!rig.ptt) rig.askedInRx++; s.write(rig.swr + '\n'); }
      else if (q === 'f') s.write('14074000\n');
      else { if (/^T /.test(q)) rig.ptt = Number(q[2]); s.write('RPRT 0\n'); }
    }
  });
});

let hrdPort = 0, hrdKeyed = false;
process.on('exit', () => {
  if (!hrdKeyed) return;
  const ok = !radio.tx && !radio.open;
  console.log(ok ? 'OK  closed while HRD had it keyed: back to receive, port closed\nRADIO SHARE OK' : 'RADIO SHARE FAIL: the radio was left keyed');
  if (!ok) process.exitCode = 1;
});
const free = net.createServer().listen(0, '127.0.0.1', () => {
  hrdPort = free.address().port;
  free.close(() => rigctld.listen(0, '127.0.0.1', () => {
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
      mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
      sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
      rig: { kind: 'hamlib', host: '127.0.0.1', port: rigctld.address().port }, swr: { source: 'rig' },
    }));
    require('../dist/main/main.js');
    app.whenReady().then(run).catch(e => fail(e.stack || e));
  }));
});

/** The test itself. */
async function run() {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 820);
  const js = code => w.webContents.executeJavaScript(code);
  const shot = async name => { if (shots) { await sleep(300); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name + '.png'), (await w.webContents.capturePage()).toPNG()); } };
  const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(what + ': ' + JSON.stringify(got) + ', not ' + JSON.stringify(want)); console.log('OK  ' + what); };
  const chip = () => js("(() => { const e = document.querySelector('#swr'); return e.hidden ? '' : e.textContent + (e.classList.contains('high') ? ' high' : ''); })()");
  const see = async (what, want) => { let got; await waitFor(async () => (got = await chip()) === want, 6000); is(what, got, want); };
  await waitFor(() => js("!!document.querySelector('#open-freedv')?.onclick"));

  // SWR by itself, DigiStation keying through Hamlib
  is('sharing is off by default', [radio.open, (await js('packet.catShareStatus()')).on], [false, false]);
  await js("packet.rttyStart().then(() => packet.rttySend('TEST TEST TEST TEST DE N0CALL N0CALL N0CALL'))");
  await see('RTTY through Hamlib: SWR on screen', 'SWR 1.80');
  await js('packet.rttyAbort()');
  await see('gone in receive', '');
  await sleep(700);
  is('never asked in receive', rig.askedInRx, 0);
  await js('packet.rttyStop()');

  // sharing, switched on in Settings
  const label = t => `[...document.querySelectorAll('#settings-dialog label')].find(l => l.textContent.startsWith('${t}')).querySelector('input')`;
  /** Opens the Radio tab of Settings. */
  const openSettings = async () => {
    await js("document.querySelector('#open-settings').click()");
    await waitFor(() => js('!!' + label('Share the radio')));
    await js("[...document.querySelectorAll('#settings-dialog .tab-btn')].find(b => b.textContent === 'Radio').click()");
  };
  /** Switches radio sharing on, on this port. */
  const setShare = async port => {
    await openSettings();
    await js(`${label('Share the radio')}.checked || ${label('Share the radio')}.click()`);
    await js(`${label('CAT port')}.value = '${port}'; ${label('Port for HRD')}.value = '${hrdPort}'`);
    // the SWR meter's choice: Radio control has a button of the same name above it
    await js("[...document.querySelectorAll('#settings-dialog .kinds button')].filter(b => b.textContent === 'Radio sharing').at(-1).click()");
    await js("document.querySelector('#settings-dialog button[type=submit]').click()");
    await waitFor(() => js("!document.querySelector('#settings-dialog').open"));
  };
  await setShare('COM92');
  await waitFor(async () => (await js('packet.catShareStatus()')).error);
  is('the Standard port is refused', [radio.open, /Standard/.test((await js('packet.catShareStatus()')).error)], [false, true]);
  await setShare('COM91');
  await waitFor(() => radio.open);
  is('sharing on', radio.open, true);

  let got = '';
  const hrd = net.connect(hrdPort, '127.0.0.1');
  hrd.on('error', () => undefined);
  hrd.on('data', d => { got += d; });
  await waitFor(async () => (await js('packet.catShareStatus()')).hrd);
  hrd.write('FA;');
  await waitFor(() => got);
  is('HRD gets its answer', got, 'FA014074000;');
  hrd.write('TX1;');
  await see('HRD transmits: SWR from the radio', 'SWR 1.35');
  radio.rm6 = 126;
  await see('high SWR shown', 'SWR 3.00 high');
  is('and warned about', await js("[...document.querySelectorAll('.toast')].some(t => /High SWR/.test(t.textContent))"), true);
  is('still transmitting', radio.tx, true);
  await shot('swr-high');
  hrd.write('TX0;');
  await see('gone in receive', '');
  is('HRD got nothing else', got, 'FA014074000;');
  await openSettings();
  await js(label('Share the radio') + ".scrollIntoView()");
  await shot('settings-radio');
  await js("document.querySelector('#settings-dialog').close()");

  hrd.write('TX1;');
  await waitFor(() => radio.tx);
  is('HRD keyed it again', radio.tx, true);
  hrdKeyed = true;
  w.close();
  setTimeout(() => fail('DigiStation did not close'), 10000).unref();
}
