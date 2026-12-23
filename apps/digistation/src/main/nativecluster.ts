/**
 * File Name nativecluster.ts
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
 * Part of : Main process – DX cluster
 * Purpose : The telnet link, spots and watch list behind DigiStation's own cluster window.
 *
 * DigiStation's own DX cluster window, for any cluster with a telnet port (DXSpider, AR-Cluster,
 * CC Cluster, DXCluster-NG). The main process keeps the telnet link, the spots and the watch list;
 * the window (renderer/cluster.ts) shows them.
 *
 * Watch list sync: with a DXCluster-NG web address on the connection, the list here and the list on
 * the cluster are kept the same both ways. Each sync compares both with the list as it was after
 * the last sync, so it can tell "added here" from "deleted there" (and the other way round); an
 * entry changed on both sides keeps this side's change if it is newer than the last sync.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app, ipcMain, Notification } from 'electron';
import type { Profile } from '../shared/types';
import { getSettings, profileSecret, dirs } from './settings';
import { clusterOrigin, clusterSignIn } from './clusterwin';
import { parseSpotLine, enrich, countries, spotCountries, cleanWatch, Spot, Watch } from './dxc/spots';

const MAX_SPOTS = 1000;
const MAX_TEXT = 200_000;
export const WATCH_FORMAT = 'dxcluster-ng-watch-list';

// ---------------------------------------------------------------- watch list on disk

/** How the last watch list sync went. */
interface SyncState { at: number; ok: boolean; error?: string; server?: string; changes?: string }

/** The watch list's file. `synced` is what both sides had after the last sync. */
interface WatchFile { watches: Watch[]; synced: string[]; lastSync?: SyncState }

const keyOf = (w: { kind: string; value: string }) => `${w.kind}:${w.value.toUpperCase()}`;

/** The watch list of one cluster connection, on disk. */
export class WatchStore {
  data: WatchFile = { watches: [], synced: [] };
  constructor(private file: string) {
    try { this.data = { watches: [], synced: [], ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* new */ }
  }
  /** Writes the file in one step (written beside it, then renamed). */
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 1));
    fs.renameSync(this.file + '.tmp', this.file);
  }
  /** The entries. */
  get list() { return this.data.watches; }

  /** Adds an entry, or changes the one for the same country or call. Throws on a bad one, and at 100. */
  add(b: Record<string, unknown>): Watch {
    const c = cleanWatch(b);
    if ('error' in c) throw new Error(c.error);
    const have = this.list.find(w => keyOf(w) === keyOf(c));
    if (have) { Object.assign(have, c, { changed: Date.now() }); this.save(); return have; }
    if (this.list.length >= 100) throw new Error('That is 100 watches already.');
    const w: Watch = { id: randomUUID(), ...c, changed: Date.now() };
    this.list.push(w);
    this.save();
    return w;
  }
  /** Changes an entry. */
  update(id: string, f: Partial<Pick<Watch, 'bands' | 'modes' | 'email' | 'push' | 'active'>>) {
    const w = this.list.find(x => x.id === id);
    if (!w) throw new Error('No such watch.');
    const c = cleanWatch({ ...w, ...f });
    if ('error' in c) throw new Error(c.error);
    Object.assign(w, c, { changed: Date.now() });
    this.save();
  }
  /** Deletes an entry; the next sync deletes it on the cluster too. */
  remove(id: string) {
    this.data.watches = this.list.filter(w => w.id !== id);
    this.save();
  }
  /** Entries from a file (ours, DXCluster-NG's export, or a CSV turned into objects by the window). */
  import(items: unknown[]): { added: number; updated: number; skipped: { value: string; error: string }[] } {
    let added = 0, updated = 0;
    const skipped: { value: string; error: string }[] = [];
    for (const it of items.slice(0, 500)) {
      const c = cleanWatch((it ?? {}) as Record<string, unknown>);
      if ('error' in c) { skipped.push({ value: String((it as any)?.value ?? ''), error: c.error }); continue; }
      const have = this.list.find(w => keyOf(w) === keyOf(c));
      if (have) { Object.assign(have, c, { changed: Date.now() }); updated++; continue; }
      if (this.list.length >= 100) { skipped.push({ value: c.value, error: 'That is 100 watches already.' }); continue; }
      this.list.push({ id: randomUUID(), ...c, changed: Date.now() });
      added++;
    }
    this.save();
    return { added, updated, skipped };
  }
  /** The same file DXCluster-NG's Export makes. */
  export(owner: string) {
    return JSON.stringify({
      format: WATCH_FORMAT, version: 1, owner, exported: new Date().toISOString(),
      watches: this.list.map(({ kind, value, bands, modes, email, push, active }) => ({ kind, value, bands, modes, email, push, active })),
    }, null, 1);
  }
}

// ---------------------------------------------------------------- sync with a DXCluster-NG

/** An entry as DXCluster-NG's web API sends it. */
interface ServerWatch { id: number; kind: 'country' | 'call'; value: string; bands: string; modes: string; email: number; push: number; active: number }

/** The web API of one DXCluster-NG. */
export class WatchSync {
  private cookie = '';
  constructor(private origin: URL, private call: string, private password: string) {}

  /** One request, signed in when needed; signs in again once when the session has ended. */
  private async api<T>(method: string, p: string, body?: unknown, again = true): Promise<T> {
    if (!this.cookie) this.cookie = await clusterSignIn(this.origin, this.call, this.password);
    const r = await fetch(new URL(p, this.origin), {
      method,
      headers: {
        cookie: `dxcsess=${this.cookie}`, 'x-dxc': '1', origin: this.origin.origin, 'content-type': 'application/json',
        'user-agent': `DigiStation/${app.getVersion()}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 401 && again) { this.cookie = ''; return this.api(method, p, body, false); }
    const j = await r.json().catch(() => ({})) as T & { error?: string };
    if (!r.ok) throw new Error((j as { error?: string }).error || `${method} ${p}: ${r.status}`);
    return j;
  }

  /** One two-way sync; returns what changed, for the window's status line. */
  async run(store: WatchStore): Promise<string> {
    const last = store.data.lastSync?.ok ? store.data.lastSync.at : 0;
    const prev = new Set(store.data.synced);
    const server = await this.api<ServerWatch[]>('GET', '/api/watch');
    const S = new Map(server.map(w => [keyOf(w), w]));
    const L = new Map(store.list.map(w => [keyOf(w), w]));
    const toServer = (w: Watch) => ({ kind: w.kind, value: w.value, bands: w.bands, modes: w.modes, email: w.email, push: w.push, active: w.active });
    const fromServer = (s: ServerWatch, id: string = randomUUID()): Watch => ({
      id, kind: s.kind, value: s.value, bands: s.bands ? s.bands.split(',') : [], modes: s.modes ? s.modes.split(',') : [],
      email: !!s.email, push: !!s.push, active: !!s.active, changed: last,
    });
    const n = { pulled: 0, pushed: 0, removedHere: 0, removedThere: 0 };
    const upload: Watch[] = [];
    for (const [k, s] of S) {
      if (L.has(k)) continue;
      if (prev.has(k)) { await this.api('DELETE', `/api/watch/${s.id}`); n.removedThere++; }  // deleted here
      else { store.list.push(fromServer(s)); n.pulled++; }                                     // added there
    }
    for (const [k, w] of L) {
      const s = S.get(k);
      if (!s) {
        if (prev.has(k)) { store.data.watches = store.list.filter(x => x !== w); n.removedHere++; } // deleted there
        else upload.push(w);                                                                         // added here
        continue;
      }
      const same = s.bands === w.bands.join(',') && s.modes === w.modes.join(',') && !!s.email === w.email && !!s.push === w.push && !!s.active === w.active;
      if (same) continue;
      if (w.changed > last) { await this.api('POST', '/api/watch/import', { watches: [toServer(w)] }); n.pushed++; }
      else { Object.assign(w, fromServer(s, w.id)); n.pulled++; }
    }
    if (upload.length) {
      const r = await this.api<{ added: number; updated: number }>('POST', '/api/watch/import', { watches: upload.map(toServer) });
      n.pushed += r.added + r.updated;
    }
    const after = await this.api<ServerWatch[]>('GET', '/api/watch');
    store.data.synced = after.map(keyOf);
    store.data.lastSync = { at: Date.now(), ok: true, server: this.origin.host };
    store.save();
    const parts = [n.pulled && `${n.pulled} from the cluster`, n.pushed && `${n.pushed} to the cluster`,
      n.removedHere && `${n.removedHere} removed here`, n.removedThere && `${n.removedThere} removed there`].filter(Boolean);
    return parts.length ? parts.join(', ') : 'no changes';
  }
}

// ---------------------------------------------------------------- the telnet link

/** The telnet link's state. */
export type LinkState = 'connecting' | 'connected' | 'closed';
/** What the window is told. */
export type NativeEvent =
  | { type: 'state'; state: LinkState; detail?: string }
  | { type: 'spot'; spot: Spot; live: boolean }
  | { type: 'text'; text: string }
  | { type: 'watch'; watches: Watch[]; sync?: SyncState }
  | { type: 'respot' };

/** One cluster: its link, its spots and its watch list. It runs while the window is open. */
export class NativeCluster extends EventEmitter {
  spots: Spot[] = [];
  text = '';
  state: LinkState = 'closed';
  detail = '';
  readonly store: WatchStore;
  private sock: net.Socket | null = null;
  private line = '';
  private loggedIn = false;
  private sentPass = false;
  private askedHistory = false;
  private stopped = false;
  private retry = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private syncing = false;
  private seen = new Set<string>();

  /** Connects only at start. */
  constructor(private p: Profile) {
    super();
    this.store = new WatchStore(path.join(dirs.data(), 'Cluster', `${p.id.replace(/[^\w-]/g, '_')}-watch.json`));
  }

  /** The call to log in with: the connection's, or the user's own. */
  private get call() { return (this.p.loginUser || getSettings().mycall || '').trim().toUpperCase(); }
  /** Tells the window. */
  private ev(e: NativeEvent) { this.emit('event', e); }
  /** Notes the link's state and tells the window. */
  private setState(state: LinkState, detail = '') { this.state = state; this.detail = detail; this.ev({ type: 'state', state, detail }); }

  /** Connects, and with a web address syncs the watch list now and every minute. */
  start() {
    this.stopped = false;
    this.connect();
    if (clusterOrigin(this.p.webUrl)) {
      void this.sync();
      this.syncTimer = setInterval(() => void this.sync(), 60_000);
    }
  }

  /** Connects by telnet; when the link ends it tries again. */
  private connect() {
    if (this.stopped) return;
    if (!this.call) { this.setState('closed', 'Set your callsign in Settings (or on the connection).'); return; }
    this.loggedIn = false; this.sentPass = false; this.askedHistory = false; this.line = '';
    this.setState('connecting', `${this.p.host}:${this.p.port || 7300}`);
    const s = net.connect({ host: this.p.host || '127.0.0.1', port: this.p.port || 7300 });
    this.sock = s;
    s.setKeepAlive(true, 60_000);
    s.on('connect', () => { this.retry = 0; this.setState('connected', `${this.p.host}:${this.p.port || 7300}`); });
    s.on('data', d => this.onData(d.toString('latin1')));
    s.on('error', e => { this.detail = e.message; });
    s.on('close', () => {
      if (this.sock !== s) return;
      this.sock = null;
      this.setState('closed', this.detail || 'connection closed');
      if (this.stopped) return;
      const wait = Math.min(120_000, 5_000 * 2 ** Math.min(this.retry++, 5));
      this.retryTimer = setTimeout(() => this.connect(), wait);
    });
  }

  /** Sends a line. Line ends inside it become spaces, so one line can never be two commands. */
  private write(line: string) { this.sock?.write(line.replace(/[\r\n]+/g, ' ') + '\r\n', 'latin1'); }

  /** A line the user typed. */
  send(line: string) {
    if (!this.sock) throw new Error('Not connected to the cluster');
    this.addText(line + '\n');
    this.write(line);
  }

  /** Adds to the console text, of which only the last part is kept. */
  private addText(t: string) {
    this.text = (this.text + t).slice(-MAX_TEXT);
    this.ev({ type: 'text', text: t });
  }

  /** Text from the cluster: shown, cut into lines, and prompts answered (call, password). */
  private onData(chunk: string) {
    const clean = chunk.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
    this.addText(clean);
    this.line += clean;
    const parts = this.line.split('\n');
    this.line = parts.pop() ?? '';
    for (const l of parts) this.onLine(l);
    // prompts come without a line end
    const tail = this.line.trim();
    if (!this.loggedIn && /(login|call\s*sign|your\s+call|call)\s*[:>]?\s*$/i.test(tail) && tail.length < 80) {
      this.line = ''; this.write(this.call); this.loggedIn = true;
      setTimeout(() => { if (this.loggedIn && this.sock) this.askHistory(); }, 4000);
    } else if (/password\s*:?\s*$/i.test(tail) && !this.sentPass) {
      this.line = ''; this.sentPass = true;
      const pw = profileSecret(this.p.id);
      if (pw) this.write(pw); else this.addText('\n(The cluster asks for a password: add it to the connection.)\n');
    } else if (this.loggedIn && !this.askedHistory && /[>#]\s*$/.test(tail)) {
      this.askHistory();
    }
  }

  /** Asks once for the last spots, so the window is not empty. */
  private askHistory() {
    if (this.askedHistory) return;
    this.askedHistory = true;
    setTimeout(() => this.sock && this.write('sh/dx 50'), 300);
  }

  /** A line: if it is a spot not seen yet, it goes into the list and against the watch list. */
  private onLine(l: string) {
    if (!this.loggedIn && /^\s*(login|call)/i.test(l)) return;
    if (this.loggedIn && !this.askedHistory && /^DX de /i.test(l)) this.askHistory();
    const r = parseSpotLine(l);
    if (!r) return;
    const k = `${r.call}|${r.freq.toFixed(1)}|${Math.floor(r.time / 60_000)}`;
    if (this.seen.has(k)) return;
    this.seen.add(k);
    if (this.seen.size > 5000) this.seen = new Set([...this.seen].slice(-3000));
    const spot = enrich(r, this.store.list);
    const live = /^DX de /i.test(l.trim());
    this.spots.push(spot);
    this.spots.sort((a, b) => b.time - a.time);
    if (this.spots.length > MAX_SPOTS) this.spots.length = MAX_SPOTS;
    this.ev({ type: 'spot', spot, live });
    if (live && spot.hits.length && Notification.isSupported()) {
      new Notification({ title: `★ ${spot.call} ${spot.freq.toFixed(1)} ${spot.mode || spot.band}`, body: `${spot.country}${spot.comment ? ' · ' + spot.comment : ''} (de ${spot.spotter})`, silent: false }).show();
    }
  }

  /** The watch list changed: mark the spots again and tell the window. */
  watchChanged(sync = true) {
    this.spots = this.spots.map(s => enrich(s, this.store.list));
    this.ev({ type: 'watch', watches: this.store.list, sync: this.store.data.lastSync });
    this.ev({ type: 'respot' });
    if (sync && clusterOrigin(this.p.webUrl)) void this.sync();
  }

  /** Makes the two watch lists the same; see the top of this file for how. */
  async sync(): Promise<void> {
    const origin = clusterOrigin(this.p.webUrl);
    if (!origin || this.syncing) return;
    const pass = profileSecret(this.p.id);
    if (!this.call || !pass) {
      this.store.data.lastSync = { at: Date.now(), ok: false, error: 'Add your cluster password to the connection to share the watch list.', server: origin.host };
      this.ev({ type: 'watch', watches: this.store.list, sync: this.store.data.lastSync });
      return;
    }
    this.syncing = true;
    try {
      const changes = await new WatchSync(origin, this.call, pass).run(this.store);
      this.store.data.lastSync = { ...this.store.data.lastSync!, changes };
      this.watchChanged(false);
    } catch (e) {
      const ok = this.store.data.lastSync;
      this.store.data.lastSync = { at: ok?.at ?? 0, ok: false, error: (e as Error).message, server: origin.host };
      this.ev({ type: 'watch', watches: this.store.list, sync: this.store.data.lastSync });
    } finally {
      this.syncing = false;
    }
  }

  /** Connects afresh at once. */
  reconnect() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const s = this.sock; this.sock = null; s?.destroy();
    this.retry = 0;
    this.connect();
  }

  /** Says goodbye and closes; nothing starts again by itself. */
  stop() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    const s = this.sock; this.sock = null;
    if (s) { try { s.write('bye\r\n'); } catch { /* closed */ } s.destroy(); }
  }
}

// ---------------------------------------------------------------- the window's side (IPC)

/** What this needs from the cluster windows (clusterwin.ts). */
export interface NativeWindows {
  profileOf(sender: Electron.WebContents): string | null;
  send(profileId: string, channel: string, data: unknown): void;
}

/** Answers the windows' requests. Each window reaches only its own connection. */
export function setupNativeClusters(wins: NativeWindows, tune: (req: { freqKHz: number; mode?: string; call?: string }) => Promise<unknown>) {
  const links = new Map<string, NativeCluster>();
  /** The cluster of the window that asks, connected when it is the first time. */
  const linkFor = (e: Electron.IpcMainInvokeEvent): NativeCluster => {
    const id = wins.profileOf(e.sender);
    if (!id) throw new Error('not a DX cluster window');
    let c = links.get(id);
    if (!c) {
      const p = getSettings().profiles.find(x => x.id === id && x.kind === 'dxcluster');
      if (!p) throw new Error('No such DX cluster connection');
      c = new NativeCluster(p);
      c.on('event', ev => wins.send(id, 'dxn:event', ev));
      links.set(id, c);
      c.start();
    }
    return c;
  };
  const owner = () => getSettings().mycall || 'N0CALL';

  ipcMain.handle('dxn:hello', e => {
    const c = linkFor(e);
    const p = getSettings().profiles.find(x => x.id === wins.profileOf(e.sender));
    return {
      name: p?.name ?? 'DX cluster', host: `${p?.host}:${p?.port || 7300}`, webUrl: clusterOrigin(p?.webUrl)?.href ?? '',
      state: c.state, detail: c.detail, spots: c.spots, text: c.text, watches: c.store.list, sync: c.store.data.lastSync,
      countries: countries(), spotCountries: spotCountries(),
    };
  });
  ipcMain.handle('dxn:send', (e, line: string) => linkFor(e).send(String(line).slice(0, 250)));
  ipcMain.handle('dxn:reconnect', e => linkFor(e).reconnect());
  ipcMain.handle('dxn:tune', (e, req) => { linkFor(e); return tune(req); });
  ipcMain.handle('dxn:watch:add', (e, w) => { const c = linkFor(e); const r = c.store.add(w); c.watchChanged(); return r; });
  ipcMain.handle('dxn:watch:update', (e, id: string, f) => { const c = linkFor(e); c.store.update(String(id), f); c.watchChanged(); });
  ipcMain.handle('dxn:watch:delete', (e, id: string) => { const c = linkFor(e); c.store.remove(String(id)); c.watchChanged(); });
  ipcMain.handle('dxn:watch:import', (e, items: unknown[]) => {
    const c = linkFor(e);
    const r = c.store.import(Array.isArray(items) ? items : []);
    c.watchChanged();
    return r;
  });
  ipcMain.handle('dxn:watch:export', e => linkFor(e).store.export(owner()));
  ipcMain.handle('dxn:sync', async e => { const c = linkFor(e); await c.sync(); return c.store.data.lastSync; });

  return {
    /** the window closed: drop its link */
    closed(profileId: string) { const c = links.get(profileId); if (c) { c.stop(); links.delete(profileId); } },
    stopAll() { for (const c of links.values()) c.stop(); links.clear(); },
  };
}
