/**
 * File Name wefax-test.js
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
 * Purpose : Weather fax on the keyboard screen.
 *
 * End-to-end test of WEFAX (receive only) on the keyboard screen in the real app: a recording of a weather chart
 * at 1900 Hz (APT start, phasing, a test chart, APT stop), through Chromium's fake microphone, a fake rigctld for
 * mode, a fake HRD Logbook (UDP) and a fake World Radio League API. Checks the picture on the screen and the PNG
 * saved, that there is no way to transmit, logs as FAX, changes to IOC 288, then goes back to RTTY.
 *   npm run build && npx electron scripts/wefax-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const dgram = require('dgram');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('wefax-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-wefax-'));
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
const fail = m => { console.error('WEFAX FAIL: ' + m); app.exit(1); };

// ---- the recording: a weather chart at 1000 Hz, a little noise, looping
const { WefaxModulator, wefaxWidth } = require('../dist/main/wefax.js');
const SPEED = 'WEFAX576';
const OTHER = 'WEFAX288';
const wefaxTitle = m => `${m === 'WEFAX288' ? 'WEFAX IOC 288' : 'WEFAX IOC 576'} · 120 lpm`;
// the chart: grey bars across, then a chequerboard
const W = wefaxWidth(SPEED), H = 30, pixels = new Uint8Array(W * H);
for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) pixels[r * W + c] = r < 10 ? Math.floor((c * 8) / W) * 36 : ((Math.floor(c / 60) + Math.floor(r / 5)) % 2 ? 255 : 0);
const mod = new WefaxModulator(SPEED, 120, 48000, 0.3);
const parts = [new Float32Array(24000), mod.chart({ pixels, width: W, height: H }, { phasingLines: 10, aptSeconds: 5, blackSeconds: 2 }), new Float32Array(24000)];
const n = parts.reduce((a, b) => a + b.length, 0);
const pcm = Buffer.alloc(44 + n * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + n * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(48000, 24); pcm.writeUInt32LE(96000, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(n * 2, 40);
let k = 0, seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
for (const p of parts) for (const v of p) pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round((v + rnd() * 0.08) * 32767))), 44 + 2 * k++);
const wav = path.join(tmp, 'wefax.wav');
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
  rtty: { wefaxMode: SPEED, wefaxLpm: 120, wefaxHz: 1900 },
  logging: { hrd: true, hrdHost: '127.0.0.1', hrdPort: HRD, wrl: true, wrlKeyPlain: 'wrl_live_testkey' },
}));

require('../dist/main/main.js');

app.whenReady().then(async () => {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 860);
  w.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('renderer:', msg); });
  const js = code => w.webContents.executeJavaScript(`(async () => { try { return await (${code.trim().startsWith('(') || code.trim().startsWith('[') || code.trim().startsWith('document') || code.trim().startsWith('!') || code.trim().startsWith('/') ? code : code}); } catch (e) { return 'ERR: ' + e.message + ' in ' + ${JSON.stringify('')} } })()`).then(v => { if (typeof v === 'string' && v.startsWith('ERR: ')) throw new Error(v + code.slice(0, 120)); return v; });
  await waitFor(() => js(`!!document.querySelector('#open-wefax')?.onclick`));
  await js(`document.querySelector('#open-wefax').click()`);
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view .toolbar b')?.textContent === ${JSON.stringify(wefaxTitle(SPEED))}`)))) return fail('the sidebar entry did not open ' + wefaxTitle(SPEED));
  await js(`document.querySelector('.rtty-view .toolbar button.primary').click()`);   // Start
  if (!(await waitFor(() => radio.mode === 'USB', 8000))) return fail('radio not set to USB on start: ' + radio.log.join(' | '));
  // click the middle of the signal at 1900 Hz on the waterfall
  await js(`(() => { const c = document.querySelector('.rtty-view canvas.wf'); const r = c.getBoundingClientRect();
    c.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * 1900 / 3200, clientY: r.top + 10, bubbles: true })); })()`);
  // the picture: lines on the screen, then saved when APT stop comes
  if (!(await waitFor(() => js(`/picture, line [1-9]/.test(document.querySelector('.rtty-view .toolbar .clock').textContent)`), 90000))) {
    return fail('no picture: ' + (await js(`document.querySelector('.rtty-view .toolbar .clock').textContent + ' | ' + document.querySelector('.rtty-view .ft8-status').textContent`)));
  }
  console.log('picture OK — ' + (await js(`document.querySelector('.rtty-view .toolbar .clock').textContent`)));
  const folder = path.join(tmp, 'data', 'WEFAX');
  if (!(await waitFor(() => fs.existsSync(folder) && fs.readdirSync(folder).some(f => f.endsWith('.png')), 90000))) return fail('no PNG saved: ' + (await js(`document.querySelector('.rtty-view .toolbar .clock').textContent`)));
  const png = fs.readFileSync(path.join(folder, fs.readdirSync(folder).find(f => f.endsWith('.png'))));
  const pw = png.readUInt32BE(16), ph = png.readUInt32BE(20);
  if (png.toString('latin1', 1, 4) !== 'PNG' || pw !== W || ph < H || ph > H + 10) return fail(`PNG ${pw} x ${ph}`);
  if (!(await waitFor(() => js(`/1 saved, last wefax_\\d{8}_\\d{6}\\.png/.test(document.querySelector('.rtty-view .toolbar .clock').textContent)`)))) return fail('saved file not shown: ' + (await js(`document.querySelector('.rtty-view .toolbar .clock').textContent`)));
  // the canvas has the chequerboard: both black and white in its lower part
  const seen = await js(`(() => { const c = document.querySelector('canvas.wefax-pic'); const d = c.getContext('2d').getImageData(0, 0, c.width, 40).data; let lo = 0, hi = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] < 40) lo++; if (d[i] > 215) hi++; } return [lo, hi, getComputedStyle(c).display]; })()`);
  if (seen[2] === 'none' || seen[0] < 2000 || seen[1] < 2000) return fail('picture not on the screen: ' + JSON.stringify(seen));
  console.log(`saved OK — ${pw} x ${ph} PNG in the WEFAX folder, picture on the screen`);

  // a call for the log; and no way to transmit
  await js(`(() => { const c = document.querySelector('.rtty-view .rtty-qso input'); c.value = 'K1ABC'; c.dispatchEvent(new Event('input')); })()`);
  if (!(await js(`getComputedStyle(document.querySelector('.rtty-txrow')).display === 'none' && getComputedStyle(document.querySelector('.rtty-macros')).display === 'none'`))) return fail('the TX row or macros are showing');
  if (radio.ptt.length) return fail('PTT keyed: ' + JSON.stringify(radio.ptt));
  console.log('receive only OK — no TX row, no macros, PTT never keyed');
  const shot = async name => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    for (let i = 0; i < 3; i++) { try { await sleep(800); fs.writeFileSync(path.join(shots, name), (await w.webContents.capturePage()).toPNG()); return; } catch { /* the capture sometimes fails once */ } }
    console.log(`(screenshot ${name} skipped)`);
  };
  await shot('wefax.png');

  // log it: ADIF file, HRD (UDP) and World Radio League
  await js(`(() => { const ins = document.querySelectorAll('.rtty-view .rtty-qso input'); ins[3].value = 'BOB'; ins[4].value = 'BOSTON MA'; ins[5].value = 'NAQP'; })()`);
  await js(`[...document.querySelectorAll('.rtty-qso button')].find(b => b.textContent === 'Log QSO').click()`);
  if (!(await waitFor(() => hrd.length && wrl.length, 10000))) return fail(`not logged everywhere (HRD ${hrd.length}, WRL ${wrl.length})`);
  const adif = fs.readFileSync(path.join(tmp, 'data', 'Logs', 'digistation.adi'), 'utf8');
  const last = adif.trim().split('\n').pop();
  if (!/<call:5>K1ABC .*<mode:3>FAX .*<band:3>20m .*<name:3>BOB /.test(adif)) return fail('ADIF: ' + last);
  if (!/<mode:3>FAX /.test(hrd[0])) return fail('HRD: ' + hrd[0]);
  const c = wrl[0].body;
  if (wrl[0].auth !== 'Bearer wrl_live_testkey' || c.call !== 'K1ABC' || c.mode !== 'FAX' || c.band !== '20m' || c.name !== 'BOB') return fail('WRL: ' + JSON.stringify(wrl[0]));
  console.log(`log OK — ADIF (FAX), HRD Logbook and World Radio League (${c.freq} MHz ${c.mode} ${c.call})`);

  // another speed from the speed list: the title follows, and it is saved
  await js(`(() => { const s = [...document.querySelectorAll('.rtty-view .toolbar select')].find(x => !x.hidden && [...x.options].some(o => o.value === ${JSON.stringify(OTHER)})); s.value = ${JSON.stringify(OTHER)}; s.dispatchEvent(new Event('change')); })()`);
  if (!(await waitFor(() => js(`document.querySelector('.rtty-view .toolbar b').textContent === ${JSON.stringify(wefaxTitle(OTHER))}`)))) return fail('mode list did not switch to ' + wefaxTitle(OTHER));
  if (!(await waitFor(() => JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).rtty?.wefaxMode === OTHER))) return fail(OTHER + ' not saved');
  console.log(`mode OK — ${wefaxTitle(SPEED)} → ${wefaxTitle(OTHER)}, saved`);

  // back to RTTY from the mode list: the radio goes to LSB
  await js(`(() => { const s = document.querySelector('.rtty-view .toolbar select'); s.value = 'RTTY'; s.dispatchEvent(new Event('change')); })()`);
  if (!(await waitFor(() => radio.mode === 'LSB', 8000))) return fail('radio not set to LSB for RTTY: ' + radio.log.slice(-6).join(' | '));
  if (!(await waitFor(() => js(`!document.querySelector('.rtty-view').classList.contains('psk') && document.querySelector('.rtty-view .toolbar b').textContent === 'RTTY'`)))) return fail('screen did not switch to RTTY');
  console.log('mode switch OK — WEFAX → RTTY, radio USB → LSB');
  console.log('WEFAX OK');
  app.exit(0);
}).catch(e => fail(e.stack || e));
