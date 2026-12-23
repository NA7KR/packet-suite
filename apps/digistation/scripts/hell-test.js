/**
 * File Name hell-test.js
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
 * Purpose : The Hell modes on the keyboard screen.
 *
 * End-to-end test of Feld Hell (or HELL_MODE: SLOWHELL, HELLX5, HELLX9, FSKH245, FSKH105, HELL80) on the
 * keyboard screen in the real app: a recording of K1ABC calling CQ at 1000 Hz (Hell X9: 1700), through Chromium's fake microphone, a fake rigctld for PTT and mode, a fake
 * HRD Logbook (UDP) and a fake World Radio League API. Checks the picture strip is painted, answers
 * with F2, logs as HELL (the variants with their submode), switches the Hell mode list. The waits grow with how
 * slow the mode is: Slow Hell (8 times slower than Feld Hell) takes about 5 minutes.
 *   npm run build && npx electron scripts/hell-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const dgram = require('dgram');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('hell-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-hell-'));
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
const fail = m => { console.error('HELL FAIL: ' + m); app.exit(1); };

// ---- the recording: K1ABC calling CQ in Feld Hell at 1000 Hz, a little noise, looping
const { HellModulator, hellName, hellShape } = require('../dist/main/hell.js');
const { HELL_LOG_MODE } = require('../dist/shared/types.js');
const HM = process.env.HELL_MODE || 'FELDHELL';
const HZ = HM === 'HELLX9' ? 1700 : 1000;
const OTHER = HM === 'FSKH245' ? 'HELL80' : 'FSKH245';
const LOGMODE = HELL_LOG_MODE[HM];
const TEXT = 'CQ CQ DE K1ABC K1ABC K ';
/** how many times slower than Feld Hell: the waits for the picture and the transmission grow by this */
const SLOW = Math.max(1, 17.5 / hellShape(HM).colRate);
const mod = new HellModulator({ centerHz: HZ, mode: HM }, 48000, 0.3);
const parts = [new Float32Array(24000), mod.preamble(), mod.text(TEXT.repeat(2)), mod.postamble(), new Float32Array(24000)];
const n = parts.reduce((a, b) => a + b.length, 0);
const pcm = Buffer.alloc(44 + n * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + n * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(48000, 24); pcm.writeUInt32LE(96000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(n * 2, 40);
let k = 0, seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
for (const p of parts) for (const v of p) pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round((v + rnd() * 0.08) * 32767))), 44 + 2 * k++);
const wav = path.join(tmp, 'hell.wav');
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
  rtty: { hellMode: HM, hellHz: HZ },
  logging: { hrd: true, hrdHost: '127.0.0.1', hrdPort: HRD, wrl: true, wrlKeyPlain: 'wrl_live_testkey' },
}));

require('../dist/main/main.js');

app.whenReady().then(async () => {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 860);
  w.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('renderer:', msg); });
  const js = code => w.webContents.executeJavaScript(`(async () => { try { return await (${code.trim().startsWith('(') || code.trim().startsWith('[') || code.trim().startsWith('document') || code.trim().startsWith('!') || code.trim().startsWith('/') ? code : code}); } catch (e) { return 'ERR: ' + e.message + ' in ' + ${JSON.stringify('')} } })()`).then(v => { if (typeof v === 'string' && v.startsWith('ERR: ')) throw new Error(v + code.slice(0, 120)); return v; });
  await waitFor(() => js(`!!document.querySelector('#open-hell')?.onclick`));
  await js(`document.querySelector('#open-hell').click()`);
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view .toolbar b')?.textContent === ${JSON.stringify(hellName(HM))}`)))) return fail('the sidebar entry did not open ' + hellName(HM));
  await js(`document.querySelector('.rtty-view .toolbar button.primary').click()`);   // Start
  if (!(await waitFor(() => radio.mode === 'USB', 8000))) return fail('radio not set to USB on start: ' + radio.log.join(' | '));
  // click 1000 Hz on the waterfall, on the signal
  await js(`(() => { const c = document.querySelector('.rtty-view canvas.wf'); const r = c.getBoundingClientRect();
    c.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * ${HZ} / 3200, clientY: r.top + 10, bubbles: true })); })()`);
  // the picture strip: bright dots (the green of the painted text) across a good part of it
  const lit = `(() => { const c = document.querySelector('.rtty-view canvas.hell-strip'); if (!c || c.hidden) return 0;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 150) n++; return n; })()`;
  if (!(await waitFor(async () => (await js(lit)) > 3000, 40000 * SLOW))) return fail('the picture strip was not painted: ' + (await js(lit)) + ' bright dots');
  console.log('receive OK — the picture strip is painted (' + (await js(lit)) + ' bright dots)');

  // grab the call with a double-click, answer with F2, back to receive
  await js(`(() => { const c = document.querySelector('.rtty-view .rtty-qso input'); c.value = 'K1ABC'; c.dispatchEvent(new Event('input')); })()`);
  await js(`document.querySelectorAll('.rtty-macros button')[1].click()`);   // F2 Answer
  if (!(await waitFor(() => radio.ptt.includes(true), 8000))) return fail('PTT not keyed');
  if (!(await waitFor(() => js(`[...document.querySelectorAll('.rtty-rx .tx')].map(s => s.textContent).join('').includes('DE NA7KR')`), 40000 * SLOW))) return fail('sent text not echoed');
  if (!(await waitFor(() => radio.ptt.at(-1) === false, 60000 * SLOW))) return fail('PTT not released after <RX>: ' + JSON.stringify(radio.ptt));
  console.log('transmit OK — F2 answered K1ABC, PTT on then off after <RX>, sent text echoed');
  const shot = async name => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    for (let i = 0; i < 3; i++) { try { await sleep(800); fs.writeFileSync(path.join(shots, name), (await w.webContents.capturePage()).toPNG()); return; } catch { /* the capture sometimes fails once */ } }
    console.log(`(screenshot ${name} skipped)`);
  };
  await shot('hell.png');

  // log it: ADIF file, HRD (UDP) and World Radio League
  await js(`(() => { const ins = document.querySelectorAll('.rtty-view .rtty-qso input'); ins[3].value = 'BOB'; ins[4].value = 'BOSTON MA'; ins[5].value = 'NAQP'; })()`);
  await js(`[...document.querySelectorAll('.rtty-qso button')].find(b => b.textContent === 'Log QSO').click()`);
  if (!(await waitFor(() => hrd.length && wrl.length, 10000))) return fail(`not logged everywhere (HRD ${hrd.length}, WRL ${wrl.length})`);
  const adif = fs.readFileSync(path.join(tmp, 'data', 'Logs', 'digistation.adi'), 'utf8');
  const last = adif.trim().split('\n').pop();
  const sub = LOGMODE === 'HELL' ? '' : `<submode:${LOGMODE.length}>${LOGMODE} `;
  if (!new RegExp(`<call:5>K1ABC .*<mode:4>HELL ${sub}.*<band:3>20m .*<name:3>BOB `).test(adif)) return fail('ADIF: ' + last);
  if (!sub && /<submode/.test(last)) return fail('ADIF: Feld Hell with a submode: ' + last);
  if (!/<mode:4>HELL/.test(hrd[0])) return fail('HRD: ' + hrd[0]);
  const c = wrl[0].body;
  if (wrl[0].auth !== 'Bearer wrl_live_testkey' || c.call !== 'K1ABC' || c.mode !== 'HELL' || c.band !== '20m' || c.name !== 'BOB') return fail('WRL: ' + JSON.stringify(wrl[0]));
  console.log(`log OK — ADIF (HELL${sub ? ' ' + LOGMODE : ''}), HRD Logbook and World Radio League (${c.freq} MHz ${c.mode} ${c.call})`);

  // another Hell mode from its list: the title follows and it is saved
  await js(`(() => { const s = [...document.querySelectorAll('.rtty-view .toolbar select')].find(x => !x.hidden && [...x.options].some(o => o.value === 'HELL80')); s.value = ${JSON.stringify(OTHER)}; s.dispatchEvent(new Event('change')); })()`);
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view .toolbar b').textContent === ${JSON.stringify(hellName(OTHER))}`)))) return fail('Hell list did not switch to ' + hellName(OTHER));
  if (!(await waitFor(() => JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).rtty?.hellMode === OTHER))) return fail(OTHER + ' not saved');
  console.log(`Hell mode OK — ${hellName(HM)} → ${hellName(OTHER)}, saved`);

  // back to RTTY from the mode list: the radio goes to LSB
  await js(`(() => { const s = document.querySelector('.rtty-view .toolbar select'); s.value = 'RTTY'; s.dispatchEvent(new Event('change')); })()`);
  if (!(await waitFor(() => radio.mode === 'LSB', 8000))) return fail('radio not set to LSB for RTTY: ' + radio.log.slice(-6).join(' | '));
  if (!(await waitFor(() => js(`!document.querySelector('.rtty-view').classList.contains('psk') && document.querySelector('.rtty-view .toolbar b').textContent === 'RTTY'`)))) return fail('screen did not switch to RTTY');
  console.log('mode switch OK — Hell → RTTY, radio USB → LSB');
  console.log('HELL OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
