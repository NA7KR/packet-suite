/**
 * File Name web.ts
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
 * Part of : Main process – Web and remote access
 * Purpose : The web interface: sign-in, pages, files and the API over a WebSocket.
 *
 * Web interface: the same screens in a browser, with a login.
 *
 *   GET  /login, POST /login, GET /logout      sign in and out (cookie session)
 *   GET  /, /app.js, /styles.css …              the app, with web-api.js in place of the preload
 *   GET  /ws                                    WebSocket: API calls and live events
 *   POST /upload?name=…                         a file picked in the browser
 *   GET  /download?path=…                       a file from the data folder
 *   GET  /files/<downloads|incoming|outgoing|logs>   folder listing
 *
 * Off by default. It won't start without a password, listens on 127.0.0.1
 * unless "all interfaces" is chosen, rate-limits logins, and refuses
 * cross-site requests (Origin must match Host).
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import type { Core } from './core';
import type { MailDraft, MailFolder } from '../shared/types';
import { checkWebLogin, dirs, getSettings, secretsEncrypted, webConfig } from './settings';
import { guardWebSettings } from './web-settings-guard';
import { themedCss } from '../shared/theme';
import { appVersion } from './update';
import { parseCookie } from './http-cookie';

const SESSION_MS = 12 * 3600_000;
/** wrong passwords are counted for this long, and too many lock an address out for as long */
const FAIL_MS = 600_000;
const MAX_UPLOAD = 25 * 1024 * 1024;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.map': 'application/json', '.webmanifest': 'application/manifest+json',
};

/** Files an installed phone app (PWA) fetches before signing in: icons, manifest, service worker. */
const PUBLIC_FILES = new Set(['/styles.css', '/icon.png', '/icon-192.png', '/icon-maskable.png', '/apple-touch-icon.png', '/manifest.webmanifest', '/sw.js']);

/** Head tags that let Android and iPhone install the web interface as an app. */
const PWA_HEAD = '<link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#0b1120">'
  + '<link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes">'
  + '<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="DigiStation">'
  + '<meta name="apple-mobile-web-app-status-bar-style" content="black">';

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The web interface: pages, sign-in, files, and a WebSocket that carries the same API as the window's preload. */
export class WebServer {
  private server: http.Server | https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private tokens = new Map<string, number>(); // token -> expiry
  /** failed logins per address: count in the current 10-minute window, and lockout end */
  private fails = new Map<string, { n: number; first: number; until: number }>();
  private secure = false;
  urls: string[] = [];
  error?: string;

  /** Passes core.ts's events on to every browser. A new event for the screens must be in this list too. */
  constructor(private core: Core, private rendererDir: string) {
    for (const ev of ['session', 'transfer', 'sessions', 'ft8', 'mail', 'rtty', 'freedv', 'radio'] as const) {
      core.on(ev, (d: unknown) => this.broadcast(ev, d));
    }
  }

  /** the web settings the server runs with, and the sign-in they had */
  private running = '';
  private signIn = '';

  /** (Re)start or stop to match the current settings; left alone when none of the web settings changed. */
  async apply() {
    const w = webConfig();
    const key = JSON.stringify([w.enabled, w.port, w.bindAll, w.username, w.passwordHash, w.certPath, w.keyPath]);
    // (saving any other setting from a browser would cut that browser off)
    if (this.server && key === this.running) return;
    this.running = key;
    // a new callsign or password: whoever signed in with the old one signs in again
    const who = `${w.username} ${w.passwordHash}`;
    if (who !== this.signIn) this.tokens.clear();
    this.signIn = who;
    await this.stop();
    this.error = undefined;
    this.urls = [];
    if (!w.enabled) return;
    if (!w.passwordHash) { this.error = 'Set a password first'; return; }
    try {
      if (w.certPath && w.keyPath) {
        this.server = https.createServer({ cert: fs.readFileSync(w.certPath), key: fs.readFileSync(w.keyPath) }, (q, r) => this.handle(q, r));
        this.secure = true;
      } else {
        this.server = http.createServer((q, r) => this.handle(q, r));
        this.secure = false;
      }
    } catch (e) {
      this.error = `Certificate: ${(e as Error).message}`;
      return;
    }
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 3 * 1024 * 1024 });   // an SSTV picture to send: up to 800 × 616 RGB, base64
    this.server.on('upgrade', (req, sock, head) => {
      try {
        if (req.url !== '/ws' || !this.authed(req) || !this.sameOrigin(req)) { sock.destroy(); return; }
        this.wss!.handleUpgrade(req, sock, head, ws => this.client(ws));
      } catch {
        // a malformed request (e.g. a bad cookie) must not crash the process
        sock.destroy();
      }
    });
    const host = w.bindAll ? '0.0.0.0' : '127.0.0.1';
    await new Promise<void>(resolve => {
      this.server!.once('error', (e: NodeJS.ErrnoException) => {
        this.error = e.code === 'EADDRINUSE' ? `Port ${w.port} is already in use` : e.message;
        this.server = null;
        resolve();
      });
      this.server!.listen(w.port, host, () => resolve());
    });
    if (!this.server) return;
    const scheme = this.secure ? 'https' : 'http';
    const addrs = w.bindAll
      ? Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a!.address)
      : [];
    this.urls = [`${scheme}://localhost:${w.port}/`, ...addrs.map(a => `${scheme}://${a}:${w.port}/`)];
  }

  /** Closes it, with every connection. */
  async stop() {
    for (const c of this.wss?.clients ?? []) c.terminate();
    this.wss?.close();
    this.wss = null;
    const s = this.server;
    this.server = null;
    // a browser still connected (a page left open, an audio stream) must not keep DigiStation from closing
    if (s) { s.closeAllConnections(); await Promise.race([new Promise(r => s.close(() => r(null))), new Promise(r => setTimeout(r, 2000))]); }
  }

  // ------------------------------------------------------------ auth

  /** One cookie of a request. */
  private cookie(req: http.IncomingMessage, name: string) {
    return parseCookie(req.headers.cookie, name);
  }

  /** Whether the request comes from a signed-in browser. Every private address must ask this. */
  private authed(req: http.IncomingMessage) {
    const t = this.cookie(req, 'pt_session');
    if (!t) return false;
    const exp = this.tokens.get(t);
    if (!exp || exp < Date.now()) { if (exp) this.tokens.delete(t); return false; }
    return true;
  }

  /** Browsers send Origin on cross-site requests; it must match the Host we were reached on. */
  private sameOrigin(req: http.IncomingMessage) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }

  /** The address it comes from. */
  private ip(req: http.IncomingMessage) { return req.socket.remoteAddress ?? '?'; }

  /** The sign-in page. */
  private loginPage(res: http.ServerResponse, msg = '', status = 200) {
    res.writeHead(status, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DigiStation — sign in</title><link rel="stylesheet" href="/styles.css">${PWA_HEAD}</head>
<body class="login-page"><form class="login-card" method="post" action="/login">
<div class="brand"><div class="brand-name"><span class="diamond">◆</span> Digi<span class="ng">Station</span></div></div>
${msg ? `<div class="login-msg">${esc(msg)}</div>` : ''}
<label>Callsign<input name="user" autocomplete="username" autocapitalize="characters" required autofocus></label>
<label>Password<input name="pass" type="password" autocomplete="current-password" required></label>
<button class="primary" type="submit">Sign in</button></form></body></html>`);
  }

  /** Forgets sign-ins that have run out and old wrong tries, so that neither list grows for ever. A lockout stays to its end. */
  private sweep(now = Date.now()) {
    for (const [t, exp] of this.tokens) if (exp < now) this.tokens.delete(t);
    for (const [ip, f] of this.fails) if (f.until < now && now - f.first > FAIL_MS) this.fails.delete(ip);
  }

  /** Checks a sign-in; too many wrong ones lock that address out for a while. */
  private async login(req: http.IncomingMessage, res: http.ServerResponse) {
    this.sweep();
    const ip = this.ip(req);
    const locked = () => (this.fails.get(ip)?.until ?? 0) > Date.now();
    const refuse = () => this.loginPage(res, 'Too many attempts. Try again in a few minutes.', 429);
    if (locked()) return refuse();
    const body = await readBody(req, 4096).catch(() => Buffer.alloc(0));
    const form = new URLSearchParams(body.toString('utf8'));
    // Others may have been tried while this one came in, so the count is read again, and this try is counted before the
    // password is checked. No await between here and the check: tries sent together would all see the same count.
    if (locked()) return refuse();
    const now = Date.now(), f = this.fails.get(ip), fresh = !f || now - f.first > FAIL_MS;
    const n = fresh ? 1 : f.n + 1;
    this.fails.set(ip, { n, first: fresh ? now : f.first, until: n >= 5 ? now + FAIL_MS : 0 });
    if (!checkWebLogin(form.get('user') ?? '', form.get('pass') ?? '')) {
      await new Promise(r => setTimeout(r, 600)); // slow down guessing
      return this.loginPage(res, 'Wrong callsign or password.', 401);
    }
    this.fails.delete(ip);
    const token = randomBytes(32).toString('hex');
    this.tokens.set(token, Date.now() + SESSION_MS);
    res.writeHead(303, {
      Location: '/',
      'Set-Cookie': `pt_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${this.secure ? '; Secure' : ''}`,
    });
    res.end();
  }

  // ------------------------------------------------------------ requests

  /** Every web request. What stands above the sign-in check is public. */
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      const p = url.pathname;
      if (req.method === 'POST' && !this.sameOrigin(req)) { res.writeHead(403); res.end(); return; }
      // The sign-in page needs its stylesheet and icon before login; an installed app its manifest, icons and service worker.
      if (p === '/styles.css') return this.styles(res);
      if (PUBLIC_FILES.has(p)) return this.static(res, p.slice(1));
      if (p === '/login') return req.method === 'POST' ? await this.login(req, res) : this.loginPage(res);
      if (p === '/logout') {
        const t = this.cookie(req, 'pt_session');
        if (t) this.tokens.delete(t);
        // close the open WebSocket(s) too: otherwise a terminal/audio stream kept running after sign-out, since the
        // token is only checked at the upgrade. DigiStation is single-user, so signing out signs out everywhere.
        for (const c of this.wss?.clients ?? []) { try { c.close(1000, 'signed out'); } catch { /* already closing */ } }
        res.writeHead(303, { Location: '/login', 'Set-Cookie': 'pt_session=; Path=/; Max-Age=0' });
        res.end();
        return;
      }
      if (!this.authed(req)) {
        if (req.method === 'GET' && (p === '/' || p === '/index.html')) { res.writeHead(303, { Location: '/login' }); res.end(); return; }
        res.writeHead(401); res.end(); return;
      }
      if (p === '/' || p === '/index.html') return this.index(req, res);
      if (p === '/upload' && req.method === 'POST') return await this.upload(req, res, url.searchParams.get('name') ?? 'upload.bin');
      if (p === '/download') return this.download(res, url.searchParams.get('path') ?? '');
      if (p.startsWith('/files/')) return this.listing(res, p.slice(7));
      if (/^\/[\w.-]+\.(js|css|png|svg|map)$/.test(p)) return this.static(res, p.slice(1));
      if (/^\/shared\/[\w.-]+\.(js|map)$/.test(p)) return this.static(res, p.slice(1), path.join(this.rendererDir, '..', 'shared'));
      if (/^\/flags\/[a-z-]+\.svg$/.test(p)) return this.static(res, p.slice(7), path.join(this.rendererDir, 'flags'));
      res.writeHead(404); res.end('Not found');
    } catch (e) {
      // the details (paths, module names) stay here
      console.error(`web: ${req.method} ${(req.url ?? '').split('?')[0]}: ${(e as Error).stack ?? e}`);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('DigiStation could not do that.');
    }
  }

  /** Sends a file of the user interface; the name can't lead out of its folder. */
  private static(res: http.ServerResponse, name: string, dir = this.rendererDir) {
    const file = path.join(dir, path.basename(name));
    if (path.dirname(file) !== dir || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
    fs.createReadStream(file).pipe(res);
  }

  /**
   * The stylesheet, in the theme set in Settings. In the desktop app Electron's nativeTheme makes the light-theme
   * media queries follow it; a browser would go by its own device, so here they are answered for it.
   */
  private styles(res: http.ServerResponse) {
    const css = themedCss(fs.readFileSync(path.join(this.rendererDir, 'styles.css'), 'utf8'), getSettings().theme);
    res.writeHead(200, { 'Content-Type': TYPES['.css'], 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
    res.end(css);
  }

  /** The desktop page, with the web API shim loaded before the app. */
  private index(req: http.IncomingMessage, res: http.ServerResponse) {
    let html = fs.readFileSync(path.join(this.rendererDir, 'index.html'), 'utf8');
    const host = (req.headers.host ?? '').replace(/[^\w.:[\]-]/g, '');
    html = html
      .replace("default-src 'self';", `default-src 'self'; connect-src 'self' ${this.secure ? 'wss' : 'ws'}://${host};`)
      .replace('<script type="module" src="app.js"></script>', '<script type="module" src="web-api.js"></script>\n  <script type="module" src="app.js"></script>')
      .replace('</head>', `  ${PWA_HEAD}\n</head>`);
    res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    res.end(html);
  }

  /** Stores a file sent by the browser, in a folder of its own. */
  private async upload(req: http.IncomingMessage, res: http.ServerResponse, name: string) {
    const body = await readBody(req, MAX_UPLOAD);
    const dir = path.join(dirs.data(), 'web-uploads', randomUUID());
    fs.mkdirSync(dir, { recursive: true });
    const safe = path.basename(name).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_') || 'upload.bin';
    const file = path.join(dir, safe);
    fs.writeFileSync(file, body);
    json(res, this.core.fileInfo(file));
  }

  /** Sends a file; only from DigiStation's own folders (insideData). */
  private download(res: http.ServerResponse, p: string) {
    const file = insideData(p);
    if (!file || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
      ...SECURITY_HEADERS,
    });
    fs.createReadStream(file).pipe(res);
  }

  /** The files in one of DigiStation's folders. */
  private listing(res: http.ServerResponse, which: string) {
    const getDir = { downloads: dirs.downloads, incoming: dirs.incoming, outgoing: dirs.outgoing, logs: dirs.logs, data: dirs.data, sstv: dirs.sstv }[which];
    if (!getDir) { res.writeHead(404); res.end(); return; }
    const d = getDir();
    fs.mkdirSync(d, { recursive: true });
    const rows = fs.readdirSync(d, { withFileTypes: true })
      .map(e => ({ e, st: fs.statSync(path.join(d, e.name)) }))
      .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
      .map(({ e, st }) => e.isFile()
        ? `<tr><td><a href="/download?path=${encodeURIComponent(path.join(d, e.name))}">${esc(e.name)}</a></td><td>${st.size.toLocaleString()}</td><td>${st.mtime.toLocaleString()}</td></tr>`
        : `<tr><td>${esc(e.name)}/</td><td></td><td>${st.mtime.toLocaleString()}</td></tr>`).join('');
    res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(which)} — DigiStation</title><link rel="stylesheet" href="/styles.css"></head><body class="files-page">
<h1>${esc(which === 'sstv' ? 'SSTV' : which[0].toUpperCase() + which.slice(1))}</h1><table><thead><tr><th>File</th><th>Bytes</th><th>Modified</th></tr></thead><tbody>${rows || '<tr><td colspan="3">Empty</td></tr>'}</tbody></table></body></html>`);
  }

  // ------------------------------------------------------------ WebSocket API

  /** A browser's WebSocket: calls to the API come in, answers and events go out. */
  private client(ws: WebSocket) {
    // a socket-level error (a bad frame, a reset) is emitted as 'error'; with no listener ws throws it uncaught
    ws.on('error', () => { try { ws.terminate(); } catch { /* already gone */ } });
    ws.on('message', async raw => {
      let msg: { id: number; m: string; a: unknown[] };
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object') return; // JSON.parse('null') etc.: no id/method to answer
      try {
        const r = await this.call(msg.m, msg.a ?? []);
        ws.send(JSON.stringify({ id: msg.id, r: r ?? null }));
      } catch (e) {
        ws.send(JSON.stringify({ id: msg.id, e: (e as Error).message }));
      }
    });
  }

  /** Sends an event to every browser. */
  private broadcast(ev: string, d: unknown) {
    if (!this.wss) return;
    const s = JSON.stringify({ ev, d });
    for (const c of this.wss.clients) if (c.readyState === WebSocket.OPEN) c.send(s);
  }

  /** The API a browser may call (and, from a shorter list, a phone over remote.ts). Paths it passes must be inside the data folder. */
  async call(m: string, a: unknown[]): Promise<unknown> {
    const c = this.core;
    const str = (i: number) => String(a[i] ?? '');
    const ids = (i: number) => (Array.isArray(a[i]) ? a[i] as unknown[] : []).map(Number).filter(Number.isSafeInteger);
    const draft = (i: number): MailDraft => { const d = (a[i] ?? {}) as Record<string, unknown>, t = (k: string) => String(d[k] ?? ''); return { id: Number(d.id) || undefined, profileId: t('profileId'), to: t('to'), subject: t('subject'), text: t('text') }; };
    switch (m) {
      case 'getSettings': return c.getSettings();
      case 'saveSettings': return c.saveSettings(guardWebSettings(a[0] as Parameters<Core['saveSettings']>[0], c.getSettings()));
      case 'setPalettes': return c.setPalettes(a[0]);
      case 'listSerialPorts': return c.listSerialPorts();
      case 'openSession': return c.openSession(str(0));
      case 'closeSession': return c.closeSession(str(0));
      case 'reconnect': return c.reconnect(str(0));
      case 'disconnect': return c.disconnect(str(0));
      case 'stopSending': return c.stopSending(str(0));
      case 'continueSending': return c.continueSending(str(0));
      case 'send': return c.send(str(0), str(1));
      case 'send7plus': {
        const req = a[1] as Parameters<Core['send7plus']>[1];
        if (!insideData(req.path)) throw new Error('File not available');
        return c.send7plus(str(0), req);
      }
      case 'sendYapp':
        if (!insideData(str(1))) throw new Error('File not available');
        return c.sendYapp(str(0), str(1));
      case 'fileInfo': return insideData(str(0)) ? c.fileInfo(str(0)) : null;
      case 'transfers': return c.transfers();
      case 'clearTransfers': return c.clearTransfers();
      case 'removeTransfer': return c.removeTransfer(str(0));
      case 'updateInfo': return c.updateInfo();
      case 'dataFiles': return c.dataFiles();
      case 'clockStatus': return c.clockStatus();
      case 'clockCheck': return c.clockCheck(a[0] === undefined ? undefined : str(0));
      case 'clockApply': throw new Error('Set up the system clock from the DigiStation app on the station computer (it asks for the administrator there).');
      case 'updateDataFile': return c.updateDataFile(str(0) as import('../shared/types').DataFileKind);
      case 'lotwLogStatus': return c.lotwLogStatus();
      case 'updateLotwLog': return c.updateLotwLog();
      case 'hrdLogTest': return c.hrdLogTest((a[0] ?? {}) as Parameters<Core['hrdLogTest']>[0]);
      case 'hrdLogFind': return c.hrdLogFind();
      case 'listSessions': return c.listSessions();
      case 'encodeToOutgoing': {
        const f = insideData(str(0));
        if (!f) throw new Error('File not available');
        return c.encodeToOutgoing(f, path.basename(f));
      }
      case 'processFiles': {
        const files = (a[0] as string[]).map(insideData).filter((x): x is string => !!x);
        const originals = (a[1] ?? {}) as Record<string, string>;
        return c.processFiles(files, async (_r, errFile) => insideData(originals[errFile] ?? '') ?? null);
      }
      case 'ft8Start': return c.ft8Start();
      case 'ft8Stop': return c.ft8Stop();
      case 'ft8Status': return c.ft8Status();
      case 'ft8Set': return c.ft8Set(a[0] as Parameters<Core['ft8Set']>[0]);
      case 'audioDevices': return c.audioDevices();
      case 'ft8Tx': return c.ft8Tx(a[0] as Parameters<Core['ft8Tx']>[0]);
      case 'ft8TxState': return c.ft8TxState();
      case 'rttyStart': return c.rttyStart();
      case 'rttyStop': return c.rttyStop();
      case 'rttyStatus': return c.rttyStatus();
      case 'freedvStatus': return c.freedvStatus();
      case 'freedvStart': return c.freedvStart();
      case 'freedvStop': return c.freedvStop();
      case 'freedvSet': return c.freedvSet((a[0] ?? {}) as Parameters<Core['freedvSet']>[0]);
      case 'catShareStatus': return c.catShareStatus();
      case 'alarmTest': return c.alarmTest((a[0] ?? {}) as Parameters<Core['alarmTest']>[0]);
      case 'alarmSilence': return c.alarmSilence();
      case 'rigTune': return c.rigTune((a[0] ?? {}) as Parameters<Core['rigTune']>[0]);
      case 'freedvTalk': return c.freedvTalk(!!a[0]);
      case 'rttySet': return c.rttySet((a[0] ?? {}) as Parameters<Core['rttySet']>[0]);
      case 'rttySend': return c.rttySend(str(0));
      case 'rttyRx': return c.rttyRx();
      case 'rttyAbort': return c.rttyAbort();
      case 'rttyPicture': return c.rttyPicture(a[0] === 'end' ? 'end' : 'start');
      case 'rttySendPicture': return c.rttySendPicture(str(0), str(1));
      case 'rttyLog': return c.rttyLog((a[0] ?? {}) as Parameters<Core['rttyLog']>[0]);
      case 'wrlTest': return c.wrlTest(str(0));
      case 'scanClip': return c.scanClip((a[0] ?? {}) as Parameters<Core['scanClip']>[0]);
      case 'scanClips': return c.scanClips();
      case 'scanAsk': return c.scanAsk(str(0));
      case 'sstvPictures': return c.sstvPictures();
      case 'sstvPicture': return c.sstvPicture(str(0));
      case 'sstvDelete': return c.sstvDelete(str(0));
      case 'netInterfaces': return c.netInterfaces();
      case 'hamlibModels': return c.hamlibModels();
      case 'mailView': return c.mailView(str(0));
      case 'mailStop': return c.mailStop(str(0));
      case 'mailSetRules': return c.mailSetRules(str(0), a[1] as Parameters<Core['mailSetRules']>[1]);
      case 'mailPick': return c.mailPick(str(0), (a[1] as unknown[]).map(Number), !!a[2]);
      case 'mailBoxes': return c.mailBoxes();
      case 'mailList': return c.mailList(str(0) as MailFolder, str(1));
      case 'mailOpen': return c.mailOpen(Number(a[0]));
      case 'mailMark': return c.mailMark(ids(0), !!a[1]);
      case 'mailDelete': return c.mailDelete(ids(0));
      case 'mailRestore': return c.mailRestore(ids(0));
      case 'mailDraft': return c.mailDraft(draft(0));
      case 'mailSend': return c.mailSend(draft(0), !!a[1]);
      case 'mailOutbox': return c.mailOutbox(ids(0), a[1] === 'arrived' ? 'arrived' : 'again');
      case 'mailSync': return c.mailSync(str(0));
      case 'mailSetAuto': return c.mailSetAuto(str(0), !!a[1]);
      case 'appInfo': return { version: appVersion(), platform: 'web', dataDir: dirs.data(), webUrls: this.urls, secretsPlain: !secretsEncrypted() };
      default: throw new Error(`Not available in the web interface: ${m}`);
    }
  }
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
};

/** Resolve p and return it only if it is inside the data folder. */
function insideData(p: string): string | null {
  if (!p) return null;
  try {
    const root = fs.realpathSync(dirs.data());
    const real = fs.realpathSync(p);
    const rel = path.relative(root, real);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? real : null;
  } catch {
    return null;
  }
}

/** The request's body, or an error when it is larger than `max`. */
function readBody(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > max) { reject(new Error('Too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Answers with JSON. */
function json(res: http.ServerResponse, v: unknown) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(v));
}
