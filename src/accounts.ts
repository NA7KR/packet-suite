/*
 * Shared accounts: one password per callsign for FBB-NG, DXCluster-NG and
 * URONode-NG on the same computer, and which of them each may sign in to.
 * The same file is in all three repos; keep them identical.
 *
 * It is a small SQLite file (e.g. /var/lib/packet-accounts/accounts.db) that
 * the three apps open together. A password change in any app is a change in
 * all of them. Without a file set in the app's settings, each app keeps its
 * own passwords as before.
 *
 * Accounts are by base callsign (N0CALL, not N0CALL-7). Only sign-ins that use
 * a password (web pages, telnet where a password is asked) are limited by
 * `apps`; RF and NET/ROM logins go by callsign as always. Sysop rights stay
 * with each app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type AppName = 'bbs' | 'cluster' | 'node';
export const APP_NAMES: AppName[] = ['bbs', 'cluster', 'node'];
export const APP_LABELS: Record<AppName, string> = { bbs: 'BBS', cluster: 'DX cluster', node: 'Node' };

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

export class SharedAccounts {
  private db: DatabaseSync;

  constructor(readonly file: string, readonly app: AppName) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec(`CREATE TABLE IF NOT EXISTS accounts (
      call TEXT PRIMARY KEY, password TEXT NOT NULL DEFAULT '', must_change INTEGER NOT NULL DEFAULT 0,
      apps TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL DEFAULT 0, updated_by TEXT NOT NULL DEFAULT '')`);
  }

  close() { try { this.db.close(); } catch { /* closed */ } }

  private row(r: any): Account {
    return {
      call: r.call, password: r.password, mustChange: !!r.must_change,
      apps: String(r.apps).split(',').filter((a): a is AppName => (APP_NAMES as string[]).includes(a)),
      updated: r.updated, updatedBy: r.updated_by,
    };
  }

  get(call: string): Account | undefined {
    const r = this.db.prepare('SELECT * FROM accounts WHERE call = ?').get(baseOf(call));
    return r ? this.row(r) : undefined;
  }

  list(): Account[] { return this.db.prepare('SELECT * FROM accounts ORDER BY call').all().map(r => this.row(r)); }

  /** May this call sign in to this app with a password? */
  mayUse(call: string, app: AppName = this.app): boolean { return !!this.get(call)?.apps.includes(app); }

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

  setApps(call: string, apps: AppName[], by: string) {
    const c = baseOf(call);
    const a = this.get(c) ?? { call: c, password: '', mustChange: false, apps: [], updated: 0, updatedBy: '' };
    this.save({ ...a, apps: APP_NAMES.filter(x => apps.includes(x)), updatedBy: by });
  }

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
   * hash: the app's own password hashing (scrypt, the same in all three).
   */
  static api(shared: SharedAccounts | null, app: AppName, method: string, seg: string[], body: any, by: string, hash: (pw: string) => string): { code: number; body: unknown } {
    if (!shared) return { code: 200, body: { enabled: false, app, labels: APP_LABELS, accounts: [] } };
    if (method === 'GET') return { code: 200, body: { enabled: true, app, labels: APP_LABELS, file: shared.file, accounts: shared.publicList() } };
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
