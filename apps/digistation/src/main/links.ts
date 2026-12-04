/**
 * File Name links.ts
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
 * Web links (the new-version note, the About box, cluster pages): in the computer's own browser when it has one,
 * otherwise in a DigiStation window. A Linux desktop with no browser installed (a bare xrdp desktop, say) gives
 * xdg-open nothing to open, and the click did nothing.
 */
import { BrowserWindow, shell } from 'electron';
import { execFile } from 'node:child_process';

const isWeb = (u: string) => /^https?:\/\//i.test(u);

function ask(cmd: string, args: string[]): Promise<string> {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout: 3000 }, (err, out) => resolve(err ? '' : String(out).trim()));
  });
}

/** Linux: is there a program for https links? (Windows and macOS always have one.) */
export async function hasBrowser(): Promise<boolean> {
  if (process.env.DIGISTATION_NO_BROWSER === '1') return false;
  if (process.platform !== 'linux') return true;
  if (await ask('xdg-settings', ['get', 'default-web-browser'])) return true;
  return !!(await ask('xdg-mime', ['query', 'default', 'x-scheme-handler/https']));
}

const inApp = new Set<BrowserWindow>();

/** the page in a plain DigiStation window; links in it stay there, downloads ask where to save */
export function openInApp(url: string): BrowserWindow {
  const w = new BrowserWindow({
    width: 1100, height: 820, autoHideMenuBar: true, title: 'DigiStation',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  inApp.add(w);
  w.on('closed', () => inApp.delete(w));
  w.webContents.setWindowOpenHandler(({ url: u }) => { if (isWeb(u)) void w.loadURL(u); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e, u) => { if (!isWeb(u)) e.preventDefault(); });
  w.webContents.on('page-title-updated', (e, t) => { e.preventDefault(); w.setTitle(`DigiStation — ${t}`); });
  void w.loadURL(url);
  return w;
}

export function closeInAppWindows() {
  for (const w of inApp) if (!w.isDestroyed()) w.close();
}

/** open a web link: the browser if there is one, else a DigiStation window */
export async function openLink(url: string): Promise<'browser' | 'app' | 'ignored'> {
  if (!isWeb(url)) return 'ignored';
  if (await hasBrowser()) {
    try { await shell.openExternal(url); return 'browser'; } catch { /* fall through */ }
  }
  openInApp(url);
  return 'app';
}
