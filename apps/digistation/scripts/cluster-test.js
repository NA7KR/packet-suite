/**
 * File Name cluster-test.js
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
 * Purpose : The DX cluster windows.
 *
 * End-to-end test of the DX cluster windows against a real DXCluster-NG (built in
 * apps/dxcluster-ng in this repo, run under the system Node) and a fake rigctld:
 *   console  signs in by itself, shows spots, a click on a frequency tunes the radio
 *   native   telnet to the cluster, spots with country and flag, watch list shared with the
 *            cluster both ways, a click tunes the radio
 *   window   comes back where it was left
 *   npm run build && npx electron scripts/cluster-test.js [screenshot folder]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const shots = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('cluster-test.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-dxc-'));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const fail = m => { console.error('CLUSTER FAIL: ' + m); cleanup(); app.exit(1); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Asks again and again until `fn` gives something, or gives up. */
async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(250); }
  return null;
}

const WEB = 18900 + Math.floor(Math.random() * 40), TEL = WEB + 50, RIG = WEB + 100;

// ---- fake rigctld: remembers what the radio was told
const radio = { freq: 14_074_000, mode: 'PKTUSB', log: [] };
const rigSrv = net.createServer(sock => {
  let buf = '';
  sock.on('data', d => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const c = buf.slice(0, i); buf = buf.slice(i + 1);
      radio.log.push(c);
      if (c === 'f') sock.write(`${radio.freq}\n`);
      else if (c.startsWith('F ')) { radio.freq = Number(c.slice(2)); sock.write('RPRT 0\n'); }
      else if (c.startsWith('M ')) { radio.mode = c.split(' ')[1]; sock.write('RPRT 0\n'); }
      else sock.write('RPRT 0\n');
    }
  });
}).listen(RIG, '127.0.0.1');

// ---- DXCluster-NG in a child process (system Node: it needs node:sqlite)
const dxcDist = path.resolve(__dirname, '../../dxcluster-ng/dist');
const runner = path.join(tmp, 'dxc-runner.js');
fs.writeFileSync(runner, `
process.env.DXC_QUIET = '1';
const fs = require('fs'), path = require('path');
const { boot } = require(${JSON.stringify(path.join(dxcDist, 'main.js'))});
const { defaultConfig } = require(${JSON.stringify(path.join(dxcDist, 'config.js'))});
const { Store } = require(${JSON.stringify(path.join(dxcDist, 'db.js'))});
const dir = ${JSON.stringify(path.join(tmp, 'dxc'))};
fs.mkdirSync(dir, { recursive: true });
const cfg = defaultConfig();
cfg.node.call = 'N0DXC-2'; cfg.node.sysopCall = 'N0DXC';
cfg.telnet = { ...cfg.telnet, enabled: true, bind: '127.0.0.1', port: ${TEL} };
cfg.web = { enabled: true, bind: '127.0.0.1', port: ${WEB}, trustProxy: [] };
fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
const N = boot(dir, () => process.exit(0));
setTimeout(() => {
  N.node.store.ensureUser('N0CALL');
  N.node.store.updateUser('N0CALL', { password: Store.hashPassword('test-pass-1') });
  console.log('READY');
}, 800);
let buf = '';
process.stdin.on('data', d => {
  buf += d; let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const [cmd, ...a] = buf.slice(0, i).split('|'); buf = buf.slice(i + 1);
    if (cmd === 'spot') N.node.spot({ freq: Number(a[0]), call: a[1], comment: a[2] || '', spotter: 'W1AW', origin: 'N0DXC-2' });
    if (cmd === 'watches') console.log('WATCHES ' + JSON.stringify(N.node.store.watches('N0CALL').map(w => w.kind + ':' + w.value)));
    if (cmd === 'addwatch') { N.node.store.addWatch({ owner: 'N0CALL', kind: 'call', value: a[0], bands: '', modes: '', email: 0, push: 0, active: 1 }); console.log('ADDED'); }
  }
});
`);
const dxc = spawn('node', [runner], { stdio: ['pipe', 'pipe', 'inherit'] });
let dxcOut = '';
dxc.stdout.on('data', d => { dxcOut += d; });
const dxcSend = line => dxc.stdin.write(line + '\n');
function cleanup() { try { dxc.kill(); } catch { /* gone */ } rigSrv.close(); }

const CONSOLE = 'dxc-console', NATIVE = 'dxc-native';
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
  mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138,
  sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false,
  rig: { kind: 'hamlib', host: '127.0.0.1', port: RIG, hamlibStart: false },
  profiles: [
    { id: CONSOLE, name: 'Test cluster (console)', kind: 'dxcluster', clusterView: 'console', webUrl: `http://127.0.0.1:${WEB}/`, loginUser: 'N0CALL', loginPassPlain: 'test-pass-1', eol: 'CR', charset: 'latin1' },
    { id: NATIVE, name: 'Test cluster (telnet)', kind: 'dxcluster', clusterView: 'native', host: '127.0.0.1', port: TEL, webUrl: `http://127.0.0.1:${WEB}/`, loginUser: 'N0CALL', loginPassPlain: 'test-pass-1', eol: 'CR', charset: 'latin1' },
  ],
}));

require('../dist/main/main.js');

app.whenReady().then(async () => {
  if (!(await waitFor(() => dxcOut.includes('READY'), 20000))) return fail('DXCluster-NG did not start');
  const main = await waitFor(() => BrowserWindow.getAllWindows().find(w => w.isVisible()));
  const mjs = code => main.webContents.executeJavaScript(code);
  await waitFor(() => mjs(`document.querySelectorAll('.profile').length === 3`));
  const others = () => BrowserWindow.getAllWindows().filter(w => w !== main && w.isVisible());
  const shot = async (w, name) => { if (shots) { await sleep(500); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name), (await w.webContents.capturePage()).toPNG()); } };

  // ------------------------------------------------ console
  await mjs(`[...document.querySelectorAll('.profile')].find(p => p.textContent.includes('(console)')).click()`);
  const cw = await waitFor(() => others()[0]);
  if (!cw) return fail('console window did not open');
  const cjs = code => cw.webContents.executeJavaScript(code);
  if (!(await waitFor(() => cjs(`!!window.digistation && document.getElementById('login').classList.contains('hidden') && fetch('/api/me').then(r => r.ok)`), 20000))) {
    return fail('console: not signed in automatically ' + JSON.stringify(await cjs(`({ ds: typeof window.digistation, hash: location.hash, pw: !!document.querySelector('input[type=password]'), title: document.title })`).catch(e => String(e))));
  }
  dxcSend('spot|14025.3|VP8LP|up 1');
  dxcSend('spot|7185.0|EA8ABC|ssb');
  await cjs(`location.hash = '#spots'`);
  const btn = await waitFor(() => cjs(`[...document.querySelectorAll('button.tune')].find(b => b.textContent === '14025.3') ? true : (location.hash !== '#spots' && (location.hash = '#spots'), false)`), 20000);
  if (!btn) return fail('console: no tune button on the spot\n' + (await cjs('document.body.innerText')).slice(0, 600));
  await shot(cw, 'dxc-console.png');
  await cjs(`[...document.querySelectorAll('button.tune')].find(b => b.textContent === '14025.3').click()`);
  if (!(await waitFor(() => radio.freq === 14_025_300 && radio.mode === 'CW', 8000))) return fail(`console: radio not tuned (${radio.freq} ${radio.mode}; ${radio.log.slice(-6).join(' | ')})`);
  await cjs(`[...document.querySelectorAll('button.tune')].find(b => b.textContent === '7185.0').click()`);
  if (!(await waitFor(() => radio.freq === 7_185_000 && radio.mode === 'LSB', 8000))) return fail(`console: 40 m SSB not LSB (${radio.freq} ${radio.mode})`);
  console.log('console OK — signed in by itself, spot frequency tunes the radio (14025.3 CW, 7185.0 LSB)');

  // window place: move it, close it, open again
  cw.setBounds({ x: 40, y: 60, width: 900, height: 600 });
  await sleep(900);
  cw.close();
  await waitFor(() => !others().length);
  await mjs(`[...document.querySelectorAll('.profile')].find(p => p.textContent.includes('(console)')).click()`);
  const cw2 = await waitFor(() => others()[0]);
  const b = cw2.getBounds();
  if (Math.abs(b.x - 40) > 2 || Math.abs(b.y - 60) > 2 || Math.abs(b.width - 900) > 2) return fail('window place not remembered: ' + JSON.stringify(b));
  cw2.close();
  await waitFor(() => !others().length);
  console.log('window OK — opens where it was left');

  if (process.env.SKIP_NATIVE) { cleanup(); app.exit(0); return; }
  await require('./cluster-test-native.js')({ main, mjs, others, waitFor, sleep, fail, shot, dxcSend, dxcOut: () => dxcOut, radio });
  console.log('CLUSTER OK');
  cleanup();
  app.exit(0);
}).catch(e => fail(e.stack || e));
