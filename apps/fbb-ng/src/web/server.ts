/**
 * File Name server.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Purpose : The BBS's web server: sign-in, the API and the live feed.
 *
 * Web sysop console: REST API + WebSocket live feed + static UI.
 * Replaces the fbbW Windows GUI and works the same on Linux.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { checkPassword, hashPassword, LoginLimit, coverSecrets, uncoverSecrets, StaleSettings } from '@na7kr/packet-common/dist/access';
import { Bbs, badAt, baseCall, SOFTWARE, VERSION, wireText } from '../core';
import { SharedAccounts } from '../accounts';
import { SuiteHub, suiteCaller } from '@na7kr/packet-common/dist/suitehub';
import { Store, User } from '../db';
import { bus } from '../bus';
import type { Forwarder } from '../forward/forwarder';
import { runHousekeeping } from '../housekeeping';
import type { Config } from '../config';
import { RANGES, Range, StatsArchive, maskMysql, unmaskMysql } from '../stats';
import { Channel } from '../channel';
import { runInbound } from '../bbs/session';
import { locatorToLatLon, passes, parseTle, type Pass } from '../satellites';

const STATIC = path.join(__dirname, '..', '..', 'web');
/** shown instead of a stored secret in Settings; sending it back keeps the stored one */
const KEEP_SECRET = '(unchanged)';
/** first path element after /api/ */
const seg0 = (p: string) => p.split('/').filter(Boolean)[1] ?? '';
/** Why a message can't be addressed like this, or '': both fields go into space-separated forwarding lines. */
const badFields = (to: string, at: string) => !/^[\x21-\x7e]+$/.test(to) ? 'The addressee must be one word: a call or a category.'
  : at && badAt(at) ? `"${at}" is not a valid @ address: ${badAt(at)}.` : '';
/** What the sysop may set on a message. */
const MSG_STATUS: unknown[] = ['N', 'Y', 'F', '$', 'K', 'H', 'A'], MSG_TYPE: unknown[] = ['P', 'B', 'T'];
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};

/** sysop: may use the sysop console; mustChange: signed in with a temporary password */
interface Sess { call: string; expires: number; sysop: boolean; mustChange?: boolean; viaSuite?: boolean; /** the password it was made with (its hash) */ pw?: string }

/** A BBS session whose terminal is a browser tab (the Terminal page). */
class WebChannel extends Channel {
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

/** The web server. Users get the Terminal, Stats and My account pages; everything else is for the sysop. */
export class WebConsole {
  private sessions = new Map<string, Sess>();
  /** the Settings screen for the whole station (packages/common suitehub.ts) */
  private suiteHub: SuiteHub | null = null;
  /** Made when it is first needed. */
  private get suite() { return (this.suiteHub ??= new SuiteHub(this.bbs.conf.dataDir, 'bbs')); }
  /** Wrong sign-ins, by address. */
  private fails = new LoginLimit();
  private wss: WebSocketServer;
  private server: http.Server;
  private pages: { id: number; call: string; text: string; ts: number }[] = [];
  private monitor: { ts: number; engine: string; port: number; from: string; to: string; text: string }[] = [];

  /** Set up the server and the web socket; listen() starts it. */
  constructor(private bbs: Bbs, private fwd: Forwarder) {
    this.server = http.createServer((req, res) => this.handle(req, res).catch(e => {
      bus.error('web', `${req.method} ${req.url}: ${(e as Error).stack}`);
      if (!res.headersSent) this.json(res, e instanceof StaleSettings ? 400 : 500, { error: (e as Error).message });
    }));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    this.server.on('upgrade', (req, sock, head) => {
      const s = this.auth(req);
      if (!req.url?.startsWith('/ws') || !s) { sock.destroy(); return; }
      this.wss.handleUpgrade(req, sock, head, ws => this.onWs(ws, s));
    });
    this.wireBus();
    this.ensureSysop();
    this.desktopSession();
    setInterval(() => this.checkLive(), 5000).unref();
  }

  /** Sign-in for the desktop app on this computer: a sysop session whose token is in <data>/.desktop-session. */
  private desktopSession() {
    const sysop = this.bbs.store.listUsers().find(u => u.is_sysop && u.call === baseCall(this.bbs.cfg.bbs.sysopCall || this.bbs.call))
      ?? this.bbs.store.listUsers().find(u => u.is_sysop);
    if (!sysop) return;
    const tok = crypto.randomBytes(24).toString('base64url');
    this.sessions.set(tok, { call: sysop.call, expires: Number.MAX_SAFE_INTEGER, sysop: true });
    try { fs.writeFileSync(path.join(this.bbs.conf.dataDir, '.desktop-session'), tok, { mode: 0o600 }); } catch { /* read-only data dir */ }
  }

  /** Open the port. An error (port in use) is logged and does not stop the BBS. */
  listen(bind: string, port: number) {
    this.server.on('error', e => bus.error('web', `server: ${e.message}`));
    this.server.listen(port, bind, () => bus.info('web', `sysop console on http://${bind === '0.0.0.0' ? 'localhost' : bind}:${port}/`));
  }

  /** Take no more visitors. */
  close() { this.server.close(); this.wss.close(); }

  /** First run: make sure the sysop can log in. */
  private ensureSysop() {
    const st = this.bbs.store;
    const call = baseCall(this.bbs.cfg.bbs.sysopCall || this.bbs.call);
    // shared accounts: a sysop who already has a password there just gets the BBS added
    if (st.shared?.ensureApp(call, 'bbs start-up')) { st.ensureUser(call); if (!st.getUser(call)?.is_sysop) st.updateUser(call, { is_sysop: 1 }); return; }
    const hasSysop = st.listUsers().some(u => u.is_sysop && u.password);
    if (hasSysop) return;
    st.ensureUser(call);
    const pw = crypto.randomBytes(9).toString('base64url');
    st.updateUser(call, { is_sysop: 1, password: Store.hashPassword(pw), name: this.bbs.cfg.bbs.sysopName });
    const f = path.join(this.bbs.conf.dataDir, 'INITIAL-SYSOP-PASSWORD.txt');
    fs.writeFileSync(f, `Sysop login for the web console and telnet:\n  callsign: ${call}\n  password: ${pw}\nChange it under Users once you are in, then delete this file.\n`);
    bus.warn('web', `created sysop ${call}; password written to ${f}`);
  }

  // ------------------------------------------------------------ live feed

  private wsSess = new WeakMap<WebSocket, Sess>();
  /** the rights each live connection was opened with */
  private wsRights = new WeakMap<WebSocket, boolean>();

  /** The live feed (channels, traffic, mail, logs) is for the sysop only. */
  private broadcast(type: string, data: unknown) {
    const msg = JSON.stringify({ type, data });
    for (const c of this.wss.clients) if (c.readyState === WebSocket.OPEN && this.wsSess.get(c)?.sysop) c.send(msg);
  }

  /** Pass the program's events on to the browsers. Many channel changes at once become one message. */
  private wireBus() {
    let chTimer: NodeJS.Timeout | null = null;
    const chChanged = () => {
      if (chTimer) return;
      chTimer = setTimeout(() => { chTimer = null; this.broadcast('channels', this.channels()); }, 150);
    };
    bus.on('channels:changed', chChanged);
    bus.on('channel:closed', chChanged);
    bus.on('log', e => this.broadcast('log', e));
    bus.on('channel:data', d => this.broadcast('chdata', d));
    bus.on('channel:talk', d => this.broadcast('talk', d));
    bus.on('page', p => { this.pages.push(p); this.pages = this.pages.slice(-20); this.broadcast('page', p); });
    bus.on('message:new', m => this.broadcast('message', m));
    bus.on('sevenplus:changed', k => this.broadcast('sevenplus', k));
    bus.on('forward:changed', () => this.broadcast('forward', this.fwd.allStatus()));
    bus.on('forward:session', s => this.broadcast('fwdsession', s));
    bus.on('agw:changed', () => this.broadcast('agw', this.engines()));
    bus.on('heard', h => {
      const e = { ts: Date.now(), ...h };
      this.monitor.push(e);
      if (this.monitor.length > 300) this.monitor.splice(0, this.monitor.length - 300);
      this.broadcast('monitor', e);
    });
  }

  /** One browser: a greeting with the state of now, then the Terminal page's messages. */
  private onWs(ws: WebSocket, sess: Sess) {
    this.wsSess.set(ws, sess);
    this.wsRights.set(ws, sess.sysop);
    ws.on('error', e => bus.warn('web', `${sess.call}: ${e.message}`));   // too long or damaged: ws closes it
    ws.send(JSON.stringify({ type: 'hello', data: sess.sysop ? { channels: this.channels(), pages: this.pages, me: sess.call } : { channels: [], pages: [], me: sess.call } }));
    // Terminal page: a BBS session as the signed-in user, in the browser
    let term: WebChannel | null = null;
    ws.on('message', raw => {
      let m: { type: string; text?: string };
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!this.stillGood(sess) || sess.sysop !== this.wsRights.get(ws)) { ws.close(4401, 'sign in again'); return; }
      if (sess.mustChange) return;
      if (m.type === 'term-open' && !term) {
        term = new WebChannel(sess.call, text => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'term', data: text })); });
        void runInbound(this.bbs, term).finally(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'term-closed' }));
          term = null;
        });
      } else if (m.type === 'term' && term) term.input(String(m.text ?? ''));
      else if (m.type === 'term-close' && term) term.disconnect();
    });
    ws.on('close', () => term?.disconnect());
  }

  // ------------------------------------------------------------ helpers

  /** Who is connected. */
  private channels() {
    return [...this.bbs.channels].map(c => c.info());
  }

  /** The AGW engines and whether they are up. */
  private engines() {
    return this.bbs.engines.map(e => ({ name: e.cfg.name, host: e.cfg.host, port: e.cfg.port, up: e.up, ports: e.ports, calls: e.cfg.calls }));
  }

  /** Through a trusted reverse proxy (web.trustProxy): the visitor's address is the last X-Forwarded-For entry. */
  private viaProxy(req: http.IncomingMessage) {
    const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    return (this.bbs.cfg.web.trustProxy ?? []).includes(peer);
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

  /** One cookie of the request, or ''. */
  private cookie(req: http.IncomingMessage, name: string) {
    const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? '');
    try { return m ? decodeURIComponent(m[1]) : ''; } catch { return ''; }   // not one of ours
  }

  /** Another app's Settings screen on this computer, for a sysop of this BBS (packet-suite/suite.key). */
  private suiteSess(req: http.IncomingMessage): Sess | null {
    const call = suiteCaller(req, this.bbs.conf.dataDir);
    if (!call) return null;
    const u = this.bbs.store.getUser(call);
    return u?.is_sysop && !u.excluded ? { call, sysop: true, expires: Date.now() + 60_000, viaSuite: true } : null;
  }

  /**
   * May this sign-in still be used? Not after its time, a lock-out, or a new password. Its rights become those the user
   * has now. The desktop program's own sign-in has no password and stays.
   */
  private stillGood(s: Sess): boolean {
    if (s.expires < Date.now()) return false;
    if (s.pw === undefined) return true;
    const u = this.bbs.store.getUser(s.call);
    if (!u || u.password !== s.pw || !(!u.excluded && (!u.is_bbs || !!u.is_sysop))) return false;
    s.sysop = !!u.is_sysop;
    s.mustChange = !!u.must_change;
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
    const tok = this.cookie(req, 'fbbsess');
    const s = tok ? this.sessions.get(tok) : undefined;
    if (!s) return null;
    if (!this.stillGood(s)) { this.sessions.delete(tok); return null; }
    s.expires = Math.max(s.expires, Date.now() + 12 * 3600_000);
    return s;
  }

  /** Answer with JSON. */
  private json(res: http.ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) {
    const b = JSON.stringify(body);
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(b);
  }

  /** The request's JSON; refused above `max` bytes. */
  private async body(req: http.IncomingMessage, max = 2_000_000): Promise<any> {
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > max) throw new Error('request too large'); chunks.push(c as Buffer); }
    const s = Buffer.concat(chunks).toString('utf8');
    return s ? JSON.parse(s) : {};
  }

  /** A user without the password. */
  private publicUser(u: User) {
    const { password, ...rest } = u;
    return { ...rest, has_password: !!password };
  }

  // ------------------------------------------------------------ routing

  /**
   * Every request. The order is the protection: sign-in, then the header that other sites cannot send, then "must
   * change the password", then what any user may do, then sysop only.
   */
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    let url: URL;
    // an address that cannot be read ("/%", "//") is the visitor's mistake, not an error of ours
    try { url = new URL(req.url ?? '/', 'http://x'); decodeURIComponent(url.pathname); } catch { return this.json(res, 400, { error: 'bad address' }); }
    const p = url.pathname;
    const m = req.method ?? 'GET';

    if (!p.startsWith('/api/')) return this.serveStatic(p, res);

    // the link in the email-confirmation mail (no sign-in: the long token is the proof)
    if (p === '/api/email/confirm' && m === 'GET') {
      const u = this.bbs.email?.confirm(url.searchParams.get('t') ?? '') ?? null;
      const msg = u
        ? `Thank you, ${u.call}. Your address ${u.address} is confirmed. The sysop will turn email on; you will get an email when that is done.`
        : 'This link is not valid any more. Ask for email again on the BBS web page (My account).';
      const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
      res.writeHead(u ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(this.bbs.call)} email</title><body style="font:16px system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 16px"><h2>${esc(this.bbs.call)} BBS</h2><p>${esc(msg)}</p><p><a href="/">Open the BBS web page</a></p></body>`);
      return;
    }

    if (p === '/api/login' && m === 'POST') {
      const ip = this.clientIp(req);
      if (this.fails.blocked(ip)) return this.json(res, 429, { error: 'Too many attempts; try again in a few minutes.' });
      const lb = await this.body(req);
      // a one-time pass from another packet app's page (the switcher): signed in there, allowed here
      const handed = lb.handoff ? this.bbs.store.shared?.takeHandoff(String(lb.handoff)) ?? null : null;
      const call = handed ?? lb.call, password = lb.password;
      const u = this.bbs.store.getUser(baseCall(String(call ?? '').trim()));
      let kept = u?.password ?? '';
      await new Promise(r => setTimeout(r, 300));
      // look again, and count this one before the check and not after: many can be sent at the same time
      if (handed === null) {
        if (this.fails.blocked(ip)) return this.json(res, 429, { error: 'Too many attempts; try again in a few minutes.' });
        this.fails.fail(ip);
      }
      // any user with a password may sign in (BBSs and excluded users may not; a sysop always may); sysops get the console
      if (!u || !u.password || u.excluded || (u.is_bbs && !u.is_sysop) || !(handed !== null || (kept = await this.bbs.store.signIn(u.call, kept, String(password ?? ''))))) {
        bus.warn('web', `failed web sign-in for ${call} from ${ip}`);
        return this.json(res, 401, { error: 'Wrong callsign or password. (No password yet? Ask the sysop for one.)' });
      }
      this.fails.ok(ip);
      const tok = crypto.randomBytes(24).toString('base64url');
      const sess: Sess = { call: u.call, expires: Date.now() + 12 * 3600_000, sysop: !!u.is_sysop, mustChange: !!u.must_change, pw: kept };
      this.sessions.set(tok, sess);
      bus.info('web', `${u.call} signed in to the web page from ${ip}${sess.sysop ? ' (sysop)' : ''}`);
      this.bbs.stats?.login(u.call, 'web');
      return this.json(res, 200, { call: u.call, sysop: sess.sysop, mustChange: sess.mustChange }, { 'set-cookie': `fbbsess=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${this.viaProxy(req) && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
    }

    const sess = this.auth(req) ?? this.suiteSess(req);
    if (!sess) return this.json(res, 401, { error: 'not logged in' });
    // CSRF: state-changing calls must come from our own page
    if (m !== 'GET' && req.headers['x-fbb'] !== '1') return this.json(res, 403, { error: 'missing header' });

    // ---------------- my account (any signed-in user)
    if (p === '/api/password' && m === 'POST') {
      const b = await this.body(req);
      const u = this.bbs.store.getUser(sess.call);
      const was = u?.password ?? '';
      if (!was || !await checkPassword(was, String(b.old ?? ''))) return this.json(res, 400, { error: 'Your current password is not right.' });
      const pw = String(b.new ?? '');
      if (pw.length < 6) return this.json(res, 400, { error: 'Choose a password of at least 6 characters.' });
      if (await checkPassword(was, pw)) return this.json(res, 400, { error: 'Choose a password different from the old one.' });
      const password = await hashPassword(pw);
      if (this.bbs.store.getUser(sess.call)?.password !== was) return this.json(res, 409, { error: 'Your password was changed somewhere else just now. Please try again.' });
      this.bbs.store.updateUser(sess.call, { password, must_change: 0 });
      // this browser stays signed in, others have to sign in again
      if (sess.pw !== undefined) sess.pw = this.bbs.store.getUser(sess.call)?.password ?? '';
      sess.mustChange = false;
      bus.info('web', `${sess.call} changed their password`);
      return this.json(res, 200, { ok: true });
    }
    if (p === '/api/logout') {
      this.sessions.delete(this.cookie(req, 'fbbsess'));
      return this.json(res, 200, { ok: true }, { 'set-cookie': 'fbbsess=; Path=/; Max-Age=0' });
    }
    if (p === '/api/me') return this.json(res, 200, { call: sess.call, sysop: sess.sysop, mustChange: !!sess.mustChange });
    if (sess.mustChange) return this.json(res, 403, { error: 'Choose a new password first.', mustChange: true });

    // ---------------- the switcher to the other packet apps' pages (shared accounts)
    if (p === '/api/apps' || p === '/api/apps/go') {
      const r = SharedAccounts.userApi(this.bbs.store.shared, 'bbs', m, p.split('/').filter(Boolean).slice(1), m === 'POST' ? await this.body(req) : {}, sess.call);
      return this.json(res, r.code, r.body);
    }
    if (p === '/api/account') {
      const st0 = this.bbs.store;
      if (m === 'POST') {
        const b = await this.body(req);
        const f: Partial<User> = {};
        for (const k of ['name', 'qth', 'zip', 'home_bbs'] as const) if (b[k] !== undefined) (f as any)[k] = String(b[k]).slice(0, 40).trim();
        if (b.home_bbs !== undefined) f.home_bbs = String(b.home_bbs).toUpperCase().trim();
        st0.updateUser(sess.call, f);
      }
      const u = st0.getUser(sess.call)!;
      return this.json(res, 200, { call: u.call, name: u.name, qth: u.qth, zip: u.zip, home_bbs: u.home_bbs, sysop: !!u.is_sysop, logins: u.logins, last_login: u.last_login });
    }
    // ---------------- my email (ask for it, see its state, turn it off)
    if (p === '/api/email/key' && m === 'POST' && this.bbs.email) {
      try { return this.json(res, 200, { key: await this.bbs.email.newKey(sess.call) }); } catch (e) { return this.json(res, 400, { error: (e as Error).message }); }
    }
    if (p === '/api/email' && this.bbs.email) {
      const g = this.bbs.email;
      if (m === 'POST') {
        const b = await this.body(req);
        try { await g.request(sess.call, String(b.address ?? '')); } catch (e) { return this.json(res, 400, { error: (e as Error).message }); }
      }
      if (m === 'DELETE') g.remove(sess.call);
      const u = g.get(sess.call);
      return this.json(res, 200, {
        available: g.on, bbsAddress: g.cfg.address, allowNew: g.cfg.allowNew, call: this.bbs.call,
        address: u?.address ?? '', status: u?.status ?? 'none', key: u?.status === 'approved' ? u.mailkey : '',
      });
    }

    // ---------------- Stats page (everyone signed in; logins by user for the sysop only)
    if (p === '/api/stats') {
      const r = (url.searchParams.get('range') ?? 'day') as Range;
      if (!RANGES.includes(r)) return this.json(res, 400, { error: 'range must be day, week, month, year or years' });
      if (!this.bbs.stats) return this.json(res, 503, { error: 'stats are not running' });
      return this.json(res, 200, await this.bbs.stats.get(r, sess.sysop));
    }

    // everything else is the sysop console
    if (!sess.sysop) return this.json(res, 403, { error: 'Only the sysop can do that.' });
    // ---------------- Settings for the whole station (every app's console shows the same screen)
    if (p.startsWith('/api/suite/') || p === '/api/suite') {
      if (sess.viaSuite) return this.json(res, 403, { error: 'not from another app' });
      return this.suite.handle({ call: sess.call, method: m, rest: p.slice('/api/suite'.length), query: url.search, req, res });
    }

    if (p === '/api/mysql/status' && this.bbs.stats) return this.json(res, 200, await this.bbs.stats.archive.status());
    if (p === '/api/mysql/test' && m === 'POST') {
      const b = await this.body(req);
      const c = { ...this.bbs.cfg.mysql, ...b, port: Number(b?.port) || 3306 };
      unmaskMysql({ mysql: c }, this.bbs.cfg.mysql);
      return this.json(res, 200, { result: await StatsArchive.test(c) });
    }

    // ---------------- email gateway (sysop): requests, approvals, log, test
    if (seg0(p) === 'email' && this.bbs.email) {
      const g = this.bbs.email;
      const parts = p.split('/').filter(Boolean).slice(2); // after api/email
      if (parts[0] === 'admin' && !parts[1] && m === 'GET') {
        return this.json(res, 200, { on: g.on, users: g.list().map(({ token, mailkey, ...u }) => u), log: g.recentLog(100), lastPoll: g.lastPoll, lastPollOk: g.lastPollOk });
      }
      if (parts[0] === 'admin' && parts[1] && m === 'POST') {
        const call = decodeURIComponent(parts[1]).toUpperCase();
        const { action } = await this.body(req);
        try {
          if (action === 'approve' || action === 'refuse') await g.decide(call, action === 'approve', sess.call);
          else if (action === 'remove') g.remove(call);
          else return this.json(res, 400, { error: 'unknown action' });
        } catch (e) { return this.json(res, 400, { error: (e as Error).message }); }
        return this.json(res, 200, { ok: true });
      }
      if (parts[0] === 'test' && m === 'POST') {
        const { to } = await this.body(req);
        return this.json(res, 200, await g.test(String(to ?? '').trim()));
      }
      if (parts[0] === 'poll' && m === 'POST') return this.json(res, 200, { result: await g.poll() });
    }

    // ---------------- shared accounts with DXCluster-NG and URONode-NG (one password, which apps each call may use)
    if (p.startsWith('/api/accounts')) {
      const seg = p.split('/').filter(Boolean).slice(1);
      const r = await SharedAccounts.api(this.bbs.store.shared, 'bbs', m, seg, m === 'POST' ? await this.body(req) : {}, sess.call);
      if (m !== 'GET' && r.code === 200) bus.info('web', `${sess.call} changed shared account ${seg[1] ?? ''}`.trim());
      return this.json(res, r.code, r.body);
    }

    const st = this.bbs.store;
    const seg = p.split('/').filter(Boolean).slice(1); // after 'api'

    if (p === '/api/logout') {
      this.sessions.delete(this.cookie(req, 'fbbsess'));
      return this.json(res, 200, { ok: true }, { 'set-cookie': 'fbbsess=; Path=/; Max-Age=0' });
    }
    if (p === '/api/me') return this.json(res, 200, { call: sess.call });

    if (p === '/api/status') {
      const counts = st.countMessages();
      const sum = (pre: string) => Object.entries(counts).filter(([k]) => k.startsWith(pre) && !k.endsWith('K')).reduce((a, [, v]) => a + v, 0);
      return this.json(res, 200, {
        software: `${SOFTWARE} ${VERSION}`, call: this.bbs.call, hierarchy: this.bbs.hierarchy, qth: this.bbs.cfg.bbs.qth,
        started: this.bbs.startedAt, node: process.version, platform: `${process.platform} ${process.arch}`,
        lastMsg: st.nextNumber() - 1, counts, privates: sum('P'), bulletins: sum('B'), nts: sum('T'),
        killed: (counts.PK ?? 0) + (counts.BK ?? 0) + (counts.TK ?? 0), held: (counts.PH ?? 0) + (counts.BH ?? 0) + (counts.TH ?? 0),
        users: (st.db.prepare('SELECT COUNT(*) AS n FROM users').get() as any).n,
        wp: (st.db.prepare('SELECT COUNT(*) AS n FROM wp').get() as any).n,
        channels: this.channels(), engines: this.engines(), forward: this.fwd.allStatus(),
        telnet: this.bbs.cfg.telnet, pages: this.pages,
        today: (st.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE received > ?').get(Date.now() - 86400000) as any).n,
        housekeeping: Number(st.kvGet('housekeeping.last') ?? 0),
      });
    }

    // ---------------- channels
    if (seg[0] === 'channels') {
      if (!seg[1]) return this.json(res, 200, this.channels());
      const ch = [...this.bbs.channels].find(c => String(c.id) === seg[1]);
      if (!ch) return this.json(res, 404, { error: 'no such channel' });
      if (seg[2] === 'transcript') return this.json(res, 200, { info: ch.info(), text: ch.transcript });
      if (seg[2] === 'talk' && m === 'POST') {
        const { on } = await this.body(req);
        ch.setTalk(!!on);
        ch.writeLine(on ? `\n*** ${this.bbs.cfg.bbs.sysopName} (sysop) is here. Go ahead.` : '\n*** End of chat with the sysop.');
        if (!on) this.pages = this.pages.filter(x => x.id !== ch.id);
        return this.json(res, 200, ch.info());
      }
      if (seg[2] === 'send' && m === 'POST') {
        const { text } = await this.body(req);
        ch.writeLine(ch.talk ? String(text) : `*** SYSOP: ${text}`);
        return this.json(res, 200, { ok: true });
      }
      if (seg[2] === 'disconnect' && m === 'POST') { ch.disconnect(); return this.json(res, 200, { ok: true }); }
    }

    // ---------------- messages
    if (seg[0] === 'messages') {
      if (!seg[1] && m === 'GET') {
        const q = url.searchParams;
        const status = q.get('status');
        const rows = st.listMessages({
          type: q.get('type') || undefined,
          status: status ? status.split(',') : undefined,
          excludeStatus: status ? undefined : (q.get('killed') === '1' ? [] : ['K']),
          text: q.get('q') || undefined, from: q.get('from') || undefined, to: q.get('to') || undefined, at: q.get('at') || undefined,
          limit: Math.min(1000, Number(q.get('limit') ?? 200)), offset: Number(q.get('offset') ?? 0),
        });
        const fwd = st.db.prepare(`SELECT num, partner, state FROM fwd WHERE num IN (${rows.map(() => '?').join(',') || 'NULL'})`).all(...rows.map(r => r.num)) as any[];
        const byNum: Record<number, { partner: string; state: string }[]> = {};
        for (const f of fwd) (byNum[f.num] ??= []).push({ partner: f.partner, state: f.state });
        return this.json(res, 200, rows.map(r => ({ ...r, fwd: byNum[r.num] ?? [] })));
      }
      if (!seg[1] && m === 'POST') {
        const b = await this.body(req);
        if (!b.to || !b.subject) return this.json(res, 400, { error: 'to and subject are required' });
        const to = String(b.to).trim(), at = String(b.at ?? '').trim();
        const bad = badFields(to, at);
        if (bad) return this.json(res, 400, { error: bad });
        const msg = this.bbs.post({ type: b.type === 'B' ? 'B' : b.type === 'T' ? 'T' : 'P', from: b.from || sess.call, to, at, subject: String(b.subject), body: String(b.body ?? '') });
        return this.json(res, 200, msg);
      }
      const num = Number(seg[1]);
      const msg = st.getMessage(num);
      if (!msg) return this.json(res, 404, { error: 'no such message' });
      if (!seg[2] && m === 'GET') return this.json(res, 200, { ...msg, wire: wireText(msg), fwd: st.fwdFor(num), readers: st.readers(num) });
      if (!seg[2] && m === 'PATCH') {
        const b = await this.body(req);
        const f: any = {};
        for (const k of ['status', 'to_call', 'at_bbs', 'subject', 'body', 'type', 'from_call']) if (b[k] !== undefined) f[k] = typeof b[k] === 'string' && k !== 'body' && k !== 'subject' ? b[k].toUpperCase() : b[k];
        for (const k of ['to_call', 'at_bbs']) if (typeof f[k] === 'string') f[k] = f[k].trim();
        // only what is changed is checked, so an old message with a bad address can still be held or killed
        const bad = badFields(f.to_call !== undefined && f.to_call !== msg.to_call ? f.to_call : 'X', f.at_bbs !== undefined && f.at_bbs !== msg.at_bbs ? f.at_bbs : '');
        if (bad) return this.json(res, 400, { error: bad });
        if (f.status !== undefined && !MSG_STATUS.includes(f.status)) return this.json(res, 400, { error: `status must be one of ${MSG_STATUS.join(' ')}` });
        if (f.type !== undefined && !MSG_TYPE.includes(f.type)) return this.json(res, 400, { error: `type must be one of ${MSG_TYPE.join(' ')}` });
        st.updateMessage(num, f);
        bus.info('msg', `#${num} edited by ${sess.call}: ${Object.keys(f).join(', ')}`);
        return this.json(res, 200, st.getMessage(num));
      }
      if (seg[2] === 'requeue' && m === 'POST') {
        st.db.prepare(`DELETE FROM fwd WHERE num = ? AND state <> 'sent'`).run(num);
        const q = this.bbs.queueForward(st.getMessage(num)!, true);
        return this.json(res, 200, { queued: q });
      }
      if (seg[2] === 'fwd' && m === 'POST') {
        const { partner, state } = await this.body(req);
        if (state && !['pending', 'sent', 'rejected', 'held', 'delete'].includes(state)) return this.json(res, 400, { error: 'state must be pending, sent, rejected, held or delete' });
        if (state === 'delete') st.db.prepare(`DELETE FROM fwd WHERE num = ? AND partner = ?`).run(num, String(partner).toUpperCase());
        else { st.queueFwd(num, String(partner).toUpperCase()); st.setFwd(num, String(partner).toUpperCase(), state || 'pending'); }
        return this.json(res, 200, st.fwdFor(num));
      }
      if (m === 'DELETE') {
        if (url.searchParams.get('purge') === '1') st.deleteMessage(num); else st.setStatus(num, 'K');
        return this.json(res, 200, { ok: true });
      }
    }

    // ---------------- users
    if (seg[0] === 'users') {
      if (!seg[1]) return this.json(res, 200, st.listUsers().map(u => this.publicUser(u)));
      const call = decodeURIComponent(seg[1]).toUpperCase();
      if (m === 'GET') {
        const u = st.getUser(call);
        if (!u) return this.json(res, 404, { error: 'no such user' });
        return this.json(res, 200, { ...this.publicUser(u), connects: st.db.prepare('SELECT * FROM connects WHERE call = ? ORDER BY id DESC LIMIT 20').all(call) });
      }
      if (m === 'PUT' || m === 'PATCH') {
        const b = await this.body(req);
        st.ensureUser(call);
        const f: any = {};
        for (const k of ['name', 'home_bbs', 'qth', 'zip', 'locator', 'notes']) if (b[k] !== undefined) f[k] = String(b[k]);
        for (const k of ['page_lines', 'expert', 'show_headers', 'is_sysop', 'is_bbs', 'excluded']) if (b[k] !== undefined) f[k] = Number(b[k]) || 0;
        if (b.password) {
          // a password the sysop sets is temporary unless they untick it: the user chooses their own at next sign-in
          f.password = await hashPassword(String(b.password));
          f.must_change = b.must_change === false ? 0 : 1;
          bus.info('web', `${sess.call} set a ${f.must_change ? 'temporary ' : ''}password for ${call}`);
        }
        if (b.clear_password) { f.password = ''; f.must_change = 0; }
        if (call === sess.call && f.is_sysop === 0) return this.json(res, 400, { error: 'you cannot remove your own sysop flag' });
        // the sysop is a person; a BBS that uses the same callsign is set up as a forwarding partner instead
        if (f.is_bbs === 1 && (f.is_sysop === 1 || (f.is_sysop === undefined && st.getUser(call)?.is_sysop))) {
          return this.json(res, 400, { error: `${call} is a sysop account, so it can't also be a BBS. To forward with a BBS that uses this callsign, add it under Forwarding → Add partner.` });
        }
        st.updateUser(call, f);
        return this.json(res, 200, this.publicUser(st.getUser(call)!));
      }
      if (m === 'DELETE') {
        if (call === sess.call) return this.json(res, 400, { error: 'you cannot delete yourself' });
        st.deleteUser(call);
        return this.json(res, 200, { ok: true });
      }
    }

    if (p === '/api/wp') {
      const q = url.searchParams.get('q') || '*';
      return this.json(res, 200, st.wpSearch(q.includes('*') ? q : `*${q}*`, 500));
    }
    if (p === '/api/heard') return this.json(res, 200, { heard: st.heardList(100), monitor: this.monitor });
    if (p === '/api/connects') return this.json(res, 200, st.lastConnects(200));
    if (p === '/api/logs') return this.json(res, 200, bus.recentLogs());

    // ---------------- forwarding
    if (seg[0] === 'forward') {
      if (!seg[1]) return this.json(res, 200, this.fwd.allStatus());
      if (seg[2] === 'start' && m === 'POST') {
        const partner = this.bbs.partner(seg[1]);
        if (!partner) return this.json(res, 404, { error: 'no such partner' });
        void this.fwd.run(partner);
        return this.json(res, 200, { ok: true });
      }
      if (seg[2] === 'queue') {
        return this.json(res, 200, st.pendingFor(seg[1].toUpperCase()).map(x => ({ ...x, body: '', headers: '' })));
      }
    }

    // ---------------- 7PLUS collection
    if (seg[0] === 'sevenplus' && this.bbs.sevenPlus) {
      const sp = this.bbs.sevenPlus;
      if (!seg[1] && m === 'GET') return this.json(res, 200, { dir: '/' + path.relative(path.resolve(this.bbs.conf.filesRoot), sp.outDir).split(path.sep).join('/'), files: sp.list() });
      if (seg[1] && !sp.get(seg[1])) return this.json(res, 404, { error: 'no such file' });
      if (seg[2] === 'request' && m === 'POST') return this.json(res, 200, { result: sp.request(seg[1], true) });
      if (seg[2] === 'decode' && m === 'POST') return this.json(res, 200, { done: sp.tryDecode(seg[1]) });
      if (seg[1] && m === 'DELETE') { sp.forget(seg[1]); return this.json(res, 200, { ok: true }); }
    }

    // ---------------- satellites (keps, next passes over the BBS)
    if (seg[0] === 'satellites' && this.bbs.satellites) {
      const sv = this.bbs.satellites;
      if (!seg[1] && m === 'GET') {
        const ll = locatorToLatLon(this.bbs.cfg.bbs.locator);
        const now = Date.now();
        return this.json(res, 200, {
          locator: this.bbs.cfg.bbs.locator,
          sats: sv.list().map(r => {
            let next: Pass | null = null;
            try { next = ll ? passes(r, ll.lat, ll.lon, now, 24, this.bbs.cfg.satellites.minElevation, 1)[0] ?? null : null; } catch { /* bad elements */ }
            return { ...r, next };
          }),
        });
      }
      if (seg[1] === 'update' && m === 'POST') return this.json(res, 200, { result: await sv.fetchCelestrak(true) });
      if (seg[1] === 'import' && m === 'POST') {
        const b = await this.body(req);
        const sets = parseTle(String(b.text ?? ''));
        if (!sets.length) return this.json(res, 400, { error: 'No valid two-line sets in that text (check the checksums).' });
        const r = sv.upsert(sets, `pasted by ${sess.call}`);
        bus.info('sat', `${sess.call} pasted ${sets.length} two-line sets: ${r.added} new, ${r.updated} updated`);
        return this.json(res, 200, { sets: sets.length, ...r });
      }
      const catnr = Number(seg[1]);
      if (catnr && m === 'POST') { const b = await this.body(req); sv.setNotes(catnr, String(b.notes ?? '')); return this.json(res, 200, { ok: true }); }
      if (catnr && m === 'DELETE') { sv.remove(catnr); return this.json(res, 200, { ok: true }); }
    }

    if (p === '/api/housekeeping' && m === 'POST') return this.json(res, 200, runHousekeeping(this.bbs));

    // ---------------- config
    if (p === '/api/config') {
      // the mailbox password never goes to the browser: it shows as a placeholder and is kept unless retyped
      if (m === 'GET') {
        const c = JSON.parse(JSON.stringify(this.bbs.cfg)) as Config;
        if (c.email?.imap) c.email.imap.pass = c.email.imap.pass ? KEEP_SECRET : '';
        return this.json(res, 200, coverSecrets(maskMysql(c), ['password', 'sysPassword']));
      }
      if (m === 'PUT') {
        const next = uncoverSecrets(await this.body(req) as Config);
        if (next.email?.imap && (next.email.imap.pass === KEEP_SECRET || next.email.imap.pass === undefined)) next.email.imap.pass = this.bbs.cfg.email.imap.pass;
        unmaskMysql(next, this.bbs.cfg.mysql);
        const before = JSON.stringify({ t: this.bbs.cfg.telnet, w: this.bbs.cfg.web, a: this.bbs.cfg.agw });
        this.bbs.conf.replace(next);
        this.bbs.email?.start();
        const after = JSON.stringify({ t: this.bbs.cfg.telnet, w: this.bbs.cfg.web, a: this.bbs.cfg.agw });
        bus.info('config', `settings saved by ${sess.call}`);
        bus.emit('config:changed', { restart: before !== after });
        return this.json(res, 200, { ok: true, restartNeeded: before !== after });
      }
    }

    // ---------------- files
    if (seg[0] === 'files') {
      const root = path.resolve(this.bbs.conf.filesRoot);
      fs.mkdirSync(root, { recursive: true });
      const rel = url.searchParams.get('path') ?? '';
      const full = path.resolve(root, rel.replace(/^\/+/, ''));
      if (full !== root && !full.startsWith(root + path.sep)) return this.json(res, 400, { error: 'bad path' });
      if (!seg[1] && m === 'GET') {
        if (!fs.existsSync(full)) return this.json(res, 404, { error: 'not found' });
        const items = fs.readdirSync(full, { withFileTypes: true }).map(e => {
          const s = fs.statSync(path.join(full, e.name));
          return { name: e.name, dir: e.isDirectory(), size: s.size, mtime: s.mtimeMs };
        });
        return this.json(res, 200, { path: path.relative(root, full).replace(/\\/g, '/'), items });
      }
      if (seg[1] === 'download') {
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return this.json(res, 404, { error: 'not found' });
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${path.basename(full).replace(/"/g, '')}"` });
        fs.createReadStream(full).pipe(res);
        return;
      }
      if (seg[1] === 'upload' && m === 'POST') {
        const name = (url.searchParams.get('name') ?? '').replace(/[^A-Za-z0-9._-]/g, '_');
        if (!name) return this.json(res, 400, { error: 'name required' });
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        fs.writeFileSync(path.join(full, name), Buffer.concat(chunks));
        return this.json(res, 200, { ok: true });
      }
      if (seg[1] === 'mkdir' && m === 'POST') {
        const { name } = await this.body(req);
        const n = String(name ?? '').replace(/[^A-Za-z0-9._-]/g, '_');
        if (!n) return this.json(res, 400, { error: 'name required' });
        fs.mkdirSync(path.join(full, n), { recursive: true });
        return this.json(res, 200, { ok: true });
      }
      if (m === 'DELETE') {
        if (full === root) return this.json(res, 400, { error: 'cannot delete the root' });
        fs.rmSync(full, { recursive: true, force: true });
        return this.json(res, 200, { ok: true });
      }
    }

    this.json(res, 404, { error: 'not found' });
  }

  /** A file of the web page, never from outside its folder. Anything unknown gets the page itself. */
  private serveStatic(p: string, res: http.ServerResponse) {
    const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const full = path.resolve(STATIC, rel);
    if (!full.startsWith(path.resolve(STATIC) + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      const idx = path.join(STATIC, 'index.html');
      res.writeHead(200, { 'content-type': MIME['.html'] });
      fs.createReadStream(idx).pipe(res);
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(full)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' ws: wss:; img-src 'self' data:",
    });
    fs.createReadStream(full).pipe(res);
  }
}
