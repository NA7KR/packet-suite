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
 * Part of : Main process – Start and settings
 * Purpose : Opens web links, also on a computer with no browser.
 *
 * Web links (the new-version note, the About box, cluster pages): in the computer's own browser when it has one,
 * otherwise in a DigiStation window. On a Linux desktop with no browser installed (a bare xrdp desktop, say)
 * xdg-open has nothing to open, and the click did nothing.
 */
import { BrowserWindow, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const isWeb = (u: string) => /^https?:\/\//i.test(u);

// Linux browsers DigiStation can hand a link to. A desktop's "preferred browser" setting alone is not enough:
// XFCE answers xfce4-web-browser.desktop even when no browser is installed, and the click then does nothing.
const BROWSERS = ['x-www-browser', 'firefox', 'firefox-esr', 'chromium', 'chromium-browser', 'google-chrome',
  'google-chrome-stable', 'brave-browser', 'microsoft-edge', 'microsoft-edge-stable', 'vivaldi', 'opera',
  'epiphany', 'epiphany-browser', 'falkon', 'konqueror', 'midori', 'qutebrowser', 'librewolf', 'waterfox'];

/** Whether a program is on the PATH. */
function onPath(name: string): boolean {
  for (const dir of (process.env.PATH || '/usr/local/bin:/usr/bin:/bin').split(path.delimiter)) {
    if (!dir) continue;
    try { fs.accessSync(path.join(dir, name), fs.constants.X_OK); return true; } catch { /* not here */ }
  }
  return false;
}

/** Linux: is a web browser installed? (Windows and macOS always have one.) */
export async function hasBrowser(): Promise<boolean> {
  if (process.env.DIGISTATION_NO_BROWSER === '1') return false;
  if (process.platform !== 'linux') return true;
  if (process.env.BROWSER && onPath(process.env.BROWSER.split(/\s+/)[0])) return true;
  return BROWSERS.some(onPath) || fs.existsSync('/snap/bin/firefox') || fs.existsSync('/var/lib/flatpak/exports/bin/org.mozilla.firefox');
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
