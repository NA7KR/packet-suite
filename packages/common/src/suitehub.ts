/**
 * File Name suitehub.ts
 * NA7KR Packet Suite - Common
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
 * Part of : Shared code
 * Purpose : The server side of the Settings screen, and how the apps on one computer reach each other.
 *
 * The Settings screen's server side, the same in all four apps' web servers (sysop only):
 *
 *   GET  /api/suite                 the station, every app (on/off, running, its settings), the last apply result
 *   PUT  /api/suite/station         { station } → setup.json, then the apply step writes the apps' files,
 *                                   starts / stops apps and restarts the ones it changed
 *   ANY  /api/suite/to/<app>/<...>  forwarded to that app's own /api/<...> on this computer (its Save, Test, …)
 *
 * The apps trust each other on 127.0.0.1 with the suite key (packet-suite/suite.key): a forwarded request carries it
 * and the sysop's call; the app it reaches signs that call in only if it is a sysop there too (suiteCaller()).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { APPS, AppKey, Answers, PORT_KEYS, check, deriveAnswers, differences, normalize, OWNED, readStation, suiteDirFor, suiteKey, callOf, aliasOf } from './suite';

export const KEY_HEADER = 'x-packet-suite-key';
export const USER_HEADER = 'x-packet-suite-user';
/** each app's page-only header (its check against other sites' forms); the key already proves where this comes from */
const CSRF = { 'x-fbb': '1', 'x-uro': '1', 'x-dxc': '1', 'x-chat': '1' };
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;

/** The config API of each app (method used to save). */
const SAVE_METHOD: Record<AppKey, string> = { bbs: 'PUT', node: 'POST', cluster: 'PUT', chat: 'POST' };
/** the app's other setup pages, linked from its tab */
const MORE: Record<AppKey, [string, string][]> = {
  bbs: [['forward', 'Forwarding partners'], ['users', 'Users']],
  node: [['ports', 'Ports and AXUDP peers'], ['users', 'Users']],
  cluster: [['links', 'Partner links'], ['users', 'Users']],
  chat: [['links', 'Links & nodes'], ['users', 'Users']],
};

/**
 * A request from another app on this computer with the suite key: the call it acts for, or null.
 * The app still decides whether that call is a sysop here.
 */
export function suiteCaller(req: http.IncomingMessage, dataDir: string): string | null {
  const given = String(req.headers[KEY_HEADER] ?? '');
  if (!given) return null;
  if (!LOOPBACK.test(req.socket.remoteAddress ?? '')) return null;
  const key = suiteKey(suiteDirFor(dataDir));
  const a = Buffer.from(given), b = Buffer.from(key);
  if (!key || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const call = String(req.headers[USER_HEADER] ?? '').toUpperCase().replace(/-\d+$/, '');
  return /^[A-Z0-9]{3,7}$/.test(call) ? call : null;
}

/** One request for the Settings screen. */
export interface HubRequest {
  /** the signed-in sysop (base call) */
  call: string;
  method: string;
  /** path after /api/suite, e.g. '', '/station', '/to/bbs/config' */
  rest: string;
  query: string;
  req: http.IncomingMessage;
  res: http.ServerResponse;
}

/** What the apply step said the last time. */
export interface ApplyResult { at: number; ok: boolean; lines: string[]; by?: string }

/** The Settings screen of one app's console. The app checks that it is a sysop before it calls handle(). */
export class SuiteHub {
  readonly dir: string;
  /** how the apply step is started (tests replace it) */
  runApply: (by: string) => void;

  /** `self` = the app this runs in. */
  constructor(readonly dataDir: string, readonly self: AppKey) {
    this.dir = suiteDirFor(dataDir);
    this.runApply = by => this.startApply(by);
  }

  /** Is this app part of a suite (a station file next to its data folder)? */
  get inSuite() { return fs.existsSync(path.join(this.dir, 'setup.json')) || fs.existsSync(path.join(this.dir, 'suite.key')); }

  /** One request under /api/suite. */
  async handle(h: HubRequest): Promise<void> {
    const { method: m, rest } = h;
    try {
      if (rest === '' && m === 'GET') return this.json(h.res, 200, await this.overview(h));
      if (rest === '/station' && m === 'PUT') return this.json(h.res, ...await this.saveStation(h));
      const to = /^\/to\/(bbs|node|cluster|chat)(\/.*)$/.exec(rest);
      if (to) return await this.forward(h, to[1] as AppKey, to[2]);
      return this.json(h.res, 404, { error: 'not found' });
    } catch (e) {
      return this.json(h.res, 500, { error: (e as Error).message });
    }
  }

  // ---------------------------------------------------------------- overview

  /** Everything the screen shows: the station and each app with its settings. */
  private async overview(h: HubRequest) {
    const call = h.call;
    const file = readStation(this.dir);
    const key = suiteKey(this.dir);
    // each app's settings through its own API; the ones that are off or not answering have none
    const station0 = file ?? normalize({ call: '' });
    const fetched = await Promise.all(APPS.map(async x => {
      const r = await this.call(station0, x.key, 'GET', '/config', undefined, call, h).catch(e => ({ code: 0, body: { error: (e as Error).message } }));
      return [x.key, r] as const;
    }));
    const configs: Partial<Record<AppKey, any>> = {};
    for (const [k, r] of fetched) if (r.code === 200) configs[k] = r.body;
    // no station file yet (set up by hand, or before this screen): the station as the apps' files have it
    const station = file ?? deriveAnswers(configs);
    if (!file && !configs[this.self]) configs[this.self] = undefined;
    const apps = APPS.map(x => {
      const r = fetched.find(f => f[0] === x.key)![1];
      const cfg = configs[x.key] ?? null;
      return {
        key: x.key, name: x.name, label: x.label,
        on: station.apps.includes(x.key),
        running: r.code === 200,
        error: r.code === 200 ? '' : String((r.body as any)?.error ?? `HTTP ${r.code}`),
        call: callOf(station, x.key), alias: aliasOf(station, x.key),
        telnetPort: station.ports[PORT_KEYS[x.key].telnet], webPort: station.ports[PORT_KEYS[x.key].web],
        saveMethod: SAVE_METHOD[x.key],
        more: MORE[x.key],
        config: cfg,
        differences: cfg ? differences(cfg, station, x.key) : [],
      };
    });
    const { applied: _a, ...shown } = station;
    void _a;
    return {
      self: this.self, stationFile: !!file, hasKey: !!key, platform: process.platform,
      station: shown, owned: OWNED, apps, apply: this.applyResult(), applyPending: fs.existsSync(path.join(this.dir, 'apply.request')),
    };
  }

  // ---------------------------------------------------------------- station → setup.json → apply

  /** Save the station and let the apply step do the rest. What was applied before is kept, so only changes are written. */
  private async saveStation(h: HubRequest): Promise<[number, unknown]> {
    const body = await readBody(h.req);
    const next = normalize(body?.station ?? {});
    const problems = check(next);
    if (problems.length) return [400, { error: problems.join('; ') }];
    const prev = readStation(this.dir);
    let applied = prev?.applied ?? null;
    if (!applied) {
      // first save on a station without a (new-style) file: what the files hold now counts as applied, so only the
      // sysop's changes are written
      const configs: Partial<Record<AppKey, any>> = {};
      for (const x of APPS) {
        const r = await this.call(prev ?? next, x.key, 'GET', '/config', undefined, h.call, h).catch(() => null);
        if (r?.code === 200) configs[x.key] = r.body;
      }
      const { applied: _x, ...was } = deriveAnswers(configs, prev, prev?.apps ?? APPS.map(x => x.key).filter(k => configs[k]));
      applied = was;
    }
    const out = { ...next, applied };
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, 'setup.json');
    // not copyFileSync: the .bak may belong to another app's user (whoever saved last), and copying the mode onto it
    // fails (EPERM); a new file renamed over it works for any app in group packet
    if (fs.existsSync(file)) writeShared(file + '.bak', fs.readFileSync(file, 'utf8'));
    writeShared(file, JSON.stringify(out, null, 2) + '\n');
    this.runApply(h.call);
    return [200, { ok: true, applying: true }];
  }

  /** What the apply step said the last time, or null. */
  applyResult(): ApplyResult | null {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, 'apply-result.json'), 'utf8')); } catch { return null; }
  }

  /**
   * Linux: the consoles don't run as root, so they leave apply.request and systemd's packet-suite-apply.path runs
   * the apply step as root. Windows: the apps already run as SYSTEM and start it themselves.
   */
  private startApply(by: string) {
    const req = path.join(this.dir, 'apply.request');
    writeShared(req, JSON.stringify({ by, at: Date.now() }) + '\n');
    if (process.env.PACKET_SUITE_NO_APPLY === '1') return; // tests: leave the request only
    if (process.platform === 'win32') {
      // the installer's on-demand task runs it as SYSTEM in its own job, so stopping or restarting this app
      // (which the apply step may do) doesn't stop the apply step half way
      try { execFileSync('schtasks', ['/run', '/tn', '\\PacketSuite\\packet-suite-apply'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 }); return; } catch { /* no task: a copy run by hand */ }
      // the suite's top folder holds packages/setup (this file may be in packages/common or a node_modules copy of it)
      let applyJs = '';
      for (let d = __dirname; !applyJs && path.dirname(d) !== d; d = path.dirname(d)) {
        const f = path.join(d, 'packages', 'setup', 'dist', 'apply.js');
        if (fs.existsSync(f)) applyJs = f;
      }
      if (!applyJs) return;
      const child = spawn(process.execPath, [applyJs, '--data-root', path.dirname(this.dir)], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
    }
  }

  // ---------------------------------------------------------------- forwarding to an app

  /**
   * Where and how to reach an app: this app itself with the sysop's own sign-in (works with no suite at all, e.g. an
   * app running on its own), the others on 127.0.0.1 with the suite key. null = no way (no key yet).
   */
  private route(a: Answers, to: AppKey, user: string, h?: HubRequest): { host: string; port: number; headers: Record<string, string> } | null {
    if (to === this.self && h?.req.socket.localPort) {
      const host = String(h.req.socket.localAddress ?? '127.0.0.1').replace(/^::ffff:/, '');
      return { host, port: h.req.socket.localPort, headers: { ...CSRF, cookie: String(h.req.headers.cookie ?? '') } };
    }
    const key = suiteKey(this.dir);
    if (!key) return null;
    return { host: '127.0.0.1', port: a.ports[PORT_KEYS[to].web], headers: { ...CSRF, [KEY_HEADER]: key, [USER_HEADER]: user } };
  }

  /** Call an app's own API on this computer as `call`. */
  call(a: Answers, to: AppKey, method: string, apiPath: string, body: unknown, call: string, h?: HubRequest): Promise<{ code: number; body: any }> {
    return new Promise((resolve, reject) => {
      const t = this.route(a, to, call, h);
      if (!t) { reject(new Error('no suite key on this computer')); return; }
      const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const r = http.request({
        host: t.host, port: t.port, method, path: `/api${apiPath}`, timeout: 4000,
        headers: { ...t.headers, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
      }, res => {
        const chunks: Buffer[] = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const s = Buffer.concat(chunks).toString('utf8');
          let parsed: any = s;
          try { parsed = s ? JSON.parse(s) : {}; } catch { /* not JSON */ }
          resolve({ code: res.statusCode ?? 0, body: parsed });
        });
      });
      r.on('timeout', () => r.destroy(new Error('not answering')));
      r.on('error', e => reject(new Error((e as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? 'not running' : e.message)));
      r.end(data);
    });
  }

  /** Pass a request on to an app, and its answer back. */
  private async forward(h: HubRequest, to: AppKey, apiPath: string) {
    const station = readStation(this.dir) ?? normalize({ call: '' });
    const t = this.route(station, to, h.call, h);
    if (!t) return this.json(h.res, 503, { error: 'This computer has no suite key yet (reinstall, or run: packet-suite-setup --apply).' });
    const raw = h.method === 'GET' || h.method === 'HEAD' ? undefined : await readRaw(h.req);
    await new Promise<void>(resolve => {
      const r = http.request({
        host: t.host, port: t.port, method: h.method, path: `/api${apiPath}${h.query}`, timeout: 60_000,
        headers: { ...t.headers, ...(raw ? { 'content-type': String(h.req.headers['content-type'] ?? 'application/json'), 'content-length': raw.length } : {}) },
      }, res => {
        h.res.writeHead(res.statusCode ?? 502, { 'content-type': String(res.headers['content-type'] ?? 'application/json'), 'cache-control': 'no-store' });
        res.pipe(h.res);
        res.on('end', () => resolve());
      });
      r.on('timeout', () => r.destroy(new Error('not answering')));
      r.on('error', e => {
        if (!h.res.headersSent) this.json(h.res, 502, { error: `${APPS.find(x => x.key === to)!.label}: ${(e as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? 'not running' : e.message}` });
        resolve();
      });
      r.end(raw);
    });
  }

  /** Answer with JSON. */
  private json(res: http.ServerResponse, code: number, body: unknown) {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }
}

/** The body of a request; refused above `max` bytes. */
async function readRaw(req: http.IncomingMessage, max = 5_000_000): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > max) throw new Error('request too large'); chunks.push(c as Buffer); }
  return Buffer.concat(chunks);
}
async function readBody(req: http.IncomingMessage): Promise<any> { const s = (await readRaw(req, 1_000_000)).toString('utf8'); return s ? JSON.parse(s) : {}; }

/** a file in packet-suite/ the other apps (group packet) can read and write too */
export function writeShared(file: string, text: string) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: 0o660 });
  try { fs.chmodSync(tmp, 0o660); } catch { /* Windows */ }
  fs.renameSync(tmp, file);
}
