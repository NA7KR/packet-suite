/**
 * File Name server.ts
 * NA7KR Packet Suite - URONode-NG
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
 * Part of : Web console
 * Purpose : The node's web server: sign-in, the API and the live feed.
 *
 * Web console: REST API + WebSocket live feed + static UI. The sysop signs
 * in with their callsign and password; the Terminal page is a real node
 * session, so every command works there exactly as over telnet or RF.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import type { Node } from '../node';
import { SOFTWARE, VERSION } from '../node';
import { Store, User } from '../store';
import { SharedAccounts } from '../accounts';
import { checkPassword, hashPassword, LoginLimit } from '@na7kr/packet-common/dist/access';
import { SuiteHub, suiteCaller } from '@na7kr/packet-common/dist/suitehub';
import { bus } from '../bus';
import { Channel } from '../channel';
import { runSession } from '../shell/session';
import { normCall } from '../ax25/frame';
import { AxudpPort } from '../transports/axudp';
import type { Config } from '../config';
import { RANGES, Range, StatsArchive, maskMysql, unmaskMysql } from '../stats';

const STATIC = path.join(__dirname, '..', '..', 'web');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};
const COOKIE = 'urosess';
const MASK = '••••••••';
const BUILD = String(Date.now());
const SYSOP_EVENTS = new Set(['log', 'monitor', 'status']);

/** A browser that is signed in. `viaSuite` = a call from another app's Settings screen. */
interface Sess { call: string; sysop: boolean; expires: number; mustChange?: boolean; viaSuite?: boolean; /** the password it was made with (its hash) */ pw?: string }

/** A node session whose terminal is a browser tab. */
class WebChannel extends Channel {
  /** `out` sends text to the browser. */
  constructor(call: string, private out: (text: string) => void) { super(call, 'web', 'local', '\r\n'); }
  /** A line typed in the browser. */
  input(line: string) { this.feed(Buffer.from(line + '\r', 'latin1')); }
  /** Text for the browser. */
  protected sendRaw(b: Buffer) { this.out(b.toString('latin1')); }
  /** Nothing waits here; the web socket has its own buffer. */
  queued() { return 0; }
  /** The terminal is closed. */
  disconnect() { this.ended('closed'); }
}

/** The web server. Only a sysop gets settings, logs and the monitor; other users see the open pages. */
export class WebConsole {
  private sessions = new Map<string, Sess>();
  /** the Settings screen for the whole station (packages/common suitehub.ts) */
  private suiteHub: SuiteHub | null = null;
  /** Made when it is first needed. */
  private get suite() { return (this.suiteHub ??= new SuiteHub(this.dataDir, 'node')); }
  private wss: WebSocketServer;
  private server: http.Server;
  /** Wrong sign-ins, by address. */
  private fails = new LoginLimit();
  private wsSess = new WeakMap<WebSocket, Sess>();
  /** the rights each live connection was opened with */
  private wsRights = new WeakMap<WebSocket, boolean>();
  private monitorSubs = new WeakSet<WebSocket>();

  /** Set up the server and the web socket; listen() starts it. */
  constructor(private node: Node, private dataDir: string) {
    this.server = http.createServer((req, res) => this.handle(req, res).catch(e => {
      bus.error('web', `${req.method} ${req.url}: ${(e as Error).stack}`);
      if (!res.headersSent) this.json(res, 500, { error: (e as Error).message });
    }));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    this.server.on('upgrade', (req, sock, head) => {
      const s = this.auth(req);
      if (!req.url?.startsWith('/ws') || !s || !this.sameOrigin(req)) { sock.destroy(); return; }
      this.wss.handleUpgrade(req, sock, head, ws => this.onWs(ws, s));
    });
    this.wireEvents();
    this.desktopSession();
    setInterval(() => this.checkLive(), 5000).unref();
  }

  /** Sign-in for the desktop app on this computer: a sysop session whose token is in <data>/.desktop-session. */
  private desktopSession() {
    const tok = crypto.randomBytes(24).toString('base64url');
    this.sessions.set(tok, { call: Store.base(this.node.sysop), sysop: true, expires: Number.MAX_SAFE_INTEGER });
    try { fs.writeFileSync(path.join(this.dataDir, '.desktop-session'), tok, { mode: 0o600 }); } catch { /* read-only data dir */ }
  }

  /** Open the port. An error (port in use) is logged and does not stop the node. */
  listen(bind: string, port: number) {
    this.server.on('error', e => bus.error('web', `server: ${e.message}`));
    this.server.listen(port, bind, () => bus.info('web', `console on http://${bind === '0.0.0.0' ? 'localhost' : bind}:${port}/`));
  }

  /** Cut off the browsers and close. */
  close() { for (const c of this.wss.clients) c.terminate(); this.server.close(); this.wss.close(); }

  // ------------------------------------------------------------ live feed

  /** To every browser that may see this: the log and status go to sysops, monitor frames only to those that asked. */
  private broadcast(type: string, data: unknown) {
    const msg = JSON.stringify({ type, data });
    for (const c of this.wss.clients) {
      if (c.readyState !== WebSocket.OPEN) continue;
      const s = this.wsSess.get(c);
      if (SYSOP_EVENTS.has(type) && !s?.sysop) continue;
      if (type === 'monitor' && !this.monitorSubs.has(c)) continue;
      c.send(msg);
    }
  }

  /** Pass the node's events on. Many changes at once become one message. */
  private wireEvents() {
    let t: NodeJS.Timeout | null = null;
    const changed = () => { if (t) return; t = setTimeout(() => { t = null; this.broadcast('status', this.status()); }, 400); };
    for (const e of ['sessions:changed', 'links:changed', 'ports:changed', 'circuits:changed', 'nodes:changed']) bus.on(e, changed);
    bus.on('log', e => this.broadcast('log', e));
    bus.on('monitor', e => this.broadcast('monitor', e));
  }

  /** One browser: a greeting with the state of now, then its messages (monitor on/off, the terminal). */
  private onWs(ws: WebSocket, sess: Sess) {
    this.wsSess.set(ws, sess);
    this.wsRights.set(ws, sess.sysop);
    ws.on('error', e => bus.warn('web', `${sess.call}: ${e.message}`));   // too long or damaged: ws closes it
    ws.send(JSON.stringify({ type: 'hello', data: { me: sess.call, sysop: sess.sysop, build: BUILD, status: sess.sysop ? this.status() : this.publicStatus() } }));
    let term: WebChannel | null = null;
    ws.on('message', raw => {
      let m: { type: string; text?: string; on?: boolean };
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!this.stillGood(sess) || sess.sysop !== this.wsRights.get(ws)) { ws.close(4401, 'sign in again'); return; }
      if (sess.mustChange) return;
      if (m.type === 'monitor' && sess.sysop) { if (m.on) this.monitorSubs.add(ws); else this.monitorSubs.delete(ws); }
      else if (m.type === 'term-open' && !term) {
        // the sysop's terminal logs in as CALL-15 so it does not bump their own RF / telnet login
        const call = sess.sysop ? `${sess.call}-15` : sess.call;
        term = new WebChannel(call, text => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'term', data: text })); });
        void runSession(this.node, term, 'web', 'web console', call, sess.sysop).finally(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'term-closed' }));
          term = null;
        });
      } else if (m.type === 'term' && term) term.input(String(m.text ?? ''));
      else if (m.type === 'term-close' && term) term.disconnect();
    });
    ws.on('close', () => term?.disconnect());
  }

  // ------------------------------------------------------------ views

  /** What any signed-in user may see. */
  private publicStatus() {
    const n = this.node;
    return {
      software: `${SOFTWARE} ${VERSION}`, call: n.call, alias: n.alias, qth: n.cfg.node.qth, locator: n.cfg.node.locator, started: n.startedAt,
      nodes: n.netrom.dests.size, users: [...n.sessions].length,
    };
  }

  /** Everything, for sysops. */
  private status() {
    const n = this.node;
    return {
      ...this.publicStatus(),
      sysop: n.sysop, hostName: n.cfg.node.hostName, node: process.version, platform: `${process.platform} ${process.arch}`,
      ports: [...[...n.stack.ports.values()].map(p => ({ ...p.status(), peers: p instanceof AxudpPort ? p.peerInfo() : undefined })), ...[...n.vara.values()].map(v => v.status())],
      radios: [...n.radios.values()].map(r => r.status()),
      configuredPorts: n.cfg.ports.map(p => ({ name: p.name, kind: p.kind, enabled: p.enabled })),
      sessions: [...n.sessions].map(s => s.info()),
      links: [...n.stack.links.values()].map(l => ({ key: l.key, ...l.info() })),
      circuits: [...n.netrom.circuits.values()].map(c => c.info()),
      rose: n.rose.status(),
      neighbours: n.netrom.routesList(),
      l3: { in: n.netrom.l3In, out: n.netrom.l3Out, fwd: n.netrom.l3Fwd },
      telnet: { enabled: n.cfg.telnet.enabled, port: n.cfg.telnet.port },
    };
  }

  /** A user without the password. */
  private publicUser(u: User) {
    const { password, ...rest } = u;
    return { ...rest, hasPassword: !!password, online: this.node.findSessions(u.call).length > 0 };
  }

  /** The settings without their secrets. A new secret in the settings has to be masked here and kept in POST /api/config. */
  private maskedConfig(): Config {
    const c = maskMysql(JSON.parse(JSON.stringify(this.node.cfg)) as Config);
    if (c.aprs?.igate) c.aprs.igate.passcode = c.aprs.igate.passcode ? MASK : '';
    if (c.winlink) { c.winlink.password = c.winlink.password ? MASK : ''; c.winlink.apiKey = c.winlink.apiKey ? MASK : ''; }
    return c;
  }

  // ------------------------------------------------------------ helpers

  /** One cookie of the request, or ''. */
  private cookie(req: http.IncomingMessage, name: string) {
    const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? '');
    try { return m ? decodeURIComponent(m[1]) : ''; } catch { return ''; }   // not one of ours
  }

  /** Another app's Settings screen on this computer, for a sysop of this node (packet-suite/suite.key). */
  private suiteSess(req: http.IncomingMessage): Sess | null {
    const call = suiteCaller(req, this.dataDir);
    if (!call) return null;
    const u = this.node.store.getUser(call);
    if (u?.lockout) return null;
    return u?.sysop || call === Store.base(this.node.sysop) ? { call, sysop: true, expires: Date.now() + 60_000, viaSuite: true } : null;
  }

  /**
   * May this sign-in still be used? Not after its time, a lock-out, or a new password. Its rights become those the user
   * has now. The desktop program's own sign-in has no password and stays.
   */
  private stillGood(s: Sess): boolean {
    if (s.expires < Date.now()) return false;
    if (s.pw === undefined) return true;
    const u = this.node.store.getUser(s.call);
    if (!u || u.password !== s.pw || !(!u.lockout)) return false;
    s.sysop = u.sysop || u.call === Store.base(this.node.sysop);
    s.mustChange = !!u.mustChange;
    return true;
  }

  /** Close the live connections whose sign-in has ended or has other rights now; the page then connects again. */
  private checkLive() {
    for (const c of this.wss.clients) {
      const s = this.wsSess.get(c);
      if (s && (!this.stillGood(s) || s.sysop !== this.wsRights.get(c))) c.close(4401, 'sign in again');
    }
  }

  /** Who is signed in with this browser? Each request makes the sign-in last 12 hours again. */
  private auth(req: http.IncomingMessage): Sess | null {
    const tok = this.cookie(req, COOKIE);
    const s = tok ? this.sessions.get(tok) : undefined;
    if (!s) return null;
    if (!this.stillGood(s)) { this.sessions.delete(tok); return null; }
    s.expires = Math.max(s.expires, Date.now() + 12 * 3600_000);
    return s;
  }

  /** Did this come through a web server we trust (Settings → web.trustProxy)? */
  private viaProxy(req: http.IncomingMessage) {
    const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    return (this.node.cfg.web.trustProxy ?? []).includes(peer);
  }

  /**
   * The visitor's address. The forwarded one counts only from a trusted proxy, and only the last entry: that is the
   * one the proxy added.
   */
  private clientIp(req: http.IncomingMessage) {
    const peer = (req.socket.remoteAddress ?? '?').replace(/^::ffff:/, '');
    if (!this.viaProxy(req)) return peer;
    const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map(x => x.trim()).filter(Boolean);
    return xff.length ? xff[xff.length - 1] : peer;
  }

  /** Refuse requests another web site makes with this browser. No Origin header = not a web page. */
  private sameOrigin(req: http.IncomingMessage) {
    const o = req.headers.origin;
    if (!o) return true;
    try { return new URL(o).host === req.headers.host; } catch { return false; }
  }

  /** Answer with JSON. */
  private json(res: http.ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  }

  /** The request's JSON; refused above `max` bytes. */
  private async body(req: http.IncomingMessage, max = 1_000_000): Promise<any> {
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > max) throw new Error('request too large'); chunks.push(c as Buffer); }
    const s = Buffer.concat(chunks).toString('utf8');
    return s ? JSON.parse(s) : {};
  }

  /** A file of the web page, never from outside its folder. */
  private serveStatic(p: string, res: http.ServerResponse) {
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
    const file = path.normalize(path.join(STATIC, rel));
    if (!file.startsWith(STATIC + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  }

  // ------------------------------------------------------------ routing

  /**
   * Every request. The order is the protection: sign-in, then the header that other sites cannot send, then "must
   * change the password", then what any user may see, then sysop only.
   */
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    let url: URL;
    // an address that cannot be read ("/%", "//") is the visitor's mistake, not an error of ours
    try { url = new URL(req.url ?? '/', 'http://x'); decodeURIComponent(url.pathname); } catch { return this.json(res, 400, { error: 'bad address' }); }
    const p = url.pathname;
    const m = req.method ?? 'GET';
    if (!p.startsWith('/api/')) return this.serveStatic(p, res);
    const n = this.node, st = n.store;

    if (p === '/api/login' && m === 'POST') {
      const ip = this.clientIp(req);
      if (this.fails.blocked(ip)) return this.json(res, 429, { error: 'Too many attempts; try again in a few minutes.' });
      const lb = await this.body(req);
      // a one-time pass from another packet app's page (the switcher): signed in there, allowed here
      const handed = lb.handoff ? st.shared?.takeHandoff(String(lb.handoff)) ?? null : null;
      const call = handed ?? lb.call, password = lb.password;
      const u = st.getUser(String(call ?? '').trim());
      let kept = u?.password ?? '';
      await new Promise(r => setTimeout(r, 300));
      // look again, and count this one before the check and not after: many can be sent at the same time
      if (handed === null) {
        if (this.fails.blocked(ip)) return this.json(res, 429, { error: 'Too many attempts; try again in a few minutes.' });
        this.fails.fail(ip);
      }
      if (!u || !u.password || u.lockout || !(handed !== null || (kept = await st.signIn(u.call, kept, String(password ?? ''))))) {
        bus.warn('web', `failed web sign-in for ${String(call).slice(0, 12)} from ${ip}`);
        return this.json(res, 401, { error: 'Wrong callsign or password. (No password yet? Ask the sysop for one.)' });
      }
      this.fails.ok(ip);
      const tok = crypto.randomBytes(24).toString('base64url');
      const sysop = u.sysop || u.call === Store.base(n.sysop);
      this.sessions.set(tok, { call: u.call, sysop, expires: Date.now() + 12 * 3600_000, mustChange: !!u.mustChange, pw: kept });
      bus.info('web', `${u.call} signed in to the web page from ${ip}${sysop ? ' (sysop)' : ''}`);
      n.stats?.login(u.call, 'web', ip);
      return this.json(res, 200, { call: u.call, sysop, mustChange: !!u.mustChange },
        { 'set-cookie': `${COOKIE}=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${this.viaProxy(req) && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
    }

    const sess = this.auth(req) ?? this.suiteSess(req);
    if (!sess) return this.json(res, 401, { error: 'not signed in' });
    if (m !== 'GET' && (req.headers['x-uro'] !== '1' || !this.sameOrigin(req))) return this.json(res, 403, { error: 'missing header' });
    const seg = p.split('/').filter(Boolean).slice(1);

    if (p === '/api/logout') {
      this.sessions.delete(this.cookie(req, COOKIE));
      return this.json(res, 200, { ok: true }, { 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0` });
    }
    if (p === '/api/me') return this.json(res, 200, { call: sess.call, sysop: sess.sysop, mustChange: !!sess.mustChange });

    if (p === '/api/password' && m === 'POST') {
      const b = await this.body(req);
      const u = st.getUser(sess.call);
      const was = u?.password ?? '';
      if (!was || !await checkPassword(was, String(b.old ?? ''))) return this.json(res, 400, { error: 'Your current password is not right.' });
      const pw = String(b.new ?? '');
      if (pw.length < 6) return this.json(res, 400, { error: 'Choose a password of at least 6 characters.' });
      if (await checkPassword(was, pw)) return this.json(res, 400, { error: 'Choose a password different from the old one.' });
      const password = await hashPassword(pw);
      if (st.getUser(sess.call)?.password !== was) return this.json(res, 409, { error: 'Your password was changed somewhere else just now. Please try again.' });
      st.updateUser(sess.call, { password, mustChange: false });
      st.flush();
      // this browser stays signed in, others have to sign in again
      if (sess.pw !== undefined) sess.pw = this.node.store.getUser(sess.call)?.password ?? '';
      sess.mustChange = false;
      bus.info('web', `${sess.call} changed their password`);
      return this.json(res, 200, { ok: true });
    }
    if (sess.mustChange) return this.json(res, 403, { error: 'Choose a new password first.', mustChange: true });

    // ---------------- the switcher to the other packet apps' pages (shared accounts)
    if (p === '/api/apps' || p === '/api/apps/go') {
      const r = SharedAccounts.userApi(st.shared, 'node', m, p.split('/').filter(Boolean).slice(1), m === 'POST' ? await this.body(req) : {}, sess.call);
      return this.json(res, r.code, r.body);
    }

    // ---------------- anyone signed in
    if (p === '/api/nodes') return this.json(res, 200, { nodes: n.netrom.nodesList(), routes: n.netrom.routesList() });
    if (p === '/api/heard') return this.json(res, 200, st.heardList().slice(0, 500));
    if (p === '/api/aprs') return this.json(res, 200, { status: n.aprs.status(), home: n.cfg.node.locator, positions: n.aprs.positionsList().slice(0, 2000) });
    if (p === '/api/stats') {
      const r = (url.searchParams.get('range') ?? 'day') as Range;
      if (!RANGES.includes(r)) return this.json(res, 400, { error: 'range must be day, week, month, year or years' });
      if (!n.stats) return this.json(res, 503, { error: 'stats are not running' });
      return this.json(res, 200, await n.stats.get(r, sess.sysop));
    }

    if (!sess.sysop) return this.json(res, 403, { error: 'sysop only' });
    // ---------------- Settings for the whole station (every app's console shows the same screen)
    if (seg[0] === 'suite') {
      if (sess.viaSuite) return this.json(res, 403, { error: 'not from another app' });
      return this.suite.handle({ call: sess.call, method: m, rest: p.slice('/api/suite'.length), query: url.search, req, res });
    }

    // ---------------- sysop
    if (p === '/api/status') return this.json(res, 200, this.status());
    if (p === '/api/logs') return this.json(res, 200, bus.recentLogs());
    if (p === '/api/lastlog') return this.json(res, 200, st.lastlog.slice(0, 200));
    if (p === '/api/mysql/status' && n.stats) return this.json(res, 200, await n.stats.archive.status());
    if (p === '/api/mysql/test' && m === 'POST') {
      const b = await this.body(req);
      const c = { ...n.cfg.mysql, ...b, port: Number(b?.port) || 3306 };
      unmaskMysql({ mysql: c }, n.cfg.mysql);
      return this.json(res, 200, { result: await StatsArchive.test(c) });
    }

    if (p === '/api/config') {
      if (m === 'POST') {
        const next = (await this.body(req)) as Config;
        unmaskMysql(next, n.cfg.mysql);
        // the APRS-IS passcode is never sent to the browser: the mask (or nothing) keeps the old one
        if (next.aprs?.igate && (next.aprs.igate.passcode === MASK || next.aprs.igate.passcode === undefined)) next.aprs.igate.passcode = n.cfg.aprs?.igate?.passcode ?? '';
        // Winlink password and web-service key never go to the browser: the mask (or nothing) keeps the old one
        if (next.winlink) for (const k of ['password', 'apiKey'] as const) if (next.winlink[k] === MASK || next.winlink[k] === undefined) next.winlink[k] = n.cfg.winlink?.[k] ?? '';
        const before = n.cfg;
        const needRestart = before.node.call !== next.node?.call || before.node.alias !== next.node?.alias
          || JSON.stringify(before.telnet) !== JSON.stringify(next.telnet) || JSON.stringify(before.web) !== JSON.stringify(next.web);
        n.conf.replace(next);
        n.netrom.cfg = n.cfg;
        n.restartPorts();
        bus.info('web', `${sess.call} saved the settings${needRestart ? ' (restart the node for call / telnet / web changes)' : ''}`);
        return this.json(res, 200, { ok: true, needRestart, config: this.maskedConfig() });
      }
      return this.json(res, 200, this.maskedConfig());
    }

    // ---------------- shared accounts with FBB-NG and DXCluster-NG (one password, which apps each call may use)
    if (seg[0] === 'accounts') {
      const r = await SharedAccounts.api(st.shared, 'node', m, seg, m === 'POST' ? await this.body(req) : {}, sess.call);
      if (m !== 'GET' && r.code === 200) bus.info('web', `${sess.call} changed shared account ${seg[1] ?? ''}`.trim());
      return this.json(res, r.code, r.body);
    }

    if (p === '/api/aprs/beacon' && m === 'POST') { n.aprs.beaconNow(); return this.json(res, 200, { ok: true }); }
    if (p === '/api/rose') return this.json(res, 200, n.rose.status());
    if (p === '/api/winlink') return this.json(res, 200, n.winlink.status());
    if (p === '/api/winlink/report' && m === 'POST') return this.json(res, 200, { ok: await n.winlink.report(), status: n.winlink.status() });
    if (p === '/api/nodes/broadcast' && m === 'POST') { n.netrom.broadcast(); return this.json(res, 200, { ok: true }); }

    if (p === '/api/restart' && m === 'POST') {
      bus.info('web', `${sess.call} restarted the node`);
      this.json(res, 200, { ok: true });
      setTimeout(() => n.emit('shutdown', true), 300);
      return;
    }

    if (seg[0] === 'links' && seg[1] && seg[2] === 'disconnect' && m === 'POST') {
      const l = n.stack.links.get(decodeURIComponent(seg[1]));
      if (!l) return this.json(res, 404, { error: 'no such link' });
      l.abort(`dropped by ${sess.call}`);
      return this.json(res, 200, { ok: true });
    }
    if (seg[0] === 'sessions' && seg[1] && seg[2] === 'disconnect' && m === 'POST') {
      const s = [...n.sessions].find(x => x.ch.id === Number(seg[1]));
      if (!s) return this.json(res, 404, { error: 'no such session' });
      s.ch.writeLine(`\n*** Disconnected by the sysop.`);
      s.ch.disconnect();
      return this.json(res, 200, { ok: true });
    }
    if (seg[0] === 'sessions' && seg[1] && seg[2] === 'message' && m === 'POST') {
      const s = [...n.sessions].find(x => x.ch.id === Number(seg[1]));
      if (!s) return this.json(res, 404, { error: 'no such session' });
      const b = await this.body(req);
      s.ch.writeLine(`\n*** Message from the sysop: ${String(b.text ?? '').slice(0, 400)}\x07`);
      return this.json(res, 200, { ok: true });
    }

    if (p === '/api/users') {
      if (m === 'POST') {
        const b = await this.body(req);
        const call = normCall(String(b.call ?? ''));
        if (!call) return this.json(res, 400, { error: 'That is not a callsign.' });
        if (st.getUser(call)?.password && !b.overwrite) return this.json(res, 400, { error: 'That user already exists.' });
        st.ensureUser(call);
        st.flush();
        return this.json(res, 200, this.publicUser(st.getUser(call)!));
      }
      return this.json(res, 200, st.listUsers().sort((a, b) => b.lastIn - a.lastIn).map(u => this.publicUser(u)));
    }
    if (seg[0] === 'users' && seg[1]) {
      const call = decodeURIComponent(seg[1]);
      const u = st.getUser(call);
      if (!u) return this.json(res, 404, { error: 'no such user' });
      if (m === 'DELETE') {
        if (u.call === Store.base(n.sysop)) return this.json(res, 400, { error: 'The node sysop cannot be deleted.' });
        st.deleteUser(call); st.flush();
        return this.json(res, 200, { ok: true });
      }
      if (m === 'POST') {
        const b = await this.body(req);
        const f: Partial<User> = {};
        if (b.name !== undefined) f.name = String(b.name).slice(0, 30);
        if (b.sysop !== undefined && u.call !== Store.base(n.sysop)) f.sysop = !!b.sysop;
        if (b.lockout !== undefined && u.call !== Store.base(n.sysop)) f.lockout = !!b.lockout;
        if (b.perms !== undefined) {
          const pp: Record<string, boolean> = {};
          for (const k of ['rf', 'netrom', 'telnetLocal', 'telnetInternet']) if (typeof b.perms[k] === 'boolean') pp[k] = b.perms[k];
          f.perms = pp;
        }
        if (b.password !== undefined && b.password !== MASK) {
          const pw = String(b.password);
          if (!pw) { f.password = ''; f.mustChange = false; }
          else if (pw.length < 6) return this.json(res, 400, { error: 'Passwords are at least 6 characters.' });
          else { f.password = await hashPassword(pw); f.mustChange = u.call !== sess.call; }
        }
        st.updateUser(call, f);
        st.flush();
        bus.info('web', `${sess.call} changed user ${u.call}`);
        return this.json(res, 200, this.publicUser(st.getUser(call)!));
      }
      return this.json(res, 200, this.publicUser(u));
    }

    return this.json(res, 404, { error: 'not found' });
  }
}
