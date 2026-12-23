/**
 * File Name shell.ts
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
 * Purpose : The desktop app: window, tray icon, and running as a service.
 *
 * Desktop mode: the app in its own window with a tray icon. Shared by the four apps
 * (one copy, here; each app has its own desktop/main.ts).
 *
 *   Desktop mode   the engine (BBS or cluster) runs inside this app; closing the window can keep it in the tray
 *   Service mode   the engine runs as a Windows scheduled task (or systemd unit) and keeps running when you log
 *                  off; this app is then only a window onto it
 *
 * The tray menu switches between the two. Both use the same data folder, and the window signs in as the sysop
 * with the token the engine writes to <data>/.desktop-session.
 */
import { app, BrowserWindow, Menu, Tray, nativeImage, session, shell, dialog, clipboard } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile, spawnSync } from 'node:child_process';

/** The running server inside this app. */
export interface Engine { stop(): Promise<void> }

/** What is different for each app. */
export interface DesktopApp {
  /** "DXCluster-NG" — also the scheduled task's name */
  name: string;
  /** "dxcluster-ng" */
  slug: string;
  /** session cookie of the web console */
  cookie: string;
  /** settings file in the data folder (to read the web console port) */
  configFile: string;
  webPort(cfg: any): number;
  defaultWebPort: number;
  /** what the service listens on, shown in the menu */
  portsText(cfg: any): string;
  /** start the engine in this process; onExit(75) means "restart me" */
  boot(dataDir: string, onExit: (code: number) => void): Engine;
  /** app root (where dist/ and web/ are) */
  root: string;
}

/** Kept in desktop.json: stay in the tray when the window is closed? */
interface Prefs { background: boolean }

/** The whole desktop app. Called once, from each app's desktop/main.ts. */
export function runDesktop(A: DesktopApp) {
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }

  const argData = (() => { const i = process.argv.indexOf('--data'); return i > 0 ? process.argv[i + 1] : undefined; })();
  const dataDir = path.resolve(argData ?? path.join(app.getPath('userData'), 'data'));
  fs.mkdirSync(dataDir, { recursive: true });
  const prefsFile = path.join(dataDir, 'desktop.json');
  const prefs: Prefs = (() => { try { return { background: true, ...JSON.parse(fs.readFileSync(prefsFile, 'utf8')) }; } catch { return { background: true }; } })();
  const savePrefs = () => fs.writeFileSync(prefsFile, JSON.stringify(prefs, null, 2));

  const cfg = () => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, A.configFile), 'utf8')); } catch { return {}; } };
  const port = () => A.webPort(cfg()) || A.defaultWebPort;
  const url = () => `http://127.0.0.1:${port()}/`;
  const icon = nativeImage.createFromPath(path.join(A.root, 'build', 'icon.png'));
  const isWin = process.platform === 'win32';
  const mainJs = path.join(A.root, 'dist', 'main.js');

  let win: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let engine: Engine | null = null;
  let quitting = false;
  let busy = '';

  // ------------------------------------------------------------ engine

  /** Does a console answer on the port? */
  const answering = () => new Promise<boolean>(resolve => {
    const req = http.get(url() + 'api/me', { timeout: 1500 }, res => { res.resume(); resolve(true); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });

  /** Wait until the console answers, or stopped answering. */
  async function waitFor(up: boolean, ms: number) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if ((await answering()) === up) return true; await new Promise(r => setTimeout(r, 500)); }
    return false;
  }

  /** Run the server in this program. */
  function startEngine() {
    if (engine) return;
    engine = A.boot(dataDir, code => {
      engine = null;
      if (code === 75 && !quitting) { startEngine(); setTimeout(() => void showConsole(), 1500); } // "Restart" in the console
      else if (!quitting) dialog.showMessageBox({ type: 'info', message: `${A.name} was shut down from its console.`, detail: 'Use Start in the tray menu to start it again.' });
      refreshMenu();
    });
    refreshMenu();
  }

  /** Stop it, and wait until its files are closed. */
  async function stopEngine() {
    const e = engine;
    engine = null;
    if (e) await e.stop();
    refreshMenu();
  }

  // ------------------------------------------------------------ service (Windows scheduled task / systemd)

  /** Is it set up to run without this app? */
  function serviceInstalled(): boolean {
    if (isWin) return spawnSync('schtasks', ['/Query', '/TN', A.name], { windowsHide: true }).status === 0;
    return fs.existsSync(`/etc/systemd/system/${A.slug}.service`);
  }

  /** Run a PowerShell script elevated (UAC prompt). Resolves with true when it finished without an error. */
  function elevated(script: string): Promise<boolean> {
    const f = path.join(os.tmpdir(), `${A.slug}-${Date.now()}.ps1`);
    const done = f + '.ok';
    fs.writeFileSync(f, `$ErrorActionPreference='Stop'\ntry {\n${script}\nSet-Content -Path '${done}' -Value ok\n} catch { Set-Content -Path '${done}.err' -Value $_ }\n`);
    return new Promise(resolve => {
      execFile('powershell.exe', ['-NoProfile', '-Command',
        `Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','"${f}"'`],
        { windowsHide: true }, () => {
          const ok = fs.existsSync(done);
          let err = '';
          try { err = fs.readFileSync(done + '.err', 'utf8'); } catch { /* none */ }
          for (const x of [f, done, done + '.err']) fs.rmSync(x, { force: true });
          if (!ok) dialog.showErrorBox(A.name, err ? `Windows reported: ${err}` : 'The change was cancelled (it needs administrator rights).');
          resolve(ok);
        });
    });
  }

  const q = (s: string) => s.replace(/'/g, "''");

  /** Hand the work to a Windows task that runs as SYSTEM. When that fails, the server runs in here again. */
  async function installService() {
    if (!isWin) { linuxServiceHelp(); return; }
    const ok = await dialog.showMessageBox({
      type: 'question', buttons: ['Run as a service', 'Cancel'], defaultId: 0, cancelId: 1,
      message: `Run ${A.name} as a Windows service?`,
      detail: `It will start when Windows starts and keep running when you log off, with the same data (${dataDir}). ` +
        'This window then connects to it. Windows will ask for administrator rights.',
    });
    if (ok.response !== 0) return;
    busy = 'Moving to a service…'; refreshMenu();
    await stopEngine();
    // Electron's own binary runs the engine as plain Node.js (ELECTRON_RUN_AS_NODE), so no separate Node install is needed.
    const ports = A.portsText(cfg());
    const done = await elevated(`
$exe = '${q(process.execPath)}'; $main = '${q(mainJs)}'; $data = '${q(dataDir)}'
$arg = '/c set ELECTRON_RUN_AS_NODE=1&& "' + $exe + '" "' + $main + '" --data "' + $data + '"'
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $arg -WorkingDirectory (Split-Path $main -Parent)
$trigger = New-ScheduledTaskTrigger -AtStartup
$set = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$who = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName '${q(A.name)}' -Description '${q(A.name)} (${q(ports)}). Set up by the ${q(A.name)} desktop app.' -Action $action -Trigger $trigger -Settings $set -Principal $who -Force | Out-Null
Start-ScheduledTask -TaskName '${q(A.name)}'`);
    if (done && await waitFor(true, 30_000)) { busy = ''; await showConsole(); }
    else {
      busy = '';
      if (done) dialog.showErrorBox(A.name, 'The service was installed but did not answer within 30 seconds. See Task Scheduler.');
      if (!(await answering())) startEngine();
    }
    refreshMenu();
  }

  /** Take the task away and run in here again. */
  async function removeService() {
    const ok = await dialog.showMessageBox({
      type: 'question', buttons: ['Run in this app', 'Cancel'], defaultId: 0, cancelId: 1,
      message: `Stop running ${A.name} as a service?`,
      detail: 'It will run inside this app again (and stop when you quit the app or log off). Windows will ask for administrator rights.',
    });
    if (ok.response !== 0) return;
    busy = 'Moving into the app…'; refreshMenu();
    const done = await elevated(`
Stop-ScheduledTask -TaskName '${q(A.name)}' -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName '${q(A.name)}' -Confirm:$false
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${q(mainJs)}*' -and $_.ProcessId -ne ${process.pid} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`);
    busy = '';
    if (done) { await waitFor(false, 15_000); startEngine(); setTimeout(() => void showConsole(), 1500); }
    refreshMenu();
  }

  /** On Linux we only show the commands: it needs root. */
  function linuxServiceHelp() {
    const unit = `[Unit]\nDescription=${A.name}\nAfter=network-online.target\n\n[Service]\nUser=${os.userInfo().username}\n` +
      `Environment=ELECTRON_RUN_AS_NODE=1\nExecStart="${process.execPath}" "${mainJs}" --data "${dataDir}"\nRestart=always\nRestartSec=10\n\n[Install]\nWantedBy=multi-user.target\n`;
    const r = dialog.showMessageBoxSync({
      type: 'info', buttons: ['Copy commands', 'Close'], message: `Run ${A.name} as a systemd service`,
      detail: `A system service needs root. Quit this app, then run the copied commands in a terminal. The service uses the same data (${dataDir}); start this app again to get the window.`,
    });
    if (r === 0) clipboard.writeText(`sudo tee /etc/systemd/system/${A.slug}.service >/dev/null <<'EOF'\n${unit}EOF\nsudo systemctl daemon-reload && sudo systemctl enable --now ${A.slug}\n`);
  }

  // ------------------------------------------------------------ window and tray

  /** Give the window the sign-in that the server left in .desktop-session. */
  async function signIn() {
    try {
      const tok = fs.readFileSync(path.join(dataDir, '.desktop-session'), 'utf8').trim();
      if (tok) await session.defaultSession.cookies.set({ url: url(), name: A.cookie, value: tok, httpOnly: true, sameSite: 'strict' });
    } catch { /* the service runs elsewhere or can't write here: the console shows its sign-in page */ }
  }

  /** Open the window, or bring it to the front. */
  async function showConsole() {
    if (!(await waitFor(true, 15_000))) {
      dialog.showErrorBox(A.name, `The ${A.name} console is not answering on ${url()}.`);
      return;
    }
    await signIn();
    if (!win || win.isDestroyed()) {
      win = new BrowserWindow({ width: 1280, height: 860, minWidth: 720, minHeight: 480, title: A.name, icon, autoHideMenuBar: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
      win.setMenuBarVisibility(false);
      win.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https?:/.test(u)) void shell.openExternal(u); return { action: 'deny' }; });
      win.on('close', e => {
        if (quitting) return;
        if (prefs.background || serviceInstalled()) { e.preventDefault(); win?.hide(); }
      });
      win.on('closed', () => { win = null; });
      await win.loadURL(url());
    } else {
      await win.loadURL(url());
    }
    win.show();
    win.focus();
  }

  /** Does the app start when the user logs in? */
  function startAtLogin(): boolean {
    if (process.platform === 'linux') return fs.existsSync(path.join(os.homedir(), '.config', 'autostart', `${A.slug}.desktop`));
    return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
  }
  /** Turn that on or off. */
  function setStartAtLogin(on: boolean) {
    if (process.platform === 'linux') {
      const f = path.join(os.homedir(), '.config', 'autostart', `${A.slug}.desktop`);
      if (on) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=${A.name}\nExec="${process.execPath}" --hidden\nX-GNOME-Autostart-enabled=true\n`);
      } else fs.rmSync(f, { force: true });
    } else app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  }

  /** Make the tray menu again for the state of now. */
  function refreshMenu() {
    if (!tray) return;
    const svc = serviceInstalled();
    const mode = busy || (svc ? 'Running as a service' : engine ? 'Running in this app' : 'Stopped');
    tray.setToolTip(`${A.name} — ${mode}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: `${A.name}: ${mode}`, enabled: false },
      { label: A.portsText(cfg()), enabled: false },
      { type: 'separator' },
      { label: 'Open console', click: () => void showConsole(), enabled: !busy },
      { label: 'Open console in browser', click: () => void shell.openExternal(url()) },
      { label: 'Open data folder', click: () => void shell.openPath(dataDir) },
      { type: 'separator' },
      ...(!svc ? [{ label: engine ? 'Stop' : 'Start', enabled: !busy, click: () => { if (engine) void stopEngine(); else { startEngine(); setTimeout(() => void showConsole(), 1500); } } }] : []),
      { label: 'Keep running in the tray when the window is closed', type: 'checkbox', checked: prefs.background, enabled: !svc,
        click: m => { prefs.background = m.checked; savePrefs(); } },
      { label: 'Start when I log in', type: 'checkbox', checked: startAtLogin(), click: m => { setStartAtLogin(m.checked); refreshMenu(); } },
      { label: isWin ? 'Run as a Windows service (keeps running when logged off)' : 'Run as a system service…', type: isWin ? 'checkbox' : 'normal',
        checked: svc, enabled: !busy, click: () => void (svc ? removeService() : installService()) },
      { type: 'separator' },
      { label: svc ? `Quit (the ${A.name} service keeps running)` : `Quit (stops ${A.name})`, click: () => void quit() },
    ]));
  }

  /** Stop the server (not a service) and end. */
  async function quit() {
    quitting = true;
    await stopEngine();
    tray?.destroy();
    app.quit();
  }

  app.on('second-instance', () => void showConsole());
  app.on('window-all-closed', () => { /* stay in the tray */ });
  app.on('before-quit', () => { quitting = true; });

  app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId(`us.na7kr.${A.slug}`);
    tray = new Tray(icon.isEmpty() ? icon : icon.resize({ width: 16, height: 16 }));
    tray.on('click', () => void showConsole());
    // Attach to a service (or another copy) when one already answers on the port; otherwise run the engine here.
    if (!(await answering())) startEngine();
    refreshMenu();
    if (!process.argv.includes('--hidden')) await showConsole();
  });
}
