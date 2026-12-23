/**
 * File Name psk-test.js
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
 * Purpose : PSK on the keyboard screen.
 *
 * End-to-end test of PSK on the keyboard screen in the real app: a PSK31 recording (or the speed in
 * PSK_MODE: PSK63, PSK125, PSK250, QPSK31, QPSK63, PSK125R … PSK1000R, PSK63RC4 … PSK1000RC2, 8PSK125 … 8PSK1000, 8PSK125F … 8PSK1200F, OFDM500F, OFDM750F) through
 * Chromium's fake microphone (made here, with noise, 8 Hz off where we click, so the AFC has to pull
 * in), a fake rigctld for PTT and mode, a fake HRD Logbook (UDP) and a fake World Radio League API.
 *   npm run build && npx electron scripts/psk-test.js [screenshot folder]
 *   (PowerShell: $env:PSK_MODE='QPSK31'; npx electron scripts/psk-test.js)
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const dgram = require('dgram');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('psk-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-psk-'));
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
const fail = m => { console.error('PSK FAIL: ' + m); app.exit(1); };

// ---- the recording: K1ABC calling CQ at 1508 Hz, a little noise, looping
const { PskModulator, isPskMode } = require('../dist/main/psk.js');
const MODE = process.env.PSK_MODE || 'PSK31';
if (!isPskMode(MODE)) throw new Error('PSK_MODE: ' + MODE);
const TEXT = 'cq cq cq de K1ABC K1ABC K1ABC pse k\n';
// PSK_PILOT=1 (8PSK): the recording carries fldigi's pilot tone, and the test turns on the Pilot box
const PILOT = process.env.PSK_PILOT === '1';
// OFDM500F and OFDM750F: 4 Hz off (their AFC holds within half a phase step, 7.8 Hz)
const SIG = MODE.startsWith('OFDM') ? 1504 : 1508;
const mod = new PskModulator({ mode: MODE, centerHz: SIG, pilot: PILOT }, 48000, 0.3);
const parts = [mod.pskr || mod.psk8 ? mod.preamble() : mod.idle(40), mod.text(TEXT.repeat(4)), mod.idle(8), mod.postamble()];
const n = parts.reduce((a, b) => a + b.length, 0);
const pcm = Buffer.alloc(44 + n * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + n * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(48000, 24); pcm.writeUInt32LE(96000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(n * 2, 40);
let k = 0, seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
for (const p of parts) for (const v of p) pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round((v + rnd() * 0.08) * 32767))), 44 + 2 * k++);
const wav = path.join(tmp, 'psk.wav');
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
  logging: { hrd: true, hrdHost: '127.0.0.1', hrdPort: HRD, wrl: true, wrlKeyPlain: 'wrl_live_testkey' },
}));

require('../dist/main/main.js');

app.whenReady().then(async () => {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 860);
  w.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('renderer:', msg); });
  const js = code => w.webContents.executeJavaScript(`(async () => { try { return await (${code.trim().startsWith('(') || code.trim().startsWith('[') || code.trim().startsWith('document') || code.trim().startsWith('!') || code.trim().startsWith('/') ? code : code}); } catch (e) { return 'ERR: ' + e.message + ' in ' + ${JSON.stringify('')} } })()`).then(v => { if (typeof v === 'string' && v.startsWith('ERR: ')) throw new Error(v + code.slice(0, 120)); return v; });
  await waitFor(() => js(`!!document.querySelector('#open-psk')?.onclick`));
  await js(`document.querySelector('#open-psk').click()`);
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view .toolbar b')?.textContent === 'PSK31' && document.querySelector('.rtty-view').classList.contains('psk')`)))) return fail('the sidebar entry did not open PSK31');
  if (MODE !== 'PSK31') {
    // the speed from the mode list
    await js(`(() => { const s = document.querySelector('.rtty-view .toolbar select'); s.value = '${MODE}'; s.dispatchEvent(new Event('change')); })()`);
    if (!(await waitFor(() => js(`document.querySelector('.rtty-view .toolbar b')?.textContent === '${MODE}'`)))) return fail('the mode list did not switch to ' + MODE);
  }
  // the Pilot box: shown for 8PSK only
  const pilotShown = await js(`[...document.querySelectorAll('.rtty-view .toolbar label.check')].some(l => /Pilot/.test(l.textContent) && !l.hidden)`);
  if (pilotShown !== MODE.startsWith('8PSK')) return fail(`the Pilot box is ${pilotShown ? 'shown' : 'hidden'} at ${MODE}`);
  if (PILOT) {
    await js(`(() => { const b = [...document.querySelectorAll('.rtty-view .toolbar label.check')].find(l => /Pilot/.test(l.textContent)).querySelector('input'); b.checked = true; b.dispatchEvent(new Event('change')); })()`);
    if (!(await waitFor(async () => (await js(`window.packet.getSettings()`)).rtty.pskPilot === true))) return fail('the Pilot box did not save');
    console.log('pilot OK — the box is on and saved');
  }
  await js(`document.querySelector('.rtty-view .toolbar button.primary').click()`);   // Start
  if (!(await waitFor(() => radio.mode === 'USB', 8000))) return fail('radio not set to USB on start: ' + radio.log.join(' | '));
  // click 1500 Hz on the waterfall: 8 Hz below the signal
  await js(`(() => { const c = document.querySelector('.rtty-view canvas.wf'); const r = c.getBoundingClientRect();
    c.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * 1500 / 3200, clientY: r.top + 10, bubbles: true })); })()`);
  if (!(await waitFor(() => js(`/de K1ABC K1ABC/.test(document.querySelector('.rtty-rx').textContent)`), 30000))) {
    return fail('nothing decoded: ' + JSON.stringify(await js(`document.querySelector('.rtty-rx').textContent.slice(-200) + ' | ' + document.querySelector('.rtty-view .ft8-status').textContent`)));
  }
  console.log('receive OK — "' + (await js(`document.querySelector('.rtty-rx').textContent`)).trim().split('\n').pop() + '"');
  // the click lands within a few Hz of 1500 (one waterfall pixel); the AFC must put us on 1508
  const st = await js(`window.packet.rttyStatus()`);
  const hz = (await js(`window.packet.getSettings()`)).rtty.pskHz;
  if (!(Math.abs(hz + st.afcHz - SIG) < 1.5)) return fail(`AFC did not find the signal at ${SIG} Hz: clicked ${hz}, AFC ${st.afcHz}`);
  console.log(`AFC OK — clicked ${hz} Hz, AFC ${st.afcHz > 0 ? '+' : ''}${st.afcHz} Hz → on the signal at ${SIG}`);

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
    for (let i = 0; i < 3; i++) { try { w.show(); w.focus(); w.webContents.invalidate(); await sleep(800); fs.writeFileSync(path.join(shots, name), (await w.webContents.capturePage()).toPNG()); return; } catch { /* the capture sometimes fails once */ } }
    console.log(`(screenshot ${name} skipped)`);
  };
  await shot(`${MODE.toLowerCase()}.png`);

  // log it: ADIF file, HRD (UDP) and World Radio League
  await js(`(() => { const ins = document.querySelectorAll('.rtty-view .rtty-qso input'); ins[3].value = 'BOB'; ins[4].value = 'BOSTON MA'; ins[5].value = 'NAQP'; })()`);
  await js(`[...document.querySelectorAll('.rtty-qso button')].find(b => b.textContent === 'Log QSO').click()`);
  if (!(await waitFor(() => hrd.length && wrl.length, 10000))) return fail(`not logged everywhere (HRD ${hrd.length}, WRL ${wrl.length})`);
  const adif = fs.readFileSync(path.join(tmp, 'data', 'Logs', 'digistation.adi'), 'utf8');
  const last = adif.trim().split('\n').pop();
  const AMODE = MODE.startsWith('OFDM') ? 'OFDM' : 'PSK';
  if (!new RegExp(`<call:5>K1ABC .*<mode:${AMODE.length}>${AMODE} <submode:${MODE.length}>${MODE} .*<band:3>20m .*<name:3>BOB `).test(adif)) return fail('ADIF: ' + last);
  // dial 14.082 + about 1508 Hz audio, on USB
  const f = /<freq:\d+>([\d.]+)/.exec(last);
  if (!f || Math.abs(Number(f[1]) - (14.082 + SIG / 1e6)) > 0.000005) return fail('ADIF frequency: ' + last);
  if (!hrd[0].includes(`<submode:${MODE.length}>${MODE}`)) return fail('HRD: ' + hrd[0]);
  const c = wrl[0].body;
  if (wrl[0].auth !== 'Bearer wrl_live_testkey' || c.call !== 'K1ABC' || c.mode !== MODE || c.band !== '20m' || c.name !== 'BOB') return fail('WRL: ' + JSON.stringify(wrl[0]));
  console.log(`log OK — ADIF (${AMODE} / ${MODE}), HRD Logbook and World Radio League (${c.freq} MHz ${c.mode} ${c.call})`);

  // back to RTTY from the mode list: the radio goes to LSB, the PSK controls go away
  await js(`(() => { const s = document.querySelector('.rtty-view .toolbar select'); s.value = 'RTTY'; s.dispatchEvent(new Event('change')); })()`);
  if (!(await waitFor(() => radio.mode === 'LSB', 8000))) return fail('radio not set to LSB for RTTY: ' + radio.log.slice(-6).join(' | '));
  if (!(await waitFor(() => js(`!document.querySelector('.rtty-view').classList.contains('psk') && document.querySelector('.rtty-view .toolbar b').textContent === 'RTTY'`)))) return fail('screen did not switch to RTTY');
  console.log(`mode switch OK — ${MODE} → RTTY, radio USB → LSB`);

  // Settings → Modes: the sidebar is A to Z; untick Olivia and it leaves the sidebar and the mode list; back again
  const names = await js(`[...document.getElementById('open-ft8').parentElement.children].filter(li => !li.hidden).map(li => li.querySelector('.name').textContent)`);
  const sorted = [...names].sort((x, y) => x.localeCompare(y, 'en', { sensitivity: 'base' }));
  if (names.length !== 19 || names.join('|') !== sorted.join('|')) return fail('sidebar not A to Z (19 modes): ' + names.join(', '));
  const setOlivia = async on => {
    await js(`document.getElementById('open-settings').click()`);
    await waitFor(() => js(`!!document.querySelector('#settings-dialog[open] .tab-btn')`));
    await js(`[...document.querySelectorAll('#settings-dialog .tab-btn')].find(b => b.textContent === 'Modes').click()`);
    await js(`(() => { const l = [...document.querySelectorAll('#settings-dialog label.check')].find(l => l.textContent === 'Olivia'); const c = l.querySelector('input'); c.checked = ${on}; })()`);
    if (!on) await shot('settings-modes.png');
    await js(`document.querySelector('#settings-dialog button[type=submit]').click()`);
    await waitFor(() => js(`!document.querySelector('#settings-dialog[open]')`));
  };
  await setOlivia(false);
  if (!(await waitFor(() => js(`document.getElementById('open-olivia').hidden`), 8000))) return fail('Olivia not hidden in the sidebar: ' + JSON.stringify((await js(`window.packet.getSettings()`)).hiddenModes));
  if (!(await waitFor(() => js(`[...document.querySelector('.rtty-view .toolbar select').options].find(o => o.value === 'OLIVIA').hidden`), 8000))) return fail('Olivia not hidden in the mode list');
  if (JSON.stringify((await js(`window.packet.getSettings()`)).hiddenModes) !== '["olivia"]') return fail('hiddenModes not saved');
  await setOlivia(true);
  if (!(await waitFor(() => js(`!document.getElementById('open-olivia').hidden`), 8000))) return fail('Olivia not shown again');
  await shot('sidebar-modes.png');
  // Top: RTTY and PSK first (A to Z), then the rest A to Z, in the sidebar and the mode list; then back
  const setTop = async on => {
    await js(`document.getElementById('open-settings').click()`);
    await waitFor(() => js(`!!document.querySelector('#settings-dialog[open] .tab-btn')`));
    await js(`[...document.querySelectorAll('#settings-dialog .tab-btn')].find(b => b.textContent === 'Modes').click()`);
    await js(`[...document.querySelectorAll('#settings-dialog input[title^="Keep "]')].filter(c => /^Keep (RTTY|PSK)/.test(c.title)).forEach(c => { c.checked = ${on}; })`);
    if (on) await shot('settings-top.png');
    await js(`document.querySelector('#settings-dialog button[type=submit]').click()`);
    await waitFor(() => js(`!document.querySelector('#settings-dialog[open]')`));
  };
  await setTop(true);
  const topNames = await js(`[...document.getElementById('open-ft8').parentElement.children].map(li => li.querySelector('.name').textContent)`);
  const rest = topNames.slice(2), restSorted = [...rest].sort((x, y) => x.localeCompare(y, 'en', { sensitivity: 'base' }));
  if (!/^PSK/.test(topNames[0]) || topNames[1] !== 'RTTY' || rest.join('|') !== restSorted.join('|')) return fail('Top: sidebar ' + topNames.join(', '));
  const firstOpts = await js(`[...document.querySelector('.rtty-view .toolbar select').options].map(o => o.value)`);
  if (firstOpts[0] !== 'PSK31' || !firstOpts.indexOf('RTTY') || firstOpts[firstOpts.indexOf('RTTY') - 1] === 'CW') return fail('Top: mode list ' + firstOpts.slice(0, 5).join(', '));
  await shot('sidebar-top.png');
  await setTop(false);
  if (!(await waitFor(async () => (await js(`document.getElementById('open-ft8').parentElement.firstElementChild.id`)) === 'open-contestia', 8000))) return fail('Top: not back to A to Z');
  console.log('modes OK — sidebar A to Z, Olivia hidden from the sidebar and the mode list, then shown again; RTTY and PSK kept at the top, then back');
  console.log(`${MODE} OK`);
  app.exit(0);
}).catch(e => fail(e.stack || e));
