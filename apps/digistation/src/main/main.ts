/**
 * File Name main.ts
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
 * Purpose : Starts the Electron app: windows, menus, IPC handlers and the hidden audio window.
 */
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, utilityProcess, type UtilityProcess } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { session } from 'electron';
import type { AlarmCmd, AlarmResult, SwrAlarmSettings, AppInfo, AudioDevices, DigiMode, Ft8TxCommand, MailDraft, MailFolder, MailRules, RemoteCommand, SendRequest, Settings } from '../shared/types';
import { checkFile, choose } from './paths';
import { dirs, openSecrets, secretsEncrypted, takeSettingsWarning } from './settings';
import type { Found } from './scanner';
import { BLYNC_VENDORS } from '../shared/blynclight';
import { appVersion } from './update';
import { Core } from './core';
import { WebServer } from './web';
import { Remote } from './remote';
import { migrateFromPacketTerminal } from './migrate';
import { setupClusterWindows } from './clusterwin';
import { openLink, closeInAppWindows } from './links';
import { setupTextMenu } from './textmenu';
import { setupNativeClusters } from './nativecluster';

// Only one DigiStation at a time: a second copy would fight over the radio, the ports and the settings file (two
// copies writing settings.json was in the review). Bail out before any migration or state is touched; the copy that
// already holds the lock is brought to the front by the 'second-instance' handler below.
if (!app.requestSingleInstanceLock()) app.exit(0);

migrateFromPacketTerminal();
setupTextMenu();

let win: BrowserWindow | null = null;
app.on('second-instance', () => {
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
});
const core = new Core();
const rendererDir = path.join(__dirname, '..', 'web', 'renderer');
const web = new WebServer(core, rendererDir);

const toWindow = (channel: string, payload: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};
const remote = new Remote(core, web, rendererDir, s => toWindow('remote', s));
core.on('session', e => toWindow('session', e));
core.on('transfer', t => toWindow('transfer', t));
core.on('sessions', e => toWindow('sessions', e));
core.on('ft8', e => toWindow('ft8', e));
core.on('rtty', e => toWindow('rtty', e));
core.on('freedv', e => toWindow('freedv', e));
core.on('radio', e => toWindow('radio', e));

// ---------------------------------------------------------------- the mode scanner's own process
// (started when it is first needed; started again if it ends)
let scanProc: UtilityProcess | null = null, scanId = 0;
const scanWaiting = new Map<number, (found: Found[]) => void>();
core.rtty.scanWith = (x, endMs) => new Promise(done => {
  if (!scanProc) {
    const p = utilityProcess.fork(path.join(__dirname, 'scanworker.js'), [], { serviceName: 'DigiStation mode scanner' });
    p.on('message', (m: { id: number; found: Found[] }) => { scanWaiting.get(m.id)?.(m.found); scanWaiting.delete(m.id); });
    p.on('exit', () => { if (scanProc === p) scanProc = null; for (const f of scanWaiting.values()) f([]); scanWaiting.clear(); });
    scanProc = p;
  }
  const id = ++scanId;
  scanWaiting.set(id, done);
  scanProc.postMessage({ id, x, endMs });
});
app.on('will-quit', () => scanProc?.kill());
core.on('mail', e => toWindow('mail', e));
// a WSJT-X UDP request was acted on and Settings → Reporting says to bring the window forward
core.on('restore-window', () => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

// ---------------------------------------------------------------- audio capture window

let audioWin: BrowserWindow | null = null;
let devicesWaiting: ((d: AudioDevices) => void)[] = [];

/** The hidden window that does all sound (renderer/audio.ts), made on first use. The main process has no audio API. */
function audioWindow(): Promise<BrowserWindow> {
  if (audioWin && !audioWin.isDestroyed()) return Promise.resolve(audioWin);
  const w = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'audio-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  audioWin = w;
  w.on('closed', () => { audioWin = null; });
  return w.loadFile(path.join(rendererDir, 'audio.html')).then(() => w);
}

/** Only the audio window may use the microphone (the radio's audio input), and USB HID (the SWR alarm's light). */
function allowAudio(wc: Electron.WebContents | null, permission: string) {
  return (permission === 'media' || permission === 'hid') && !!audioWin && !audioWin.isDestroyed() && wc === audioWin.webContents;
}

// the SWR alarm (sound and/or light), played in the audio window
const alarmWaiting = new Map<number, (r: AlarmResult) => void>();
let alarmId = 0, alarmLit = false, alarmOff: Promise<AlarmResult> | null = null;
ipcMain.on('audio:alarm', (e, id: number, r: AlarmResult) => {
  if (!audioWin || e.sender !== audioWin.webContents) return;
  alarmWaiting.get(id)?.(r);
  alarmWaiting.delete(id);
});
/**
 * Sends the SWR alarm to the audio window. Without that window nothing is opened just to say "off"; no answer in 5 s
 * is an error.
 */
function alarm(c: AlarmCmd): Promise<AlarmResult> {
  if (!c.on && !alarmLit) return Promise.resolve({});
  alarmLit = c.on;
  const id = ++alarmId;
  const p = new Promise<AlarmResult>(resolve => {
    alarmWaiting.set(id, resolve);
    setTimeout(() => { if (alarmWaiting.delete(id)) resolve({ error: 'no answer from the audio window' }); }, 5000);
  });
  audioWindow().then(w => w.webContents.send('audio:cmd', { cmd: 'alarm', id, alarm: c }));
  if (!c.on) alarmOff = p;
  return p;
}

ipcMain.on('audio:samples', (e, buf: ArrayBuffer, endMs: number, rate?: number) => {
  if (audioWin && e.sender === audioWin.webContents) core.audioIn(new Int16Array(buf), endMs, rate ?? 12000);
});
ipcMain.on('audio:mic', (e, buf: ArrayBuffer, rate: number) => {
  if (audioWin && e.sender === audioWin.webContents) core.micIn(new Int16Array(buf), rate);
});
ipcMain.on('audio:micerr', (e, text: string) => {
  if (audioWin && e.sender === audioWin.webContents) core.freedv.problem(String(text).slice(0, 300));
});
ipcMain.on('audio:status', (_e, s: { running: boolean; device?: string; error?: string }) => {
  core.ft8.device = s.device;
  if (s.error) core.ft8.fail(s.error);
  else core.ft8.emit('status', core.ft8.status());
});
ipcMain.on('audio:devices', (_e, d: AudioDevices) => {
  const w = devicesWaiting;
  devicesWaiting = [];
  w.forEach(f => f(d));
});

const playWaiting = new Map<number, (err?: string) => void>();
let playId = 0, playStops = 0;
ipcMain.on('audio:played', (_e, id: number, error?: string) => {
  const f = playWaiting.get(id);
  playWaiting.delete(id);
  f?.(error);
});

core.audio = {
  start: (label, rate) => { audioWindow().then(w => w.webContents.send('audio:cmd', { cmd: 'start', label, rate })); },
  stop: () => { if (audioWin && !audioWin.isDestroyed()) audioWin.webContents.send('audio:cmd', { cmd: 'stop' }); },
  play: (samples, rate, startMs, label, gain) => new Promise<void>((resolve, reject) => {
    const id = ++playId, stops = playStops;
    const ms = (samples.length / rate) * 1000 + Math.max(0, startMs - Date.now());
    const guard = setTimeout(() => { playWaiting.delete(id); resolve(); }, ms + 5000);
    playWaiting.set(id, err => { clearTimeout(guard); if (err) reject(new Error(err)); else resolve(); });
    audioWindow().then(w => { if (stops === playStops) w.webContents.send('audio:cmd', { cmd: 'play', id, samples, rate, startMs, label, gain }); else { playWaiting.delete(id); clearTimeout(guard); resolve(); } });
  }),
  setGain: gain => { if (audioWin && !audioWin.isDestroyed()) audioWin.webContents.send('audio:cmd', { cmd: 'gain', gain }); },
  stopPlay: () => { playStops++; if (audioWin && !audioWin.isDestroyed()) audioWin.webContents.send('audio:cmd', { cmd: 'stopPlay' }); },
  stream: (samples, rate, label) => { audioWindow().then(w => w.webContents.send('audio:cmd', { cmd: 'stream', samples, rate, label })); },
  streamStop: () => { if (audioWin && !audioWin.isDestroyed()) audioWin.webContents.send('audio:cmd', { cmd: 'streamStop' }); },
  micStart: (label, rate) => { audioWindow().then(w => w.webContents.send('audio:cmd', { cmd: 'micStart', label, rate })); },
  micStop: () => { if (audioWin && !audioWin.isDestroyed()) audioWin.webContents.send('audio:cmd', { cmd: 'micStop' }); },
  speak: (samples, rate, label) => { audioWindow().then(w => w.webContents.send('audio:cmd', { cmd: 'speak', samples, rate, label })); },
  speakStop: () => { if (audioWin && !audioWin.isDestroyed()) audioWin.webContents.send('audio:cmd', { cmd: 'speakStop' }); },
  alarm,
  devices: () => new Promise(resolve => {
    devicesWaiting.push(resolve);
    audioWindow().then(w => w.webContents.send('audio:cmd', { cmd: 'devices' }));
    setTimeout(() => resolve({ inputs: [], outputs: [] }), 5000);
  }),
};
core.on('settings', (s: Settings) => {
  nativeTheme.themeSource = s.theme;
  web.apply().catch(() => { /* error is reported in appInfo */ });
});

/** Makes the main window. Links open outside it and it never navigates away from DigiStation's own page. */
function createWindow() {
  const s = core.getSettings();
  nativeTheme.themeSource = s.theme;
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 480,
    title: 'DigiStation',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b1120' : '#f1f5f9',
    autoHideMenuBar: true,
    icon: path.join(rendererDir, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(rendererDir, 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openLink(url);
    return { action: 'deny' };
  });
  // the cluster windows belong to DigiStation: they close with it
  win.on('session-end', () => { void core.stopCatShare(); }); // Windows signs out or shuts down
  win.on('closed', () => {
    win = null;
    clusters.closeAll();
    remote.stop(); // its window is not shown: left open, it would keep DigiStation running unseen
    closeInAppWindows();
    // stop transmitting and receiving, then close the hidden audio window: left open, it kept DigiStation running unseen
    const lit = alarmLit;
    core.disposeAll();
    // the alarm light is turned off first, or it stays lit
    const off = lit && alarmOff ? Promise.race([alarmOff, new Promise(r => setTimeout(r, 800))]) : Promise.resolve();
    void off.then(() => { if (audioWin && !audioWin.isDestroyed()) audioWin.destroy(); });
  });
}

/** An open-file dialog for one file; null when cancelled. */
async function openOne(title: string, filters?: Electron.FileFilter[]) {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters });
  if (r.canceled || !r.filePaths[0]) return null;
  choose(r.filePaths[0]);
  return r.filePaths[0];
}

ipcMain.handle('settings:get', () => core.getSettings());
ipcMain.handle('settings:save', (_e, s: Settings) => core.saveSettings(s));
ipcMain.handle('settings:palettes', (_e, p: unknown) => core.setPalettes(p));
ipcMain.handle('serial:list', () => core.listSerialPorts());
ipcMain.handle('session:list', () => core.listSessions());
ipcMain.handle('session:open', (_e, profileId: string) => core.openSession(profileId));
ipcMain.handle('session:close', (_e, id: string) => core.closeSession(id));
ipcMain.handle('session:reconnect', (_e, id: string) => core.reconnect(id));
ipcMain.handle('session:disconnect', (_e, id: string) => core.disconnect(id));
ipcMain.handle('session:stopSending', (_e, id: string) => core.stopSending(id));
ipcMain.handle('session:continueSending', (_e, id: string) => core.continueSending(id));
ipcMain.handle('session:send', (_e, id: string, text: string) => core.send(id, text));
ipcMain.handle('session:send7plus', (_e, id: string, req: SendRequest) => { [req.path, ...(req.more ?? [])].forEach(f => checkFile(f)); return core.send7plus(id, req); });
ipcMain.handle('session:sendYapp', (_e, id: string, p: string) => core.sendYapp(id, checkFile(p)));
/** the files on the 7PLUS list */
const listed = () => core.transfers().flatMap(t => [t.savedPath, t.errPath]);
ipcMain.handle('file:info', (_e, p: string) => core.fileInfo(checkFile(p, listed())));
ipcMain.handle('7plus:pack', (_e, p: string, lines: number) => core.pack7plus(checkFile(p), lines));
ipcMain.handle('7plus:list', () => core.transfers());
ipcMain.handle('7plus:clear', () => core.clearTransfers());
ipcMain.handle('7plus:remove', (_e, key: string) => core.removeTransfer(key));
ipcMain.handle('app:update', () => core.updateInfo());
ipcMain.handle('data:files', () => core.dataFiles());
ipcMain.handle('clock:status', () => core.clockStatus());
ipcMain.handle('clock:check', (_e, server?: string) => core.clockCheck(server));
ipcMain.handle('clock:apply', () => core.clockApply());
ipcMain.handle('data:update', (_e, which: import('../shared/types').DataFileKind) => core.updateDataFile(which));
ipcMain.handle('lotwlog:status', () => core.lotwLogStatus());
ipcMain.handle('lotwlog:update', () => core.updateLotwLog());
ipcMain.handle('hrdlog:test', (_e, p) => core.hrdLogTest(p ?? {}));
ipcMain.handle('hrdlog:find', () => core.hrdLogFind());

// DX cluster windows (each on a monitor of its own)
const clusters = setupClusterWindows({
  tune: req => core.tune(req),
  nativePage: path.join(rendererDir, 'cluster.html'),
  nativePreload: path.join(__dirname, '..', 'preload', 'cluster-native-preload.js'),
  closed: id => nativeClusters.closed(id),
});
const nativeClusters = setupNativeClusters(clusters, req => core.tune(req));
ipcMain.handle('dxc:open', (_e, id: string) => clusters.open(id));

ipcMain.handle('file:pick', async (_e, title: string) => {
  const p = await openOne(title || 'Choose a file');
  return p ? core.fileInfo(p) : null;
});

ipcMain.handle('7plus:encodeToFiles', async () => {
  const file = await openOne('Encode file to 7PLUS');
  if (!file) return null;
  const msg = core.encodeToOutgoing(file);
  shell.openPath(dirs.outgoing());
  return msg;
});

ipcMain.handle('7plus:decodeFiles', async () => {
  if (!win) return [];
  const r = await dialog.showOpenDialog(win, {
    title: 'Open 7PLUS files',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '7PLUS', extensions: ['7pl', 'cor', 'err', 'c01', 'c02', 'p01', 'p02', 'p03', 'p04', 'p05', 'p06', 'p07', 'p08', 'p09', 'p0a', 'p0b', 'p0c', 'p0d', 'p0e', 'p0f', 'upl', 'txt', 'msg', 'log'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (r.canceled) return [];
  // An .err report is answered from our original file, so ask which one.
  return core.processFiles(r.filePaths, report =>
    openOne(`Original file for ${report.fullName || report.hdrName} (${report.size.toLocaleString()} bytes)`));
});

ipcMain.handle('open:folder', (_e, which: keyof typeof dirs) => {
  const get = dirs[which];
  if (!get) return;
  const d = get();
  fs.mkdirSync(d, { recursive: true });
  shell.openPath(d);
});
ipcMain.handle('open:file', (_e, p: string) => shell.showItemInFolder(checkFile(p, listed())));

ipcMain.handle('choose:dataDir', async () => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { title: 'Folder for downloads, 7PLUS parts and logs', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('ft8:start', () => core.ft8Start());
ipcMain.handle('ft8:stop', () => core.ft8Stop());
ipcMain.handle('ft8:status', () => core.ft8Status());
ipcMain.handle('ft8:set', (_e, p: { mode?: DigiMode; dialHz?: number; period?: number; submode?: string }) => core.ft8Set(p));
ipcMain.handle('audio:list', () => core.audioDevices());
ipcMain.handle('ft8:tx', (_e, c: Ft8TxCommand) => core.ft8Tx(c));
ipcMain.handle('ft8:txState', () => core.ft8TxState());
ipcMain.handle('rtty:start', () => core.rttyStart());
ipcMain.handle('rtty:stop', () => core.rttyStop());
ipcMain.handle('rtty:status', () => core.rttyStatus());
ipcMain.handle('freedv:status', () => core.freedvStatus());
ipcMain.handle('freedv:start', () => core.freedvStart());
ipcMain.handle('freedv:stop', () => core.freedvStop());
ipcMain.handle('freedv:set', (_e, p) => core.freedvSet(p));
ipcMain.handle('rig:tune', (_e, p) => core.rigTune(p ?? {}));
ipcMain.handle('tune', (_e, on: boolean) => core.tuneCarrier(!!on));
ipcMain.handle('tx:gain', (_e, level: number) => core.setTxGain(Number(level)));
ipcMain.handle('remote:cmd', (_e, c: RemoteCommand) => remote.command(c ?? { a: 'status' }));
ipcMain.handle('rig:share', () => core.catShareStatus());
ipcMain.handle('alarm:test', (_e, a: SwrAlarmSettings) => core.alarmTest(a ?? {}));
ipcMain.handle('alarm:silence', () => core.alarmSilence());
ipcMain.handle('freedv:talk', (_e, on: boolean) => core.freedvTalk(!!on));
ipcMain.handle('rtty:set', (_e, p) => core.rttySet(p));
ipcMain.handle('rtty:send', (_e, t: string) => core.rttySend(t));
ipcMain.handle('rtty:rx', () => core.rttyRx());
ipcMain.handle('rtty:abort', () => core.rttyAbort());
ipcMain.handle('rtty:picture', (_e, what: 'start' | 'end') => core.rttyPicture(what));
ipcMain.handle('rtty:send-picture', (_e, rgb: string, id: string) => core.rttySendPicture(rgb, id));
ipcMain.handle('rtty:log', (_e, q) => core.rttyLog(q));
ipcMain.handle('wrl:test', (_e, key?: string) => core.wrlTest(key));
ipcMain.handle('scan:clip', (_e, d) => core.scanClip(d));
ipcMain.handle('scan:clips', () => core.scanClips());
ipcMain.handle('scan:ask', (_e, id: string) => core.scanAsk(id));
ipcMain.handle('sstv:pictures', () => core.sstvPictures());
ipcMain.handle('sstv:picture', (_e, name: string) => core.sstvPicture(name));
ipcMain.handle('sstv:delete', (_e, name: string) => core.sstvDelete(name));
ipcMain.handle('net:interfaces', () => core.netInterfaces());
ipcMain.handle('hamlib:models', () => core.hamlibModels());
ipcMain.handle('mail:view', (_e, p: string) => core.mailView(p));
ipcMain.handle('mail:stop', (_e, p: string) => core.mailStop(p));
ipcMain.handle('mail:rules', (_e, p: string, r: MailRules) => core.mailSetRules(p, r));
ipcMain.handle('mail:pick', (_e, p: string, nums: number[], on: boolean) => core.mailPick(p, nums, on));
ipcMain.handle('mail:boxes', () => core.mailBoxes());
ipcMain.handle('mail:list', (_e, f: MailFolder, q: string) => core.mailList(f, q));
ipcMain.handle('mail:open', (_e, id: number) => core.mailOpen(id));
ipcMain.handle('mail:mark', (_e, ids: number[], read: boolean) => core.mailMark(ids, read));
ipcMain.handle('mail:delete', (_e, ids: number[]) => core.mailDelete(ids));
ipcMain.handle('mail:restore', (_e, ids: number[]) => core.mailRestore(ids));
ipcMain.handle('mail:draft', (_e, d: MailDraft) => core.mailDraft(d));
ipcMain.handle('mail:send', (_e, d: MailDraft, now: boolean) => core.mailSend(d, now));
ipcMain.handle('mail:outbox', (_e, ids: number[], what: 'again' | 'arrived') => core.mailOutbox(ids, what));
ipcMain.handle('mail:sync', (_e, p: string) => core.mailSync(p));
ipcMain.handle('mail:auto', (_e, p: string, on: boolean) => core.mailSetAuto(p, on));

ipcMain.handle('app:info',(): AppInfo => ({
  version: appVersion(), platform: process.platform, dataDir: dirs.data(), webUrls: web.urls, webError: web.error, secretsPlain: !secretsEncrypted(),
  versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }, arch: process.arch,
}));

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(allowAudio(wc, permission)));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => allowAudio(wc, permission));
  session.defaultSession.setDevicePermissionHandler(d => d.deviceType === 'hid' && BLYNC_VENDORS.includes(Number((d.device as { vendorId?: number }).vendorId)));
  session.defaultSession.on('select-hid-device', (e, d, cb) => {
    e.preventDefault();
    cb(d.deviceList.find(x => BLYNC_VENDORS.includes(x.vendorId))?.deviceId);
  });
  // passwords first, as whatever connects needs them. A keyring that asks the user something may take long: the window opens
  // meanwhile, and remote access starts when its key is there
  const opened = openSecrets();
  await Promise.race([opened, new Promise(r => setTimeout(r, 5000))]);
  core.rescan();
  core.update.start();
  core.files.start();
  core.clock.start();
  createWindow();
  const settingsWarning = takeSettingsWarning();
  if (settingsWarning) dialog.showErrorBox('DigiStation settings', settingsWarning);
  void opened.then(() => { if (win) remote.apply(); });
  void core.applyCatShare();
  await web.apply().catch(() => { /* reported in appInfo */ });
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('window-all-closed', () => {
  core.disposeAll();
  web.stop().finally(() => app.quit());
  // whatever still hangs (a radio port that won't close, a connection): DigiStation ends anyway
  setTimeout(() => app.exit(0), 8000).unref();
});

// However DigiStation ends (a window closed, the system shutting down): first the radio back to receive if HRD left it
// keyed through radio sharing
let shareStopped = false;
app.on('will-quit', e => {
  if (shareStopped) return;
  e.preventDefault();
  core.disposeAll(); // told to end by the system: no window-all-closed then
  // the radio back to receive first, but never more than 3 seconds. Quit again only after this event is over: while it
  // runs, Electron takes no notice, and DigiStation would stay (told to end by the system, for good)
  void Promise.race([core.stopCatShare(), new Promise(r => setTimeout(r, 3000))]).finally(() => { shareStopped = true; setImmediate(() => app.quit()); });
  setTimeout(() => app.exit(0), 8000).unref();
});
