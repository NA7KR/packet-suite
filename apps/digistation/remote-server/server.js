/**
 * File Name server.js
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
 * Part of : Introduction server – Remote access
 * Purpose : Brings phones and stations together.
 *
 * DigiStation remote: the introduction server. It serves the phone page and the empty frame for the station's screens, passes the
 * introductions between a phone and a station, and tells each of them which internet address it is seen from (STUN). What the two
 * say to each other afterwards goes directly between them, never through here.
 * Kept: the list of stations (stations.js), which is a callsign and the SHA-256 of that station's key. Passwords never get here,
 * and no codes are logged. An address is logged only when it went over the limit of tries, for fail2ban.
 * Settings (environment): PORT, STUN_PORT, ORIGIN (https://name:port), STATE_DIRECTORY (for stations.json), CREDENTIALS_DIRECTORY,
 * TRIES (bad tries per IP in 10 min, default 10) and TRIES_ALL (bad tries across all IPs in 10 min, default 1000);
 * with cert.pem and key.pem; LOCAL=1 for a test on 127.0.0.1 without a certificate.
 * Two servers: ALSO is the other one's https://name:port, set on both. Stations stay on both, and a phone's page tries the other
 * one when this one doesn't answer. When one name is moved between the two (DNS), ORIGIN is that name on both, and ALSO the other
 * one's own fixed name, so that stations are on both whichever way the name points. On the backup COPY=1: its stations.json is a copy of the main one's, so it adds nobody itself.
 */
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const { Stations, CALL } = require('./stations.js');

const { PORT = 8443, STUN_PORT = 3478, ORIGIN, STATE_DIRECTORY, CREDENTIALS_DIRECTORY: CRED = '', LOCAL, COPY } = process.env;
const ALSO = process.env.ALSO ? new URL(process.env.ALSO).origin : '', ORIGINS = [ORIGIN, ...(ALSO ? [ALSO] : [])];
if (!ORIGIN || !STATE_DIRECTORY) throw new Error('ORIGIN and STATE_DIRECTORY must be set');
const HOST = LOCAL ? '127.0.0.1' : '0.0.0.0';
const MAX_PHONES = 200, MAX_SOCKETS = 1500, MAX_FROM_ONE = 20, PHONE_MESSAGES = 80, PHONE_MS = 120000, WAIT_MS = 330000, FIRST_MS = 8000;
// TRIES is per IP; TRIES_ALL is the ceiling across all addresses in a window. A low all-ceiling meant a few dozen
// bad addresses could lock out new sign-ins for everyone, so it is tunable and defaults higher — the per-IP limit
// stays the first line of defence.
const TRIES = +(process.env.TRIES ?? 10), TRIES_ALL = +(process.env.TRIES_ALL ?? 1000), TRIES_MS = 600000;
const log = t => console.log(t);

// ------------------------------------------------------------ the page

const sha = t => `'sha256-${crypto.createHash('sha256').update(t).digest('base64')}'`;
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/\r\n/g, '\n');
const page = read('phone.html').replace('STUN_PORT', () => String(+STUN_PORT)).replace('ALSO_SERVER', () => ALSO), screen = read('screen.html');
const banner = fs.readFileSync(path.join(__dirname, 'banner.jpg'));     // the picture of packet.na7kr.radio, from here so that the page loads nothing from elsewhere
const inner = tag => page.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))[1];
const HEAD = {
  'Content-Security-Policy': `default-src 'none'; script-src ${sha(inner('script'))}; style-src ${sha(inner('style'))}; frame-src ${ORIGINS.map(o => o + '/screen').join(' ')}; worker-src 'self'; img-src 'self' data:; connect-src 'self' ${ORIGINS.map(o => o.replace(/^http/, 'ws')).join(' ')}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
  ...(LOCAL ? {} : { 'Strict-Transport-Security': 'max-age=86400' }),
};
// The frame the station's own screens run in. They come from the station, not from here, so the frame is shut in: an origin of
// its own (no access to this site's storage or the phone's pass), and no way to load or send anything except through the page.
const FRAME = { ...HEAD, 'Content-Security-Policy': `sandbox allow-scripts allow-modals allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors ${ORIGINS.join(' ')}` };
// Keeps a copy of the page on the phone, for when this server is down and the other one has to do: the newest page when it can be had.
const WORKER = `'use strict';
const FILES = ['/', '/banner.jpg'];
addEventListener('install', e => { skipWaiting(); e.waitUntil(caches.open('page').then(c => c.addAll(FILES))); });
addEventListener('activate', e => e.waitUntil(clients.claim()));
addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !FILES.includes(u.pathname)) return;
  e.respondWith((async () => {
    const kept = await caches.open('page'), stop = new AbortController(), t = setTimeout(() => stop.abort(), 5000);
    try { const r = await fetch(u.pathname, { signal: stop.signal }); clearTimeout(t); if (r.ok) e.waitUntil(kept.put(u.pathname, r.clone())); return r; }
    catch { return (await kept.match(u.pathname)) ?? Response.error(); }
  })());
});
`;
/**
 * Answers plain web requests: the phone page, the screen's frame, its service worker and the picture. Anything else
 * is 404.
 */
function web(q, r) {
  if (q.method !== 'GET' && q.method !== 'HEAD') { r.writeHead(405, HEAD); r.end(); return; }
  if (q.url === '/screen') { r.writeHead(200, { ...FRAME, 'Content-Type': 'text/html; charset=utf-8' }); r.end(q.method === 'HEAD' ? undefined : screen); return; }
  if (q.url === '/sw.js') { r.writeHead(200, { ...HEAD, 'Content-Type': 'text/javascript; charset=utf-8' }); r.end(q.method === 'HEAD' ? undefined : WORKER); return; }
  if (q.url === '/banner.jpg') { r.writeHead(200, { ...HEAD, 'Content-Type': 'image/jpeg', 'Content-Length': banner.length, 'Cache-Control': 'public, max-age=86400' }); r.end(q.method === 'HEAD' ? undefined : banner); return; }
  if (q.url !== '/') { r.writeHead(404, { ...HEAD, 'Content-Type': 'text/plain' }); r.end('Not found'); return; }
  r.writeHead(200, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8' }); r.end(q.method === 'HEAD' ? undefined : page);
}
const server = LOCAL ? require('http').createServer(web)
  : require('https').createServer({ cert: fs.readFileSync(path.join(CRED, 'cert.pem')), key: fs.readFileSync(path.join(CRED, 'key.pem')) }, web);
server.maxConnections = 300; server.requestTimeout = 10000; server.headersTimeout = 8000;

// ------------------------------------------------------------ the introductions

const list = new Stations(path.join(STATE_DIRECTORY, 'stations.json'));
const online = new Map();              // callsign -> the station's socket
const waiting = new Map();             // callsign -> a station that waits to be approved
const phones = new Map();
let nextPhone = 1, tries = new Map(), triesAll = 0;
setInterval(() => { tries = new Map(); triesAll = 0; }, TRIES_MS).unref();

/** Only what an introduction needs is passed on. */
function intro(m) {
  if (m.sdp && typeof m.sdp.sdp === 'string' && (m.sdp.type === 'offer' || m.sdp.type === 'answer')) return { sdp: { type: m.sdp.type, sdp: m.sdp.sdp } };
  if (m.cand && typeof m.cand.candidate === 'string') return { cand: { candidate: m.cand.candidate, sdpMid: String(m.cand.sdpMid ?? '0').slice(0, 16), sdpMLineIndex: +m.cand.sdpMLineIndex || 0 } };
  return null;
}
const send = (ws, m) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
const text = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

const wss = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
const from = new Map();                // how many sockets an address has
server.on('upgrade', (q, sock, head) => {
  sock.on('error', () => {});
  const o = q.headers.origin, ip = q.socket.remoteAddress;     // a browser always says where its page came from; a station sends none
  if (q.url !== '/ws' || (o !== undefined && !ORIGINS.includes(o)) || wss.clients.size >= MAX_SOCKETS || (from.get(ip) ?? 0) >= MAX_FROM_ONE) { sock.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
  wss.handleUpgrade(q, sock, head, ws => {
    from.set(ip, (from.get(ip) ?? 0) + 1);
    ws.on('close', () => { const n = from.get(ip) - 1; if (n) from.set(ip, n); else from.delete(ip); });
    first(ws, ip, o !== undefined);
  });
});

/** A new connection: its first message must say, in time, whether it is a station or a phone. */
function first(ws, ip, browser) {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  const timer = setTimeout(() => ws.close(), FIRST_MS);
  ws.once('message', raw => {
    clearTimeout(timer);
    const m = parse(raw), call = m && text(m.call, 12).toUpperCase();
    if (!m || !CALL.test(call)) { send(ws, { no: 'call' }); ws.close(); return; }
    const st = !browser && typeof m.station === 'string' && m.station.length >= 32 ? list.check(call, m.station) : null;
    if (st) ws.key = m.station;
    if (st === 'ok') { asStation(ws, call); return; }          // an approved station may come back as often as it likes
    const n = (tries.get(ip) ?? 0) + 1;
    if (n === TRIES + 1) { tries.set(ip, n); log(`too many tries from ${ip}`); }          // once in TRIES_MS; fail2ban reads this line
    if (n > TRIES || ++triesAll > TRIES_ALL) { send(ws, { no: 'tries' }); ws.close(); return; }
    tries.set(ip, n);
    // a phone that is let in was no guess: one that comes back often on a poor network must not run out of tries
    const mine = tries, back = () => { if (mine !== tries) return; tries.set(ip, tries.get(ip) - 1); triesAll--; };
    if (st === null) { if (m.station) ws.close(); else asPhone(ws, call, m, back); return; }
    if (st === 'other') { send(ws, { no: 'taken' }); ws.close(); return; }
    if (st === 'new' && !COPY && !list.add(call, m.station)) { send(ws, { no: 'full' }); ws.close(); return; }
    if (st === 'new' && !COPY) log(`${call} asks to be added`);
    waiting.get(call)?.close();
    waiting.set(call, ws);
    ws.on('close', () => { if (waiting.get(call) === ws) waiting.delete(call); });
    send(ws, { waiting: 1 });
  });
}
function parse(raw) { try { const m = JSON.parse(raw.toString()); return m && typeof m === 'object' ? m : null; } catch { return null; } }

// The list is also changed from outside (admin.js): approved stations go on at once, removed ones off.
let seen = list.version;
setInterval(() => {
  list.reload();
  if (list.version === seen) return;          // also when it was read again meanwhile, for a station that came
  seen = list.version;
  for (const [call, ws] of [...waiting]) { const s = list.check(call, ws.key); if (s === 'ok') { waiting.delete(call); asStation(ws, call); } else if (s === 'other' || (s === 'new' && !COPY)) ws.close(); }
  for (const [call, ws] of [...online]) if (list.check(call, ws.key) !== 'ok') ws.close();
}, LOCAL ? 200 : 3000).unref();

/**
 * A signed-in DigiStation. A new connection replaces an old one with the same call. Its messages go only to its own
 * phones.
 */
function asStation(ws, call) {
  online.get(call)?.close();
  online.set(call, ws);
  log(`${call} connected`);
  send(ws, { welcome: 1, ...(ALSO ? { also: ALSO } : {}) });
  ws.on('message', raw => {
    const m = parse(raw), p = m && phones.get(m.to);
    if (!p || p.station !== ws) return;
    if (m.no) { send(p.ws, { no: /^[a-z]{1,12}$/.test(m.no) ? m.no : 'code' }); p.ws.close(); return; }
    if (m.ok) { if (!p.ok) p.back(); p.ok = true; p.until(PHONE_MS); send(p.ws, { ok: 1, pass: text(m.pass, 64) }); return; }
    if (m.ask && !p.ok) { p.login = true; send(p.ws, { ask: { salt: text(m.ask.salt, 64), iterations: +m.ask.iterations || 0, nonce: text(m.ask.nonce, 64) } }); return; }
    if (m.wait && p.login && !p.ok) { p.until(WAIT_MS); send(p.ws, { wait: 1, backup: !!m.backup }); return; }
    const t = p.ok && intro(m);
    if (t) send(p.ws, t);
  });
  ws.on('close', () => { for (const p of [...phones.values()]) if (p.station === ws && !p.ok) p.ws.close(); if (online.get(call) === ws) { online.delete(call); log(`${call} gone`); } });
}

/** A phone that wants a station: introduces the two and passes their messages on until the direct connection is up. */
function asPhone(ws, call, m, back) {
  const station = online.get(call);
  if (!station) { send(ws, { no: 'station' }); ws.close(); return; }
  if (phones.size >= MAX_PHONES) { send(ws, { no: 'busy' }); ws.close(); return; }
  const id = nextPhone++, p = { ws, station, back, ok: false, login: false, count: 0, until: ms => { clearTimeout(p.timer); p.timer = setTimeout(() => ws.close(), ms); } };
  phones.set(id, p);
  p.until(PHONE_MS);
  send(station, { phone: id, name: text(m.name, 40), ...(m.pass ? { pass: text(m.pass, 64) } : m.code ? { code: text(m.code, 16) } : { login: 1 }) });
  ws.on('message', raw => {
    const m = parse(raw);
    if (!m) return;
    if (++p.count > PHONE_MESSAGES) { ws.close(); return; }
    if (!p.ok) {
      if (p.login && m.proof) send(station, { phone: id, proof: text(m.proof, 64) });
      else if (p.login && m.backup) send(station, { phone: id, backup: text(m.backup, 16) });
      return;
    }
    if (m.report) { send(station, { phone: id, report: JSON.stringify(m.report).slice(0, 600) }); return; }
    const t = intro(m);
    if (t) send(station, { phone: id, ...t });
  });
  ws.on('close', () => { clearTimeout(p.timer); phones.delete(id); send(station, { phone: id, gone: 1 }); });
}
setInterval(() => { for (const c of wss.clients) { if (!c.alive) { c.terminate(); continue; } c.alive = false; c.ping(); } }, 25000).unref();

// ------------------------------------------------------------ STUN (RFC 5389 binding requests only)

const stun = dgram.createSocket('udp4');
let answers = 0;
setInterval(() => { answers = 0; }, 1000).unref();
stun.on('message', (m, r) => {
  if (m.length < 20 || m.length > 548 || m.readUInt16BE(0) !== 1 || m.readUInt32BE(4) !== 0x2112a442 || ++answers > 200) return;
  const b = Buffer.alloc(32);
  b.writeUInt16BE(0x0101, 0); b.writeUInt16BE(12, 2); m.copy(b, 4, 4, 20);
  b.writeUInt16BE(0x0020, 20); b.writeUInt16BE(8, 22); b[25] = 1; b.writeUInt16BE(r.port ^ 0x2112, 26);
  b.writeUInt32BE((r.address.split('.').reduce((a, x) => a * 256 + +x, 0) ^ 0x2112a442) >>> 0, 28);
  stun.send(b, r.port, r.address, () => {});
});
stun.on('error', e => { log('address answers stopped: ' + e.message); process.exit(1); });

stun.bind(+STUN_PORT, HOST, () => server.listen(+PORT, HOST, () => log(`ready: page ${PORT}, addresses ${STUN_PORT}`)));
process.on('SIGTERM', () => process.exit(0));
