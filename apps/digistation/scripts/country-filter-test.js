/**
 * File Name country-filter-test.js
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
 * Purpose : The cluster window's country filters.
 *
 * The DX cluster window's spotter / DX country filters, in the real app against a small fake telnet
 * cluster (no DXCluster-NG needed): spots from several countries, then the two dropdowns are used as
 * a person would (click, type, Enter), the rows checked, the choice checked to be kept after the window
 * is opened again, and a screenshot taken.
 *
 *   npm run build && npx electron scripts/country-filter-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('country-filter-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-ctyf-'));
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
const fail = m => { console.error('COUNTRY FILTER FAIL: ' + m); app.exit(1); };

// spotter, kHz, DX call, comment
const SPOTS = [
  ['W1AW', 14074.0, '3D2AG', 'FT8 -08 dB'],
  ['K7EK-#', 7022.0, '3D2AG', 'CW 23 dB 28 WPM CQ'],
  ['DL1ABC', 14195.0, '3D2AG', 'up 5'],
  ['W6XYZ', 21074.0, 'JA1XYZ', 'FT8 -12'],
  ['VE3ABC', 14025.3, 'VP8LP', 'up 1'],
  ['N7ABC', 28074.0, 'VK2ABC', 'FT8'],
  ['G4ABC', 18100.0, '3D2/K1ABC', 'RTTY'],
  ['JA1ABC', 10136.0, 'ZL1ABC', 'FT8'],
  ['KH6ABC', 14074.0, '3D2XX', 'FT8 Hawaii spotter'],
  ['W5ABC', 7185.0, 'EA8ABC', 'ssb'],
];
const hhmm = () => { const d = new Date(); return String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0'); };
const srv = net.createServer(s => {
  s.write('Welcome to the test cluster\r\nlogin: ');
  s.once('data', () => {
    s.write('Hello N0CALL\r\nN0CALL de TEST >\r\n');
    setTimeout(() => {
      for (const [sp, f, call, c] of SPOTS) s.write(`DX de ${(sp + ':').padEnd(10)} ${f.toFixed(1).padStart(8)}  ${call.padEnd(12)} ${c.padEnd(30)} ${hhmm()}Z\r\n`);
    }, 300);
  });
  s.on('error', () => { /* window closed */ });
});
srv.listen(0, '127.0.0.1', () => {
  const TEL = srv.address().port;
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
    sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false,
    profiles: [{ id: 'dxc-native', name: 'Test cluster (telnet)', kind: 'dxcluster', clusterView: 'native', host: '127.0.0.1', port: TEL, loginUser: 'N0CALL', eol: 'CR', charset: 'latin1' }],
  }));
  require('../dist/main/main.js');
  app.whenReady().then(run).catch(e => fail(e.stack || String(e)));
});

/** The test itself. */
async function run() {
  const main = await waitFor(() => BrowserWindow.getAllWindows().find(w => w.isVisible()));
  const mjs = code => main.webContents.executeJavaScript(code);
  await waitFor(() => mjs(`document.querySelectorAll('.profile').length >= 1`));
  const others = () => BrowserWindow.getAllWindows().filter(w => w !== main && w.isVisible());
  /** Opens the cluster window from the sidebar. */
  const open = async () => {
    await mjs(`[...document.querySelectorAll('.profile')].find(p => p.textContent.includes('(telnet)')).click()`);
    const w = await waitFor(() => others()[0]);
    if (!w) throw new Error('cluster window did not open');
    w.setBounds({ width: 1180, height: 760 });
    return w;
  };
  let w = await open();
  let js = code => w.webContents.executeJavaScript(code);
  const rows = () => js(`[...document.querySelectorAll('table.spots tbody tr')].map(r => { const c = r.querySelectorAll('td'); return c[4].textContent.replace('★ ', '') + ' de ' + c[7].textContent; }).sort().join(' | ')`);
  if (!(await waitFor(async () => (await js(`document.querySelectorAll('table.spots tbody tr').length`)) === SPOTS.length, 20000))) return fail('spots not shown: ' + await rows());

  // pick from a dropdown as a person would: open, type, Enter, close
  const pick = async (n, text) => {
    await js(`document.querySelectorAll('.cpick-btn')[${n}].click()`);
    await sleep(150);
    await js(`(() => { const i = document.querySelectorAll('.cpick-pop input[type=search]')[${n}]; i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    await sleep(150);
  };
  const close = () => js(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  /** Checks which spots the table shows. */
  const expect = async (want, what) => {
    const got = await rows();
    if (got !== [...want].sort().join(' | ')) throw new Error(`${what}: got\n  ${got}\nwanted\n  ${[...want].sort().join(' | ')}`);
    console.log(`${what} OK — ${want.length} spots`);
  };

  // 1. spotter in the United States (W1AW, K7EK skimmer, W6, N7, W5; not KH6 = Hawaii, not VE)
  await pick(0, 'united states');
  await close();
  await expect(['3D2AG de W1AW', '3D2AG de K7EK', 'JA1XYZ de W6XYZ', 'VK2ABC de N7ABC', 'EA8ABC de W5ABC'], 'spotter in United States');
  // 2. and DX in Fiji
  await pick(1, 'fiji');
  await expect(['3D2AG de W1AW', '3D2AG de K7EK'], 'spotter United States + DX Fiji');
  // 3. one or more: also spotters in Germany and Hawaii (by prefix: KH6)
  await close();
  await pick(0, 'germany');
  await pick(0, 'KH6');
  await close();
  await expect(['3D2AG de W1AW', '3D2AG de K7EK', '3D2AG de DL1ABC', '3D2XX de KH6ABC'], 'spotter US/Germany/Hawaii + DX Fiji');
  const label = await js(`[...document.querySelectorAll('.cpick-btn')].map(b => b.textContent).join(' / ')`);
  if (label !== '3 countries ▾ / Fiji ▾') return fail('button text: ' + label);
  // the flag shown is from the same lookup
  const flags = await js(`[...document.querySelectorAll('table.spots tbody tr')].map(r => r.querySelectorAll('td')[7].querySelector('img.flag')?.title).sort().join(',')`);
  if (flags !== 'Fed. Rep. of Germany,Hawaii,United States,United States') return fail('spotter flags: ' + flags);
  // the spotter dropdown open (chosen countries first) for the picture
  await js(`document.querySelectorAll('.cpick-btn')[0].click()`);
  await sleep(200);
  await shot(w, 'dxc-country-filters.png');
  await close();

  // kept for the connection: close and open again
  w.close();
  await waitFor(() => !others().length);
  w = await open();
  js = code => w.webContents.executeJavaScript(code);
  if (!(await waitFor(async () => (await js(`document.querySelectorAll('table.spots tbody tr').length`)) === 4, 20000))) return fail('filters not kept after reopening: ' + await rows());
  console.log('kept after reopening OK');
  // All clears it
  await js(`document.querySelectorAll('.cpick-btn')[1].click()`);
  await js(`document.querySelectorAll('.cpick-pop .btn.ghost')[1].click()`);
  await close();
  await expect(['3D2AG de W1AW', '3D2AG de K7EK', '3D2AG de DL1ABC', '3D2XX de KH6ABC', 'JA1XYZ de W6XYZ', 'VK2ABC de N7ABC', 'EA8ABC de W5ABC'], 'DX filter cleared with All');
  console.log('COUNTRY FILTER OK');
  app.exit(0);
}

/** Saves a picture of the window, if asked for. */
async function shot(w, name) {
  if (!shots) return;
  await sleep(500);
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(path.join(shots, name), (await w.webContents.capturePage()).toPNG());
  console.log('screenshot ' + path.join(shots, name));
}
