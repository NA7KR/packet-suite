/**
 * File Name waterfall-test.js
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
 * Purpose : The waterfall and its controls.
 *
 * The waterfall in the real app, on the FT8 screen, on the keyboard screen (PSK31) and in the web interface: a made-up band
 * (noise with a receiver's slope, FT8-like signals, a carrier, PSK31) through Chromium's fake microphone. Checks that what is
 * drawn, the markers and a click agree on the frequency for the whole range and a part, that nothing is lost when the window
 * changes size, the drawing at 200 %, the import of palettes and WSJT-X.ini, and that all of it is still there afterwards.
 *   npm run build && npx electron scripts/waterfall-test.js [folder for pictures]
 *   WF_PLAIN=1: only the two first pictures, which also works with a DigiStation from before the controls
 */
const { app, BrowserWindow, session } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('waterfall-test.js'));
const plain = process.env.WF_PLAIN === '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-wf-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = m => { console.error('WATERFALL FAIL: ' + m); app.exit(1); };
const ok = (what, good, got = '') => { if (!good) throw new Error(`${what}${got === '' ? '' : ': ' + JSON.stringify(got)}`); console.log('ok  ' + what + (got === '' ? '' : ` (${JSON.stringify(got)})`)); };
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(200); }
  return null;
}

// ---- the band: 60 s, starting at a period's start
const { fskWave } = require('../dist/main/txmodes.js');
const { PskModulator } = require('../dist/main/psk.js');
const RATE = 48000, N = RATE * 60, CARRIER = 1500, PSK = 2208;
let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
const band = new Float32Array(N);
{
  // white noise through a receiver's filter: nothing under 250 Hz or over 2800, and less and less towards the top
  let a = 0, b = 0, c = 0, d = 0, e = 0;
  const k = f => 1 - Math.exp(-2 * Math.PI * f / RATE);
  for (let i = 0; i < N; i++) {
    a += k(1100) * (rnd() - a); const x = a + 0.12 * rnd();
    b += k(2600) * (x - b); c += k(2600) * (b - c); d += k(2600) * (c - d); e += k(220) * (d - e);
    band[i] = 0.5 * (d - e);
  }
  for (const [f0, amp, odd] of [[420, 0.004, 0], [760, 0.012, 0], [1010, 0.002, 1], [1180, 0.02, 0], [1330, 0.003, 1], [1720, 0.006, 0], [1905, 0.0015, 1], [2050, 0.004, 0], [2480, 0.002, 1]]) {
    for (let p = odd; p < 4; p += 2) {
      const w = fskWave(Array.from({ length: 79 }, () => Math.floor((rnd() + 0.5) * 8)), f0, 6.25, 1920, RATE, amp);
      for (let i = 0; i < w.length && i + (p * 15 + 0.5) * RATE < N; i++) band[i + (p * 15 + 0.5) * RATE] += w[i];
    }
  }
  const mod = new PskModulator({ mode: 'PSK31', centerHz: PSK }, RATE, 0.02);
  let i = 0;
  for (const part of [mod.idle(40), mod.text('cq cq cq de K1ABC K1ABC pse k\n'.repeat(8))]) for (const v of part) if (i < N) band[i++] += v;
  for (let j = 0; j < N; j++) band[j] += 0.02 * Math.sin(2 * Math.PI * CARRIER * j / RATE);
}
const wav = Buffer.alloc(44 + N * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + N * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(N * 2, 40);
for (let i = 0; i < N; i++) wav.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(band[i] * 32767))), 44 + 2 * i);
fs.writeFileSync(path.join(tmp, 'band.wav'), wav);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', path.join(tmp, 'band.wav'));
app.commandLine.appendSwitch('mute-audio');

const PORT = 18200 + Math.floor(Math.random() * 200), base = `http://127.0.0.1:${PORT}`;
const pass = crypto.randomBytes(12).toString('hex'), salt = crypto.randomBytes(16);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [],
  ft8: { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false, txLevel: 0.3, myGrid: 'CN84' }, rig: { kind: 'vox' },
  web: { enabled: true, port: PORT, bindAll: false, username: 'N0CALL', passwordSalt: salt.toString('hex'), passwordHash: crypto.scryptSync(pass, salt, 32).toString('hex') },
}));
process.env.DIGISTATION_NO_DOWNLOADS = '1';
require('../dist/main/main.js');
app.whenReady().then(run).then(() => { console.log('WATERFALL OK'); app.exit(0); }).catch(e => fail(e.stack || e));

/** What the page needs to be asked about a waterfall; `s` is the screen it is on. */
const HELP = `const w = ms => new Promise(r => setTimeout(r, ms));
  const wf = s => document.querySelector(s + ' canvas.wf'), box = s => document.querySelector(s + ' .wf-box');
  const input = (s, label) => [...box(s).querySelectorAll('.wf-set label, .wf-set .wf-group')].find(l => l.textContent.trim().startsWith(label))?.querySelector('input,select');
  const put = (el, v, ev = 'change') => { if (el.type === 'checkbox') el.checked = v; else el.value = v; el.dispatchEvent(new Event(ev)); };
  const range = async (s, lo, hi) => { const [a, b] = box(s).querySelectorAll('.wf-set input[type=number]'); a.value = lo; b.value = hi; b.dispatchEvent(new Event('change')); await w(200); };
  const clickAt = (s, x) => { const r = wf(s).getBoundingClientRect(); wf(s).dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * x, clientY: r.top + 60, bubbles: true })); };
  // the place (0 to 1) of the signal near x, over the newest 60 lines: the middle of what is yellow to red in DigiStation's palette
  const strongest = (s, x, near) => { const c = wf(s), W = c.width, d = c.getContext('2d').getImageData(0, 0, W, 60).data; let n = 0, sum = 0;
    for (let i = Math.max(0, Math.floor((x - near) * W)); i < Math.min(W, (x + near) * W); i++) for (let y = 0; y < 60; y++) if (d[4 * (y * W + i)] > 190) { n++; sum += i + 0.5; } return n ? sum / n / W : -1; };
  // how many lines of the picture hold something (more than one colour)
  const filled = s => { const c = wf(s), d = new Uint32Array(c.getContext('2d').getImageData(0, 0, c.width, c.height).data.buffer); let n = 0;
    for (let y = 0; y < c.height; y++) { const l = d.subarray(y * c.width, (y + 1) * c.width); if (l.some(v => v !== l[0])) n++; } return n; };
  const give = async (s, name, text) => { const f = box(s).querySelector('input[type=file]'), t = new DataTransfer(); t.items.add(new File([text], name)); f.files = t.files; f.dispatchEvent(new Event('change')); await w(500); };
  const toasts = () => [...document.querySelectorAll('.toast')].map(t => t.textContent);
`;
/** Runs code in a window's page. */
const asker = win => code => win.webContents.executeJavaScript(`(async () => { ${HELP} ${code} })()`);
/** Saves a picture of a window. */
async function shot(win, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  win.webContents.invalidate();
  await sleep(700);
  fs.writeFileSync(path.join(shots, name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const DECODES = [['CQ W1AW FN31', 420], ['CQ K1ABC FN42', 760], ['W1AW K1ABC -12', 1180], ['CQ G4ABC IO91', 1720], ['W9XYZ G0ABC RR73', 2050]];

/** Range, markers and clicks agree with what is drawn. */
async function agrees(js, s, lo, hi, hz, readBack, mark) {
  await js(`await range('${s}', ${lo}, ${hi});`);
  const want = (hz - lo) / (hi - lo), px = 1 / await js(`return wf('${s}').clientWidth`), near = 30 / (hi - lo);
  const seen = await js(`return strongest('${s}', ${want}, ${near})`);
  ok(`${s} ${lo}-${hi}: the signal at ${hz} Hz is drawn there`, Math.abs(seen - want) * (hi - lo) < Math.max(5, 2 * px * (hi - lo)), Math.round(lo + seen * (hi - lo)));
  await js(`clickAt('${s}', ${want}); await w(500);`);
  const set = await readBack();
  ok(`${s} ${lo}-${hi}: a click on it sets that frequency`, Math.abs(set - hz) <= 1 + px * (hi - lo), set);
  const at = await waitFor(async () => { const m = await js(`const c = wf('${s}').getBoundingClientRect(), m = document.querySelector('${s} ${mark}').getBoundingClientRect(); return (m.left - c.left) / c.width`); return Math.abs(m - (set - lo) / (hi - lo)) < 3 * px && m; }, 3000);
  ok(`${s} ${lo}-${hi}: the marker stands on it`, !!at);
}

/** The test itself. */
async function run() {
  const w = await waitFor(() => BrowserWindow.getAllWindows().find(x => x.isVisible()));
  w.setContentSize(1280, 800);
  const js = asker(w);
  w.webContents.on('console-message', e => { if (e.level === 'error') console.log('renderer:', e.message); });
  const FT8 = '.ft8-view:not(.rtty-view)', KEY = '.rtty-view';
  await waitFor(() => js(`return !!document.querySelector('#open-ft8')?.onclick`));
  await js(`document.querySelector('#open-ft8').click(); await w(500);`);
  // the hidden audio window: now and then it does not load (seen before this test was made), and the app would hear nothing
  await js(`await Promise.race([window.packet.audioDevices().catch(() => 0), w(8000)]);`);
  const audio = BrowserWindow.getAllWindows().find(x => x !== w && !x.isVisible());
  if (audio) await waitFor(() => !audio.webContents.isLoading(), 20000);
  if (audio && !(await audio.webContents.executeJavaScript('location.href').catch(() => '')).endsWith('audio.html')) { console.log('note: the audio window had not loaded; loaded again'); await audio.loadFile(path.join(__dirname, '..', 'dist', 'web', 'renderer', 'audio.html')); }
  await sleep(15000 - Date.now() % 15000 - 150);
  await js(`await window.packet.ft8Start();`);
  const decodes = () => w.webContents.send('ft8', { type: 'decodes', decodes: DECODES.map(([msg, freq], i) => { const slot = Math.floor(Date.now() / 15000) * 15000 - 15000; return { slot, utc: new Date(slot).toISOString().slice(11, 19).replace(/:/g, ''), snr: -3 - 2 * i, dt: 0.1, freq, msg, mode: 'FT8', doubtful: false }; }) });
  await sleep(34000);
  decodes();
  await shot(w, 'ft8');
  if (plain) {
    await js(`await window.packet.ft8Stop(); document.querySelector('#open-psk').click(); await w(800); await window.packet.rttyStart();`);
    await sleep(20000);
    await shot(w, 'psk');
    return;
  }
  ok('FT8: the picture fills up', await js(`return filled('${FT8}')`) > 120, await js(`return filled('${FT8}')`));
  ok('FT8: drawn in the screen\'s own pixels', await js(`const c = wf('${FT8}'); return Math.abs(c.width - c.clientWidth * devicePixelRatio) < 1 && Math.abs(c.height - c.clientHeight * devicePixelRatio) < 1`));
  await js(`box('${FT8}').querySelector('.wf-gear').click(); await w(200);`);
  await shot(w, 'ft8-controls');

  const txHz = () => js(`return (await window.packet.ft8TxState()).txFreq`);
  await agrees(js, FT8, 0, 3200, CARRIER, txHz, '.wf-tx');
  await agrees(js, FT8, 1000, 2000, CARRIER, txHz, '.wf-tx');
  decodes();
  const labels = await js(`await w(200); const c = wf('${FT8}').getBoundingClientRect(); return [...document.querySelectorAll('${FT8} .wf-mark')].filter(m => m.offsetWidth).map(m => { const r = m.getBoundingClientRect(); return Math.round(1000 + 1000 * (r.left + r.width / 2 - c.left) / c.width); })`);
  ok('FT8 1000-2000: only the stations in the range have labels, at their frequencies', labels.length === 2 && Math.abs(labels[0] - 1180) < 3 && Math.abs(labels[1] - 1720) < 3, labels);
  await shot(w, 'ft8-1000-2000');

  // palettes and WSJT-X.ini
  await js(`await give('${FT8}', 'My night colours.pal', '0;0;0\\n40;0;0\\n160;40;0\\n255;180;0\\n255;255;220\\n');`);
  const saved = () => JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).palettes;
  ok('a palette is imported, chosen and saved', await js(`return input('${FT8}', 'Palette').value`) === 'own:My night colours' && saved()?.[0]?.colours.length === 5);
  await shot(w, 'ft8-imported-palette');
  await js(`await give('${FT8}', 'broken.pal', '0;0;0\\n1;2;300\\n');`);
  ok('a wrong file is refused, with the reason', (await js(`return toasts()`)).some(t => /broken\.pal: Line 2: .*0 to 255/.test(t)) && saved().length === 1);
  await js(`await give('${FT8}', 'WSJT-X.ini', '[WideGraph]\\nPlotGain=10\\nPlotZero=-5\\nWaterfallAvg=2\\nFlatten=true\\nStartFreq=200\\nBinsPerPixel=3\\nPlotWidth=1200\\nWaterfallPalette=Fldigi\\n');`);
  const ini = await js(`return ['Gain', 'Zero', 'Average', 'Palette'].map(l => input('${FT8}', l).value)`);
  ok('WSJT-X.ini is taken over', JSON.stringify(ini) === '["10","-5","3","wsjtx:Fldigi"]', ini);
  await shot(w, 'ft8-from-wsjtx-ini');

  // the window changes size: the past stays
  await js(`box('${FT8}').querySelector('.wf-set > button').click(); await w(300);`);
  ok('Reset', JSON.stringify(await js(`return [input('${FT8}', 'Gain').value, input('${FT8}', 'Palette').value]`)) === '["0","digistation"]');
  const was = await js(`return filled('${FT8}')`);
  w.setContentSize(900, 700); await sleep(500);
  const small = await js(`const c = wf('${FT8}'); return [filled('${FT8}'), c.width === Math.round(c.clientWidth * devicePixelRatio)]`);
  w.setContentSize(1280, 800); await sleep(500);
  const back = await js(`return filled('${FT8}')`);
  ok('nothing is lost when the window gets smaller and larger again', small[0] >= was - 2 && small[1] && back >= was - 2, [was, small[0], back]);
  await js(`put(input('${FT8}', 'Height'), 320, 'input'); await w(300);`);
  const high = await js(`return [wf('${FT8}').clientHeight, filled('${FT8}')]`);
  ok('higher: older lines come into sight', high[0] === 320 && high[1] > was + 20, high);
  await js(`put(input('${FT8}', 'Average'), 4, 'input'); await w(300);`);
  await shot(w, 'ft8-high-average');

  // at 200 %
  w.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width: 1280, height: 800 }, viewSize: { width: 1280, height: 800 }, deviceScaleFactor: 2, viewPosition: { x: 0, y: 0 }, scale: 1 });
  await sleep(700);
  const twice = await js(`const c = wf('${FT8}'); return [devicePixelRatio, c.width / c.clientWidth, c.height / c.clientHeight]`);
  ok('at 200 %: twice the pixels', JSON.stringify(twice) === '[2,2,2]', twice);
  w.webContents.disableDeviceEmulation(); await sleep(500);
  await js(`box('${FT8}').querySelector('.wf-set > button').click(); put(input('${FT8}', 'Gain'), 8, 'input'); put(input('${FT8}', 'Palette'), 'own:My night colours');`);

  // the keyboard screen has its own view, and the same palettes
  await js(`await window.packet.ft8Stop(); document.querySelector('#open-psk').click(); await w(800); await window.packet.rttyStart();`);
  await sleep(14000);
  await js(`box('${KEY}').querySelector('.wf-gear').click(); await w(300);`);
  const key = await js(`return [input('${KEY}', 'Gain').value, input('${KEY}', 'Palette').value, [...input('${KEY}', 'Palette').options].some(o => o.value === 'own:My night colours')]`);
  ok('PSK31: its own settings, the same imported palettes', JSON.stringify(key) === '["0","digistation",true]', key);
  const pskHz = () => js(`return (await window.packet.getSettings()).rtty.pskHz`);
  await agrees(js, KEY, 0, 3200, PSK, pskHz, '.wf-tone.mark');
  await agrees(js, KEY, 2000, 2400, PSK, pskHz, '.wf-tone.mark');
  await shot(w, 'psk-2000-2400');
  ok('PSK31: the click in the narrow range tunes it in', !!(await waitFor(() => js(`return /K1ABC/.test(document.querySelector('.rtty-rx').textContent)`), 25000)));
  await js(`[...document.querySelectorAll('${KEY} .toolbar label.check')].find(l => /^\\s*Scan/.test(l.textContent)).querySelector('input').click();`);
  await waitFor(async () => (await js(`return (await window.packet.rttyStatus()).settings.scanRx`)) === true);
  await sleep(300);
  w.webContents.send('rtty', { type: 'scan', signals: [{ label: 'PSK31', hz: PSK, width: 40, sure: true, mode: 'PSK31' }, { label: 'CW', hz: 700, width: 20, sure: true, mode: 'CW' }] });
  const names = await js(`await w(50); const c = wf('${KEY}').getBoundingClientRect(); return [...document.querySelectorAll('${KEY} .wf-scan-mark')].filter(m => m.offsetWidth).map(m => { const r = m.getBoundingClientRect(); return [m.textContent, Math.round(2000 + 400 * (r.left + r.width / 2 - c.left) / c.width), Math.round(400 * r.width / c.width)]; })`);
  ok('scanner names: at their frequency and width, only in the range', JSON.stringify(names) === JSON.stringify([['PSK31', PSK, 40]]), names);
  await shot(w, 'psk-scan');

  // kept: after loading the page again
  w.webContents.reload();
  await waitFor(() => js(`return !!document.querySelector('#open-ft8')?.onclick`));
  await js(`document.querySelector('#open-ft8').click(); await w(600); box('${FT8}').querySelector('.wf-gear').click(); await w(300);`);
  const kept = await js(`return [input('${FT8}', 'Gain').value, input('${FT8}', 'Palette').value]`);
  ok('kept after starting again', JSON.stringify(kept) === '["8","own:My night colours"]', kept);

  // the web interface, on a phone
  const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ user: 'N0CALL', pass }).toString() });
  const [name, value] = (r.headers.get('set-cookie') || '').split(';')[0].split('='), ses = session.fromPartition('wf-web');
  await ses.cookies.set({ url: base, name, value });
  const web = new BrowserWindow({ width: 1100, height: 760, useContentSize: true, webPreferences: { session: ses } }), wjs = asker(web);
  await web.loadURL(base + '/');
  // without a screen (Linux, headless) a second window is 1 pixel wide: give the page its size
  if (await wjs('return innerWidth') < 100) web.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width: 1100, height: 760 }, viewSize: { width: 1100, height: 760 }, deviceScaleFactor: 1, viewPosition: { x: 0, y: 0 }, scale: 1 });
  await waitFor(() => wjs(`return !!document.querySelector('#open-psk')?.onclick`));
  await wjs(`document.querySelector('#open-psk').click(); await w(500);`);
  ok('web: rows arrive and are drawn', !!(await waitFor(() => wjs(`return filled('${KEY}') > 40`))));
  await wjs(`box('${KEY}').querySelector('.wf-gear').click(); await w(400);`);
  ok('web: the station\'s imported palettes, this browser\'s own settings', JSON.stringify(await wjs(`return [[...input('${KEY}', 'Palette').options].some(o => o.value === 'own:My night colours'), input('${KEY}', 'Gain').value]`)) === '[true,"0"]');
  await agrees(wjs, KEY, 1800, 2600, PSK, pskHz, '.wf-tone.mark');
  await wjs(`await give('${KEY}', 'From the web.pal', '0;0;0\\n0;255;0\\n');`);
  ok('web: import', saved().length === 2 && await wjs(`return input('${KEY}', 'Palette').value`) === 'own:From the web');
  await shot(web, 'web');
  await wjs(`window.confirm = () => true; [...box('${KEY}').querySelectorAll('button')].find(b => b.textContent === 'Delete').click(); await w(500);`);
  ok('web: delete', saved().length === 1 && await wjs(`return input('${KEY}', 'Palette').value`) === 'digistation');
  web.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width: 375, height: 812 }, viewSize: { width: 375, height: 812 }, deviceScaleFactor: 2, viewPosition: { x: 0, y: 0 }, scale: 1 });
  await sleep(700);
  await shot(web, 'web-phone');
  const wide = await wjs(`return [innerWidth, ...[...box('${KEY}').querySelectorAll('.wf-set, .wf-set *')].filter(e => e.offsetWidth && e.tagName !== 'OPTION' && e.getBoundingClientRect().right > innerWidth).map(e => e.tagName + ' ' + e.textContent.slice(0, 20) + ' ' + Math.round(e.getBoundingClientRect().right))]`);
  ok('phone: the controls fit the width', wide.length === 1 && wide[0] === 375, wide);
}
