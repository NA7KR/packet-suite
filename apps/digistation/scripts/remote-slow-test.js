/**
 * File Name remote-slow-test.js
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
 * Purpose : The phone page with a slow station or no server.
 *
 * The phone page with a station that answers slowly, and with a server that isn't there. Needs Edge. Run: node scripts/remote-slow-test.js
 */
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path');
const { WebSocket } = require('ws');
const EDGE = process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', O = 'http://127.0.0.1:18485', O2 = 'http://127.0.0.1:18486', KEY = 'ab'.repeat(32), DEBUG = 19243;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-slow-')), kids = [], sleep = ms => new Promise(r => setTimeout(r, ms));
let bad = 0, closeBrowser = null;
const check = (ok, t) => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + t); };
const until = async (what, f, ms = 15000) => { for (const e = Date.now() + ms; Date.now() < e; await sleep(50)) { const v = await Promise.resolve().then(f).catch(() => 0); if (v) return v; } throw new Error('waited too long for: ' + what); };
const run = (c, a, env = {}) => { const k = spawn(c, a, { env: { ...process.env, ...env } }); k.out = ''; k.stdout.on('data', d => { k.out += d; }); k.stderr.on('data', d => { k.out += d; }); kids.push(k); return k; };
const list = JSON.stringify({ N0CALL: { key: crypto.createHash('sha256').update(KEY).digest('hex'), state: 'ok', since: '2026-12-19T00:00' } });
const serve = async (o, also, stun) => { const dir = path.join(tmp, 's' + stun); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'stations.json'), list);
  const k = run(process.execPath, [path.join(__dirname, '../remote-server/server.js')], { LOCAL: '1', PORT: new URL(o).port, STUN_PORT: stun, ORIGIN: o, ALSO: also, STATE_DIRECTORY: dir }); await until('server', () => k.out.includes('ready')); return k; };
const station = async o => { const s = { hello: 0 }, ws = new WebSocket(o.replace('http', 'ws') + '/ws'); ws.on('error', () => {}); ws.on('open', () => ws.send(JSON.stringify({ station: KEY, call: 'N0CALL' })));
  ws.on('message', d => { const m = JSON.parse(d); if (m.welcome) s.on = true; if (m.code) { s.hello++; setTimeout(() => ws.send(JSON.stringify({ to: m.phone, no: 'code' })), s.wait ?? 0); } }); await until('station', () => s.on); return s; };
(async () => {
  if (await fetch(`http://127.0.0.1:${DEBUG}/json`).then(() => 1, () => 0)) throw new Error('a browser of an earlier run is still there');
  const one = await serve(O, O2, 13505); await serve(O2, O, 13506);
  const a = await station(O), b = await station(O2); a.wait = 9000;
  run(EDGE, ['--headless=new', '--no-first-run', `--remote-debugging-port=${DEBUG}`, '--user-data-dir=' + path.join(tmp, 'b'), O + '/']);
  const t = await until('the page', async () => (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find(x => x.url.startsWith(O)));
  const w = new WebSocket(t.webSocketDebuggerUrl), q = new Map(); let n = 0; await new Promise(r => w.on('open', r)); w.on('message', d => { const m = JSON.parse(d); q.get(m.id)?.(m.result); });
  closeBrowser = () => new Promise(r => { w.on('close', r); setTimeout(r, 3000); w.send(JSON.stringify({ id: ++n, method: 'Browser.close' })); });      // Edge goes on without the process that started it
  const js = e => new Promise(r => { q.set(++n, x => r(x?.result?.value)); w.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: `(async()=>{${e}})()`, awaitPromise: true, returnByValue: true } })); });
  const go = () => js("document.querySelector('#usemic').checked = false; connect({ call: 'N0CALL', code: '12345678' })"), refused = () => js('return document.body.innerText.includes(NO.code)');
  await until('the page ready', () => js("return document.readyState === 'complete' && typeof connect === 'function'"));
  await go(); await until('the answer', refused, 20000);
  if (process.env.SHOW) console.log('first', a, b, await js('return document.body.innerText'));
  check(a.hello === 1 && b.hello === 0, 'a station that needs 9 seconds is waited for, and the code is not sent to the other server too');
  one.kill(); await until('server 1 gone', () => fetch(O).then(() => 0, () => 1));
  await go(); await until('the other server', () => b.hello === 1, 20000); await until('its answer', refused);
  if (process.env.SHOW) console.log('second', a, b, await js('return document.body.innerText'));
  check(b.hello === 1, 'a server that is down: the other one is used');
})().catch(e => check(false, e.message)).finally(async () => {
  await closeBrowser?.();
  for (const k of kids.reverse()) if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(k.pid), '/T', '/F']); else k.kill();
  await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* the browser still holds a file */ }
  console.log(bad ? bad + ' FAILED' : 'All passed'); process.exit(bad ? 1 : 0);
});
