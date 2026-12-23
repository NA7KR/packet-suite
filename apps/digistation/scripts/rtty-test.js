/**
 * File Name rtty-test.js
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
 * Purpose : RTTY on the keyboard screen.
 *
 * End-to-end test of the RTTY screen in the real app: an RTTY recording through Chromium's fake
 * microphone (made here, with noise), a fake rigctld for PTT and mode, a fake HRD Logbook (UDP) and
 * a fake World Radio League API. Then picks 85 Hz, a custom 600 Hz shift and 300 baud from the lists.
 * RTTY_BAUD and RTTY_SHIFT (any of fldigi's, or a custom shift), and RTTY_BITS, RTTY_PARITY and RTTY_STOP
 * (5/7/8; none/even/odd/zero/one; 1/1.5/2) set the recording and the screen. Then 7 bits, odd parity, 2 stop.
 *   npm run build && npx electron scripts/rtty-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const dgram = require('dgram');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('rtty-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-rtty-'));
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
const fail = m => { console.error('RTTY FAIL: ' + m); app.exit(1); };

// ---- the recording: K1ABC calling CQ at 1500 Hz center, a little noise, looping
const { encodeRtty, rttyIdle, RttyModulator } = require('../dist/main/rtty.js');
const TEXT = 'CQ CQ CQ DE K1ABC K1ABC K1ABC PSE K\n';
const BAUD = Number(process.env.RTTY_BAUD || 45.45), SHIFT = Number(process.env.RTTY_SHIFT || 170);
const BITS = Number(process.env.RTTY_BITS || 5), PARITY = process.env.RTTY_PARITY || 'none', STOP = Number(process.env.RTTY_STOP || 1.5);
const mod = new RttyModulator({ centerHz: 1500, shift: SHIFT, baud: BAUD, bits: BITS, parity: PARITY, stop: STOP }, 48000, 0.3);
const parts = [mod.wave([], 500), mod.wave([rttyIdle(BITS), rttyIdle(BITS), ...encodeRtty(TEXT.repeat(4), { figs: false }, { bits: BITS })]), mod.wave([], 500)];
const n = parts.reduce((a, b) => a + b.length, 0);
const pcm = Buffer.alloc(44 + n * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + n * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(48000, 24); pcm.writeUInt32LE(96000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(n * 2, 40);
let k = 0, seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
for (const p of parts) for (const v of p) pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round((v + rnd() * 0.08) * 32767))), 44 + 2 * k++);
const wav = path.join(tmp, 'rtty.wav');
fs.writeFileSync(wav, pcm);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', wav);
app.commandLine.appendSwitch('mute-audio');

// ---- fake rigctld
const radio = { freq: 14_082_000, mode: 'USB', ptt: [], log: [] };
const RIG = 18700 + Math.floor(Math.random() * 50);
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
// ---- fake HRD Logbook (UDP) and World Radio League
const hrd = []; const HRD = RIG + 60;
const udp = dgram.createSocket('udp4'); udp.on('message', m => hrd.push(m.toString())); udp.bind(HRD, '127.0.0.1');
const wrl = []; const WRL = RIG + 120;
http.createServer((req, res) => {
  let b = ''; req.on('data', d => { b += d; });
  req.on('end', () => {
    res.writeHead(req.url === '/v1/me' ? 200 : 201, { 'content-type': 'application/json' });
    if (req.url === '/v1/me') return res.end(JSON.stringify({ data: { environment: 'live', scopes: ['contacts:write'], defaultLogbook: { logbookId: 'x' } } }));
    wrl.push({ auth: req.headers.authorization, body: JSON.parse(b) });
    res.end(JSON.stringify({ data: { id: 'c1' }, error: null }));
  });
}).listen(WRL, '127.0.0.1');
process.env.DIGISTATION_WRL_API = `http://127.0.0.1:${WRL}`;

fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'NA7KR', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
  ft8: { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false, txLevel: 0.3, myGrid: 'CN84' },
  rig: { kind: 'hamlib', host: '127.0.0.1', port: RIG, hamlibStart: false },
  rtty: { baud: BAUD, shift: SHIFT, rttyBits: BITS, rttyParity: PARITY, rttyStop: STOP },
  logging: { hrd: true, hrdHost: '127.0.0.1', hrdPort: HRD, wrl: true, wrlKeyPlain: 'wrl_live_testkey' },
}));

require('../dist/main/main.js');

app.whenReady().then(async () => {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 860);
  w.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('renderer:', msg); });
  const js = code => w.webContents.executeJavaScript(`(async () => { try { return await (${code.trim().startsWith('(') || code.trim().startsWith('[') || code.trim().startsWith('document') || code.trim().startsWith('!') || code.trim().startsWith('/') ? code : code}); } catch (e) { return 'ERR: ' + e.message + ' in ' + ${JSON.stringify('')} } })()`).then(v => { if (typeof v === 'string' && v.startsWith('ERR: ')) throw new Error(v + code.slice(0, 120)); return v; });
  await waitFor(() => js(`!!document.querySelector('#open-rtty')?.onclick`));
  await js(`document.querySelector('#open-rtty').click()`);
  await waitFor(() => js(`!!document.querySelector('.rtty-view .toolbar button.primary')`));
  await js(`document.querySelector('.rtty-view .toolbar button.primary').click()`);   // Start
  if (!(await waitFor(() => radio.mode === 'LSB', 8000))) return fail('radio not set to LSB on start: ' + radio.log.join(' | '));
  // put the tones on the signal: click 1500 Hz on the waterfall
  await js(`(() => { const c = document.querySelector('.rtty-view canvas.wf'); const r = c.getBoundingClientRect();
    c.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * 1500 / 3200, clientY: r.top + 10, bubbles: true })); })()`);
  if (!(await waitFor(() => js(`/DE K1ABC K1ABC/.test(document.querySelector('.rtty-rx').textContent)`), 30000))) {
    return fail('nothing decoded: ' + JSON.stringify(await js(`document.querySelector('.rtty-rx').textContent.slice(-200) + ' | ' + document.querySelector('.rtty-view .ft8-status').textContent`)));
  }
  console.log('receive OK — "' + (await js(`document.querySelector('.rtty-rx').textContent`)).trim().split('\n').pop() + '"');

  // grab the call with a double-click, answer with F2, back to receive
  await js(`(() => { const c = document.querySelector('.rtty-view .rtty-qso input'); c.value = 'K1ABC'; c.dispatchEvent(new Event('input')); })()`);
  await js(`document.querySelectorAll('.rtty-macros button')[1].click()`);   // F2 Answer
  if (!(await waitFor(() => radio.ptt.includes(true), 8000))) return fail('PTT not keyed');
  if (!(await waitFor(() => js(`[...document.querySelectorAll('.rtty-rx .tx')].map(s => s.textContent).join('').includes('K1ABC K1ABC DE NA7KR NA7KR NA7KR K')`), 20000))) return fail('sent text not echoed');
  if (!(await waitFor(() => radio.ptt.at(-1) === false, 15000))) return fail('PTT not released after <RX>: ' + JSON.stringify(radio.ptt));
  console.log('transmit OK — F2 answered K1ABC, PTT on then off after <RX>, sent text echoed');
  const shot = async name => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    for (let i = 0; i < 3; i++) { try { await sleep(800); fs.writeFileSync(path.join(shots, name), (await w.webContents.capturePage()).toPNG()); return; } catch { /* the capture sometimes fails once */ } }
    console.log(`(screenshot ${name} skipped)`);
  };
  await shot('rtty.png');

  // log it: ADIF file, HRD (UDP) and World Radio League
  await js(`(() => { const ins = document.querySelectorAll('.rtty-view .rtty-qso input'); ins[3].value = 'BOB'; ins[4].value = 'BOSTON MA'; ins[5].value = 'NAQP'; })()`);
  await js(`[...document.querySelectorAll('.rtty-qso button')].find(b => b.textContent === 'Log QSO').click()`);
  if (!(await waitFor(() => hrd.length && wrl.length, 10000))) return fail(`not logged everywhere (HRD ${hrd.length}, WRL ${wrl.length})`);
  const adif = fs.readFileSync(path.join(tmp, 'data', 'Logs', 'digistation.adi'), 'utf8');
  if (!/<call:5>K1ABC .*<mode:4>RTTY .*<band:3>20m .*<name:3>BOB /.test(adif)) return fail('ADIF: ' + adif.split('\n').pop());
  if (!/<mode:4>RTTY/.test(hrd[0])) return fail('HRD: ' + hrd[0]);
  const c = wrl[0].body;
  if (wrl[0].auth !== 'Bearer wrl_live_testkey' || c.call !== 'K1ABC' || c.mode !== 'RTTY' || c.band !== '20m' || c.name !== 'BOB' || c.notes !== 'NAQP') return fail('WRL: ' + JSON.stringify(wrl[0]));
  console.log(`log OK — ADIF, HRD Logbook and World Radio League (${c.freq} MHz ${c.mode} ${c.call})`);

  // the speed and shift lists: fldigi's values, and a custom shift
  const saved = () => JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).rtty ?? {};
  const pick = (title, value) => js(`(() => { const s = [...document.querySelectorAll('.rtty-view .toolbar select')].find(x => x.title.startsWith(${JSON.stringify(title)})); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change')); })()`);
  const opts = await js(`[...document.querySelectorAll('.rtty-view .toolbar select')].find(x => x.title.startsWith('Shift')).options.length`);
  if (opts !== 11) return fail('shift list has ' + opts + ' entries, not fldigi\'s 10 and Custom');
  await pick('Shift', '85');
  if (!(await waitFor(() => saved().shift === 85))) return fail('85 Hz not saved: ' + JSON.stringify(saved()));
  if (await js(`!document.querySelector('.rtty-view input.custom-shift').hidden`)) return fail('custom box shown for 85 Hz');
  await pick('Shift', 'custom');
  if (!(await waitFor(() => js(`!document.querySelector('.rtty-view input.custom-shift').hidden`)))) return fail('custom box not shown');
  await js(`(() => { const i = document.querySelector('.rtty-view input.custom-shift'); i.value = '600'; i.dispatchEvent(new Event('change')); i.blur(); })()`);
  if (!(await waitFor(() => saved().shift === 600))) return fail('custom 600 Hz not saved: ' + JSON.stringify(saved()));
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view .ft8-status').textContent.includes('600 Hz shift')`)))) return fail('status does not show 600 Hz: ' + (await js(`document.querySelector('.rtty-view .ft8-status').textContent`)));
  await pick('Speed', '300');
  if (!(await waitFor(() => saved().baud === 300))) return fail('300 baud not saved: ' + JSON.stringify(saved()));
  console.log('lists OK — 85 Hz, custom 600 Hz (box shown, status shows it), 300 baud, all saved');

  // data bits, parity (only shown for 7 and 8 bits) and stop bits
  const hidden = t => js(`[...document.querySelectorAll('.rtty-view .toolbar select')].find(x => x.title.startsWith(${JSON.stringify(t)})).hidden`);
  await pick('Data bits', '5');
  if (!(await waitFor(() => saved().rttyBits === 5 && hidden('Parity')))) return fail('5 bits: not saved, or parity shown: ' + JSON.stringify(saved()));
  await pick('Data bits', '7');
  if (!(await waitFor(() => saved().rttyBits === 7))) return fail('7 bits not saved: ' + JSON.stringify(saved()));
  if (!(await waitFor(async () => !(await hidden('Parity'))))) return fail('parity list not shown for 7 bits');
  await pick('Parity', 'odd');
  await pick('Stop', '2');
  if (!(await waitFor(() => saved().rttyParity === 'odd' && saved().rttyStop === 2))) return fail('parity / stop not saved: ' + JSON.stringify(saved()));
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view .ft8-status').textContent.includes('7 bits, odd parity, 2 stop')`)))) return fail('status does not show the framing: ' + (await js(`document.querySelector('.rtty-view .ft8-status').textContent`)));
  await shot('rtty-bits.png');
  console.log('framing OK — 5 bits (no parity list), 7 bits, odd parity, 2 stop bits, saved and shown');
  console.log('RTTY OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
