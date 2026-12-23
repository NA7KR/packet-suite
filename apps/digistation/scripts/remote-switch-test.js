/**
 * File Name remote-switch-test.js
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
 * Purpose : Moving a station between two introduction servers.
 *
 * One name that is moved between two introduction servers (as DNS switching does; here a small forwarder), with DigiStation itself and a browser
 * as the phone. Needs Edge and a build. Run: npm run build && node scripts/remote-switch-test.js
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path');
const { WebSocket } = require('ws');
const APP = path.join(__dirname, '..'), EDGE = process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const NAME = 18500, A = 18501, B = 18502, O = `http://127.0.0.1:${NAME}`, DS = 19253, DB = 19254;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-switch-')), kids = [], sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0, to = A, closeBrowser = null;
const check = (ok, t) => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + t); };
const until = async (what, f, ms = 30000) => { for (const e = Date.now() + ms; Date.now() < e; await sleep(100)) { const v = await Promise.resolve().then(f).catch(() => 0); if (v) return v; } throw new Error('waited too long for: ' + what); };
const run = (c, a, env = {}) => { const k = spawn(c, a, { env: { ...process.env, ...env } }); k.out = ''; k.stdout.on('data', d => { k.out += d; }); k.stderr.on('data', d => { k.out += d; }); kids.push(k); return k; };
const ins = k => k.out.split('N0CALL connected').length - 1;
net.createServer(s => { const t = net.connect(to, '127.0.0.1'); for (const [x, y] of [[s, t], [t, s]]) { x.pipe(y); x.on('error', () => y.destroy()); x.on('close', () => y.destroy()); } }).listen(NAME, '127.0.0.1');
const serve = async (port, other, stun, copy) => { const dir = path.join(tmp, 's' + port); fs.mkdirSync(dir, { recursive: true });
  const k = run(process.execPath, [path.join(APP, 'remote-server/server.js')], { LOCAL: '1', TRIES: '60', PORT: port, STUN_PORT: stun, ORIGIN: O, ALSO: `http://127.0.0.1:${other}`, STATE_DIRECTORY: dir, ...(copy ? { COPY: '1' } : {}) }); await until('server ' + port, () => k.out.includes('ready')); return k; };
async function page(port, ok) { const t = await until('the window on ' + port, async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(ok)); const w = new WebSocket(t.webSocketDebuggerUrl), q = new Map(); let n = 0;
  await new Promise(r => w.on('open', r)); w.on('message', d => { const m = JSON.parse(d); q.get(m.id)?.(m.result); }); const send = (method, params = {}) => new Promise(r => { q.set(++n, r); w.send(JSON.stringify({ id: n, method, params })); });
  return { send, w, js: async e => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${e}})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result?.value; } }; }
(async () => {
  for (const p of [DS, DB]) if (await fetch(`http://127.0.0.1:${p}/json`).then(() => 1, () => 0)) throw new Error('something of an earlier run is still there');
  let a = await serve(A, B, 13511); const b = await serve(B, A, 13512, true);
  fs.mkdirSync(path.join(tmp, 'u')); fs.writeFileSync(path.join(tmp, 'u/settings.json'), JSON.stringify({ mycall: 'N0CALL', dataDir: path.join(tmp, 'data'), theme: 'dark', fontSize: 14, auto7plus: true, linesPerPart: 138, sevenPlusHead: '', sevenPlusFoot: '', logSessions: false, updateCheck: false, profiles: [], ft8: { depth: 3, dialHz: 14074000, mode: 'FT8', dataAuto: false }, remote: { enabled: true, server: O, keyPlain: 'ab'.repeat(32) } }));
  run(require('electron'), [APP, '--user-data-dir=' + path.join(tmp, 'u'), `--remote-debugging-port=${DS}`], { DIGISTATION_NO_DOWNLOADS: '1', DIGISTATION_REMOTE_STUN: 'stun:127.0.0.1:13511' });
  const s = await page(DS, t => t.url.endsWith('/index.html')), st = () => s.js("return packet.remote({ a: 'status' })");
  await until('waiting', async () => (await st()).state === 'waiting');
  spawnSync(process.execPath, [path.join(APP, 'remote-server/admin.js'), 'approve', 'N0CALL'], { env: { ...process.env, STATE_DIRECTORY: path.join(tmp, 's' + A) } });
  fs.copyFileSync(path.join(tmp, 's' + A, 'stations.json'), path.join(tmp, 's' + B, 'stations.json'));
  await until('on both', () => ins(a) && ins(b), 90000); check(true, 'the station is on both servers');
  const code = (await s.js("return packet.remote({ a: 'code', on: true })")).code;
  run(EDGE, ['--headless=new', '--no-first-run', `--remote-debugging-port=${DB}`, '--user-data-dir=' + path.join(tmp, 'b'), `${O}/#N0CALL/${code}`]);
  const p = await page(DB, t => t.url.startsWith(O)); closeBrowser = () => new Promise(r => { p.w.on('close', r); setTimeout(r, 3000); void p.send('Browser.close'); });
  const live = () => p.js("return !document.querySelector('#live').hidden && / ms/.test(document.querySelector('#line').textContent)");
  await until('the question', () => p.js("return document.readyState === 'complete' && !!document.querySelector('#scanned')")); await p.js("document.querySelector('#usemic').checked = false; document.querySelector('#scanned').click()");
  await until('in', live); check(true, 'a phone gets in with the code');
  const again = async t => { await p.send('Page.navigate', { url: 'about:blank' }); await sleep(300); await p.send('Page.navigate', { url: O + '/' }); await until('the page', () => p.js("return document.readyState === 'complete' && !!document.querySelector('[data-call=N0CALL]')"));
    await p.js("document.querySelector('#usemic').checked = false; document.querySelector('[data-call=N0CALL]').click()"); await until(t, live, 45000).catch(async e => { console.log(await p.js('return document.body.innerText.slice(0, 300)')); throw e; }); check(true, t); };
  to = B; await again('the name moved to the backup while the main one still runs: the phone gets in, with the pass it had');
  a.kill(); await sleep(500); await again('the main one stopped: the phone gets in'); await until('settled', async () => (await st()).state === 'online'); await sleep(6000);
  const n = ins(b); await sleep(8000); check(ins(b) === n, 'the station does not push itself off the server it is on twice');
  const before = fs.readFileSync(path.join(tmp, 's' + A, 'stations.json'), 'utf8'); a = await serve(A, B, 13511); await until('on the main one again', () => ins(a), 90000); check(before.includes('"ok"'), 'the main one is back: the station is on both again');
  to = A; await again('the name moved back while the station\'s connections stay: the phone gets in');
  await sleep(4000); check((await st()).state === 'online' && ins(a) <= 2, 'and it stays quiet after that');
})().catch(e => check(false, e.message)).finally(async () => {
  await closeBrowser?.();
  for (const k of kids.reverse()) if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(k.pid), '/T', '/F']); else k.kill();
  await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* still held */ }
  console.log(bad ? bad + ' FAILED' : 'All passed'); process.exit(bad ? 1 : 0);
});
