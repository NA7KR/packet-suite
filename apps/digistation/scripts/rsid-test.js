/**
 * File Name rsid-test.js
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
 * Purpose : RSID on the keyboard screen.
 *
 * End-to-end test of RSID (fldigi's mode ID) in the real app: a recording of K1ABC sending fldigi's RSID for
 * Olivia 8/250, then calling CQ on Olivia 8/250 at 1504 Hz, through Chromium's fake microphone. The keyboard
 * screen is on PSK31, with Olivia hidden in Settings → Modes and RxID set to switch: it has to name the mode,
 * switch to Olivia 8/250 on the signal's frequency (a hidden mode too) and print the CQ. Then TxID is ticked
 * and saved, and RxID set back to show.
 *   npm run build && npx electron scripts/rsid-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('rsid-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-rsid-'));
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
const fail = m => { console.error('RSID FAIL: ' + m); app.exit(1); };

// ---- the recording: RSID for Olivia 8/250, then Olivia 8/250 at 1504 Hz, a little noise, looping
const { OliviaModulator, oliviaChars } = require('../dist/main/olivia.js');
const { RSID_TABLE_1, rsidWave } = require('../dist/main/rsid.js');
const id = RSID_TABLE_1.find(e => e.tag === 'OLIVIA_8_250');
const mod = new OliviaModulator({ preset: '8/250', centerHz: 1504 }, 48000, 0.3);
const chars = oliviaChars('cq cq cq de K1ABC K1ABC K1ABC pse k\n'.repeat(3));
const parts = [new Float32Array(48000), rsidWave(id, 1504, 48000, 0.3), mod.block([]), mod.block([])];
for (let i = 0; i < chars.length; i += mod.bps) parts.push(mod.block(chars.slice(i, i + mod.bps)));
parts.push(mod.block([]), mod.flush(), new Float32Array(48000));
const n = parts.reduce((a, b) => a + b.length, 0);
const pcm = Buffer.alloc(44 + n * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + n * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(48000, 24); pcm.writeUInt32LE(96000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(n * 2, 40);
let k = 0, seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
for (const p of parts) for (const v of p) pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round((v + rnd() * 0.08) * 32767))), 44 + 2 * k++);
const wav = path.join(tmp, 'rsid.wav');
fs.writeFileSync(wav, pcm);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', wav);
app.commandLine.appendSwitch('mute-audio');

// ---- fake rigctld (mode and PTT)
const radio = { freq: 14_070_000, mode: 'USB', log: [] };
const RIG = 18900 + Math.floor(Math.random() * 50);
net.createServer(sock => {
  let buf = '';
  sock.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const c = buf.slice(0, i); buf = buf.slice(i + 1);
      radio.log.push(c);
      if (c === 'f') sock.write(`${radio.freq}\n`);
      else if (c.startsWith('M ')) { radio.mode = c.split(' ')[1]; sock.write('RPRT 0\n'); }
      else sock.write('RPRT 0\n');
    }
  });
}).listen(RIG, '127.0.0.1');

fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [], hiddenModes: ['olivia'],
  ft8: { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false, txLevel: 0.3, myGrid: 'CN84' },
  rig: { kind: 'hamlib', host: '127.0.0.1', port: RIG, hamlibStart: false },
  rtty: { mode: 'PSK31', rsidRx: 'switch' },
}));

require('../dist/main/main.js');

app.whenReady().then(async () => {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 860);
  w.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('renderer:', msg); });
  const js = code => w.webContents.executeJavaScript(code);
  const shot = async name => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    for (let i = 0; i < 3; i++) { try { w.show(); w.focus(); w.webContents.invalidate(); await sleep(800); fs.writeFileSync(path.join(shots, name), (await w.webContents.capturePage()).toPNG()); return; } catch { /* again */ } }
  };
  await waitFor(() => js(`!!document.querySelector('#open-psk')?.onclick`));
  if (!(await js(`document.getElementById('open-olivia').hidden`))) return fail('Olivia is not hidden in the sidebar');
  await js(`document.querySelector('#open-psk').click()`);
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view .toolbar b')?.textContent === 'PSK31'`)))) return fail('PSK31 did not open');
  const rxid = await js(`[...document.querySelectorAll('.rtty-view .toolbar select')].find(s => s.title.startsWith('Mode ID')).value`);
  if (rxid !== 'switch') return fail('RxID is ' + rxid);
  await js(`document.querySelector('.rtty-view .toolbar button.primary').click()`);   // Start

  // the RSID: named, and the screen switches to Olivia 8/250 on the signal
  if (!(await waitFor(() => js(`(() => { const b = document.querySelector('.rsid-bar'); return !b.hidden && /Olivia 8\\/250 at 1[45]\\d\\d Hz: switched/.test(b.textContent); })()`), 30000))) {
    return fail('no RSID: ' + await js(`document.querySelector('.rsid-bar').textContent + ' | ' + document.querySelector('.rtty-view .ft8-status').textContent`));
  }
  const s = (await js(`window.packet.getSettings()`)).rtty;
  if (s.mode !== 'OLIVIA' || s.oliviaPreset !== '8/250' || Math.abs(s.oliviaHz - 1504) > 6) return fail('not switched: ' + JSON.stringify({ mode: s.mode, preset: s.oliviaPreset, hz: s.oliviaHz }));
  console.log(`rsid OK — "${(await js(`document.querySelector('.rsid-bar span').textContent`))}", now ${s.mode} ${s.oliviaPreset} at ${s.oliviaHz} Hz (Olivia is hidden in the sidebar)`);
  if (!(await waitFor(() => js(`[...document.querySelector('.rtty-view .toolbar select').options].find(o => o.value === 'OLIVIA').hidden === false`)))) return fail('Olivia not in the mode list while in use');

  // and Olivia prints the CQ
  if (!(await waitFor(() => js(`/de K1ABC K1ABC/i.test(document.querySelector('.rtty-rx').textContent)`), 60000))) {
    return fail('Olivia decoded nothing: ' + JSON.stringify(await js(`document.querySelector('.rtty-rx').textContent.slice(-200)`)));
  }
  console.log('receive OK — "' + (await js(`document.querySelector('.rtty-rx').textContent`)).trim().split('\n').pop().trim() + '"');
  await shot('rsid.png');

  // TxID: ticked and saved; RxID back to show
  await js(`(() => { const b = [...document.querySelectorAll('.rtty-view .toolbar label.check')].find(l => /TxID/.test(l.textContent)).querySelector('input'); b.checked = true; b.dispatchEvent(new Event('change')); })()`);
  await js(`(() => { const x = [...document.querySelectorAll('.rtty-view .toolbar select')].find(s => s.title.startsWith('Mode ID')); x.value = 'show'; x.dispatchEvent(new Event('change')); })()`);
  if (!(await waitFor(async () => { const r = (await js(`window.packet.getSettings()`)).rtty; return r.rsidTx === true && r.rsidRx === 'show'; }))) return fail('TxID / RxID not saved');
  console.log('settings OK — TxID on, RxID show, saved');
  console.log('RSID OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
