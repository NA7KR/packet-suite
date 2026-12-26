/**
 * File Name remote-screens-test.js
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
 * Purpose : Remote access from end to end.
 *
 * Remote control, the whole way on this computer: the introduction server, DigiStation with made-up decodes (remote-demo.js) and
 * Edge or Chrome at phone size as the phone. The real screens must show, live; nothing may be changed until the station allows it and the phone
 * took control, and then only the frequency, the mode and the receiver; transmitting is a setting of its own, and stops when the phone is lost. A second browser signs in with the password and has to be allowed.
 * Run: npm run build && node scripts/remote-screens-test.js [folder for screenshots]
 * MODES=FT4,JT65: only transmitting from the phone in these modes (KEYS: every keyboard mode, SSTV: pictures, VOICE); INSTANCE=1, 2 … beside another one.
 */
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocket } = require('ws');
const BROWSER = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(f => fs.existsSync(f));
const N = +(process.env.INSTANCE ?? 0) * 50, ONLY = process.env.MODES?.split(','), shots = process.argv[2], PORT = 18445 + N, STUN = 13480 + N, ORIGIN = `http://127.0.0.1:${PORT}`, CALL = 'N0CALL', PASS = 'a long test password ' + crypto.randomInt(1e6), PORT2 = 18446 + N, ORIGIN2 = `http://127.0.0.1:${PORT2}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-remote-')), state = path.join(tmp, 'state'), logFile = path.join(tmp, 'ds', 'data', 'logs', 'remote.log');
fs.mkdirSync(state);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
async function until(what, f, ms = 30000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await f(); if (v) return v; } throw new Error('waited too long for: ' + what); }
let bad = 0;
const check = (ok, t, more = '') => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + t + (ok ? '' : ' ' + JSON.stringify(more))); };
const kids = [];
const run = (cmd, args, env) => { const k = spawn(cmd, args, { cwd: path.join(__dirname, '..'), env: { ...process.env, ...env } }); k.out = ''; k.stdout.on('data', d => { k.out += d; }); k.stderr.on('data', d => { k.out += d; }); kids.push(k); return k; };
const stop = k => { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(k.pid), '/T', '/F'], { stdio: 'ignore' }); else k.kill('SIGKILL'); };

/** A page or frame of the browser, over its debugging port. */
async function attach(url) {
  const ws = new WebSocket(url);
  await new Promise((r, e) => { ws.on('open', r); ws.on('error', e); });
  let n = 0; const wait = new Map(), hears = new Map();
  ws.on('message', d => { const m = JSON.parse(d); wait.get(m.id)?.(m); wait.delete(m.id); if (m.method) hears.get(m.method)?.(m.params); });
  const send = (method, params = {}) => new Promise(r => { const id = ++n; wait.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const js = async e => { const r = await send('Runtime.evaluate', { expression: `(async () => { ${e} })()`, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
  return { send, js, on: (method, f) => hears.set(method, f), close: () => ws.close() };
}

(async () => {
  const srv = run(process.execPath, ['remote-server/server.js'], { LOCAL: '1', TRIES: '60', PORT, STUN_PORT: STUN, ORIGIN, ALSO: ORIGIN2, STATE_DIRECTORY: state });
  const state2 = path.join(tmp, 'state2'); fs.mkdirSync(state2, { recursive: true });
  const srv2 = run(process.execPath, ['remote-server/server.js'], { LOCAL: '1', TRIES: '60', PORT: PORT2, STUN_PORT: STUN + 1, ORIGIN: ORIGIN2, ALSO: ORIGIN, COPY: '1', STATE_DIRECTORY: state2 });
  await until('the server', () => srv.out.includes('ready'));
  const ds = run(require('electron'), [`--remote-debugging-port=${19224 + N}`, 'scripts/remote-demo.js'], { DEMO_SERVER: ORIGIN, DEMO_PASSWORD: PASS, DEMO_DIR: path.join(tmp, 'ds'), DIGISTATION_REMOTE_STUN: `stun:127.0.0.1:${STUN}` });
  const station = await attach((await until('the station\'s window', async () => (await fetch(`http://127.0.0.1:${19224 + N}/json`).then(r => r.json()).catch(() => [])).find(t => t.url.endsWith('/index.html')), 60000)).webSocketDebuggerUrl);
  const s = e => station.js('const w = ms => new Promise(r => setTimeout(r, ms)); ' + e);
  await until('the station\'s screens', () => s("return !!document.querySelector('#open-settings')?.onclick && !!window.packet"), 30000);
  const st = () => s("return packet.remote({ a: 'status' })");
  const admin = (...a) => spawnSync(process.execPath, [path.join(__dirname, '../remote-server/admin.js'), ...a], { env: { ...process.env, STATE_DIRECTORY: state }, encoding: 'utf8' }).stdout;
  await until('the station on the list', async () => (await st()).state === 'waiting', 40000).catch(async e => { console.log(JSON.stringify(await st()), srv.out, ds.out); throw e; });
  check(/N0CALL +waiting/.test(admin('waiting')), 'a new station is on the server\'s list, waiting to be approved');
  admin('approve', 'n0call');
  await until('approved', async () => (await st()).state === 'online', 10000); check(true, 'approved: it goes on by itself');
  const copyList = () => fs.copyFileSync(path.join(state, 'stations.json'), path.join(state2, 'stations.json')); copyList();
  await until('on the backup too', async () => (await st()).also?.online, 15000); check(true, 'and to the backup server, once that has a copy of the list');
  // Settings → Remote access, as a person would
  const settings = e => s(`document.querySelector('#open-settings').click(); for (let i = 0; i < 200 && !(document.querySelector('#settings-dialog').open && document.querySelector('#settings-dialog .remote-devices')?.childElementCount); i++) await w(50);
    const d = document.querySelector('#settings-dialog'); [...d.querySelectorAll('.tab-btn')].find(b => b.textContent === 'Remote access').click(); const btn = t => [...d.querySelectorAll('button')].find(b => b.textContent.startsWith(t)); ${e}`);
  const addCode = await settings("btn('Add a phone').click(); for (let i = 0; i < 100 && !d.querySelector('.remote-digits'); i++) await w(50); return [d.querySelector('.remote-digits').textContent.replace(' ', ''), !!d.querySelector('canvas.remote-qr'), d.querySelector('.remote-state').textContent]");
  check(/^\d{8}$/.test(addCode[0]) && addCode[1] && /can be reached/.test(addCode[2]), 'Settings shows the QR code and the digits', addCode);
  if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, 'settings.png'), Buffer.from((await station.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); }
  const DBG = 19223 + N;
  run(BROWSER, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--remote-debugging-port=${DBG}`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-site-isolation-trials', '--force-device-scale-factor=1',
    `--user-data-dir=${path.join(tmp, 'browser')}`, 'about:blank']);
  const list = () => fetch(`http://127.0.0.1:${DBG}/json`).then(r => r.json()).catch(() => []);
  const browser = await attach((await until('the browser', () => fetch(`http://127.0.0.1:${DBG}/json/version`).then(r => r.json()).catch(() => null))).webSocketDebuggerUrl);
  /** A browser of its own: nothing shared with the others. */
  const person = async (url, agent) => {
    const c = await browser.send('Target.createBrowserContext'), t = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: c.result.browserContextId });
    const page = await attach(`ws://127.0.0.1:${DBG}/devtools/page/${t.result.targetId}`);
    await page.send('Browser.grantPermissions', { permissions: ['audioCapture'], browserContextId: c.result.browserContextId });
    if (agent) await page.send('Emulation.setUserAgentOverride', { userAgent: agent });
    await page.send('Page.enable'); await page.send('Page.navigate', { url });
    await until('the page', () => page.js("return document.readyState === 'complete' && !!document.querySelector('#status')").catch(() => false), 15000);
    return page;
  };
  const top = await person(`${ORIGIN}/#${CALL}/${addCode[0]}`, 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36');
  await top.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const shot = async n => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, n + '.png'), Buffer.from((await top.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };
  const status = () => top.js("return document.querySelector('#status').textContent");
  check(await status() === 'Ready to connect to N0CALL' && await top.js('return location.hash') === '', 'the code comes from the link, and is taken out of the address');
  await top.js("document.querySelector('#scanned').click()");
  await until('the screens', () => top.js("return !document.querySelector('#live').hidden"), 30000).catch(async e => { console.log(await status(), read(logFile)); throw e; });
  check(true, 'connected, and the screens came');

  /** Runs in the station's screens, which are a frame of another origin inside the page. */
  const inFrame = async (page, e) => {
    const tree = await page.send('Page.getFrameTree'), id = tree.result.frameTree.childFrames[0].frame.id;
    const w = await page.send('Page.createIsolatedWorld', { frameId: id, worldName: 'test' });
    const r = await page.send('Runtime.evaluate', { contextId: w.result.executionContextId, awaitPromise: true, returnByValue: true, expression: `new Promise(done => { const k = 'x' + Math.random(); addEventListener(k, ev => done(ev.detail), { once: true }); const s = document.createElement('script'); s.textContent = '(async () => { ' + ${JSON.stringify(e)} + ' })().then(v => v, e => "ERR " + e.message).then(v => dispatchEvent(new CustomEvent("' + k + '", { detail: JSON.stringify(v === undefined ? null : v) })))'; document.body.append(s); })` });
    return JSON.parse(r.result.result.value);
  };
  const f = async e => { const v = await inFrame(top, e); if (typeof v === 'string' && v.startsWith('ERR ')) throw new Error(`${v} in ${e.slice(0, 120)}`); return v; };
  await until('the frame', () => inFrame(top, 'return !!window.packet').catch(() => false), 15000);
  check(await f("return !!window.packet && packet.isWeb && (await packet.getSettings()).mycall") === 'N0CALL', 'DigiStation\'s own screens run, with the station\'s settings');
  await f("document.querySelector('#open-ft8').click(); document.body.classList.remove('nav-open');");
  const rows = () => f("return [...document.querySelectorAll('.ft8-view.active .ft8-row')].map(r => r.textContent)");
  await until('decodes', async () => (await rows()).length > 2, 40000);
  const n = (await rows()).length;
  check(true, 'live decodes show on the phone');
  await until('a flag', () => f("return [...document.querySelectorAll('.ft8-view.active img.flag')].some(i => i.src.startsWith('data:') && i.naturalWidth > 0)"), 8000).then(() => check(true, 'with the flags'), () => check(false, 'with the flags'));
  await shot('ft8');
  await until('the next decodes', async () => (await rows()).length > n, 25000); check(true, 'and more keep coming');

  // the station sets its own radio when it starts: only what comes after this counts
  await until('the radio set by the station', () => /RADIO 14074000/.test(ds.out), 10000);
  let mark = ds.out.length; const moved = () => ds.out.slice(mark);
  const refused = {};
  for (const [m, a] of [['ft8Tx', [{ a: 'enable', on: true }]], ['ft8Tx', [{ a: 'cq' }]], ['ft8Tx', [{ a: 'tune', on: true }]], ['rigTune', [{ hz: 7074000 }]], ['ft8Set', [{ dialHz: 7074000 }]], ['ft8Stop', []], ['freedvTalk', [true]], ['rttySend', ['x']], ['saveSettings', [{}]], ['openSession', ['x']]])
    refused[m] = await f(`return packet.${m}(...${JSON.stringify(a)}).then(() => 'DONE', e => e.message)`);
  check(Object.values(refused).every(v => /^Looking only/.test(v)), 'transmit, tune, settings and the rest are refused', refused);
  check((read(logFile).match(/refused/g) ?? []).length >= 10, 'and the station has it in its log');
  const tx = await f("const s = await packet.ft8TxState(); return [s.enabled ?? false, (await packet.ft8Status()).dialHz]");
  check(tx[1] === 14074000 && !tx[0], 'nothing changed at the station', tx);
  check(!moved(), 'and the radio was left alone', moved());
  const out = await f(`const r = {}; try { localStorage.x = 1; r.storage = 'open'; } catch { r.storage = 'shut'; } try { r.up = parent.document.title; } catch { r.up = 'shut'; }
    r.net = await fetch('${ORIGIN}/').then(() => 'open', () => 'shut'); r.img = await new Promise(d => { const i = new Image(); i.onload = () => d('open'); i.onerror = () => d('shut'); i.src = 'https://example.com/x.png'; }); r.ws = await new Promise(d => { try { const w = new WebSocket('${ORIGIN.replace('http', 'ws')}/ws'); w.onopen = () => d('open'); w.onerror = () => d('shut'); } catch { d('shut'); } }); return r;`);
  check(Object.values(out).every(v => v === 'shut'), 'the frame can\'t reach storage, the page around it or the internet', out);
  for (const [name, id] of [['menu', null], ['rtty', '#open-rtty'], ['voice', '#open-freedv']]) { await f(id ? `document.querySelector('${id}')?.click(); document.body.classList.remove('nav-open')` : "document.body.classList.add('nav-open')"); await sleep(400); await shot(name); }

  // ---------------- control
  const button = () => top.js("const b = document.querySelector('#control'); return b.hidden ? '' : b.textContent");
  const allow = on => s(`document.querySelector('#open-settings').click(); let l; for (let i = 0; i < 100 && !l; i++) { await w(50); if (document.querySelector('#settings-dialog').open) l = [...document.querySelectorAll('#settings-dialog label')].find(x => x.textContent.startsWith('They may change')); }
    const b = l.querySelector('input'), was = b.checked; b.checked = ${on}; document.querySelector('#settings-dialog button[type=submit]').click(); for (let i = 0; i < 100 && document.querySelector('#settings-dialog').open; i++) await w(50); return was;`);
  check(await button() === '', 'no Control button while the station only lets phones look');
  check(await allow(true) === false, 'off until it is turned on in the station\'s Settings');
  await until('the button', async () => await button() === 'Control', 5000);
  check(/tap Control/.test(await f("return packet.rigTune({ dialHz: 7074000 }).then(() => 'DONE', e => e.message)")) && !moved(), 'allowed, but Control was not tapped: still refused');
  await f("document.querySelector('#open-ft8').click(); document.body.classList.remove('nav-open')");
  await top.js("document.querySelector('#control').click()");
  await until('control', async () => await button() === 'Give back', 5000); check(true, 'Control tapped: in control');
  const sel = "const v = document.querySelector('.ft8-view.active'), q = v.querySelector('.freq-bar select'); ";
  await f(sel + "q.value = [...q.options].find(o => o.text.startsWith('40m')).value; q.onchange()");
  await until('the radio on 40 m', () => /RADIO 7074000/.test(moved()), 8000); check(true, 'choosing 40 m on the phone moves the radio');
  await f("const m = [...document.querySelectorAll('.ft8-view.active select')].find(x => [...x.options].some(o => o.value === 'FT4')); m.value = 'FT4'; await m.onchange()");
  await until('FT4', async () => (await s('return (await packet.ft8Status()).mode')) === 'FT4', 5000); check(await s('return (await packet.getSettings()).ft8.mode') === 'FT4', 'and the mode changes at the station');
  await until('40 m FT4', () => /RADIO 7047500/.test(moved()), 8000); check(true, 'with its own frequency on that band');
  await sleep(500); await shot('control');
  await f('await packet.ft8Stop()'); const off = await s('return (await packet.ft8Status()).running'); await f('await packet.ft8Start()'); check(off === false && await s('return (await packet.ft8Status()).running'), 'Stop and Start work');
  const still = {}; for (const [m, a] of [['ft8Tx', { a: 'enable', on: true }], ['ft8Tx', { a: 'cq' }], ['ft8Tx', { a: 'tune', on: true }], ['ft8Tx', { a: 'auto', cq: true }], ['freedvTalk', true], ['rttySend', 'x'], ['saveSettings', {}], ['rttySet', { pskPilot: true }]]) still[m + JSON.stringify(a)] = await f(`return packet.${m}(${JSON.stringify(a)}).then(() => 'DONE', e => e.message)`);
  check(Object.values(still).every(v => v === 'Not from the phone yet.' || /turned off at the station/.test(v)), 'transmitting and Settings stay refused, also in control', still);
  // transmit armed at the station: the phone must not move it, but may stop it
  await s("await packet.ft8Tx({ a: 'auto', call: true })");
  mark = ds.out.length; const armed = await f("return packet.ft8Set({ dialHz: 14074000 }).then(() => 'DONE', e => e.message)"); await sleep(400);
  check(/transmitting, or ready to/.test(armed) && !moved(), 'armed at the station: the phone can\'t move the radio', armed);
  await f("await packet.ft8Tx({ a: 'halt' })"); const t = await s('return await packet.ft8TxState()'); check(!t.enabled && !t.autoCall && !t.autoCq, 'but Halt TX on the phone works');
  await allow(false); await until('back to looking', async () => await button() === '', 5000);
  check(/let phones/.test(await f("return packet.rigTune({ dialHz: 7074000 }).then(() => 'DONE', e => e.message)")), 'turned off in Settings: control is gone at once');
  await allow(true); await until('the button again', async () => await button() === 'Control', 5000); await top.js("document.querySelector('#control').click()"); await until('control again', async () => await button() === 'Give back', 5000);
  check(!/KEYED/.test(ds.out), 'the radio was never keyed');
  const bar = await top.js("return document.querySelector('#line').textContent"); check(/(In control|Looking only) · \d+ ms/.test(bar), 'the bar says so: ' + bar);
  await top.js("ch.close()"); await until('coming back by itself', async () => (await top.js("return !document.querySelector('#live').hidden && !!port")) && (read(logFile).match(/connected directly/g) ?? []).length === 2, 20000); check(true, 'lost: it comes back by itself, without a new code');
  await until('the button after that', async () => await button() === 'Control', 5000); check(true, 'and control was given back');
  // ---------------- transmitting, with a pretend radio
  const mayTx = on => s(`document.querySelector('#open-settings').click(); let l; const find = t => [...document.querySelectorAll('#settings-dialog label')].find(x => x.textContent.startsWith(t)); for (let i = 0; i < 100 && !l; i++) { await w(50); if (document.querySelector('#settings-dialog').open) l = find('They may also transmit'); }
    const b = l.querySelector('input'), was = b.checked; b.checked = ${on}; document.querySelector('#settings-dialog button[type=submit]').click(); for (let i = 0; i < 100 && document.querySelector('#settings-dialog').open; i++) await w(50); return was;`);
  const take = async () => { await until('the button', async () => await button() === 'Control', 20000); await top.js("document.querySelector('#control').click()"); await until('control', async () => await button() === 'Give back', 5000); };
  const line = () => top.js("return document.querySelector('#line').textContent"), stopShown = () => top.js("return !document.querySelector('#halt').hidden");
  const txState = () => s('return await packet.ft8TxState()');
  const onAir = async () => { mark = ds.out.length; await f("await packet.ft8Tx({ a: 'cq' })"); await until('the radio keyed', () => /KEYED/.test(moved()), 40000); mark = ds.out.length; };
  const offAir = async ms => { const t0 = Date.now(); await until('the radio receiving', () => /RECEIVES/.test(moved()), ms); return Date.now() - t0; };
  await f("if ((await packet.ft8Status()).mode !== 'FT8') await packet.ft8Set({ mode: 'FT8' }).catch(() => 0)");
  check(await mayTx(true) === false, 'transmitting is off until it is turned on in Settings');
  check(/tap Control/.test(await f("return packet.ft8Tx({ a: 'cq' }).then(() => 'DONE', e => e.message)")), 'turned on, but Control was not tapped: refused');
  await take();
  await s("await packet.ft8Set({ mode: 'FT8' })");
  await f("document.querySelector('#open-ft8').click(); document.body.classList.remove('nav-open')");
  let ms, now;
  if (!ONLY) {
  await onAir(); check(true, 'Call CQ on the phone keys the radio');
  await until('the bar', async () => /^Transmitting/.test(await line()) && await stopShown(), 3000); check(true, 'the bar says so, with Stop TX'); await shot('transmit');
  check(/transmitting, or ready/.test(await f("return packet.ft8Set({ dialHz: 7074000 }).then(() => 'DONE', e => e.message)")), 'the frequency can\'t be changed meanwhile');
  await top.js("document.querySelector('#halt').click()"); ms = await offAir(3000); check(ms < 1000 && !(await txState()).enabled, `Stop TX: receiving after ${ms} ms`);
  await onAir(); await sleep(1000);
  await top.js("setTimeout(() => { for (const e = Date.now() + 6000; Date.now() < e;); }, 0)"); ms = await offAir(8000);
  check(ms > 1000 && ms < 3000, `the phone froze (as when it is locked): receiving after ${ms} ms`);
  await sleep(6000); now = await txState(); check(!now.enabled && !now.transmitting && /Nothing heard from the phone/.test(read(logFile)), 'and it stays off');
  await until('the bar', async () => await button() === 'Control', 10000); check(/tap Control/.test(await f("return packet.ft8Tx({ a: 'enable', on: true }).then(() => 'DONE', e => e.message)")), 'the phone has to take control again first');
  await take(); await onAir(); await top.js("pc.close()"); ms = await offAir(8000); check(ms < 3000, `the connection broke: receiving after ${ms} ms`);
  await until('back by itself', async () => (await top.js("return !document.querySelector('#live').hidden && !!port")) && await button() === 'Control', 40000);
  await take(); await onAir(); await top.js("document.querySelector('#control').click()"); ms = await offAir(3000); check(ms < 1000, `Give back: receiving after ${ms} ms`);
  await take(); await onAir(); await mayTx(false); ms = await offAir(3000); check(!(await txState()).enabled, 'turned off in Settings: receiving at once');
  await mayTx(true);
  }
  await f("document.querySelector('#open-ft8').click(); document.body.classList.remove('nav-open')");
  if (ONLY) {
    const freeze = () => top.js("setTimeout(() => { for (const e = Date.now() + 6000; Date.now() < e;); }, 0)"), halt = () => top.js("document.querySelector('#halt').click()");
    const back = async () => { await until('back', async () => await button() === 'Control', 20000); await take(); };
    const keyed = async (what, go) => { mark = ds.out.length; await go(); await until(what + ' keyed, with audio', () => /KEYED/.test(moved()) && /RADIO AUDIO\n/.test(moved()), 15000).catch(async e => { console.log(moved(), JSON.stringify(await s('return [await packet.rttyStatus().then(x => x.error), await packet.freedvStatus()]')), await f("return [...document.querySelectorAll('.toast')].map(t => t.textContent)")); throw e; }); mark = ds.out.length; };
    if (ONLY.includes('KEYS')) {
      if (await button() === 'Control') await take();
      const { MODE_FAMILIES } = require('../dist/shared/types.js'), modes = MODE_FAMILIES.flatMap(x => x.modes).filter(m => !['NAVTEX', 'WEFAX', 'SSTV'].includes(m));
      // as a person does: the screen, a text, TX, more text, RX
      await f("document.querySelector('#open-rtty').click(); document.body.classList.remove('nav-open'); for (let i = 0; i < 100 && !document.querySelector('.view.active .rtty-tx'); i++) await new Promise(r => setTimeout(r, 50))");
      await f("await packet.rttySet({ mode: 'PSK125' })");
      const press = t => f(`[...document.querySelectorAll('.view.active button')].find(b => b.textContent === '${t}' && b.offsetParent).click()`);
      await keyed('typed text', () => f("const t = document.querySelector('.view.active .rtty-tx'); t.value = 'CQ DE N0CALL '; [...document.querySelectorAll('.view.active button')].find(b => b.textContent === 'TX' && b.offsetParent).click()"));
      await until('the bar', async () => /^Transmitting/.test(await line()) && await stopShown(), 3000); await shot('keyboard');
      check(await f("const v = document.querySelector('.view.active'); return [...v.querySelectorAll('.rtty-tx, .rtty-txbtns button')].every(x => { const r = x.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; })"), 'typing, TX and RX are in sight on a phone');
      await f("const t = document.querySelector('.view.active .rtty-tx'); t.value = 'PSE K'; t.dispatchEvent(new Event('input'))"); await sleep(300); await press('RX');
      await until('the over ended', () => /RECEIVES/.test(moved()), 20000);
      check(/CQ DE N0CALL PSE K/.test(await f("return document.querySelector('.view.active').textContent")), 'typed on the phone, sent, and back to receiving after RX');
      await sleep(500); await s("await packet.rttySend('STATION ')"); await sleep(300);
      check(/transmitting, or ready/.test(await f("return packet.rttySend('x').then(() => 'DONE', e => e.message)")), 'the station itself is sending: the phone can\'t add to it'); await s('await packet.rttyAbort()');
      check(/not from|Not from/.test(await f("return packet.rttySet({ macros: [] }).then(() => 'DONE', e => e.message)")), 'the macros can\'t be changed from the phone');
      const slow = [], silent = [];
      for (const m of modes) {
        await f(`await packet.rttySet({ mode: '${m}' })`);
        await keyed(m, () => f("await packet.rttySend('CQ DE N0CALL\\n')")).catch(() => silent.push(m));
        await halt(); const ms = await offAir(4000).catch(() => 9999); if (ms > 1000) slow.push([m, ms]);
        const k = await s('return await packet.rttyStatus()'); if (k.transmitting || k.queued) slow.push([m, 'still sending']);
      }
      check(!silent.length && !slow.length, `all ${modes.length} keyboard modes key the radio with a signal, and Stop TX ends each within a second`, { silent, slow });
      await keyed('a last one', () => f("await packet.rttySend('CQ CQ CQ')")); await freeze(); const ms = await offAir(9000); await sleep(4500);
      check(ms > 1000 && ms < 3500 && !/KEYED/.test(moved()) && !(await s('return await packet.rttyStatus()')).transmitting, `the phone froze: receiving after ${ms} ms, and it stays off`);
      await back();
    }
    if (ONLY.includes('SSTV')) {
      if (await button() === 'Control') await take();
      await f("document.querySelector('#open-sstv').click(); document.body.classList.remove('nav-open'); await new Promise(r => setTimeout(r, 500)); await packet.rttyStart()");
      await keyed('a picture', () => f(`const c = document.createElement('canvas'); c.width = 640; c.height = 480; const g = c.getContext('2d'); g.fillStyle = '#28c'; g.fillRect(0, 0, 640, 480); g.fillStyle = '#fc0'; g.fillRect(100, 100, 300, 200);
        const b = await new Promise(r => c.toBlob(r, 'image/jpeg')), d = new DataTransfer(); d.items.add(new File([b], 'x.jpg', { type: 'image/jpeg' })); const i = document.querySelector('.view.active input[type=file]'); i.files = d.files; i.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 800));
        [...document.querySelectorAll('.view.active button')].find(b => b.textContent === 'Send picture').click()`));
      check(true, 'a picture chosen on the phone is sent'); await shot('sstv'); await halt(); let ms = await offAir(3000); check(ms < 1000, `Stop TX: receiving after ${ms} ms`);
      const { SSTV_KEYBOARD_MODES } = require('../dist/shared/types.js'), [id, , w, h] = SSTV_KEYBOARD_MODES.reduce((a, b) => (a[2] * a[3] > b[2] * b[3] ? a : b)), t0 = Date.now();
      await keyed('the largest', () => f(`await packet.rttySendPicture(btoa('abc'.repeat(${w * h})), '${id}')`)); check(true, `the largest picture too: ${id}, ${w} x ${h}, on the air after ${Date.now() - t0} ms`);
      await freeze(); ms = await offAir(9000); check(ms > 1000 && ms < 3500, `the phone froze: receiving after ${ms} ms`);
      await back();
      check(/did not arrive whole/.test(await f("return packet.rttySendPicture('', 'M1').then(() => 'DONE', e => e.message)")) || !/KEYED/.test(moved()), 'a picture that did not arrive is not sent');
    }
    if (ONLY.includes('VOICE')) {
      if (await button() === 'Control') await take();
      const tapSound = () => top.send('Runtime.evaluate', { expression: "document.querySelector('#sound').click()", userGesture: true }), sound = () => top.js("return document.querySelector('#sound').hidden ? '' : document.querySelector('#sound').textContent");
      check(await sound() === '', 'no Sound button outside voice');
      await f("document.querySelector('#open-freedv').click(); document.body.classList.remove('nav-open'); await packet.freedvSet({ mode: '700D' }); await packet.freedvStart()"); await until('the Sound button', async () => await sound() === 'Sound', 5000);
      mark = ds.out.length; check(/Tap Sound/.test(await f("return packet.freedvTalk(true).then(() => 'DONE', e => e.message)")) && !/KEYED/.test(moved()), 'Talk without Sound: told so, and not keyed');
      await f("[...document.querySelectorAll('.view.active button')].find(b => b.textContent === 'Talk').click(); await new Promise(r => setTimeout(r, 1000))"); await shot('voice-want');
      check(/Tap Sound/.test(await f("return document.querySelector('.view.active .freedv-problem').textContent")) && await top.js("return document.querySelector('#sound').className.includes('want')"), 'the message stays, and the Sound button stands out');
      await tapSound(); await until('Sound on', async () => await sound() === 'Sound off' && !await top.js("return document.querySelector('#sound').className.includes('want')"), 8000); await until('speech on the phone', () => top.js('return snd.end > 1'), 8000); check(true, 'the received voice plays on the phone'); await shot('voice');
      const talk = () => f("[...document.querySelectorAll('.view.active button')].find(b => b.textContent === 'Talk').click()");
      await keyed('Talk', talk); check(!/STATION MICROPHONE/.test(ds.out), 'Talk keys the radio, with the phone\'s microphone and not the station\'s');
      await sleep(1500); await f("[...document.querySelectorAll('.view.active button')].find(b => b.textContent === 'Back to receive').click()"); let ms = await offAir(8000);
      const len = Number(/ENDS (\d+)/.exec(moved())?.[1] ?? 0) / 8000; check(len > 1.2 && len < 5, `Back to receive: ${len.toFixed(1)} s of voice went out, receiving after ${ms} ms`);
      await keyed('Talk', talk); await halt(); ms = await offAir(3000); check(ms < 1000, `Stop TX: receiving after ${ms} ms`);
      await keyed('Talk', talk); await freeze(); ms = await offAir(9000); check(ms > 1000 && ms < 3500, `the phone froze: receiving after ${ms} ms`);
      await back();
    }
    await s('const x = await packet.getSettings(); await packet.saveSettings({ ...x, ft8: { ...x.ft8, wsprPct: 100 } })');      // WSPR: every second period, not a random share
    for (const mode of ONLY.filter(m => !['KEYS', 'SSTV', 'VOICE'].includes(m))) {
      if (await button() === 'Control') await take();
      await f(`await packet.ft8Set({ mode: '${mode}' })`); await until(mode, async () => (await s('return (await packet.ft8Status()).mode')) === mode, 5000);
      const start = async () => { mark = ds.out.length; await f(`await packet.ft8Tx(${mode === 'WSPR' ? "{ a: 'enable', on: true }" : "{ a: 'cq' }"})`); await until(mode + ' keyed', () => /KEYED/.test(moved()), mode === 'WSPR' ? 1500000 : 260000); await sleep(1000); mark = ds.out.length; };
      await start(); const sent = (await txState()).lastSent; await top.js("document.querySelector('#halt').click()"); const a = await offAir(5000);
      await start(); await top.js("setTimeout(() => { for (const e = Date.now() + 6000; Date.now() < e;); }, 0)"); const b = await offAir(9000);
      check(/N0CALL/.test(sent) && a < 1000 && b > 1000 && b < 3500, `${mode}: sends "${sent}", Stop TX after ${a} ms, phone lost after ${b} ms`);
      await until('back', async () => await button() === 'Control', 20000);
    }
    return;
  }
  // a whole QSO from the phone: two taps on a CQ. The made-up decodes come just after we began to send, so every message goes
  // out twice: about 150 s in all; and W1AW is heard in 7 of 10 periods only
  await until('a CQ from W1AW', () => f("const r = [...document.querySelectorAll('.ft8-view.active .ft8-row')].filter(r => r.textContent.includes('CQ W1AW')).at(-1); if (!r) return false; r.click(); r.click(); return true"), 150000);
  await until('answering it', async () => { const t = await txState(); return t.enabled && t.dxCall === 'W1AW'; }, 5000).catch(async e => { console.log('the phone shows', new Date().toISOString(), await f("return [...document.querySelectorAll('.toast')].map(t => t.textContent)"), await line(), await button()); throw e; }); check(true, 'two taps on a CQ: answering it');
  await until('the QSO done', () => f("return [...document.querySelectorAll('.ft8-view.active button')].some(b => b.textContent === 'Log QSO' && b.offsetParent)"), 240000); await shot('log');
  await f("[...document.querySelectorAll('.ft8-view.active button')].find(b => b.textContent === 'Log QSO' && b.offsetParent).click()"); await until('logged', async () => !(await txState()).pendingLog, 5000); check(true, 'the QSO is made and logged from the phone');
  await until('receiving', async () => { const t = await txState(); return !t.enabled && !t.transmitting; }, 40000);
  await top.js("document.querySelector('#control').click()"); await mayTx(false); await until('control back', async () => await button() === 'Control', 5000);
  // ---------------- a new computer: the password, and then somebody has to allow it
  const pc = await person(ORIGIN + '/'), sent = [];
  await pc.send('Network.enable'); pc.on('Network.webSocketFrameSent', p => sent.push(p.response.payloadData));
  const says = p => p.js("return document.querySelector('#status').textContent + ' | ' + document.querySelector('#more').textContent");
  const signIn = (call, secret) => pc.js(`document.querySelector('#call').value = ${JSON.stringify(call)}; document.querySelector('#secret').value = ${JSON.stringify(secret)}; document.querySelector('#login').requestSubmit()`);
  const inside = p => p.js("return !document.querySelector('#live').hidden");
  const stationAsks = () => s("const d = document.querySelector('#remote-ask'); return d.open ? d.textContent : ''");
  const phoneAsks = () => top.js("return document.querySelector('#asks').textContent");
  const tap = (p, where, label) => p.js(`[...document.querySelectorAll('${where} button')].find(b => b.textContent === '${label}').click()`);
  await signIn('W1AW', PASS); await until('an answer', async () => /not connected right now/.test(await says(pc)), 10000); check(true, 'another callsign: that station is not there');
  await signIn('n0call', 'not the password'); await until('an answer', async () => /Wrong callsign or password/.test(await says(pc)), 15000); check(await stationAsks() === '', 'a wrong password is refused, and nobody is bothered');
  await signIn('n0call', PASS); await until('the question', async () => /gave your password/.test(await phoneAsks()), 15000);
  await until('the station\'s question', async () => /gave your password/.test(await stationAsks()), 3000); await until('the new computer told to wait', async () => /has to be allowed/.test(await says(pc)), 3000);
  check(!(await inside(pc)), 'the right password is not enough: the phone and the station are asked');
  await shot('asks'); if (shots) fs.writeFileSync(path.join(shots, 'waiting.png'), Buffer.from((await pc.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  await tap(top, '#asks', 'No'); await until('no', async () => /not allowed/.test(await says(pc)), 8000); await until('the question gone', async () => await stationAsks() === '' && await phoneAsks() === '', 2000); check(!(await inside(pc)), 'No on the phone: not let in, and the question is gone everywhere');
  await signIn('n0call', PASS); await until('the question', async () => /gave your/.test(await phoneAsks()), 15000); await tap(top, '#asks', 'Just once');
  await until('let in', () => inside(pc), 15000); check(await pc.js("return localStorage.getItem('ds-remote')") === null && (await st()).devices.length === 1, 'Just once on the phone: let in, and not remembered');
  check(await top.js("return !document.querySelector('#live').hidden"), 'the phone stays connected too');
  await pc.js("document.querySelector('#leave').click()");
  await signIn('n0call', PASS); await until('the question', async () => /gave your/.test(await stationAsks()), 15000); await tap(station, '#remote-ask', 'Always');
  await until('let in', () => inside(pc), 15000); check(/N0CALL/.test(await pc.js("return localStorage.getItem('ds-remote')")) && (await st()).devices.length === 2, 'Always at the station: let in, and remembered');
  await pc.js("document.querySelector('#leave').click()"); await until('my stations', () => pc.js("return !!document.querySelector('[data-call=N0CALL]') && !document.querySelector('#mine').hidden")); await pc.js("document.querySelector('[data-call=N0CALL]').click()");
  await until('back', () => inside(pc), 15000); check(true, 'next time: one tap under My stations');
  // removed at the station
  const names = (await st()).devices.map(d => d.name); check(names.join(' / ') === 'Android phone, Chrome / Windows PC, Edge', 'both are in the list by name', names);
  const gone = await settings("window.confirm = () => true; const n = d.querySelectorAll('.remote-devices .my-freq').length; [...d.querySelectorAll('.remote-devices .my-freq')].find(x => x.textContent.startsWith('Windows PC')).querySelector('button').click(); await w(500); const r = [n, d.querySelectorAll('.remote-devices .my-freq').length]; btn('Make backup codes').click(); for (let i = 0; i < 60 && !d.querySelector('.remote-backup'); i++) await w(50); r.push(d.querySelector('.remote-backup').textContent.split('\\n')); btn('Cancel').click(); return r;");
  await until('thrown out', async () => !(await inside(pc)), 8000).catch(async e => { console.log(gone, (await st()).devices, await says(pc)); throw e; }); await until('refused', async () => /not let in any more/.test(await says(pc)), 15000); check(gone[0] === 2 && gone[1] === 1, 'Remove in Settings: disconnected at once, and its pass no longer works', gone);
  // without the phone
  await top.js("document.querySelector('#leave').click()"); await sleep(300);
  check(await status() === 'Disconnected' && !(await top.js("return document.querySelector('#screen').hasAttribute('src')")), 'Disconnect ends it');
  const backup = async c => { await signIn('n0call', PASS); await until('waiting', () => pc.js("return !document.querySelector('#nophone').hidden && !document.querySelector('#wait').hidden"), 15000); await pc.js(`document.querySelector('#backup').value = '${c}'; document.querySelector('#usebackup').click()`); };
  await backup(gone[2][0]); await until('let in', () => inside(pc), 15000); check(true, 'no phone: a backup code lets it in');
  await pc.js("document.querySelector('#leave').click()"); await backup(gone[2][0]); await until('refused', async () => /backup code is not right/.test(await says(pc)), 8000); check(true, 'the same backup code a second time: refused');
  check(sent.length > 8 && !sent.some(x => x.includes(PASS) || x.includes('not the password')), 'the password itself was never sent');
  check(!(srv.out + srv2.out).includes(PASS) && !/\d{8}|127\.0\.0\.1/.test(srv.out.replace(/ready.*/, '')) && !read(path.join(state, 'stations.json')).includes('keyPlain'), 'nothing secret in the server\'s log', srv.out);
  check(!read(logFile).includes(PASS), 'nor in the station\'s');
  // ---------------- the main server is gone
  check(await top.js("return !!(await navigator.serviceWorker.ready).active && !!(await (await caches.open('page')).match('/'))"), 'the phone keeps a copy of the page');
  stop(srv); await until('the main server gone', async () => !(await fetch(ORIGIN + '/').then(() => 1, () => 0)), 8000);
  await until('the station sees it', async () => /introduction server went away/.test(read(logFile)), 10000); check((await st()).state === 'online', 'the main server is down: the station can still be reached');
  await top.send('Page.navigate', { url: ORIGIN + '/' }); await until('the page from the copy', () => top.js("return document.readyState === 'complete' && !!document.querySelector('[data-call=N0CALL]')").catch(() => false), 15000); check(true, 'the page opens all the same');
  await top.js("document.querySelector('[data-call=N0CALL]').click()"); await until('in through the backup', () => inside(top), 30000).catch(async e => { console.log(await status(), srv2.out); throw e; });
  // the screen may still be loading in the frame when the phone is in: ask until it answers
  await until('its screen, through the backup', async () => await inFrame(top, "return !!window.packet && (await packet.getSettings()).mycall").catch(() => '') === 'N0CALL', 10000);
  check(true, 'and the phone gets in through the backup server, with the pass it had');
  fs.writeFileSync(path.join(state2, 'stations.json'), '{}'); await until('off the list', async () => (await st()).state !== 'online', 10000); check(true, 'removed from the list there too: it can\'t be reached any more');
  check(!/Uncaught|TypeError|ReferenceError/.test(ds.out), 'no errors in DigiStation', ds.out.slice(-600));
})().catch(e => { bad++; console.log('FAIL ' + e.stack); console.log(read(logFile)); }).finally(async () => {
  for (const k of kids.reverse()) stop(k);
  if (process.platform === 'win32') spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | ? { $_.Name -match 'msedge|chrome' -and $_.CommandLine -like '*${path.basename(tmp)}*' } | % { Stop-Process -Id $_.ProcessId -Force -EA 0 }`]);
  await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* still open */ }
  console.log(bad ? bad + ' FAILED' : 'All passed'); process.exit(bad ? 1 : 0);
});
