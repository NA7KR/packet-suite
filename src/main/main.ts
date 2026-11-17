import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PickedFile, SendRequest, SessionEvent, SessionInfo, Settings } from '../shared/types';
import { getSettings, saveSettings, profileSecret, dirs } from './settings';
import { SevenPlusStore, uniquePath } from './collector';
import { Session } from './session';
import { encode7plus, isCorrection, parseErrReport, makeCorrection, dosName } from './sevenplus';
import { serialModule } from './transports';

let win: BrowserWindow | null = null;
const sessions = new Map<string, Session>();
const store = new SevenPlusStore(dirs.incoming, dirs.downloads);

const send = (channel: string, payload: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};
store.on('update', t => send('transfer', t));

function createWindow() {
  const s = getSettings();
  nativeTheme.themeSource = s.theme;
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 480,
    title: 'Packet Terminal',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1216' : '#f6f7f9',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'renderer', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => { win = null; });
}

const emit = (e: SessionEvent) => send('session', e);

function need(id: string) {
  const s = sessions.get(id);
  if (!s) throw new Error('No such session');
  return s;
}

ipcMain.handle('settings:get', () => getSettings());
ipcMain.handle('settings:save', (_e, s: Settings) => {
  const saved = saveSettings(s);
  nativeTheme.themeSource = saved.theme;
  return saved;
});

ipcMain.handle('serial:list', async () => {
  try {
    const ports = await serialModule().list();
    return ports.map(p => ({ path: p.path, manufacturer: p.manufacturer, friendlyName: (p as { friendlyName?: string }).friendlyName }));
  } catch {
    return [];
  }
});

ipcMain.handle('session:open', (_e, profileId: string): SessionInfo => {
  const profile = getSettings().profiles.find(p => p.id === profileId);
  if (!profile) throw new Error('Unknown connection');
  const id = randomUUID();
  const session = new Session(id, profile, getSettings, store, emit, () => profileSecret(profileId), dirs.logs);
  sessions.set(id, session);
  setImmediate(() => session.start());
  const title = profile.kind === 'agw' && profile.target ? `${profile.name}` : profile.name;
  return { id, profileId, title, kind: profile.kind };
});

ipcMain.handle('session:close', (_e, id: string) => {
  const s = sessions.get(id);
  if (s) { s.dispose(); sessions.delete(id); }
});

ipcMain.handle('session:reconnect', (_e, id: string) => {
  const s = need(id);
  if (s.connected) s.close();
  setTimeout(() => s.start(), 300);
});

ipcMain.handle('session:disconnect', (_e, id: string) => need(id).close());
ipcMain.handle('session:stopSending', (_e, id: string) => need(id).stopSending());

ipcMain.handle('session:send',(_e, id: string, text: string) => need(id).send(text));

ipcMain.handle('file:pick', async (_e, title: string) => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { title: title || 'Choose a file', properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  return { path: p, name: path.basename(p), size: fs.statSync(p).size };
});

ipcMain.handle('file:info', (_e, p: string) => {
  try { return { path: p, name: path.basename(p), size: fs.statSync(p).size }; } catch { return null; }
});

ipcMain.handle('session:send7plus',async (_e, id: string, req: SendRequest) => {
  const s = need(id);
  if (!s.connected) { s.notice('Not connected — connect first, then Send 7PLUS.', 'warn'); return; }
  try {
    if (req.raw) await s.sendTextFile(req.path, req.head, req.foot);
    else await s.send7plus(req.path, { head: req.head, foot: req.foot, linesPerPart: req.linesPerPart });
  } catch (e) {
    s.notice(`Send 7PLUS failed: ${(e as Error).message}`, 'error');
  }
});

ipcMain.handle('7plus:encodeToFiles', async () => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { title: 'Encode file to 7PLUS', properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  const s = getSettings();
  const enc = encode7plus(path.basename(file), fs.readFileSync(file), s.linesPerPart, fs.statSync(file).mtime);
  const out = dirs.outgoing();
  fs.mkdirSync(out, { recursive: true });
  for (const p of enc.parts) fs.writeFileSync(path.join(out, p.fileName), Buffer.from(p.lines.join('\n') + '\n', 'latin1'));
  shell.openPath(out);
  return `${enc.parts.length} file${enc.parts.length > 1 ? 's' : ''} written to ${out}`;
});

ipcMain.handle('7plus:decodeFiles', async () => {
  if (!win) return;
  const r = await dialog.showOpenDialog(win, {
    title: 'Decode 7PLUS files',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '7PLUS', extensions: ['7pl', 'cor', 'err', 'c01', 'c02','p01', 'p02', 'p03', 'p04', 'p05', 'p06', 'p07', 'p08', 'p09', 'p0a', 'p0b', 'p0c', 'p0d', 'p0e', 'p0f', 'upl', 'txt', 'msg', 'log'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled) return [];
  const made: PickedFile[] = [];
  for (const f of r.filePaths) {
    const text = fs.readFileSync(f).toString('latin1');
    if (isCorrection(text)) { store.addCorrectionText(text); continue; }
    const report = parseErrReport(text);
    if (report) {
      // Someone's error report for a file we sent: build the correction from our original.
      const o = await dialog.showOpenDialog(win, {
        title: `Original file for ${report.fullName || report.hdrName} (${report.size.toLocaleString()} bytes)`,
        properties: ['openFile'],
      });
      if (o.canceled || !o.filePaths[0]) continue;
      const cor = makeCorrection(report, fs.readFileSync(o.filePaths[0]));
      const out = dirs.outgoing();
      fs.mkdirSync(out, { recursive: true });
      const corPath = uniquePath(out, `${dosName(report.hdrName).base}.cor`);
      fs.writeFileSync(corPath, cor, 'latin1');
      made.push({ path: corPath, name: path.basename(corPath), size: fs.statSync(corPath).size });
      continue;
    }
    store.addPartText(text, f);
  }
  return made;
});

ipcMain.handle('7plus:list', () => store.list());
ipcMain.handle('7plus:clear', () => store.clearFinished());

ipcMain.handle('open:folder', (_e, which: keyof typeof dirs | 'downloads' | 'incoming' | 'logs' | 'outgoing' | 'data') => {
  const d = dirs[which as keyof typeof dirs]();
  fs.mkdirSync(d, { recursive: true });
  shell.openPath(d);
});
ipcMain.handle('open:file', (_e, p: string) => shell.showItemInFolder(p));

ipcMain.handle('choose:dataDir', async () => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { title: 'Folder for downloads, 7PLUS parts and logs', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, dataDir: dirs.data() }));

app.whenReady().then(() => {
  try { store.rescan(); } catch { /* ignore */ }
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('window-all-closed', () => {
  for (const s of sessions.values()) s.dispose();
  sessions.clear();
  app.quit();
});
