/**
 * File Name remote-link-test.js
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
 * Purpose : The direct connection between phone and station.
 *
 * Remote control without a VPN, step 1: can a browser reach the station directly (WebRTC), with a small server that only
 * introduces the two, and does transmitting stop when the link is lost?
 * There are two introduction servers, a main one and a backup: the station is on both, the phone takes the first that answers.
 * Everything runs on this computer: the introduction servers, a small STUN server, the station (an Electron window that is
 * not shown) and the "phone" (Edge or Chrome, not shown, with a profile of its own). The transmitter is a pretend one; no
 * radio, sound card or setting is touched.
 * What it can't show: getting through two home or mobile routers. That needs an introduction server on the internet.
 * Run: npx electron scripts/remote-link-test.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const TX_LOST_MS = 2000;      // no sign of life from the phone for this long: stop transmitting
const TX_LIMIT_MS = 3000;     // what the test allows in all
const BEAT_MS = 250;
const NEXT_SERVER_MS = 2000;  // an introduction server that says nothing for this long: try the next
const AHEAD = +(process.env.AHEAD ?? 131072);   // a large message: how far the station may run ahead of what the phone has confirmed
const GIVE_UP_MS = 12000;     // no direct connection after this long: say so

const BROWSER = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge',
].find(f => fs.existsSync(f));
const lanIp = Object.values(os.networkInterfaces()).flat().find(a => a.family === 'IPv4' && !a.internal)?.address ?? '127.0.0.1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-remote-'));
app.setPath('userData', path.join(tmp, 'station'));
app.on('window-all-closed', () => {});

// ------------------------------------------------------------ the pages

/** Both ends: the introductions go over the WebSocket, the rest over the direct connection. */
const COMMON = `
const BLOCK = 16384;
function link(urls, stun, role, on) {
  let ws = null, opened = false; const all = [];
  const pc = new RTCPeerConnection({ iceServers: [{ urls: stun }] });
  const say = m => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
  let chain = Promise.resolve(), waiting = [];
  pc.onicecandidate = e => { if (e.candidate) say({ cand: e.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => on.state && on.state(pc.connectionState);
  // The station is on every server and answers through the one the phone came by; the phone takes the first that answers.
  function join(i) {
    const w = new WebSocket(urls[i] + '?role=' + role); all.push(w);
    let over = false;
    const next = () => { if (over || role === 'station') return; over = true; w.onopen = null; w.close(); if (i + 1 < urls.length) join(i + 1); };
    const timer = setTimeout(next, ${NEXT_SERVER_MS});
    w.onopen = () => { over = true; clearTimeout(timer); if (role === 'phone' || !ws) ws = w; if (!opened) { opened = true; on.open(i); } };
    w.onerror = () => { clearTimeout(timer); next(); };
    w.onmessage = e => heard(w, JSON.parse(e.data));
  }
  function heard(w, m) { if (role === 'station') ws = w; chain = chain.then(async () => {
    if (m.sdp) {
      await pc.setRemoteDescription(m.sdp);
      for (const c of waiting.splice(0)) await pc.addIceCandidate(c);
      if (m.sdp.type === 'offer') { await pc.setLocalDescription(); say({ sdp: pc.localDescription }); }
    } else if (m.cand) { if (pc.remoteDescription) await pc.addIceCandidate(m.cand); else waiting.push(m.cand); }
  }).catch(err => on.error && on.error(String(err))); }
  if (role === 'station') urls.forEach((_u, i) => join(i)); else join(0);
  return { pc, say, close() { pc.close(); all.forEach(w => w.close()); } };
}
async function route(pc) {
  const all = [...(await pc.getStats()).values()];
  const t = all.find(s => s.type === 'transport'), p = all.find(s => s.id === t?.selectedCandidatePairId);
  const c = id => all.find(s => s.id === id)?.candidateType;
  return p ? { local: c(p.localCandidateId), remote: c(p.remoteCandidateId) } : null;
}`;

/** The page the phone opens. */
const phonePage = (urls, stun) => `<!doctype html><meta charset="utf-8"><title>Phone</title><script>${COMMON}
const t0 = performance.now(); let done = false, server = -1;
const L = link(${JSON.stringify(urls)}, '${stun}', 'phone', {
  async open(i) { server = i; const ch = L.pc.createDataChannel('api'); ch.binaryType = 'arraybuffer'; channel(ch);
    await L.pc.setLocalDescription(); L.say({ sdp: L.pc.localDescription }); },
  state(s) { if (s === 'failed') fail(); },
});
function fail() { if (!done) { done = true; L.say({ report: 'blocked', ms: performance.now() - t0 }); } }
setTimeout(() => { if (L.pc.connectionState !== 'connected') fail(); }, ${GIVE_UP_MS});
function channel(ch) {
  const pings = new Map(); let got = 0, parts = [];
  const send = m => ch.readyState === 'open' && ch.send(JSON.stringify(m));
  ch.onopen = async () => { done = true; setInterval(() => send({ beat: 1 }), ${BEAT_MS});
    send({ hello: 1, server, ms: performance.now() - t0, route: await route(L.pc) }); };
  ch.onmessage = async e => {
    if (typeof e.data !== 'string') { parts.push(e.data); got += e.data.byteLength; if (parts.length % 2 === 0) send({ ack: got }); return; }
    const m = JSON.parse(e.data);
    if (m.ask === 'tx') send({ tx: true });
    if (m.ask === 'stop') send({ tx: false });
    if (m.ask === 'hang') { send({ hanging: 1 }); setTimeout(() => { const end = Date.now() + 6000; while (Date.now() < end); }, 50); }
    if (m.ask === 'ping') { const out = [];
      for (let i = 0; i < 200; i++) { const t = performance.now(); await new Promise(r => { pings.set(i, r); send({ ping: i }); }); out.push(performance.now() - t); }
      out.sort((a, b) => a - b); send({ pings: { mid: out[100], worst: out[199] } }); }
    if (m.pong !== undefined) { pings.get(m.pong)?.(); pings.delete(m.pong); }
    if (m.end) { const h = await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer());
      send({ file: [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join(''), bytes: got }); parts = []; got = 0; }
  };
}
</script>`;

/** The station's side, in an Electron window. */
const stationPage = (urls, stun) => `<!doctype html><meta charset="utf-8"><title>Station</title><script>${COMMON}
const { ipcRenderer } = require('electron'); let ch, L, acked = 0, wake = null;
function start() {
  if (L) L.close(); ch = null;
  L = link(${JSON.stringify(urls)}, '${stun}', 'station', {
    open() { ipcRenderer.send('st', { ready: 1 }); },
    state(s) { ipcRenderer.send('st', { state: s }); },
    error(e) { ipcRenderer.send('st', { error: e }); } });
  L.pc.ondatachannel = e => { ch = e.channel; ch.binaryType = 'arraybuffer';
    ch.onclose = () => ipcRenderer.send('st', { closed: 1 });
    ch.onmessage = e => { const m = JSON.parse(e.data); if (m.ping !== undefined) ch.send(JSON.stringify({ pong: m.ping })); else if (m.ack) { acked = m.ack; wake?.(); } else ipcRenderer.send('st', m); }; };
}
ipcRenderer.on('start', start);
ipcRenderer.on('ask', (_e, m) => ch?.send(JSON.stringify(m)));
// Never more than ahead bytes that the phone has not confirmed: sent at full speed, a large message overruns the link and then crawls.
ipcRenderer.on('file', async (_e, buf, ahead) => { acked = 0;
  for (let i = 0; i < buf.byteLength; i += BLOCK) {
    while (i + BLOCK - acked > ahead) await new Promise(r => { wake = r; });
    ch.send(buf.slice(i, i + BLOCK)); }
  ch.send(JSON.stringify({ end: 1 })); });
</script>`;

// ------------------------------------------------------------ the servers

/** Tells a caller which address it is seen from (RFC 5389 binding request), so no outside company has to. */
function stunServer() {
  return new Promise((ok, bad) => {
    const s = dgram.createSocket('udp4');
    s.asked = 0;
    s.on('message', (m, r) => {
      if (m.length < 20 || m.readUInt16BE(0) !== 1 || m.readUInt32BE(4) !== 0x2112a442) return;
      s.asked++;
      const b = Buffer.alloc(32);
      b.writeUInt16BE(0x0101, 0); b.writeUInt16BE(12, 2); m.copy(b, 4, 4, 20);
      b.writeUInt16BE(0x0020, 20); b.writeUInt16BE(8, 22); b[25] = 1;
      b.writeUInt16BE(r.port ^ 0x2112, 26);
      b.writeUInt32BE((r.address.split('.').reduce((a, x) => a * 256 + +x, 0) ^ 0x2112a442) >>> 0, 28);
      s.send(b, r.port, r.address);
    });
    s.on('error', bad);
    s.bind(0, lanIp, () => ok(s));
  });
}

/** The introduction server: serves the page and passes introductions on. It counts what it sees. */
function introServer() {
  const S = { messages: 0, bytes: 0, blocked: false, report: null, html: '' };
  S.http = http.createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end(S.html); });
  let wss, socks = {}, held = { phone: [], station: [] };
  S.up = () => {
    wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
    S.http.removeAllListeners('upgrade');
    S.http.on('upgrade', (q, sock, head) => wss.handleUpgrade(q, sock, head, ws => {
      const me = q.url.endsWith('role=phone') ? 'phone' : 'station', other = me === 'phone' ? 'station' : 'phone';
      socks[me] = ws;
      for (const t of held[me].splice(0)) ws.send(t);
      ws.on('message', raw => {
        S.messages++; S.bytes += raw.length;
        const m = JSON.parse(raw.toString());
        if (m.report) { S.report = m; return; }
        if (S.blocked && m.cand?.candidate) {        // a network that lets nothing through: an address that goes nowhere
          const f = m.cand.candidate.split(' '); f[4] = '192.0.2.1'; m.cand.candidate = f.join(' ');
        }
        const t = JSON.stringify(m);
        if (socks[other]?.readyState === WebSocket.OPEN) socks[other].send(t); else held[other].push(t);
      });
      ws.on('close', () => { if (socks[me] === ws) delete socks[me]; });
    }));
  };
  S.silent = () => { S.down(); S.http.on('upgrade', (_q, sock) => { sock.on('error', () => {}); }); };   // takes the call, never answers
  S.down = () => { for (const c of wss.clients) c.terminate(); wss.close(); S.http.removeAllListeners('upgrade'); };
  S.clear = () => { held = { phone: [], station: [] }; S.report = null; };
  S.up();
  return new Promise(ok => S.http.listen(0, '127.0.0.1', () => ok(S)));
}

// ------------------------------------------------------------ the station's pretend transmitter

const tx = { on: false, last: 0, stoppedAt: 0, why: '' };
const stopTx = why => { if (tx.on) { tx.on = false; tx.stoppedAt = Date.now(); tx.why = why; } };
// In the main process, so that it also works when the window with the connection hangs or dies.
setInterval(() => { if (tx.on && Date.now() - tx.last > TX_LOST_MS) stopTx('no sign of life'); }, 100);

const seen = [];
ipcMain.on('st', (_e, m) => {
  if (m.beat) { tx.last = Date.now(); return; }
  if (m.tx === true) { tx.on = true; tx.last = Date.now(); }
  if (m.tx === false) stopTx('asked to');
  if (m.closed || m.state === 'failed' || m.state === 'closed') stopTx('connection closed');
  seen.push(m);
});

// ------------------------------------------------------------ the test

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Waits until `f` gives something; an error when it takes too long. */
async function until(what, f, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = f(); if (v) return v; }
  throw new Error('waited too long for: ' + what);
}
const take = (key, ms) => until(key, () => { const i = seen.findIndex(m => m[key] !== undefined); return i < 0 ? null : seen.splice(i, 1)[0]; }, ms);
let bad = 0;
const check = (ok, text) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };

let phone = null, phoneNo = 0;
/** Starts a browser as the phone. */
function openPhone(url) {
  phone = spawn(BROWSER, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    `--user-data-dir=${path.join(tmp, 'phone' + ++phoneNo)}`, url], { stdio: 'ignore', detached: process.platform !== 'win32' });
}
/** The processes of the browser this test started, known by its profile folder: Edge may hand over to another process. */
function phonePids() {
  if (process.platform !== 'win32') return [];
  const q = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${path.basename(tmp)}*phone${phoneNo}*' -and $_.Name -match 'msedge|chrome' } | ForEach-Object ProcessId`;
  return spawnSync('powershell', ['-NoProfile', '-Command', q], { encoding: 'utf8' }).stdout.split(/\s+/).filter(Boolean);
}
/** Closes that browser. */
function killPhone(pids = phone ? phonePids() : []) {
  if (!phone) return;
  if (process.platform === 'win32') { if (pids.length) spawnSync('taskkill', ['/F', ...pids.flatMap(p => ['/PID', p])], { stdio: 'ignore' }); }
  else try { process.kill(-phone.pid, 'SIGKILL'); } catch { /* already gone */ }
  phone = null;
}

/** The test itself. */
async function main() {
  if (!BROWSER) throw new Error('needs Edge or Chrome');
  const stun = await stunServer(), intro = await introServer(), backup = await introServer();
  const ports = [intro, backup].map(s => s.http.address().port), urls = ports.map(p => `ws://127.0.0.1:${p}/ws`), stunUrl = `stun:${lanIp}:${stun.address().port}`;
  intro.html = backup.html = phonePage(urls, stunUrl);
  const url = `http://127.0.0.1:${ports[0]}/`, backupUrl = `http://127.0.0.1:${ports[1]}/`;
  const file = path.join(tmp, 'station.html');
  fs.writeFileSync(file, stationPage(urls, stunUrl));
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
  await win.loadFile(file);

  /** Connects the phone anew. */
  const connect = async (meanwhile, from = url) => {
    killPhone(); seen.length = 0; intro.clear(); backup.clear();
    win.webContents.send('start'); await take('ready'); await sleep(300);
    meanwhile?.();
    openPhone(from);
    return take('hello');
  };
  const ask = m => win.webContents.send('ask', m);
  const transmit = async () => { ask({ ask: 'tx' }); await until('transmitting', () => tx.on); await sleep(600); check(tx.on, 'transmitting, and it stays on while the phone is there'); };
  const stopped = async (what, t) => { await until('transmitting to stop', () => !tx.on, 15000);
    const ms = tx.stoppedAt - t; check(ms <= TX_LIMIT_MS, `${what}: transmitting stopped after ${ms} ms (${tx.why})`); };

  console.log('\n1. Direct connection');
  let h = await connect();
  check(h.server === 0, 'introduced by the main server');
  check(h.route && h.route.local !== 'relay' && h.route.remote !== 'relay', `connected directly in ${Math.round(h.ms)} ms (${h.route?.local} / ${h.route?.remote}), introductions: ${intro.messages} messages, ${intro.bytes} bytes`);
  check(stun.asked > 0, `our own address server was asked ${stun.asked} times`);
  ask({ ask: 'ping' });
  const p = (await take('pings')).pings;
  check(p.mid < 50, `200 commands and answers: ${p.mid.toFixed(1)} ms usual, ${p.worst.toFixed(1)} ms worst`);

  console.log('\n2. A large message (3 MB, like an SSTV picture)');
  const before = intro.bytes + backup.bytes, times = [];
  for (let n = 0; n < 10; n++) {
    const data = crypto.randomBytes(3 * 1024 * 1024), t1 = Date.now();
    win.webContents.send('file', data.buffer.slice(data.byteOffset, data.byteOffset + data.length), AHEAD);
    const f = await take('file', 60000);
    times.push(Date.now() - t1);
    if (f.file !== crypto.createHash('sha256').update(data).digest('hex')) check(false, 'arrived changed');
  }
  check(Math.max(...times) < 3000, `10 times, each unchanged: ${times.join(', ')} ms`);
  if (process.env.AHEAD) return;      // only comparing limits
  check(intro.bytes + backup.bytes === before, 'none of it went through the introduction servers');

  console.log('\n3. Stop button');
  await transmit();
  let t = Date.now(); ask({ ask: 'stop' }); await stopped('stop pressed', t);

  console.log('\n4. Both introduction servers go away');
  intro.down(); backup.down(); await sleep(1500);
  ask({ ask: 'ping' });
  check((await take('pings')).pings.mid < 50, 'the connection carries on without them');

  console.log('\n5. The phone is cut off while transmitting');
  const pids = phonePids();
  await transmit();
  t = Date.now(); killPhone(pids); await stopped('phone gone', t);

  console.log('\n6. The phone comes back');
  intro.up(); backup.up(); h = await connect();
  check(!tx.on, `connected again in ${Math.round(h.ms)} ms, and it does not start transmitting by itself`);

  console.log('\n7. The phone hangs while transmitting (the connection itself stays up)');
  await transmit();
  ask({ ask: 'hang' }); await take('hanging'); t = Date.now(); await stopped('phone hung', t);

  console.log('\n8. The station\'s connection window dies while transmitting');
  await connect(); await transmit();
  t = Date.now(); win.webContents.forcefullyCrashRenderer(); await stopped('window dead', t);
  await win.loadFile(file);

  // The page itself comes from the backup here; in the real thing the phone keeps its own copy of it.
  for (const [n, how] of [['down', 'refuses'], ['silent', 'does not answer']]) {
    console.log(`\n9. The main server ${how}`);
    h = await connect(() => intro[n](), backupUrl);
    check(h.server === 1, `the backup introduced them, connected in ${Math.round(h.ms)} ms`);
    intro.up();
  }

  console.log('\n10. A network that blocks direct connections');
  intro.blocked = backup.blocked = true; killPhone(); seen.length = 0; intro.clear(); backup.clear();
  win.webContents.send('start'); await take('ready'); openPhone(url);
  const r = await until('the phone to give up', () => intro.report ?? backup.report, GIVE_UP_MS + 15000);
  check(r.report === 'blocked' && !seen.some(m => m.hello), `the phone says it is blocked after ${(r.ms / 1000).toFixed(1)} s, and nothing got through`);
}

app.whenReady().then(main).catch(e => { bad++; console.log('FAIL ' + e.message); console.log('last events: ' + JSON.stringify(seen.slice(-6))); })
  .finally(async () => {
    killPhone(); await sleep(500);
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* the station's own profile is still open */ }
    console.log(bad ? `\n${bad} FAILED` : '\nAll passed'); app.exit(bad ? 1 : 0);
  });
