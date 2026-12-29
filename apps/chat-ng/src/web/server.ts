/**
 * File Name server.ts
 * NA7KR Packet Suite - Chat-NG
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
 * Purpose : The chat's web server: sign-in, the API and the live chat.
 *
 * Web page: REST API + WebSocket + static UI. Everyone with a password can
 * chat here; the sysop also gets links, users, settings and the log.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { checkPassword, hashPassword, LoginLimit, coverSecrets, uncoverSecrets, StaleSettings } from '@na7kr/packet-common/dist/access';
import { ChatServer, ChatEvent, Member, ChatUser, SOFTWARE, VERSION } from '../chat';
import { Store, User } from '../store';
import { RANGES, Range, StatsArchive, maskMysql, unmaskMysql } from '../stats';
import { SharedAccounts } from '../accounts';
import { SuiteHub, suiteCaller } from '@na7kr/packet-common/dist/suitehub';
import { runCommand, helpText } from '../commands';
import { Channel } from '../channel';
import { runMember } from '../session';
import { normLink, type Config } from '../config';
import { bus } from '../bus';

const STATIC = path.join(__dirname, '..', '..', 'web');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};
const COOKIE = 'chatsess';
const HEADER = 'x-chat';
const MASK = '••••••••';
const BUILD = String(Date.now());

/** Who is signed in with a browser. */
interface Sess { call: string; sysop: boolean; expires: number; mustChange?: boolean; viaSuite?: boolean; /** the password it was made with (its hash) */ pw?: string }

/** A web page in the chat. */
class WebMember implements Member {
  readonly kind = 'web' as const;
  user: ChatUser | null = null;
  constructor(readonly server: ChatServer, readonly ws: WebSocket, readonly call: string, readonly from: string) {}
  /** The user as they are stored now. */
  get account() { return this.server.store.ensureUser(this.call); }
  /** Something that happened, for the page. */
  deliver(e: ChatEvent) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'chat', data: e })); }
  /** The server ends this session; the page shows a Join button again. */
  close(reason: string) {
    if (reason) this.deliver({ type: 'info', ts: Date.now(), text: reason });
    this.server.leave(this);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'chat-closed' }));
  }
}

/** A chat session whose terminal is a browser tab (the Terminal page): the same session as telnet. */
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

/** The web server. Every user chats here; links, users, settings and the log are for the sysop. */
export class WebConsole {
  private sessions = new Map<string, Sess>();
  /** the Settings screen for the whole station (packages/common suitehub.ts) */
  private suiteHub: SuiteHub | null = null;
  /** Made when it is first needed. */
  private get suite() { return (this.suiteHub ??= new SuiteHub(this.dataDir, 'chat')); }
  private wss: WebSocketServer;
  private server: http.Server;
  /** Wrong sign-ins, by address. */
  private fails = new LoginLimit();
  private wsSess = new WeakMap<WebSocket, Sess>();
  /** the rights each live connection was opened with */
  private wsRights = new WeakMap<WebSocket, boolean>();

  /** Set up the server and the web socket; listen() starts it. */
  constructor(private chat: ChatServer, private dataDir: string, private onRestart: () => void = () => {}) {
    this.server = http.createServer((req, res) => this.handle(req, res).catch(e => {
      bus.error('web', `${req.method} ${req.url}: ${(e as Error).stack}`);
      if (!res.headersSent) this.json(res, e instanceof StaleSettings ? 400 : 500, { error: (e as Error).message });
    }));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    this.server.on('upgrade', (req, sock, head) => {
      const s = this.auth(req);
      if (!req.url?.startsWith('/ws') || !s || !this.sameOrigin(req)) { sock.destroy(); return; }
      this.wss.handleUpgrade(req, sock, head, ws => this.onWs(ws, s, this.clientIp(req)));
    });
    let t: NodeJS.Timeout | null = null;
    bus.on('chat:changed', () => { if (t) return; t = setTimeout(() => { t = null; this.broadcast('status', null); }, 300); });
    bus.on('log', e => this.broadcast('log', e, true));
    this.desktopSession();
    setInterval(() => this.checkLive(), 5000).unref();
  }

  /** A sign-in for the desktop app on this computer, in a file only we and it can read. */
  private desktopSession() {
    const tok = crypto.randomBytes(24).toString('base64url');
    this.sessions.set(tok, { call: Store.base(this.chat.sysop), sysop: true, expires: Number.MAX_SAFE_INTEGER });
    try { fs.writeFileSync(path.join(this.dataDir, '.desktop-session'), tok, { mode: 0o600 }); } catch { /* read-only */ }
  }

  /** Open the port. An error (port in use) is logged and does not stop the chat. */
  listen(bind: string, port: number) {
    this.server.on('error', e => bus.error('web', `server: ${e.message}`));
    this.server.listen(port, bind, () => bus.info('web', `web page on http://${bind === '0.0.0.0' ? 'localhost' : bind}:${port}/`));
  }

  /** Take no more visitors. */
  close() { for (const c of this.wss.clients) c.terminate(); this.server.close(); this.wss.close(); }

  // ------------------------------------------------------------ live

  /** Send an event to every open page that may see it. */
  private broadcast(type: string, data: unknown, sysopOnly = false) {
    for (const c of this.wss.clients) {
      if (c.readyState !== WebSocket.OPEN) continue;
      const s = this.wsSess.get(c);
      if (!s || s.mustChange || (sysopOnly && !s.sysop)) continue;
      c.send(JSON.stringify({ type, data: type === 'status' ? this.chatView(s) : data }));
    }
  }

  /** One browser: the Chat page and the Terminal page. A user is in the chat once, so opening one ends the other. */
  private onWs(ws: WebSocket, sess: Sess, ip: string) {
    this.wsSess.set(ws, sess);
    this.wsRights.set(ws, sess.sysop);
    ws.on('error', e => bus.warn('web', `${sess.call}: ${e.message}`));   // too long or damaged: ws closes it
    ws.send(JSON.stringify({ type: 'hello', data: { me: sess.call, sysop: sess.sysop, build: BUILD, status: sess.mustChange ? null : this.chatView(sess) } }));
    let member: WebMember | null = null;
    let term: WebChannel | null = null;
    ws.on('message', raw => {
      let m: { type: string; text?: string };
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!this.stillGood(sess) || sess.sysop !== this.wsRights.get(ws)) { ws.close(4401, 'sign in again'); return; }
      if (sess.mustChange) return;
      if (m.type === 'chat-join' && !member) {
        member = new WebMember(this.chat, ws, sess.call, `web ${ip}`);
        const ok = this.chat.join(member);
        if (ok !== true) { member.deliver({ type: 'info', ts: Date.now(), text: ok }); ws.send(JSON.stringify({ type: 'chat-closed' })); member = null; }
        else ws.send(JSON.stringify({ type: 'chat-joined', data: { topic: member.user?.topic } }));
      } else if (m.type === 'chat-say' && member?.user) {
        const text = String(m.text ?? '').replace(/\r?\n/g, ' ').slice(0, 2000);
        if (!text.trim()) return;
        if (text.startsWith('/')) {
          const r = runCommand(this.chat, member, text);
          if (r !== 'ok') { member.close(''); member = null; }
          ws.send(JSON.stringify({ type: 'chat-joined', data: { topic: member?.user?.topic ?? null } }));
        } else this.chat.say(member, text);
      } else if (m.type === 'chat-leave' && member) { this.chat.leave(member); member = null; ws.send(JSON.stringify({ type: 'chat-closed' })); }
      // the Terminal page: a telnet-style session as this user (joining from it moves them out of the Chat page)
      else if (m.type === 'term-open' && !term) {
        if (member) { this.chat.leave(member); member = null; ws.send(JSON.stringify({ type: 'chat-closed' })); }
        const t = new WebChannel(sess.call, text => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'term', data: text })); });
        term = t;
        void runMember(this.chat, t, Store.base(sess.call), `web ${ip}`).finally(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'term-closed' }));
          if (term === t) term = null;
        });
      } else if (m.type === 'term' && term) term.input(String(m.text ?? ''));
      else if (m.type === 'term-close' && term) term.disconnect();
    });
    ws.on('close', () => { if (member) this.chat.leave(member); member = null; term?.disconnect(); });
  }

  // ------------------------------------------------------------ views

  /** What every signed-in user sees: who is on, topics, nodes, our own settings. */
  private chatView(sess: Sess) {
    const c = this.chat;
    const now = Date.now();
    const me = c.store.getUser(sess.call);
    return {
      software: `${SOFTWARE} ${VERSION}`, call: c.call, alias: c.alias, qth: c.cfg.chat.qth, started: c.startedAt,
      users: c.userList().map(u => ({ call: u.call, name: u.name, qth: u.qth, topic: u.topic, node: u.node, nodeAlias: c.nodeAlias(u.node), local: !u.via, web: u.member?.kind === 'web', idle: Math.floor((now - u.lastMsg) / 1000) })),
      topics: [...c.topics()].map(([t, us]) => ({ topic: t, users: us.map(u => u.call) })),
      nodes: [...c.nodes.values()].map(n => ({ call: n.call, alias: n.alias, version: n.version, via: n.via.link.call })),
      links: c.cfg.links.filter(l => l.enabled).map(l => ({ call: l.call, alias: l.alias, state: c.state(l).state })),
      me: me ? { name: me.name, qth: me.qth, flags: me.flags } : null,
    };
  }

  /** The state for the sysop. */
  private status() {
    const c = this.chat;
    return {
      ...this.chatView({ call: c.sysop, sysop: true, expires: 0 }),
      sysop: c.sysop, hostName: c.cfg.chat.hostName, node: process.version, platform: `${process.platform} ${process.arch}`,
      telnet: { enabled: c.cfg.telnet.enabled, port: c.cfg.telnet.port },
      members: [...c.members].map(m => ({ call: m.call, kind: m.kind, from: m.from, topic: m.user?.topic ?? '' })),
      circuits: [...c.circuits].map(x => x.info()),
      linkStates: coverSecrets(c.cfg.links).map(l => ({ ...l, password: l.password ? MASK : '', ...c.state(l), circuit: [...c.circuits].find(x => x.link.call.toUpperCase() === l.call.toUpperCase())?.info() ?? null })),
      history: c.store.history.length,
    };
  }

  /** A user without the password. */
  private publicUser(u: User) {
    const { password, ...rest } = u;
    return { ...rest, hasPassword: !!password, online: !!this.chat.findUser(u.call, this.chat.call) };
  }

  /** The settings for the browser, with the passwords covered. The cover coming back means "keep the old one". */
  private maskedConfig(): Config {
    const c: Config = JSON.parse(JSON.stringify(this.chat.cfg));
    for (const l of c.links) if (l.password) l.password = MASK;
    return coverSecrets(maskMysql(c));
  }

  // ------------------------------------------------------------ helpers

  /** One cookie of the request, or ''. */
  private cookie(req: http.IncomingMessage, name: string) {
    const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? '');
    try { return m ? decodeURIComponent(m[1]) : ''; } catch { return ''; }   // not one of ours
  }

  /** Another app's Settings screen on this computer, for a sysop of this chat (packet-suite/suite.key). */
  private suiteSess(req: http.IncomingMessage): Sess | null {
    const call = suiteCaller(req, this.dataDir);
    if (!call) return null;
    const u = this.chat.store.getUser(call);
    if (u?.lockout) return null;
    return u?.sysop || call === Store.base(this.chat.sysop) ? { call, sysop: true, expires: Date.now() + 60_000, viaSuite: true } : null;
  }

  /**
   * May this sign-in still be used? Not after its time, a lock-out, or a new password. Its rights become those the user
   * has now. The desktop program's own sign-in has no password and stays.
   */
  private stillGood(s: Sess): boolean {
    if (s.expires < Date.now()) return false;
    if (s.pw === undefined) return true;
    const u = this.chat.store.getUser(s.call);
    if (!u || u.password !== s.pw || !(!u.lockout)) return false;
    s.sysop = u.sysop || u.call === Store.base(this.chat.sysop);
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

  /** Does this come through a reverse proxy we trust? */
  private viaProxy(req: http.IncomingMessage) {
    const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    return (this.chat.cfg.web.trustProxy ?? []).includes(peer);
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

  /** Does the request come from our own page? A browser always says where a page is from. */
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

  /** The request's JSON; refused when it is too big. */
  private async body(req: http.IncomingMessage, max = 1_000_000): Promise<any> {
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > max) throw new Error('request too large'); chunks.push(c as Buffer); }
    const s = Buffer.concat(chunks).toString('utf8');
    return s ? JSON.parse(s) : {};
  }

  /** A file of the web page, or 404. */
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
   * change the password", then what any user may do, then sysop only.
   */
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    let url: URL;
    // an address that cannot be read ("/%", "//") is the visitor's mistake, not an error of ours
    try { url = new URL(req.url ?? '/', 'http://x'); decodeURIComponent(url.pathname); } catch { return this.json(res, 400, { error: 'bad address' }); }
    const p = url.pathname;
    const m = req.method ?? 'GET';
    if (!p.startsWith('/api/')) return this.serveStatic(p, res);
    const c = this.chat, st = c.store;

    if (p === '/api/login' && m === 'POST') {
      const ip = this.clientIp(req);
      if (this.fails.blocked(ip)) return this.json(res, 429, { error: 'Too many attempts; try again in a few minutes.' });
      const lb = await this.body(req);
      // a one-time pass from another packet app's page (the switcher)
      const handed = lb.handoff ? st.shared?.takeHandoff(String(lb.handoff)) ?? null : null;
      const call = handed ?? lb.call;
      const u = st.getUser(String(call ?? '').trim());
      let kept = u?.password ?? '';
      await new Promise(r => setTimeout(r, 300));
      // look again, and count this one before the check and not after: many can be sent at the same time
      if (handed === null) {
        if (this.fails.blocked(ip)) return this.json(res, 429, { error: 'Too many attempts; try again in a few minutes.' });
        this.fails.fail(ip);
      }
      if (!u || !u.password || u.lockout || !(handed !== null || (kept = await st.signIn(u.call, kept, String(lb.password ?? ''))))) {
        bus.warn('web', `failed web sign-in for ${String(call).slice(0, 12)} from ${ip}`);
        return this.json(res, 401, { error: 'Wrong callsign or password. (No password yet? Ask the sysop for one.)' });
      }
      this.fails.ok(ip);
      const tok = crypto.randomBytes(24).toString('base64url');
      const sysop = u.sysop || u.call === Store.base(c.sysop);
      this.sessions.set(tok, { call: u.call, sysop, expires: Date.now() + 12 * 3600_000, mustChange: !!u.mustChange, pw: kept });
      bus.info('web', `${u.call} signed in to the web page from ${ip}${sysop ? ' (sysop)' : ''}`);
      return this.json(res, 200, { call: u.call, sysop, mustChange: !!u.mustChange },
        { 'set-cookie': `${COOKIE}=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${this.viaProxy(req) && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
    }

    const sess = this.auth(req) ?? this.suiteSess(req);
    if (!sess) return this.json(res, 401, { error: 'not signed in' });
    if (m !== 'GET' && (req.headers[HEADER] !== '1' || !this.sameOrigin(req))) return this.json(res, 403, { error: 'missing header' });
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
      if (sess.pw !== undefined) sess.pw = this.chat.store.getUser(sess.call)?.password ?? '';
      sess.mustChange = false;
      bus.info('web', `${sess.call} changed their password`);
      return this.json(res, 200, { ok: true });
    }
    if (sess.mustChange) return this.json(res, 403, { error: 'Choose a new password first.', mustChange: true });

    if (p === '/api/apps' || p === '/api/apps/go') {
      const r = SharedAccounts.userApi(st.shared, 'chat', m, seg, m === 'POST' ? await this.body(req) : {}, sess.call);
      return this.json(res, r.code, r.body);
    }

    // ---------------- anyone signed in
    if (p === '/api/chat') return this.json(res, 200, this.chatView(sess));
    if (p === '/api/history') {
      const topic = String(url.searchParams.get('topic') ?? '').toUpperCase();
      return this.json(res, 200, st.history.filter(e => !topic || e.topic.toUpperCase() === topic).slice(-300));
    }
    if (p === '/api/help') return this.json(res, 200, helpText({ account: st.ensureUser(sess.call) } as Member));
    if (p === '/api/profile' && m === 'POST') {
      const b = await this.body(req);
      const f: Partial<User> = {};
      if (b.name !== undefined) f.name = String(b.name).trim().split(/\s+/)[0]?.slice(0, 17) ?? '';
      if (b.qth !== undefined) f.qth = String(b.qth).trim().slice(0, 60);
      if (b.flags && typeof b.flags === 'object') {
        const cur = st.ensureUser(sess.call).flags;
        f.flags = { ...cur };
        for (const k of Object.keys(cur) as (keyof typeof cur)[]) if (typeof b.flags[k] === 'boolean') f.flags[k] = b.flags[k];
      }
      st.updateUser(sess.call, f);
      // the user on the chat now: tell the other nodes
      const on = c.findUser(sess.call, c.call);
      if (on?.member && (f.name !== undefined || f.qth !== undefined)) { if (f.name) c.setName(on.member, f.name); if (f.qth !== undefined) c.setQth(on.member, f.qth); }
      return this.json(res, 200, { ok: true });
    }

    // ---------------- Stats page (everyone signed in; logins by user for the sysop only)
    if (p === '/api/stats') {
      const r = (url.searchParams.get('range') ?? 'day') as Range;
      if (!RANGES.includes(r)) return this.json(res, 400, { error: 'range must be day, week, month, year or years' });
      if (!c.stats) return this.json(res, 503, { error: 'stats are not running' });
      return this.json(res, 200, await c.stats.get(r, sess.sysop));
    }

    if (!sess.sysop) return this.json(res, 403, { error: 'sysop only' });
    // ---------------- Settings for the whole station (every app's console shows the same screen)
    if (seg[0] === 'suite') {
      if (sess.viaSuite) return this.json(res, 403, { error: 'not from another app' });
      return this.suite.handle({ call: sess.call, method: m, rest: p.slice('/api/suite'.length), query: url.search, req, res });
    }

    if (p === '/api/mysql/status' && c.stats) return this.json(res, 200, await c.stats.archive.status());
    if (p === '/api/mysql/test' && m === 'POST') {
      const b = await this.body(req);
      const x = { ...c.cfg.mysql, ...b, port: Number(b?.port) || 3306 };
      unmaskMysql({ mysql: x }, c.cfg.mysql);
      return this.json(res, 200, { result: await StatsArchive.test(x) });
    }

    // ---------------- sysop
    if (p === '/api/status') return this.json(res, 200, this.status());
    if (p === '/api/logs') return this.json(res, 200, bus.recentLogs());

    if (p === '/api/config') {
      if (m === 'POST') {
        const next = uncoverSecrets((await this.body(req)) as Config);
        const before = c.cfg;
        unmaskMysql(next, before.mysql);
        // masked link passwords stay as they were
        next.links = (next.links ?? []).map(l => {
          const n = normLink(l);
          if (n.password === MASK) n.password = before.links.find(o => o.call.toUpperCase() === n.call)?.password ?? '';
          return n;
        });
        const needRestart = before.chat.call !== next.chat?.call || JSON.stringify(before.telnet) !== JSON.stringify(next.telnet) || JSON.stringify(before.web) !== JSON.stringify(next.web);
        c.conf.replace(next);
        // links that were removed or switched off go down
        for (const x of [...c.circuits]) if (!c.linkFor(x.link.call)) x.close('link removed in the settings');
        c.changed();
        bus.info('web', `${sess.call} saved the settings${needRestart ? ' (restart for call / telnet / web changes)' : ''}`);
        return this.json(res, 200, { ok: true, needRestart, config: this.maskedConfig() });
      }
      return this.json(res, 200, this.maskedConfig());
    }

    if (seg[0] === 'accounts') {
      const r = await SharedAccounts.api(st.shared, 'chat', m, seg, m === 'POST' ? await this.body(req) : {}, sess.call);
      if (m !== 'GET' && r.code === 200) bus.info('web', `${sess.call} changed shared account ${seg[1] ?? ''}`.trim());
      return this.json(res, r.code, r.body);
    }

    if (seg[0] === 'links' && seg[1] && m === 'POST') {
      const link = c.cfg.links.find(l => l.call.toUpperCase() === decodeURIComponent(seg[1]).toUpperCase());
      if (!link) return this.json(res, 404, { error: 'no such link' });
      if (seg[2] === 'connect') {
        if (!link.connect.host) return this.json(res, 400, { error: 'This link has no address to call (it only calls us).' });
        const s = c.state(link);
        if (s.state === 'up' || s.state === 'setup') return this.json(res, 400, { error: `The link is already ${s.state === 'up' ? 'up' : 'connecting'}.` });
        s.delay = 0;
        c.setLinkState(link, 'setup');
        c.dial(link);
        bus.info('web', `${sess.call} started the link to ${link.call}`);
        return this.json(res, 200, { ok: true });
      }
      if (seg[2] === 'disconnect') {
        const x = [...c.circuits].find(y => y.link.call.toUpperCase() === link.call.toUpperCase());
        if (!x) return this.json(res, 400, { error: 'The link is not up.' });
        x.close(`closed by ${sess.call}`);
        return this.json(res, 200, { ok: true });
      }
    }

    if (seg[0] === 'members' && seg[1] === 'kick' && m === 'POST') {
      const b = await this.body(req);
      const mem = [...c.members].find(x => x.call === String(b.call ?? '').toUpperCase());
      if (!mem) return this.json(res, 404, { error: 'not on the chat here' });
      mem.close(`*** Disconnected by the sysop.`);
      return this.json(res, 200, { ok: true });
    }

    if (p === '/api/restart' && m === 'POST') {
      bus.info('web', `${sess.call} restarted the chat server`);
      this.json(res, 200, { ok: true });
      setTimeout(() => this.onRestart(), 300);
      return;
    }

    if (p === '/api/users') {
      if (m === 'POST') {
        const b = await this.body(req);
        const call = Store.base(String(b.call ?? ''));
        if (!/^[A-Z0-9]{3,7}$/.test(call) || !/\d/.test(call)) return this.json(res, 400, { error: 'That is not a callsign.' });
        st.ensureUser(call); st.flush();
        return this.json(res, 200, this.publicUser(st.getUser(call)!));
      }
      return this.json(res, 200, st.listUsers().sort((a, b) => b.lastIn - a.lastIn).map(u => this.publicUser(u)));
    }
    if (seg[0] === 'users' && seg[1]) {
      const call = decodeURIComponent(seg[1]);
      const u = st.getUser(call);
      if (!u) return this.json(res, 404, { error: 'no such user' });
      const isSysop = u.call === Store.base(c.sysop);
      if (m === 'DELETE') {
        if (isSysop) return this.json(res, 400, { error: 'The chat sysop cannot be deleted.' });
        st.deleteUser(call); st.flush();
        return this.json(res, 200, { ok: true });
      }
      if (m === 'POST') {
        const b = await this.body(req);
        const f: Partial<User> = {};
        if (b.name !== undefined) f.name = String(b.name).trim().split(/\s+/)[0]?.slice(0, 17) ?? '';
        if (b.qth !== undefined) f.qth = String(b.qth).slice(0, 60);
        if (b.sysop !== undefined && !isSysop) f.sysop = !!b.sysop;
        if (b.lockout !== undefined && !isSysop) f.lockout = !!b.lockout;
        if (b.password !== undefined && b.password !== MASK) {
          const pw = String(b.password);
          if (!pw) { f.password = ''; f.mustChange = false; }
          else if (pw.length < 6) return this.json(res, 400, { error: 'Passwords are at least 6 characters.' });
          else { f.password = await hashPassword(pw); f.mustChange = u.call !== sess.call; }
        }
        st.updateUser(call, f); st.flush();
        if (f.lockout) for (const mem of [...c.members]) if (mem.call === u.call) mem.close('*** Disconnected by the sysop.');
        bus.info('web', `${sess.call} changed user ${u.call}`);
        return this.json(res, 200, this.publicUser(st.getUser(call)!));
      }
      return this.json(res, 200, this.publicUser(u));
    }

    return this.json(res, 404, { error: 'not found' });
  }
}
