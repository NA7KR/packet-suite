/**
 * File Name tune-lost-test.js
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
 * Purpose : The Tune button, the radio lost while it is keyed, and HRD lost while it transmits.
 *
 * The real app with a stand-in for rigctld that can be cut off, and one for HRD on the HRD bridge. The radio must always
 * go back to receive.
 * Run: npx electron scripts/tune-lost-test.js
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-tune-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(30); }
  return null;
}
const fail = m => { console.error('TUNE LOST FAIL: ' + m); app.exit(1); };
setTimeout(() => fail('took too long'), 60000).unref();

// rigctld, and whether the radio behind it is keyed
const rig = { keyed: false, socks: [] };
const rigctld = net.createServer(s => {
  rig.socks.push(s);
  s.on('error', () => undefined);
  s.on('data', d => {
    for (const q of d.toString().split('\n').filter(Boolean)) {
      if (/^T /.test(q)) rig.keyed = q === 'T 1';
      s.write(q === 'f' ? '14074000\n' : 'RPRT 0\n');
    }
  });
});

let hrdPort = 0;
const free = net.createServer().listen(0, '127.0.0.1', () => {
  hrdPort = free.address().port;
  free.close(() => rigctld.listen(0, '127.0.0.1', () => {
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
      mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
      sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
      rig: { kind: 'hamlib', host: '127.0.0.1', port: rigctld.address().port, hrdBridge: true, hrdBridgePort: hrdPort },
    }));
    require('../dist/main/main.js');
    app.whenReady().then(run).catch(e => fail(e.stack || e));
  }));
});

/** The test itself. */
async function run() {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  const js = code => w.webContents.executeJavaScript(code);
  const ok = async (what, fn, ms) => { if (!await waitFor(fn, ms)) throw new Error(what); console.log('OK  ' + what); };
  await waitFor(() => js("!!document.querySelector('#open-freedv')?.onclick"));
  await js("document.querySelector('#open-freedv').click()");
  const button = "document.querySelector('.freedv-view .tune-btn')";
  const says = t => () => js(button + '.textContent').then(x => x === t);
  await js('packet.rttyStart()');
  await ok('the radio is connected', () => rig.socks.length >= 1);

  await js(button + '.click()');
  await ok('Tune keys the radio', () => rig.keyed);
  await ok('the button says Stop', says('Stop tune'));
  await ok('no window opened', () => js("!document.querySelector('dialog[open]')"));
  await js("document.querySelector('#open-ft8').click()");
  await ok('another screen: the carrier stops', () => !rig.keyed);
  await ok('and the button says Tune', says('Tune'), 1000);

  await js("document.querySelector('#open-freedv').click()");
  await js(button + ".click(); document.querySelector('#open-ft8').click()");
  await sleep(1000);
  if (rig.keyed) throw new Error('left at once after Tune: still keyed');
  console.log('OK  left at once after Tune: not keyed');

  const ft8Tune = "document.querySelector('.ft8-tx .tune-btn')";
  await js(ft8Tune + '.click()');
  await ok('Tune on the FT8 screen keys the radio', () => rig.keyed);
  await js("[...document.querySelectorAll('.ft8-tx button')].find(b => b.textContent === 'Halt TX').click()");
  await ok('Halt TX stops it', () => !rig.keyed);
  await sleep(300);
  await js(ft8Tune + '.click()');
  await ok('Tune again', () => rig.keyed);
  await js("packet.rttySend('TEST DE N0CALL ')");
  await ok('a transmission ends Tune first', () => js(ft8Tune + ".textContent === 'Tune'"));
  await ok('and is on the air', () => rig.keyed);
  await js('packet.rttyAbort()');
  await ok('back to receive', () => !rig.keyed);
  await js("document.querySelector('#open-freedv').click()");
  await sleep(300);

  await js(button + '.click()');
  await ok('Tune keys it again', () => rig.keyed);
  await sleep(500);
  rig.socks.splice(0).forEach(s => s.destroy());
  await ok('the radio lost during Tune: connected again and back to receive', () => rig.socks.length && !rig.keyed);
  await ok('the button says Tune', says('Tune'), 2000);
  await sleep(500);
  await js(button + '.click()');
  await ok('Tune works again', () => rig.keyed);
  await js(button + '.click()');
  await ok('and stops', () => !rig.keyed);

  const connect = () => new Promise((res, rej) => { const s = net.connect(hrdPort, '127.0.0.1', () => res(s)); s.on('error', rej); });
  const hrd = await waitFor(connect);
  if (!hrd) throw new Error('the HRD bridge does not listen');
  hrd.write('TX1;');
  await ok('HRD keys the radio through the bridge', () => rig.keyed);
  hrd.destroy();
  await ok('HRD is gone: back to receive', () => !rig.keyed);
  console.log('TUNE LOST OK');
  app.exit(0);
}
