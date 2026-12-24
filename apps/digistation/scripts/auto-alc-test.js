/**
 * File Name auto-alc-test.js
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
 * Purpose : Auto ALC, with a stand-in for the radio.
 *
 * The real app with a stand-in for rigctld. Its ALC follows the level of the sound that DigiStation really sends to the
 * sound card, so a level that is not applied, applied late or applied twice shows. No radio is used.
 * Run: npx electron scripts/auto-alc-test.js [folder for screenshots]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('auto-alc-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-autoalc-'));
const userData = path.join(tmp, 'userData');
const file = path.join(userData, 'settings.json');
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
let done = false;
const fail = m => { console.error('AUTO ALC FAIL: ' + m); app.exit(1); };
setTimeout(() => fail('took too long'), 100000).unref();

// the radio: its ALC lifts from an audio level of `knee` on; alc false: it has no ALC meter
const rig = { keyed: false, keyings: 0, knee: 0.1, level: 0, alc: true };
const alcNow = () => rig.level <= rig.knee ? 0 : Math.min(1, (rig.level / rig.knee - 1) * 1.5);
const rigctld = net.createServer(s => {
  s.on('error', () => undefined);
  s.on('data', d => {
    for (const q of d.toString().split('\n').filter(Boolean)) {
      if (/^T /.test(q)) { if (q === 'T 1' && !rig.keyed) rig.keyings++; rig.keyed = q === 'T 1'; }
      s.write(q === 'f' ? '14074000\n' : q === 'l SWR' ? '1.20\n' : q === 'l ALC' && rig.alc ? alcNow().toFixed(3) + '\n' : 'RPRT 0\n');
    }
  });
});
/** Listens to what goes to the hidden audio window: whole transmissions with a gain, or pieces with the level in them. */
app.on('browser-window-created', (_e, w) => {
  const send = w.webContents.send.bind(w.webContents);
  w.webContents.send = (ch, c, ...more) => {
    if (ch === 'audio:cmd') {
      if (c.cmd === 'play') rig.level = c.gain * peak(c.samples);
      else if (c.cmd === 'gain' && rig.whole) rig.level = c.gain;
      else if (c.cmd === 'stream') { const p = peak(c.samples); setTimeout(() => { rig.level = p; }, 800); }
      if (c.cmd === 'play' || c.cmd === 'stream') rig.whole = c.cmd === 'play';
    }
    return send(ch, c, ...more);
  };
});
/** The highest sample. */
function peak(s) { let m = 0; for (const v of s) m = Math.max(m, Math.abs(v)); return m; }

rigctld.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(file, JSON.stringify({
    mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
    sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
    rig: { kind: 'hamlib', host: '127.0.0.1', port: rigctld.address().port }, swr: { source: 'rig', limit: 2.5 },
    ft8: { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false, dataAuto: false, myGrid: 'CN84', txLevel: 0.5 },
  }));
  require('../dist/main/main.js');
  app.whenReady().then(run).catch(e => fail(e.stack || e));
});

/** The test itself. */
async function run() {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 820);
  const js = code => w.webContents.executeJavaScript(code);
  const ok = async (what, fn, ms) => { if (!await waitFor(fn, ms)) throw new Error(`${what} (level at the radio ${rig.level}, saved ${saved().txLevel}, ALC ${alcNow()})`); console.log('OK  ' + what); };
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).ft8;
  const shot = async name => { if (shots) { await sleep(300); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name + '.png'), (await w.webContents.capturePage()).toPNG()); } };
  const near = (a, b) => Math.abs(a - b) < 0.02;
  const settled = () => alcNow() <= 0.15 && near(rig.level, saved().txLevel);
  await waitFor(() => js("!!document.querySelector('#open-ft8')?.onclick"));
  await js("document.querySelector('#open-ft8').click()");
  const box = "document.querySelector('.ft8-tx .auto-alc input')", bar = ".rtty-view .tx-bar ";
  const tune = "document.querySelector('.ft8-tx .tune-btn')";
  await ok('the switch is beside the TX level, and off', () => js(`!!${box} && !${box}.checked`));
  await js('packet.rttyStart()'); // opens the radio; the FT8 decoder is not needed here
  await sleep(1500);

  // off: nothing moves
  await js(tune + '.click()');
  await ok('Tune is on the air at the saved level', () => rig.keyed && near(rig.level, 0.5));
  await sleep(3000);
  if (saved().txLevel !== 0.5) throw new Error('switched off, but the level moved');
  console.log('OK  switched off: the level stays');

  // on, during Tune
  await js(`${box}.click()`);
  await ok('switched on during Tune: kept', async () => saved().autoAlc === true && await js(`${box}.checked`));
  await ok('no window opened', () => js("!document.querySelector('dialog[open]')"));
  await ok('the level goes down until the ALC barely lifts', settled, 15000);
  await ok('the slider follows', async () => near(parseFloat(await js("document.querySelector('.ft8-tx .tx-level-num').textContent")) / 100, saved().txLevel));
  await shot('auto-alc-tune');

  // the user takes over
  await js("(() => { const s = document.querySelector('.ft8-tx .tx-level input'); s.value = 100 * (1 + Math.log10(0.4) / 3); s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); })()");
  await ok('the slider takes over at once', () => near(rig.level, 0.4) && near(saved().txLevel, 0.4), 1000);
  await sleep(3000);
  if (!near(saved().txLevel, 0.4)) throw new Error('Auto moved the level that the user set');
  console.log('OK  and Auto leaves it alone until the carrier ends');
  await js(tune + '.click()');
  await ok('Stop tune unkeys the radio', () => !rig.keyed);
  const n = rig.keyings;
  await sleep(1500);
  if (rig.keyings !== n || rig.keyed) throw new Error('Auto ALC keyed the radio');
  console.log('OK  Auto never keys it');

  // Settings saved with an older copy of the level does not undo Auto's
  await js("packet.getSettings().then(s => packet.saveSettings({ ...s, ft8: { ...s.ft8, txLevel: 0.77 } }))");
  if (!near(saved().txLevel, 0.4)) throw new Error('an old copy of the settings changed the level');
  console.log('OK  an old copy of the settings does not change the level');

  // a keyboard mode, where the level is in the samples
  await js("document.querySelector('#open-rtty').click()");
  await ok('the keyboard screen shows the same level and Auto ALC', async () => near(parseFloat(await js(`document.querySelector('${bar}.tx-level-num').textContent`)) / 100, 0.4) && await js(`document.querySelector('${bar}.auto-alc input').checked`));
  await js("packet.rttySend('TEST TEST TEST DE N0CALL N0CALL N0CALL ')");
  await ok('RTTY starts at the saved level, applied once', () => rig.keyed && near(rig.level, 0.4));
  await ok('RTTY: the level goes down during the transmission', settled, 20000);
  await shot('auto-alc-panel');
  await js('packet.rttyAbort()');
  await ok('receive', () => !rig.keyed);

  // no ALC meter
  rig.alc = false;
  const was = saved().txLevel;
  await js("packet.rttySend('TEST TEST TEST DE N0CALL N0CALL N0CALL ')");
  await ok('no ALC reading: the user is told', () => js("[...document.querySelectorAll('.toast')].some(t => /no ALC reading/.test(t.textContent))"), 10000);
  await sleep(1000);
  if (saved().txLevel !== was) throw new Error('no reading, but the level moved');
  console.log('OK  and the level is left alone');
  await shot('auto-alc-noreading');
  await js('packet.rttyAbort()');
  await ok('receive again', () => !rig.keyed);
  console.log('AUTO ALC OK');
  done = true;
  app.exit(0);
}
process.on('unhandledRejection', e => { if (!done) fail(e.stack || e); }); // closing cuts off what is loading
