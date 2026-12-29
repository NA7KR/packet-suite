/**
 * File Name server.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Purpose : The cluster's web server: sign-in, the API and the live feed.
 *
 * Web console: REST API + WebSocket live feed + static UI. The sysop signs in
 * with their callsign and password; the Console page is a real DX cluster
 * session, so every command works there exactly as on telnet.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { checkPassword, hashPassword, LoginLimit, coverSecrets, uncoverSecrets, StaleSettings } from '@na7kr/packet-common/dist/access';
import type { Cluster } from '../node';
import { SharedAccounts } from '../accounts';
import { SuiteHub, suiteCaller } from '@na7kr/packet-common/dist/suitehub';
import { Store, User, NODE_SORTS, FLAG_DEFAULTS } from '../db';
import { bus } from '../bus';
import { cty } from '../prefix';
import { installCty, type CtyUpdater } from '../ctyupdate';
import { bandOf, bandRanges } from '../bands';
import { Channel } from '../channel';
import { runInbound } from '../user/session';
import { SOFTWARE, VERSION } from '../protocol';
import type { Config } from '../config';
import type { RbnFeed } from '../rbn';
import type { WatchService } from '../watch';
import { spotMode, MODES } from '../mode';
import { flagOf } from '../flags';
import { spotCountries, cleanCountries, countryMatch, countryList } from '../countries';
import { PUSH_SECRETS, PushPrefs } from '../notify';
import { MysqlArchive } from '../archive';
import { Stats, RANGES, Range } from '../stats';

const STATIC = path.join(__dirname, '..', '..', 'web');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};

/** priv >= 5 is a sysop session; mustChange: signed in with a temporary password */
interface Sess { call: string; priv: number; expires: number; mustChange?: boolean; viaSuite?: boolean; /** the password it was made with (its hash) */ pw?: string }
const SYSOP = 5;
const MASK = '••••••••';
/** Watch-list files (export / import, DigiStation sync). */
export const WATCH_FORMAT = 'dxcluster-ng-watch-list';
/** changes on every start: open pages reload themselves after an update */
const BUILD = String(Date.now());
/** live events only sysops get */
const SYSOP_EVENTS = new Set(['log', 'pc', 'status']);

/** A cluster session whose terminal is a browser tab. */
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

/** The web server. Users get spots, their watch list and their account; the rest is for the sysop. */
export class WebConsole {
  private sessions = new Map<string, Sess>();
  /** the Settings screen for the whole station (packages/common suitehub.ts) */
  private suiteHub: SuiteHub | null = null;
  /** Made when it is first needed. */
  private get suite() { return (this.suiteHub ??= new SuiteHub(this.extra.dataDir, 'cluster')); }
  private wss: WebSocketServer;
  private server: http.Server;
  /** Wrong sign-ins, by address. */
  private fails = new LoginLimit();
  private pcLog: { ts: number; link: string; dir: string; line: string }[] = [];

  /** Set up the server and the web socket; listen() starts it. */
  constructor(private node: Cluster, private extra: { rbn: RbnFeed; watch: WatchService; archive: MysqlArchive; stats: Stats; ctyUpd: CtyUpdater; dataDir: string; connectPartner: (call: string) => Promise<string> }) {
    this.server = http.createServer((req, res) => this.handle(req, res).catch(e => {
      bus.error('web', `${req.method} ${req.url}: ${(e as Error).stack}`);
      if (!res.headersSent) this.json(res, e instanceof StaleSettings ? 400 : 500, { error: (e as Error).message });
    }));
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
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
    const call = this.node.sysop;
    const tok = crypto.randomBytes(24).toString('base64url');
    this.sessions.set(tok, { call, priv: Math.max(9, this.node.store.getUser(call)?.priv ?? 9), expires: Number.MAX_SAFE_INTEGER });
    try { fs.writeFileSync(path.join(this.extra.dataDir, '.desktop-session'), tok, { mode: 0o600 }); } catch { /* read-only data dir */ }
  }

  /** Open the port. An error (port in use) is logged and does not stop the cluster. */
  listen(bind: string, port: number) {
    this.server.on('error', e => bus.error('web', `server: ${e.message}`));
    this.server.listen(port, bind, () => bus.info('web', `console on http://${bind === '0.0.0.0' ? 'localhost' : bind}:${port}/`));
  }

  /** Take no more visitors. */
  close() { for (const c of this.wss.clients) c.terminate(); this.server.close(); this.wss.close(); }

  // ------------------------------------------------------------ live feed

  private wsSess = new WeakMap<WebSocket, Sess>();
  /** the rights each live connection was opened with */
  private wsRights = new WeakMap<WebSocket, number>();

  /** Send an event to every open page that may see it. */
  private broadcast(type: string, data: unknown) {
    const msg = JSON.stringify({ type, data });
    for (const c of this.wss.clients) {
      if (c.readyState !== WebSocket.OPEN) continue;
      const s = this.wsSess.get(c);
      if (SYSOP_EVENTS.has(type) && (!s || s.priv < SYSOP)) continue;
      c.send(msg);
    }
  }

  /** A spot as the page wants it: with band, mode, countries, flags and a place on the map. */
  private spotOut(s: { id?: number; freq: number; call: string; time: number; comment: string; spotter: string; origin: string }) {
    // the same lookup decides the flags and the country filters (countries.ts); it drops a skimmer's "-#"
    const { dx: e, spotter: se } = spotCountries(s);
    const r2 = (v: number) => Math.round(v * 100) / 100;
    return { ...s, band: bandOf(s.freq), mode: spotMode(s.freq, s.comment), country: e?.name ?? '', cont: e?.cont ?? '', pfx: e?.prefix ?? '',
      flag: flagOf(e?.prefix), spotterCountry: se?.name ?? '', spotterFlag: flagOf(se?.prefix), spotterPfx: se?.prefix ?? '',
      lat: e ? r2(e.lat) : null, lon: e ? r2(e.lon) : null };
  }

  /** Pass the node's events on to the browsers. Many changes at once become one status message. */
  private wireEvents() {
    const n = this.node;
    n.on('spot', s => this.broadcast('spot', this.spotOut(s)));
    n.on('skimmer', s => this.broadcast('skimmer', this.spotOut(s)));
    n.on('announce', a => this.broadcast('announce', a));
    n.on('talk', t => this.broadcast('talk', t));
    n.on('wwv', w => this.broadcast('wwv', w));
    n.on('wcy', w => this.broadcast('wcy', w));
    // a watch-list hit goes only to its owner's open pages
    n.on('watchhit', (h: { owner: string; spot: any }) => {
      const msg = JSON.stringify({ type: 'watchhit', data: { ...h, spot: this.spotOut(h.spot) } });
      for (const c of this.wss.clients) if (c.readyState === WebSocket.OPEN && this.wsSess.get(c)?.call === h.owner) c.send(msg);
    });
    let t: NodeJS.Timeout | null = null;
    const changed = () => { if (t) return; t = setTimeout(() => { t = null; this.broadcast('status', this.status()); }, 300); };
    n.on('users', changed);
    n.on('links', changed);
    bus.on('log', e => this.broadcast('log', e));
    n.on('pc', p => {
      const e = { ts: Date.now(), ...p };
      this.pcLog.push(e);
      if (this.pcLog.length > 500) this.pcLog.splice(0, this.pcLog.length - 500);
      this.broadcast('pc', e);
    });
  }

  /** One browser: a greeting with the state of now, then the Terminal page's messages. */
  private onWs(ws: WebSocket, sess: Sess) {
    this.wsSess.set(ws, sess);
    this.wsRights.set(ws, sess.priv);
    ws.on('error', e => bus.warn('web', `${sess.call}: ${e.message}`));   // too long or damaged: ws closes it
    const sysop = sess.priv >= SYSOP;
    ws.send(JSON.stringify({ type: 'hello', data: { me: sess.call, priv: sess.priv, build: BUILD, status: sysop ? this.status() : this.publicStatus() } }));
    let console: WebChannel | null = null;
    ws.on('message', raw => {
      let m: { type: string; text?: string };
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!this.stillGood(sess) || sess.priv !== this.wsRights.get(ws)) { ws.close(4401, 'sign in again'); return; }
      if (sess.mustChange) return;
      if (m.type === 'console-open' && !console) {
        // the sysop's console logs in as CALL-15 so it does not bump their own telnet login;
        // a user's terminal is simply them, with their own privilege
        const base = sess.call.replace(/-\d+$/, '');
        const call = sysop ? `${base}-15` : sess.call;
        const st = this.node.store, b = st.getUser(base), u = st.ensureUser(call);
        if (sysop && b) st.updateUser(call, { name: u.name || b.name, qth: u.qth || b.qth, qra: u.qra || b.qra, lat: u.lat ?? b.lat, lon: u.lon ?? b.lon, homenode: this.node.call });
        console = new WebChannel(call, text => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'console', data: text })); });
        void runInbound(this.node, console, 'web console', call, sess.priv).finally(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'console-closed' }));
          console = null;
        });
      } else if (m.type === 'console' && console) {
        console.input(String(m.text ?? ''));
      } else if (m.type === 'console-close' && console) {
        console.disconnect();
      }
    });
    ws.on('close', () => console?.disconnect());
  }

  // ------------------------------------------------------------ helpers

  /** One watch from a form, an import file or DigiStation: checked and cleaned, or why not. */
  private checkWatch(b: Record<string, unknown> | null | undefined):
    { kind: 'country' | 'call'; value: string; bands: string; modes: string; email: number; push: number; active: number } | { error: string } {
    const kind = b?.kind === 'country' ? 'country' : b?.kind === 'call' ? 'call' : '';
    let value = String(b?.value ?? '').trim().toUpperCase();
    if (!kind || !value) return { error: 'Choose a country or type a call.' };
    if (kind === 'country' && !cty.entities.some(e => e.prefix.toUpperCase() === value)) return { error: 'Unknown country.' };
    if (kind === 'call' && !/^[A-Z0-9/*,\s-]{2,60}$/.test(value)) return { error: 'Type a call, a prefix with *, or several separated by commas.' };
    value = value.replace(/\s+/g, '');
    const flag = (v: unknown, dflt: number) => v === undefined ? dflt : v === false || v === 0 || v === '0' || v === 'false' || v === 'no' ? 0 : 1;
    return {
      kind, value, bands: this.cleanList(b?.bands, false), modes: this.cleanList(b?.modes, true),
      email: flag(b?.email, 1), push: flag(b?.push, 1), active: flag(b?.active, 1),
    };
  }

  /** Bands (lower case) or modes (upper case) from a list or a text with commas; what we do not know is left out. */
  private cleanList(v: unknown, modes: boolean): string {
    const a = (Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim()).filter(Boolean);
    return [...new Set(modes
      ? a.map(x => x.toUpperCase()).filter(x => (MODES as readonly string[]).includes(x))
      : a.map(x => x.toLowerCase()).filter(x => bandRanges(x)))].join(',');
  }

  /** What a signed-in user (not sysop) may see about the node. */
  private publicStatus() {
    const n = this.node;
    return {
      software: `${SOFTWARE} ${VERSION}`, call: n.call, qth: n.cfg.node.qth, locator: n.cfg.node.locator, started: n.startedAt,
      nodes: n.route.size, localUsers: n.locals.size, totalUsers: [...n.route.values()].reduce((a, r) => a + r.users.size, 0),
      links: [], partners: [], users: [],
      spotsToday: (n.store.db.prepare('SELECT COUNT(*) AS c FROM spots WHERE time > ?').get(Date.now() - 86400_000) as any).c,
    };
  }

  /** The state of the node for the sysop. */
  private status() {
    const n = this.node;
    const total = [...n.route.values()].reduce((a, r) => a + r.users.size, 0);
    return {
      software: `${SOFTWARE} ${VERSION}`, call: n.call, sysop: n.sysop, qth: n.cfg.node.qth, locator: n.cfg.node.locator,
      started: n.startedAt, node: process.version, platform: `${process.platform} ${process.arch}`,
      nodes: n.route.size, localUsers: n.locals.size, totalUsers: total,
      users: [...n.locals.values()].map(u => ({ call: u.call, name: u.user().name, kind: u.channel.kind, since: u.channel.started, here: u.here })),
      links: [...n.links.values()].map(l => ({ call: l.call, outbound: l.outbound, pc9x: l.pc9x, state: l.state, software: l.software, rtt: l.rtt, started: l.started, kind: l.ch.kind, linesIn: l.linesIn, linesOut: l.linesOut })),
      partners: coverSecrets(n.cfg.partners).map(p => ({ ...p, up: n.links.has(p.call) })),
      telnet: n.cfg.telnet, rbn: { enabled: n.cfg.rbn.enabled, count: this.extra.rbn.count },
      spotsToday: (n.store.db.prepare('SELECT COUNT(*) AS c FROM spots WHERE time > ?').get(Date.now() - 86400_000) as any).c,
      spotsTotal: (n.store.db.prepare('SELECT COUNT(*) AS c FROM spots').get() as any).c,
      registeredUsers: (n.store.db.prepare(`SELECT COUNT(*) AS c FROM users WHERE sort = 'U'`).get() as any).c,
      cty: this.extra.ctyUpd.status(),
    };
  }

  /** One cookie of the request, or ''. */
  private cookie(req: http.IncomingMessage, name: string) {
    const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? '');
    try { return m ? decodeURIComponent(m[1]) : ''; } catch { return ''; }   // not one of ours
  }

  /** Another app's Settings screen on this computer, for a sysop of this cluster (packet-suite/suite.key). */
  private suiteSess(req: http.IncomingMessage): Sess | null {
    const call = suiteCaller(req, this.extra.dataDir);
    if (!call) return null;
    const u = this.node.store.getUser(call);
    if (u?.lockout) return null;
    const priv = call === this.node.sysop ? 9 : u?.priv ?? 0;
    return priv >= SYSOP ? { call, priv, expires: Date.now() + 60_000, viaSuite: true } : null;
  }

  /**
   * May this sign-in still be used? Not after its time, a lock-out, or a new password. Its rights become those the user
   * has now. The desktop program's own sign-in has no password and stays.
   */
  private stillGood(s: Sess): boolean {
    if (s.expires < Date.now()) return false;
    if (s.pw === undefined) return true;
    const u = this.node.store.getUser(s.call);
    if (!u || u.password !== s.pw || !(!u.lockout && !NODE_SORTS.has(u.sort))) return false;
    s.priv = u.priv;
    s.mustChange = !!u.must_change;
    return true;
  }

  /** Close the live connections whose sign-in has ended or has other rights now; the page then connects again. */
  private checkLive() {
    for (const c of this.wss.clients) {
      const s = this.wsSess.get(c);
      if (s && (!this.stillGood(s) || s.priv !== this.wsRights.get(c))) c.close(4401, 'sign in again');
    }
  }

  /** Who is signed in with this browser? Each request makes the sign-in last 12 hours again. */
  private auth(req: http.IncomingMessage): Sess | null {
    const tok = this.cookie(req, 'dxcsess');
    const s = tok ? this.sessions.get(tok) : undefined;
    if (!s) return null;
    if (!this.stillGood(s)) { this.sessions.delete(tok); return null; }
    s.expires = Math.max(s.expires, Date.now() + 12 * 3600_000);
    return s;
  }

  /** Through a trusted reverse proxy: the visitor's address is the last X-Forwarded-For entry (the one the proxy added). */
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
    const flags: Record<string, boolean> = {};
    for (const k of Object.keys(FLAG_DEFAULTS)) flags[k] = Store.flag(u, k);
    return { ...rest, has_password: !!password, node: NODE_SORTS.has(u.sort), flagValues: flags, online: this.node.locals.has(u.call) };
  }

  // ------------------------------------------------------------ routing

  /**
   * Every request. The order is the protection: sign-in, then the check against other sites, then "must change the
   * password", then what any user may do, then sysop only.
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
      // any user with a password may sign in; what they can do depends on their privilege
      if (u && st.shared && !st.shared.mayUse(u.call) && st.shared.get(u.call)?.password) bus.warn('web', `${u.call}'s shared account does not include the DX cluster`);
      if (!u || !u.password || u.lockout || NODE_SORTS.has(u.sort) || !(handed !== null || (kept = await st.signIn(u.call, kept, String(password ?? ''))))) {
        bus.warn('web', `failed web sign-in for ${call} from ${ip}`);
        return this.json(res, 401, { error: 'Wrong callsign or password. (No password yet? Ask the sysop for one.)' });
      }
      this.fails.ok(ip);
      const tok = crypto.randomBytes(24).toString('base64url');
      const mustChange = !!u.must_change;
      this.sessions.set(tok, { call: u.call, priv: u.priv, expires: Date.now() + 12 * 3600_000, mustChange, pw: kept });
      bus.info('web', `${u.call} signed in to the web page from ${ip}${u.priv >= SYSOP ? ' (sysop)' : ''}`);
      st.logDisconnect(st.logConnect(u.call, 'web', ip));
      return this.json(res, 200, { call: u.call, priv: u.priv, mustChange }, { 'set-cookie': `dxcsess=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${this.viaProxy(req) && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
    }

    const sess = this.auth(req) ?? this.suiteSess(req);
    if (!sess) return this.json(res, 401, { error: 'not signed in' });
    if (m !== 'GET' && (req.headers['x-dxc'] !== '1' || !this.sameOrigin(req))) return this.json(res, 403, { error: 'missing header' });
    const seg = p.split('/').filter(Boolean).slice(1);

    if (p === '/api/logout') {
      this.sessions.delete(this.cookie(req, 'dxcsess'));
      return this.json(res, 200, { ok: true }, { 'set-cookie': 'dxcsess=; Path=/; Max-Age=0' });
    }
    if (p === '/api/me') return this.json(res, 200, { call: sess.call, priv: sess.priv, mustChange: !!sess.mustChange });

    // ---------------- my account (any signed-in user)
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
      st.updateUser(sess.call, { password, must_change: 0 });
      // this browser stays signed in, others have to sign in again
      if (sess.pw !== undefined) sess.pw = this.node.store.getUser(sess.call)?.password ?? '';
      sess.mustChange = false;
      bus.info('web', `${sess.call} changed their password`);
      return this.json(res, 200, { ok: true });
    }
    if (sess.mustChange) return this.json(res, 403, { error: 'Choose a new password first.', mustChange: true });

    // ---------------- the switcher to the other packet apps' pages (shared accounts)
    if (p === '/api/apps' || p === '/api/apps/go') {
      const r = SharedAccounts.userApi(st.shared, 'cluster', m, p.split('/').filter(Boolean).slice(1), m === 'POST' ? await this.body(req) : {}, sess.call);
      return this.json(res, r.code, r.body);
    }
    if (p === '/api/account') {
      if (m === 'POST') {
        const b = await this.body(req);
        const f: Partial<User> = {};
        if (b.name !== undefined) f.name = String(b.name).slice(0, 30);
        if (b.qth !== undefined) f.qth = String(b.qth).slice(0, 40);
        if (b.qra !== undefined) {
          const q = String(b.qra).trim();
          if (q && !/^[A-R]{2}\d{2}([A-X]{2})?$/i.test(q)) return this.json(res, 400, { error: 'That is not a Maidenhead locator (e.g. CN84lv).' });
          f.qra = q;
        }
        if (b.email !== undefined) f.email = String(b.email).slice(0, 80);
        st.updateUser(sess.call, f);
      }
      const u = st.getUser(sess.call)!;
      return this.json(res, 200, { call: u.call, name: u.name, qth: u.qth, qra: u.qra, email: u.email, priv: u.priv, last_in: u.last_in, logins: u.logins });
    }
    if (p === '/api/status') return this.json(res, 200, sess.priv >= SYSOP ? this.status() : this.publicStatus());

    // ---------------- open to every signed-in user: spots, posting, announcements, WWV/WCY, lookups
    const userOk = ['/api/spots', '/api/spot', '/api/announce', '/api/talk', '/api/announcements', '/api/wwv', '/api/lookup', '/api/route',
      '/api/prefs', '/api/countries', '/api/watch', '/api/stats', '/api/home'];
    if (sess.priv < SYSOP && !userOk.includes(p) && !(seg[0] === 'watch' && seg.length <= 3)) return this.json(res, 403, { error: 'Only the sysop can do that.' });
    // ---------------- Settings for the whole station (every app's console shows the same screen)
    if (seg[0] === 'suite') {
      if (sess.viaSuite) return this.json(res, 403, { error: 'not from another app' });
      return this.suite.handle({ call: sess.call, method: m, rest: p.slice('/api/suite'.length), query: url.search, req, res });
    }

    // ---------------- shared accounts with FBB-NG and URONode-NG (one password, which apps each call may use)
    if (seg[0] === 'accounts') {
      const r = await SharedAccounts.api(st.shared, 'cluster', m, seg, m === 'POST' ? await this.body(req) : {}, sess.call);
      if (m !== 'GET' && r.code === 200) bus.info('web', `${sess.call} changed shared account ${seg[1] ?? ''}`.trim());
      return this.json(res, r.code, r.body);
    }

    // ---------------- where distances on the map are measured from: the user's locator, else the node's
    if (p === '/api/home') {
      const found = n.locatorOf(sess.call);
      const mine = found?.from === 'user' ? found : null;
      const [lat, lon] = n.myLatLon;
      return this.json(res, 200, mine
        ? { call: sess.call, lat: mine.lat, lon: mine.lon, loc: mine.loc, own: true }
        : { call: n.call, lat, lon, loc: n.cfg.node.locator, own: false });
    }

    // ---------------- spots
    if (p === '/api/spots' && m === 'GET') {
      const q = url.searchParams;
      const where: string[] = [], params: (string | number)[] = [];
      // band=20m or bands=20m,40m (any of them)
      const bandList = (q.get('bands') ?? q.get('band') ?? '').split(',').map(b => b.trim()).filter(Boolean);
      if (bandList.length) {
        const parts: string[] = [];
        for (const b of bandList) { const r = bandRanges(b); if (r) for (let i = 0; i + 1 < r.length; i += 2) { parts.push('(freq >= ? AND freq <= ?)'); params.push(r[i], r[i + 1]); } }
        if (parts.length) where.push(`(${parts.join(' OR ')})`);
      }
      const call = q.get('call');
      if (call) { where.push('call LIKE ?'); params.push(call.toUpperCase().replace(/\*/g, '%') + (call.includes('*') ? '' : '%')); }
      const mins = Number(q.get('minutes') ?? 0);
      if (mins > 0) { where.push('time >= ?'); params.push(Date.now() - Math.min(mins, 7 * 1440) * 60_000); }
      const text = q.get('q');
      if (text) { where.push('(comment LIKE ? OR spotter LIKE ?)'); params.push(`%${text}%`, `%${text.toUpperCase()}%`); }
      const limit = Math.min(1000, Number(q.get('limit') ?? 200));
      const modes = (q.get('modes') ?? '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
      // dxcc=3D2,K  spotterDxcc=K,VE  (cty.dat primary prefixes; empty = any)
      const cf = { dx: cleanCountries(q.get('dxcc') ?? ''), spotter: cleanCountries(q.get('spotterDxcc') ?? '') };
      const after = modes.length > 0 || cf.dx.length > 0 || cf.spotter.length > 0;
      if (!after) return this.json(res, 200, st.spots(where.join(' AND '), params, limit).map(r => this.spotOut(r)));
      // the mode and the countries are not columns, so filter after the query, newest first, a page at a time
      // (a rare country can be far back); stop at the limit or after 50,000 spots looked at
      const rows: ReturnType<WebConsole['spotOut']>[] = [];
      for (let off = 0; rows.length < limit && off < 50_000; off += 5000) {
        const page = st.spots(where.join(' AND '), params, 5000, off);
        for (const r of page) {
          const o = this.spotOut(r);
          if ((!modes.length || modes.includes(o.mode)) && countryMatch(cf, o)) rows.push(o);
          if (rows.length >= limit) break;
        }
        if (page.length < 5000) break;
      }
      return this.json(res, 200, rows);
    }

    // ---------------- my web settings, countries, watch list (every user, their own)
    if (p === '/api/prefs') {
      const cur = st.prefs(sess.call);
      if (m === 'POST') {
        const b = await this.body(req);
        if (Array.isArray(b.bands)) cur.bands = b.bands.map(String).slice(0, 30);
        if (Array.isArray(b.modes)) cur.modes = b.modes.map((x: unknown) => String(x).toUpperCase()).filter((x: string) => (MODES as readonly string[]).includes(x));
        if (Array.isArray(b.dxcc)) cur.dxcc = cleanCountries(b.dxcc);
        if (Array.isArray(b.spotterDxcc)) cur.spotterDxcc = cleanCountries(b.spotterDxcc);
        if (b.push && typeof b.push === 'object') {
          const types = ['none', 'ntfy', 'pushover', 'telegram', 'discord', 'webhook'];
          const type = types.includes(b.push.type) ? b.push.type : 'none';
          if (type === 'webhook' && sess.priv < SYSOP && !n.cfg.alerts.userWebhooks) return this.json(res, 400, { error: 'Webhooks are for the sysop only on this node.' });
          const next: PushPrefs = { ...(cur.push ?? { type: 'none' }), type };
          // a secret left empty keeps what was saved; anything typed replaces it
          for (const k of ['ntfyTopic', 'telegramChat', ...PUSH_SECRETS] as const) {
            const v = b.push[k];
            if (typeof v === 'string' && v.trim() && !v.includes('••')) (next as any)[k] = v.trim();
            if (v === null) delete (next as any)[k];
          }
          if (next.ntfyTopic && !/^[A-Za-z0-9_-]{6,64}$/.test(next.ntfyTopic)) return this.json(res, 400, { error: 'An ntfy topic is 6–64 letters, digits, - or _.' });
          if (next.discordUrl && !/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(next.discordUrl)) return this.json(res, 400, { error: 'That is not a Discord webhook URL.' });
          if (next.webhookUrl && !/^https?:\/\/\S+$/.test(next.webhookUrl)) return this.json(res, 400, { error: 'That is not a web address.' });
          cur.push = next;
        }
        st.setPrefs(sess.call, cur);
      }
      // secrets go back masked: the page only needs to know they are set
      const push: Record<string, unknown> = { ...(cur.push ?? { type: 'none' }) };
      for (const k of PUSH_SECRETS) if (push[k]) push[k] = '••••' + String(push[k]).slice(-4);
      return this.json(res, 200, { bands: cur.bands, modes: cur.modes, dxcc: cur.dxcc ?? [], spotterDxcc: cur.spotterDxcc ?? [], push, ntfyServer: n.cfg.alerts.ntfyServer, email: st.getUser(sess.call)?.email ?? '',
        alertsOn: n.cfg.alerts.enabled, webhooksAllowed: sess.priv >= SYSOP || n.cfg.alerts.userWebhooks, modesAll: MODES });
    }
    if (p === '/api/stats') {
      const r = String(url.searchParams.get('range') ?? 'day') as Range;
      if (!RANGES.includes(r)) return this.json(res, 400, { error: 'range is day, week, month, year or years' });
      const out = await this.extra.stats.get(r, sess.priv >= SYSOP);
      return this.json(res, 200, { ...out, archive: sess.priv >= SYSOP ? await this.extra.archive.status() : undefined });
    }
    if (p === '/api/mysql/status') return this.json(res, 200, await this.extra.archive.status());
    if (p === '/api/mysql/test' && m === 'POST') {
      if (sess.priv < 9) return this.json(res, 403, { error: 'needs privilege 9' });
      const b = await this.body(req);
      const c = { ...n.cfg.mysql, ...b, port: Number(b?.port) || 3306 };
      if (c.password === MASK) c.password = n.cfg.mysql.password;
      return this.json(res, 200, { result: await MysqlArchive.test(c) });
    }
    // ?all=1: every cty.dat entity with its flag, WAE-only ones too (the spot country filters)
    if (p === '/api/countries' && url.searchParams.get('all')) return this.json(res, 200, countryList());
    if (p === '/api/countries') return this.json(res, 200, cty.entities.filter(e => !e.waeOnly).map(e => ({ prefix: e.prefix, name: e.name, cont: e.cont })).sort((a, b) => a.name.localeCompare(b.name)));
    if (seg[0] === 'watch') {
      if (seg[1] === 'test' && m === 'POST') return this.json(res, 200, await this.extra.watch.test(sess.call));
      // Export: the whole list as a file another cluster (or DigiStation) can import.
      if (seg[1] === 'export' && m === 'GET') {
        const out = {
          format: WATCH_FORMAT, version: 1, owner: sess.call, exported: new Date().toISOString(),
          watches: st.watches(sess.call).map(w => ({
            kind: w.kind, value: w.value, bands: w.bands ? w.bands.split(',') : [], modes: w.modes ? w.modes.split(',') : [],
            email: !!w.email, push: !!w.push, active: !!w.active,
          })),
        };
        return this.json(res, 200, out, { 'content-disposition': `attachment; filename="watch-list-${sess.call.replace(/[^A-Z0-9-]/gi, '_')}.json"` });
      }
      // Import: add each entry; one already on the list (same kind and value) is updated, not doubled.
      if (seg[1] === 'import' && m === 'POST') {
        const b = await this.body(req);
        const items: unknown[] = Array.isArray(b?.watches) ? b.watches : Array.isArray(b) ? b : [];
        if (!items.length) return this.json(res, 400, { error: 'No watches in that file.' });
        if (items.length > 500) return this.json(res, 400, { error: 'That file has more than 500 watches.' });
        if (b?.replace === true) for (const w of st.watches(sess.call)) st.deleteWatch(w.id);
        let added = 0, updated = 0;
        const skipped: { value: string; error: string }[] = [];
        for (const it of items) {
          const c = this.checkWatch(it as Record<string, unknown>);
          if ('error' in c) { skipped.push({ value: String((it as any)?.value ?? ''), error: c.error }); continue; }
          const have = st.watches(sess.call).find(w => w.kind === c.kind && w.value === c.value);
          if (have) { st.updateWatch(have.id, { bands: c.bands, modes: c.modes, email: c.email, push: c.push, active: c.active }); updated++; continue; }
          if (st.watches(sess.call).length >= 100) { skipped.push({ value: c.value, error: 'That is 100 watches already.' }); continue; }
          st.addWatch({ owner: sess.call, ...c });
          added++;
        }
        return this.json(res, 200, { added, updated, skipped, watches: st.watches(sess.call) });
      }
      if (!seg[1]) {
        if (m === 'GET') return this.json(res, 200, st.watches(sess.call));
        if (m === 'POST') {
          const c = this.checkWatch(await this.body(req));
          if ('error' in c) return this.json(res, 400, { error: c.error });
          if (st.watches(sess.call).length >= 100) return this.json(res, 400, { error: 'That is 100 watches already.' });
          const w = st.addWatch({ owner: sess.call, ...c, active: 1 });
          return this.json(res, 200, w);
        }
      }
      const w = st.getWatch(Number(seg[1]));
      if (!w || (w.owner !== sess.call && sess.priv < SYSOP)) return this.json(res, 404, { error: 'No such watch.' });
      if (m === 'PATCH') {
        const b = await this.body(req);
        const f: Partial<typeof w> = {};
        if (b.bands !== undefined) f.bands = this.cleanList(b.bands, false);
        if (b.modes !== undefined) f.modes = this.cleanList(b.modes, true);
        for (const k of ['email', 'push', 'active'] as const) if (b[k] !== undefined) f[k] = b[k] ? 1 : 0;
        st.updateWatch(w.id, f);
        return this.json(res, 200, st.getWatch(w.id));
      }
      if (m === 'DELETE') { st.deleteWatch(w.id); return this.json(res, 200, { ok: true }); }
    }
    if (p === '/api/spot' && m === 'POST') {
      const b = await this.body(req);
      const freq = Number(b.freq), call = String(b.call ?? '').trim().toUpperCase();
      if (!(freq > 0) || !call) return this.json(res, 400, { error: 'frequency (kHz) and callsign are needed' });
      const err = n.spot({ freq, call, comment: String(b.comment ?? '').slice(0, 60), spotter: sess.call, origin: n.call });
      return err ? this.json(res, 400, { error: err }) : this.json(res, 200, { ok: true });
    }
    if (p === '/api/announce' && m === 'POST') {
      const b = await this.body(req);
      if (!b.text) return this.json(res, 400, { error: 'text is needed' });
      if (!n.announce(sess.call, b.full ? '*' : 'LOCAL', String(b.text), {})) return this.json(res, 400, { error: 'You said the same less than 3 hours ago; it was not sent again.' });
      return this.json(res, 200, { ok: true });
    }
    if (p === '/api/talk' && m === 'POST') {
      const b = await this.body(req);
      const err = n.talk(sess.call, String(b.to ?? ''), String(b.text ?? ''));
      return err ? this.json(res, 400, { error: err }) : this.json(res, 200, { ok: true });
    }
    if (p === '/api/announcements') return this.json(res, 200, st.anns(100));
    if (p === '/api/wwv') return this.json(res, 200, { wwv: st.wwv(24), wcy: st.wcy(24) });
    if (p === '/api/route') return this.json(res, 200, n.routeTable());
    if (p === '/api/pc') return this.json(res, 200, this.pcLog);
    if (p === '/api/logs') return this.json(res, 200, bus.recentLogs());
    if (p === '/api/connects') return this.json(res, 200, st.lastConnects(200));
    if (p === '/api/lookup') {
      const c = url.searchParams.get('call') ?? '';
      const e = cty.lookup(c);
      const loc = n.locatorOf(c);
      return this.json(res, 200, { entity: e ? { ...e, flag: flagOf(e.prefix) } : null, locator: loc });
    }

    // ---------------- links
    if (seg[0] === 'links' && seg[1] && seg[2] === 'connect' && m === 'POST') return this.json(res, 200, { result: await this.extra.connectPartner(seg[1]) });
    if (seg[0] === 'links' && seg[1] && seg[2] === 'disconnect' && m === 'POST') {
      const l = n.links.get(seg[1].toUpperCase());
      if (!l) return this.json(res, 404, { error: 'not linked' });
      l.send(`PC39^${n.call}^Disconnected by sysop^`);
      l.close();
      return this.json(res, 200, { ok: true });
    }

    // ---------------- users
    if (seg[0] === 'users') {
      if (!seg[1]) return this.json(res, 200, st.listUsers(url.searchParams.get('q') ?? '', 2000).map(u => this.publicUser(u)));
      const call = decodeURIComponent(seg[1]).toUpperCase();
      if (seg[2] === 'disconnect' && m === 'POST') {
        const u = n.locals.get(call);
        if (u) { u.deliver('info', '*** You have been disconnected by the sysop.'); u.channel.disconnect(); }
        return this.json(res, 200, { ok: !!u });
      }
      if (m === 'GET') {
        const u = st.getUser(call);
        if (!u) return this.json(res, 404, { error: 'no such user' });
        return this.json(res, 200, { ...this.publicUser(u), connects: st.db.prepare('SELECT * FROM connects WHERE call = ? ORDER BY id DESC LIMIT 20').all(call) });
      }
      if (m === 'PUT' || m === 'PATCH') {
        if (sess.priv < 9) return this.json(res, 403, { error: 'editing users needs privilege 9' });
        const b = await this.body(req);
        st.ensureUser(call);
        const f: Partial<User> = {};
        for (const k of ['name', 'qth', 'qra', 'homenode', 'email', 'notes'] as const) if (b[k] !== undefined) (f as any)[k] = String(b[k]);
        for (const k of ['priv', 'lockout', 'registered', 'page'] as const) if (b[k] !== undefined) (f as any)[k] = Number(b[k]) || 0;
        if (b.sort && /^[USRCLA]$/.test(b.sort)) f.sort = b.sort;
        if (b.password) {
          // a password the sysop sets is temporary unless they untick it: the user must choose their own at next sign-in
          f.password = await hashPassword(String(b.password));
          f.must_change = b.must_change === false ? 0 : 1;
          bus.info('web', `${sess.call} set a ${f.must_change ? 'temporary ' : ''}password for ${call}`);
        }
        if (b.clear_password) f.password = '';
        if (call === sess.call && f.priv !== undefined && f.priv < 9) return this.json(res, 400, { error: 'you cannot lower your own privilege' });
        st.updateUser(call, f);
        if (b.flagValues) for (const [k, v] of Object.entries(b.flagValues)) if (k in FLAG_DEFAULTS) st.setFlag(call, k, !!v);
        n.reloadFilters(call);
        return this.json(res, 200, this.publicUser(st.getUser(call)!));
      }
      if (m === 'DELETE') {
        if (sess.priv < 9) return this.json(res, 403, { error: 'needs privilege 9' });
        if (call === sess.call || call === n.call) return this.json(res, 400, { error: 'not that one' });
        st.deleteUser(call);
        return this.json(res, 200, { ok: true });
      }
    }

    // ---------------- mail
    if (p === '/api/mail') return this.json(res, 200, st.listMail(sess.call, true, 500));

    // ---------------- country file
    if (p === '/api/cty' && m === 'POST') {
      if (sess.priv < 9) return this.json(res, 403, { error: 'needs privilege 9' });
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      try {
        const result = installCty(this.extra.dataDir, Buffer.concat(chunks).toString('latin1'), () => {
          let msg = ''; n.emit('reload-cty', (x: string) => { msg = x; }); return msg;
        });
        this.extra.archive.namesChanged();
        return this.json(res, 200, { result });
      } catch (e) {
        return this.json(res, 400, { error: (e as Error).message });
      }
    }
    if (p === '/api/cty/update' && m === 'POST') {
      if (sess.priv < 9) return this.json(res, 403, { error: 'needs privilege 9' });
      return this.json(res, 200, { result: await this.extra.ctyUpd.check(true), cty: this.extra.ctyUpd.status() });
    }

    // ---------------- config
    if (p === '/api/config') {
      // passwords never go back to the browser; the mask means "keep it"
      if (m === 'GET') return this.json(res, 200, coverSecrets({ ...n.cfg, mysql: { ...n.cfg.mysql, password: n.cfg.mysql.password ? MASK : '' } }));
      if (m === 'PUT') {
        if (sess.priv < 9) return this.json(res, 403, { error: 'needs privilege 9' });
        const next = uncoverSecrets(await this.body(req) as Config);
        if (next.mysql && (next.mysql.password === MASK || next.mysql.password === undefined)) next.mysql.password = n.cfg.mysql.password;
        const key = (c: Config) => JSON.stringify({ t: c.telnet, w: c.web, a: c.agw, r: c.rbn, c: c.node.call });
        const before = key(n.cfg);
        n.conf.replace(next);
        n.ensureSysop();
        bus.info('config', `settings saved by ${sess.call}`);
        const restart = before !== key(n.cfg);
        return this.json(res, 200, { ok: true, restartNeeded: restart });
      }
    }
    if (p === '/api/restart' && m === 'POST') {
      if (sess.priv < 9) return this.json(res, 403, { error: 'needs privilege 9' });
      this.json(res, 200, { ok: true });
      bus.warn('web', `restart requested by ${sess.call}`);
      setTimeout(() => n.emit('shutdown', true), 300);
      return;
    }

    this.json(res, 404, { error: 'not found' });
  }

  /** A file of the web page, never from outside its folder. Anything unknown gets the page itself. */
  private serveStatic(p: string, res: http.ServerResponse) {
    const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const full = path.resolve(STATIC, rel);
    const ok = full.startsWith(path.resolve(STATIC) + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile();
    const file = ok ? full : path.join(STATIC, 'index.html');
    if (path.basename(file) === 'index.html') {
      const html = fs.readFileSync(file, 'utf8').replace(/(src|href)="(app.js|styles.css)"/g, `$1="$2?v=${BUILD}"`);
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' ws: wss:; img-src 'self' data:" });
      res.end(html);
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
      // flags never change between builds; everything else is revalidated
      'cache-control': rel.startsWith('flags/') ? 'public, max-age=604800' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' ws: wss:; img-src 'self' data:",
    });
    fs.createReadStream(file).pipe(res);
  }
}
