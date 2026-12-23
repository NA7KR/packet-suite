/**
 * File Name sstv-test.js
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
 * Purpose : SSTV on the keyboard screen.
 *
 * End-to-end test of SSTV receive in the real app: a Robot 36 picture (colour bars and ramps) with its VIS code,
 * through Chromium's fake microphone. The keyboard screen is on PSK31 with RxID + switch: on the VIS code it has
 * to switch to SSTV, draw the picture from its start, save it as a PNG in the data folder's SSTV folder (checked
 * against the picture sent), and show Start picture / End picture. Then sending: a picture chosen with Picture…
 * (made in the page), Send picture in Robot B&W 8 keys the radio (a fake rigctld) and keys it down when the picture
 * has gone; Stop sending keys it down at once.
 *   npm run build && npx electron scripts/sstv-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const zlib = require('zlib');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('sstv-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-sstv-'));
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
const fail = m => { console.error('SSTV FAIL: ' + m); app.exit(1); };

// ---- the recording: Robot 36 with its VIS code, a little noise, looping
const { sstvMode, sstvWave } = require('../dist/main/sstv.js');
const m = sstvMode('R36');
const img = new Uint8Array(m.width * m.height * 3);
const BARS = [[255, 255, 255], [255, 255, 0], [0, 255, 255], [0, 255, 0], [255, 0, 255], [255, 0, 0], [0, 0, 255], [0, 0, 0]];
for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
  const i = 3 * (y * m.width + x);
  const c = y < 160 ? BARS[Math.floor((x * 8) / m.width)] : [Math.round((255 * x) / (m.width - 1)), 128, Math.round((255 * (y - 160)) / 79)];
  img[i] = c[0]; img[i + 1] = c[1]; img[i + 2] = c[2];
}
// then a short MMSSTV MP73 picture (32 lines): its 16-bit VIS code, heard on the SSTV screen
const mp = { ...sstvMode('MP73'), height: 32 };
const img2 = new Uint8Array(mp.width * mp.height * 3);
for (let y = 0; y < mp.height; y++) for (let x = 0; x < mp.width; x++) img2.set(BARS[Math.floor((x * 8) / mp.width)], 3 * (y * mp.width + x));
const parts = [new Float32Array(48000), sstvWave(m, img, 48000, 0.3), new Float32Array(48000 * 3), sstvWave(mp, img2, 48000, 0.3), new Float32Array(48000 * 3)];
const n = parts.reduce((a, b) => a + b.length, 0);
const pcm = Buffer.alloc(44 + n * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + n * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(48000, 24); pcm.writeUInt32LE(96000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(n * 2, 40);
let k = 0, seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
for (const p of parts) for (const v of p) pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round((v + rnd() * 0.05) * 32767))), 44 + 2 * k++);
const wav = path.join(tmp, 'sstv.wav');
fs.writeFileSync(wav, pcm);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', wav);
app.commandLine.appendSwitch('mute-audio');

// ---- fake rigctld (mode and PTT)
const radio = { freq: 14_230_000, mode: 'USB', ptt: [], log: [] };
const RIG = 19100 + Math.floor(Math.random() * 50);
net.createServer(sock => {
  let buf = '';
  sock.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const c = buf.slice(0, i); buf = buf.slice(i + 1);
      radio.log.push(c);
      if (c === 'f') sock.write(`${radio.freq}\n`);
      else if (c.startsWith('M ')) { radio.mode = c.split(' ')[1]; sock.write('RPRT 0\n'); }
      else if (c.startsWith('T ')) { radio.ptt.push(c.slice(2) === '1'); sock.write('RPRT 0\n'); }
      else sock.write('RPRT 0\n');
    }
  });
}).listen(RIG, '127.0.0.1');

const data = path.join(tmp, 'data');
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir: data, theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
  ft8: { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false, txLevel: 0.3, myGrid: 'CN84' },
  rig: { kind: 'hamlib', host: '127.0.0.1', port: RIG, hamlibStart: false },
  rtty: { mode: 'PSK31', rsidRx: 'switch' },
}));

/** a PNG (8-bit RGB, filter 0 as ours are) back to pixels */
function readPng(file) {
  const b = fs.readFileSync(file);
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  if (b[25] !== 2) throw new Error('not RGB');
  const idat = []; let o = 8;
  while (o < b.length) { const len = b.readUInt32BE(o), type = b.toString('ascii', o + 4, o + 8); if (type === 'IDAT') idat.push(b.subarray(o + 8, o + 8 + len)); o += 12 + len; }
  const raw = zlib.inflateSync(Buffer.concat(idat)), px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) raw.copy(px, y * w * 3, y * (w * 3 + 1) + 1, (y + 1) * (w * 3 + 1));
  return { w, h, px };
}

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
  await waitFor(() => js(`!!document.querySelector('#open-sstv')?.onclick`));
  if (await js(`document.getElementById('open-sstv').hidden`)) return fail('no SSTV in the sidebar');
  await js(`document.querySelector('#open-psk').click()`);
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view .toolbar b')?.textContent === 'PSK31'`)))) return fail('PSK31 did not open');
  await js(`document.querySelector('.rtty-view .toolbar button.primary').click()`);   // Start

  // the VIS code: switched to SSTV, Robot 36
  if (!(await waitFor(() => js(`/SSTV Robot 36 at 19\\d\\d Hz: switched/.test(document.querySelector('.rsid-bar').textContent)`), 30000))) {
    return fail('no VIS: ' + await js(`document.querySelector('.rsid-bar').textContent + ' | ' + document.querySelector('.rtty-view .ft8-status').textContent`));
  }
  if ((await js(`window.packet.getSettings()`)).rtty.mode !== 'SSTV') return fail('not switched to SSTV');
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view').classList.contains('sstv') && !document.querySelector('.sstv-pic').hidden`)))) return fail('the SSTV screen is not showing');
  console.log('vis OK — "' + (await js(`document.querySelector('.rsid-bar span').textContent`)) + '"');
  if (!(await waitFor(() => js(`/Robot 36, line \\d+/.test(document.querySelector('.rtty-view .clock').textContent)`), 15000))) return fail('no picture coming in: ' + await js(`document.querySelector('.rtty-view .clock').textContent`));
  if (!(await js(`[...document.querySelectorAll('.rtty-view .toolbar button')].some(b => b.textContent === 'End picture' && !b.hidden)`))) return fail('no End picture button');
  await sleep(12000);
  await shot('sstv-coming.png');

  // the pictures saved, checked against what was sent. Chromium's fake sound card plays the file by the clock and now
  // and then skips ahead (50 ms once, about 4 s once, with the right number of samples): a picture that doesn't match
  // is checked again on the recording's next loop (54 s later); a real fault fails both
  const dir = path.join(data, 'SSTV');
  const seen = new Set();
  const nextFile = (re, ms) => waitFor(() => fs.existsSync(dir) && fs.readdirSync(dir).find(f => re.test(f) && !seen.has(f)), ms);
  async function check(name, re, w, h, sent, limit, skip, firstMs) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const file = await nextFile(re, attempt === 1 ? firstMs : 90000);
      if (!file) return { err: `no ${name} picture saved${attempt > 1 ? ' on the next loop' : ''}: ` + await js(`document.querySelector('.rtty-view .clock').textContent`) };
      seen.add(file);
      const got = readPng(path.join(dir, file));
      if (got.w !== w || got.h !== h) return { err: `the ${name} picture is ${got.w} × ${got.h}` };
      let d = 0, cnt = 0;
      for (let y = 2; y < h - 2; y++) for (let x = 8; x < w - 8; x++) {
        if (skip(x, y)) continue;   // the bars' edges
        for (let c = 0; c < 3; c++) { d += Math.abs(sent[3 * (y * w + x) + c] - got.px[3 * (y * w + x) + c]); cnt++; }
      }
      if (d / cnt <= limit) return { file, off: d / cnt, attempt };
      console.log(`${name}: ${file} is off by ${(d / cnt).toFixed(1)} (the fake sound card may have skipped); checking the next loop's`);
      if (attempt === 2) return { err: `the ${name} picture is off by ${(d / cnt).toFixed(1)}, twice` };
    }
  }
  const r36 = await check('Robot 36', /^sstv_\d{8}_\d{6}_R36(_\d+kHz)?\.png$/, 320, 240, img, 12, (x, y) => (x * 8) % 320 < 16 && y < 160, 45000);
  if (r36.err) return fail(r36.err);
  console.log(`picture OK — saved ${r36.file}, 320 × 240, off by ${r36.off.toFixed(1)} of 255 from what was sent${r36.attempt > 1 ? ' (on the second loop)' : ''}`);
  if (!(await waitFor(() => js(`/\\d+ saved, last sstv_/.test(document.querySelector('.rtty-view .clock').textContent)`)))) return fail('the screen does not say it was saved');
  if (!(await waitFor(() => js(`[...document.querySelectorAll('.rtty-view .toolbar button')].some(b => b.textContent === 'Start picture' && !b.hidden)`)))) return fail('no Start picture button');
  await shot('sstv.png');

  // the MMSSTV picture after it: 16-bit VIS, drawn and saved
  if (!fs.readdirSync(dir).some(f => /_MP73\.png$/.test(f) && !seen.has(f))
    && !(await waitFor(() => js(`window.packet.rttyStatus().then(s => s.sstvReceiving === 'MMSSTV MP73')`), 20000))) return fail('the MMSSTV MP73 picture did not start: ' + await js(`document.querySelector('.rtty-view .clock').textContent`));
  const mp73 = await check('MP73', /^sstv_\d{8}_\d{6}_MP73(_\d+kHz)?\.png$/, 320, 32, img2, 16, x => (x * 8) % 320 < 16, 30000);
  if (mp73.err) return fail(mp73.err);
  console.log(`MMSSTV OK — 16-bit VIS heard, saved ${mp73.file}, off by ${mp73.off.toFixed(1)}${mp73.attempt > 1 ? ' (on the second loop)' : ''}`);

  // Start picture (by hand), then End picture
  await js(`(() => { const x = [...document.querySelectorAll('.rtty-view .toolbar select')].find(s => s.title.startsWith('SSTV')); x.value = 'M1'; x.dispatchEvent(new Event('change')); })()`);
  if (!(await waitFor(async () => (await js(`window.packet.getSettings()`)).rtty.sstvMode === 'M1'))) return fail('the SSTV mode was not saved');
  // the recording loops: if its next picture has begun, end it first
  const btn = t => `[...document.querySelectorAll('.rtty-view .toolbar button')].find(b => b.textContent === '${t}' && !b.hidden)`;
  if (await js(`!!${btn('End picture')}`)) await js(`${btn('End picture')}.click()`);
  if (!(await waitFor(() => js(`!!${btn('Start picture')}`)))) return fail('no Start picture button');
  await js(`${btn('Start picture')}.click()`);
  if (!(await waitFor(() => js(`window.packet.rttyStatus().then(s => s.sstvReceiving === 'Martin 1')`)))) return fail('Start picture did not start a Martin 1 picture');
  await js(`[...document.querySelectorAll('.rtty-view .toolbar button')].find(b => b.textContent === 'End picture').click()`);
  if (!(await waitFor(() => js(`window.packet.rttyStatus().then(s => !s.sstvReceiving)`)))) return fail('End picture did not end it');
  console.log('buttons OK — Start picture read Martin 1 by hand, End picture ended it');

  // sending: a picture made in the page put in the file box, Robot B&W 8, the text on it
  await js(`(() => { const x = [...document.querySelectorAll('.rtty-view .toolbar select')].find(s => s.title.startsWith('SSTV')); x.value = 'BW8'; x.dispatchEvent(new Event('change')); })()`);
  if (!(await waitFor(async () => (await js(`window.packet.getSettings()`)).rtty.sstvMode === 'BW8'))) return fail('BW8 not chosen');
  if (await js(`!!${btn('End picture')}`)) await js(`${btn('End picture')}.click()`);
  if (await js(`document.querySelector('.rtty-view .toolbar input[placeholder="Text on it"]').value`) !== 'N0CALL') return fail('the text on the picture is not the call');
  if (!(await js(`${btn('Send picture')}.disabled`))) return fail('Send picture is on with no picture chosen');
  await js(`(async () => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 300;
    const g = c.getContext('2d'); const gr = g.createLinearGradient(0, 0, 400, 0); gr.addColorStop(0, '#f00'); gr.addColorStop(1, '#00f');
    g.fillStyle = gr; g.fillRect(0, 0, 400, 300);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    const input = document.querySelector('.rtty-view .toolbar input[type=file]');
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'test.png', { type: 'image/png' }));
    input.files = dt.files; input.dispatchEvent(new Event('change'));
  })()`);
  if (!(await waitFor(() => js(`!${btn('Send picture')}.disabled`)))) return fail('Send picture not on after a picture was chosen');
  // the preview: the picture at the mode's size on the screen
  if (!(await js(`(() => { const c = document.querySelector('.sstv-pic'); return c.width === 160 && c.height === 120; })()`))) return fail('no preview at 160 × 120');
  await js(`${btn('Send picture')}.click()`);
  if (!(await waitFor(() => radio.ptt.at(-1) === true, 8000))) return fail('PTT not keyed for Send picture');
  if (!(await waitFor(() => js(`/sending Robot B&W 8, \\d+ %/.test(document.querySelector('.rtty-view .clock').textContent)`)))) return fail('the screen does not say it is sending: ' + await js(`document.querySelector('.rtty-view .clock').textContent`));
  await shot('sstv-sending.png');
  if (!(await waitFor(() => radio.ptt.at(-1) === false, 20000))) return fail('PTT not released when the picture had gone: ' + JSON.stringify(radio.ptt));
  // again, and Stop sending
  if (!(await waitFor(() => js(`!!${btn('Send picture')} && !${btn('Send picture')}.disabled`)))) return fail('Send picture not back');
  await js(`${btn('Send picture')}.click()`);
  if (!(await waitFor(() => radio.ptt.at(-1) === true, 8000))) return fail('PTT not keyed the second time');
  if (!(await waitFor(() => js(`!!${btn('Stop sending')}`)))) return fail('no Stop sending');
  await js(`${btn('Stop sending')}.click()`);
  if (!(await waitFor(() => radio.ptt.at(-1) === false, 3000))) return fail('Stop sending did not key down');
  console.log('send OK — a picture chosen, previewed at 160 × 120, sent in Robot B&W 8 (PTT on, then off when it had gone); Stop sending keyed down at once');
  console.log('SSTV OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
