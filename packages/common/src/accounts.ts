/**
 * File Name accounts.ts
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
 * Purpose : One password per callsign for all the apps, in one small database.
 *
 * Shared accounts: one password per callsign for FBB-NG, DXCluster-NG,
 * URONode-NG and Chat-NG on the same computer, and which of them each may
 * sign in to. The same file is in all four repos; keep them identical.
 *
 * It is a small SQLite file (e.g. /var/lib/packet-accounts/accounts.db) that
 * the apps open together. A password change in any app is a change in
 * all of them. Without a file set in the app's settings, each app keeps its
 * own passwords as before.
 *
 * Accounts are by base callsign (N0CALL, not N0CALL-7). Only sign-ins that use
 * a password (web pages, telnet where a password is asked) are limited by
 * `apps`; RF and NET/ROM logins go by callsign as always. Sysop rights stay
 * with each app.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { enabledApps } from './suite';

/** The apps an account can be used for. */
export type AppName = 'bbs' | 'cluster' | 'node' | 'chat';
export const APP_NAMES: AppName[] = ['bbs', 'cluster', 'node', 'chat'];
export const APP_LABELS: Record<AppName, string> = { bbs: 'BBS', cluster: 'DX cluster', node: 'Node', chat: 'Chat' };

/** One callsign with its password and the apps it may use. */
export interface Account {
  call: string;
  /** scrypt$salt$hash, or '' */
  password: string;
  mustChange: boolean;
  apps: AppName[];
  updated: number;
  updatedBy: string;
}

export const baseOf = (call: string) => String(call ?? '').trim().toUpperCase().replace(/-\d+$/, '');

/** The accounts database. All apps have it open at the same time; `app` is the one that asks. */
export class SharedAccounts {
  private db: DatabaseSync;

  /** Open the database and make its tables. */
  constructor(readonly file: string, readonly app: AppName) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec(`CREATE TABLE IF NOT EXISTS accounts (
      call TEXT PRIMARY KEY, password TEXT NOT NULL DEFAULT '', must_change INTEGER NOT NULL DEFAULT 0,
      apps TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL DEFAULT 0, updated_by TEXT NOT NULL DEFAULT '')`);
    // the web pages' addresses, for the switcher (set once, used by all)
    this.db.exec(`CREATE TABLE IF NOT EXISTS links (app TEXT PRIMARY KEY, url TEXT NOT NULL DEFAULT '')`);
    // one-time passes from one app's page to another's (only a hash is kept)
    this.db.exec(`CREATE TABLE IF NOT EXISTS handoff (token TEXT PRIMARY KEY, call TEXT NOT NULL, app TEXT NOT NULL, expires INTEGER NOT NULL)`);
  }

  /** The web address of each app, for the menu at the top left. */
  links(): Record<AppName, string> {
    const out = { bbs: '', cluster: '', node: '', chat: '' } as Record<AppName, string>;
    for (const r of this.db.prepare('SELECT app, url FROM links').all() as { app: AppName; url: string }[]) if (r.app in out) out[r.app] = r.url;
    return out;
  }

  /** Set those addresses. */
  setLinks(l: Partial<Record<AppName, string>>) {
    for (const a of APP_NAMES) {
      if (l[a] === undefined) continue;
      const url = String(l[a]).trim().replace(/\/+$/, '');
      if (url && !/^https?:\/\/[^\s/]+(:\d+)?$/i.test(url)) throw new Error(`${APP_LABELS[a]}: give the address like https://bbs.example.org or http://192.168.1.5:8088`);
      this.db.prepare('INSERT INTO links (app, url) VALUES (?, ?) ON CONFLICT(app) DO UPDATE SET url = excluded.url').run(a, url);
    }
  }

  /** A one-time pass for `call` to the `to` app's web page, good for a minute. */
  createHandoff(call: string, to: AppName): string {
    const tok = crypto.randomBytes(24).toString('base64url');
    this.db.prepare('DELETE FROM handoff WHERE expires < ?').run(Date.now());
    this.db.prepare('INSERT INTO handoff (token, call, app, expires) VALUES (?, ?, ?, ?)')
      .run(crypto.createHash('sha256').update(tok).digest('hex'), baseOf(call), to, Date.now() + 60_000);
    return tok;
  }

  /** Use a pass meant for this app: the call it was made for, or null. A pass works once. */
  takeHandoff(tok: string): string | null {
    const h = crypto.createHash('sha256').update(String(tok ?? '')).digest('hex');
    const r = this.db.prepare('SELECT call, app, expires FROM handoff WHERE token = ?').get(h) as { call: string; app: string; expires: number } | undefined;
    if (!r) return null;
    this.db.prepare('DELETE FROM handoff WHERE token = ?').run(h);
    if (r.app !== this.app || r.expires < Date.now() || !this.mayUse(r.call)) return null;
    return r.call;
  }

  /**
   * The switcher, for any signed-in user (not before a temporary password is changed):
   *   GET  /api/apps        → { enabled, current, apps: [{ app, label, url, allowed }] }
   *   POST /api/apps/go     { to } → { url } (the other page, with a one-time pass after #handoff=)
   */
  static userApi(shared: SharedAccounts | null, app: AppName, method: string, seg: string[], body: any, call: string): { code: number; body: unknown } {
    if (!shared) return { code: 200, body: { enabled: false, current: app, apps: [] } };
    const links = shared.links();
    const acct = shared.get(call);
    // apps switched off in Settings (packet-suite/setup.json next to the accounts folder) are not offered
    const on = enabledApps(path.join(path.dirname(path.dirname(path.resolve(shared.file))), 'packet-suite'));
    const offered = APP_NAMES.filter(a => a === app || !on || on.includes(a));
    if (method === 'GET') {
      return { code: 200, body: { enabled: true, current: app, apps: offered.map(a => ({ app: a, label: APP_LABELS[a], url: links[a], allowed: !!acct?.apps.includes(a) })) } };
    }
    if (method === 'POST' && seg[1] === 'go') {
      const to = String(body?.to) as AppName;
      if (!APP_NAMES.includes(to) || to === app) return { code: 400, body: { error: 'No such app.' } };
      if (!offered.includes(to)) return { code: 400, body: { error: `The ${APP_LABELS[to]} is switched off on this station (Settings → Station).` } };
      if (!acct?.apps.includes(to)) return { code: 403, body: { error: `Your account does not include the ${APP_LABELS[to]}.` } };
      if (!links[to]) return { code: 400, body: { error: `The ${APP_LABELS[to]}'s address is not set (Users → Shared accounts).` } };
      return { code: 200, body: { url: `${links[to]}/#handoff=${shared.createHandoff(call, to)}` } };
    }
    return { code: 405, body: { error: 'method not allowed' } };
  }

  close() { try { this.db.close(); } catch { /* closed */ } }

  /** A row of the database as an Account. */
  private row(r: any): Account {
    return {
      call: r.call, password: r.password, mustChange: !!r.must_change,
      apps: String(r.apps).split(',').filter((a): a is AppName => (APP_NAMES as string[]).includes(a)),
      updated: r.updated, updatedBy: r.updated_by,
    };
  }

  /** The account of a call; the SSID does not matter. */
  get(call: string): Account | undefined {
    const r = this.db.prepare('SELECT * FROM accounts WHERE call = ?').get(baseOf(call));
    return r ? this.row(r) : undefined;
  }

  /** All accounts. */
  list(): Account[] { return this.db.prepare('SELECT * FROM accounts ORDER BY call').all().map(r => this.row(r)); }

  /** May this call sign in to this app with a password? */
  mayUse(call: string, app: AppName = this.app): boolean { return !!this.get(call)?.apps.includes(app); }

  /** Write an account. */
  private save(a: Account) {
    this.db.prepare(`INSERT INTO accounts (call, password, must_change, apps, updated, updated_by) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(call) DO UPDATE SET password = excluded.password, must_change = excluded.must_change, apps = excluded.apps,
      updated = excluded.updated, updated_by = excluded.updated_by`)
      .run(a.call, a.password, a.mustChange ? 1 : 0, APP_NAMES.filter(x => a.apps.includes(x)).join(','), Date.now(), a.updatedBy);
  }

  /** Set (or with '' clear) the password. Setting one in an app also lets the call use that app (grant). */
  setPassword(call: string, hash: string, mustChange: boolean, by: string, grant = true) {
    const c = baseOf(call);
    const a = this.get(c) ?? { call: c, password: '', mustChange: false, apps: [], updated: 0, updatedBy: '' };
    const apps = hash && grant && !a.apps.includes(this.app) ? [...a.apps, this.app] : a.apps;
    this.save({ ...a, apps, password: hash, mustChange: hash ? mustChange : false, updatedBy: by });
  }

  /** Must they choose a new password at the next sign-in? */
  setMustChange(call: string, mustChange: boolean, by: string) {
    const a = this.get(call);
    if (a) this.save({ ...a, mustChange: a.password ? mustChange : false, updatedBy: by });
  }

  /** The app's sysop at start-up: make sure they may use this app. True when they already have a shared password. */
  ensureApp(call: string, by: string): boolean {
    const a = this.get(call);
    if (!a) return false;
    if (!a.apps.includes(this.app)) this.setApps(call, [...a.apps, this.app], by);
    return !!a.password;
  }

  /** Which apps this call may use. */
  setApps(call: string, apps: AppName[], by: string) {
    const c = baseOf(call);
    const a = this.get(c) ?? { call: c, password: '', mustChange: false, apps: [], updated: 0, updatedBy: '' };
    this.save({ ...a, apps: APP_NAMES.filter(x => apps.includes(x)), updatedBy: by });
  }

  /** Remove the account; the apps keep their own user. */
  delete(call: string) { this.db.prepare('DELETE FROM accounts WHERE call = ?').run(baseOf(call)); }

  /** For a password check: the shared hash when this app may be used, else '' (no password sign-in here). */
  passwordFor(call: string): { password: string; mustChange: boolean } {
    const a = this.get(call);
    return a && a.apps.includes(this.app) ? { password: a.password, mustChange: a.mustChange } : { password: '', mustChange: false };
  }

  /** What the web pages show (no hashes). */
  publicList() {
    return this.list().map(a => ({ call: a.call, apps: a.apps, hasPassword: !!a.password, mustChange: a.mustChange, updated: a.updated, updatedBy: a.updatedBy }));
  }

  /**
   * The /api/accounts calls, the same in every app (sysop only; the caller checks that).
   *   GET    /api/accounts               → { enabled, app, labels, accounts }
   *   POST   /api/accounts               { call, apps?, password?, clearPassword? }
   *   DELETE /api/accounts/<call>
   * hash: the app's own password hashing (scrypt, the same in all of them).
   */
  static api(shared: SharedAccounts | null, app: AppName, method: string, seg: string[], body: any, by: string, hash: (pw: string) => string): { code: number; body: unknown } {
    if (!shared) return { code: 200, body: { enabled: false, app, labels: APP_LABELS, accounts: [] } };
    if (method === 'GET') return { code: 200, body: { enabled: true, app, labels: APP_LABELS, file: shared.file, links: shared.links(), accounts: shared.publicList() } };
    if (method === 'POST' && seg[1] === 'links') {
      try { shared.setLinks(body?.links ?? {}); } catch (e) { return { code: 400, body: { error: (e as Error).message } }; }
      return { code: 200, body: { links: shared.links() } };
    }
    if (method === 'DELETE' && seg[1]) {
      if (baseOf(decodeURIComponent(seg[1])) === baseOf(by)) return { code: 400, body: { error: 'You cannot delete your own account.' } };
      shared.delete(decodeURIComponent(seg[1]));
      return { code: 200, body: { ok: true } };
    }
    if (method === 'POST') {
      const call = baseOf(body?.call);
      if (!/^[A-Z0-9]{3,7}$/.test(call) || !/\d/.test(call)) return { code: 400, body: { error: 'That is not a callsign.' } };
      if (Array.isArray(body.apps) && call === baseOf(by) && !body.apps.includes(app)) return { code: 400, body: { error: `You would lock yourself out of this ${APP_LABELS[app]}.` } };
      if (body.clearPassword) shared.setPassword(call, '', false, by, false);
      else if (body.password) {
        const pw = String(body.password);
        if (pw.length < 6) return { code: 400, body: { error: 'Passwords are at least 6 characters.' } };
        // someone else's password from the sysop is temporary: they choose their own at the next sign-in
        shared.setPassword(call, hash(pw), call !== baseOf(by), by, false);
      }
      if (Array.isArray(body.apps)) shared.setApps(call, body.apps, by);
      if (!shared.get(call)) shared.setApps(call, [], by);
      return { code: 200, body: shared.publicList().find(a => a.call === call) };
    }
    return { code: 405, body: { error: 'method not allowed' } };
  }
}
