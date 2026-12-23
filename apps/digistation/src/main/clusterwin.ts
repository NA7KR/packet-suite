/**
 * File Name clusterwin.ts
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
 * Purpose : The DX cluster windows.
 *
 * DX cluster windows: each DX cluster connection opens in a window of its own, meant to live on
 * another monitor. It comes back where it was (monitor, size, maximised / full screen).
 *
 *   console  a DXCluster-NG's own web console, signed in with the connection's call and password.
 *            Clicking a spot's frequency tunes the radio (window.digistation.tune from the preload).
 *   native   DigiStation's own cluster window, for any cluster's telnet port (nativecluster.ts).
 */
import { app, BrowserWindow, ipcMain, screen, session } from 'electron';
import { openLink } from './links';
import path from 'node:path';
import type { Profile, WindowBounds } from '../shared/types';
import { getSettings, profileSecret, setWindowBounds } from './settings';

/** What the cluster windows need from the rest of DigiStation (main.ts passes it in). */
export interface ClusterHost {
  tune(req: { freqKHz: number; mode?: string; call?: string }): Promise<{ ok: boolean; error?: string; note?: string }>;
  /** the native window's page and its preload */
  nativePage: string;
  nativePreload: string;
  /** a cluster window closed */
  closed?(profileId: string): void;
}

const windows = new Map<string, BrowserWindow>();

/** A remembered place that is still on a connected monitor, else a default one. */
function placeFor(key: string): { bounds: Partial<WindowBounds>; maximized?: boolean; fullScreen?: boolean } {
  const b = getSettings().windowBounds?.[key];
  if (b) {
    const visible = screen.getAllDisplays().some(d => {
      const a = d.workArea;
      return b.x + 80 < a.x + a.width && b.x + b.width - 80 > a.x && b.y + 40 < a.y + a.height && b.y >= a.y - 40;
    });
    if (visible) return { bounds: { x: b.x, y: b.y, width: b.width, height: b.height }, maximized: b.maximized, fullScreen: b.fullScreen };
  }
  // first time: the biggest monitor that isn't the main window's, else the primary one
  const main = BrowserWindow.getAllWindows().find(w => !windows.has(String((w as any).__dxcKey)) && w.isVisible());
  const mainDisplay = main ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay();
  const other = screen.getAllDisplays().filter(d => d.id !== mainDisplay.id).sort((a, c) => c.workArea.width * c.workArea.height - a.workArea.width * a.workArea.height)[0];
  const a = (other ?? screen.getPrimaryDisplay()).workArea;
  const width = Math.min(1280, a.width), height = Math.min(860, a.height);
  return { bounds: { x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2), width, height } };
}

/** Keeps a window's place and size in the settings while the user moves it. */
function remember(key: string, w: BrowserWindow) {
  let t: NodeJS.Timeout | null = null;
  /** Writes the window's place; called a moment after the last move. */
  const save = () => {
    if (w.isDestroyed()) return;
    const maximized = w.isMaximized(), fullScreen = w.isFullScreen();
    // keep the normal-size place, so un-maximising goes back to it
    const n = maximized || fullScreen ? w.getNormalBounds() : w.getBounds();
    setWindowBounds(key, { x: n.x, y: n.y, width: n.width, height: n.height, maximized, fullScreen });
  };
  const soon = () => { if (t) clearTimeout(t); t = setTimeout(save, 600); };
  w.on('move', soon); w.on('resize', soon);
  w.on('maximize', soon); w.on('unmaximize', soon);
  w.on('enter-full-screen', soon); w.on('leave-full-screen', soon);
  w.on('close', () => { if (t) clearTimeout(t); save(); });
}

/** Normalised https://host[:port]/ of a cluster's web address, or null. */
export function clusterOrigin(webUrl: string | undefined): URL | null {
  if (!webUrl) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(webUrl.trim()) ? webUrl.trim() : `https://${webUrl.trim()}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return new URL(`${u.protocol}//${u.host}/`);
  } catch { return null; }
}

/** Sign in to a DXCluster-NG's web API; returns its session cookie value. */
export async function clusterSignIn(origin: URL, call: string, password: string): Promise<string> {
  const r = await fetch(new URL('/api/login', origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': `DigiStation/${app.getVersion()}` },
    body: JSON.stringify({ call, password }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await r.json().catch(() => ({})) as { error?: string };
  if (!r.ok) throw new Error(body.error || `sign-in failed (${r.status})`);
  const m = /dxcsess=([^;]+)/.exec(r.headers.get('set-cookie') ?? '');
  if (!m) throw new Error('the cluster did not start a session');
  return m[1];
}

/** Opens a DXCluster-NG web console, signed in first when a call and a password are known. */
async function openConsole(p: Profile, key: string, w: BrowserWindow) {
  const origin = clusterOrigin(p.webUrl);
  if (!origin) throw new Error('Set the cluster\'s web address (e.g. https://dxcluster.na7kr.radio/) in the connection.');
  const ses = w.webContents.session;
  const call = (p.loginUser || getSettings().mycall || '').trim().toUpperCase();
  const pass = profileSecret(p.id);
  if (call && pass) {
    try {
      const tok = await clusterSignIn(origin, call, pass);
      await ses.cookies.set({ url: origin.href, name: 'dxcsess', value: tok, httpOnly: true, sameSite: 'strict', secure: origin.protocol === 'https:', path: '/' });
    } catch (e) {
      // the console's own sign-in page shows instead; say why in the title
      w.setTitle(`${p.name} — automatic sign-in failed: ${(e as Error).message}`);
    }
  }
  // stay on the cluster; anything else opens in the browser
  const same = (u: string) => { try { return new URL(u).origin === origin.origin; } catch { return false; } };
  w.webContents.on('will-navigate', (e, u) => { if (!same(u)) { e.preventDefault(); void openLink(u); } });
  w.webContents.setWindowOpenHandler(({ url }) => { void openLink(url); return { action: 'deny' }; });
  w.webContents.on('page-title-updated', (e, t) => { e.preventDefault(); w.setTitle(`${p.name} — ${t}`); });
  await w.loadURL(origin.href);
  void key;
}

/** Registers the tuning request of these windows and returns the functions that open and close them. */
export function setupClusterWindows(host: ClusterHost) {
  ipcMain.handle('dxc:tune', (e, req) => {
    if (![...windows.values()].some(w => !w.isDestroyed() && w.webContents === e.sender)) throw new Error('not a DX cluster window');
    return host.tune(req);
  });

  return {
    async open(profileId: string) {
      const p = getSettings().profiles.find(x => x.id === profileId);
      if (!p || p.kind !== 'dxcluster') throw new Error('No such DX cluster connection');
      const key = `dxc:${p.id}`;
      const have = windows.get(key);
      if (have && !have.isDestroyed()) { if (have.isMinimized()) have.restore(); have.show(); have.focus(); return; }
      const native = p.clusterView === 'native';
      const place = placeFor(key);
      const w = new BrowserWindow({
        ...place.bounds,
        minWidth: 640, minHeight: 420,
        title: p.name,
        backgroundColor: '#0b1120',
        autoHideMenuBar: true,
        show: false,
        webPreferences: {
          preload: native ? host.nativePreload : path.join(__dirname, '..', 'preload', 'cluster-preload.js'),
          // a console keeps its own cookies (its sign-in), apart from everything else
          session: native ? undefined : session.fromPartition(`persist:dxc-${p.id}`),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      // a cluster's page asks for nothing: no camera, microphone, location or notifications
      if (!native) {
        w.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
        w.webContents.session.setPermissionCheckHandler(() => false);
      }
      (w as any).__dxcKey = key;
      windows.set(key, w);
      w.setMenuBarVisibility(false);
      w.once('ready-to-show', () => { if (place.maximized) w.maximize(); if (place.fullScreen) w.setFullScreen(true); w.show(); });
      remember(key, w);
      w.on('closed', () => { if (windows.get(key) === w) windows.delete(key); host.closed?.(p.id); });
      if (native) {
        await w.loadFile(host.nativePage, { query: { id: p.id } });
      } else {
        await openConsole(p, key, w).catch(err => {
          w.show();
          void w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<body style="font:15px system-ui;background:#0b1120;color:#e2e8f0;padding:40px"><h2>${p.name.replace(/</g, '&lt;')}</h2><p>${String((err as Error).message).replace(/</g, '&lt;')}</p></body>`)}`);
        });
      }
    },
    /** native windows: is this sender one of them, and for which connection */
    profileOf(sender: Electron.WebContents): string | null {
      for (const [k, w] of windows) if (!w.isDestroyed() && w.webContents === sender) return k.replace(/^dxc:/, '');
      return null;
    },
    send(profileId: string, channel: string, data: unknown) {
      const w = windows.get(`dxc:${profileId}`);
      if (w && !w.isDestroyed()) w.webContents.send(channel, data);
    },
    closeAll() { for (const w of windows.values()) if (!w.isDestroyed()) w.close(); },
  };
}
