/**
 * File Name settings.ts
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
 * Purpose : Reads, checks and writes settings.json, with the defaults and the encrypted secrets.
 */
import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AiSettings, LogSettings, Profile, RemoteSettings, Settings, WebSettings, WindowBounds } from '../shared/types';
import { makePassword, type StoredPassword } from './remoteauth';
import { parseSettings } from './settings-load';
import { saveFile } from './safefile';
import { cleanPalettes, type OwnPalette } from '../shared/waterfall';

/** A connection as stored: the password encrypted, or plain where the system offers no encryption. */
type StoredProfile = Profile & { loginPassEnc?: string; loginPassPlain?: string };
/** The web interface's settings as stored: only a hash of the password. */
type StoredWeb = WebSettings & { passwordHash?: string; passwordSalt?: string };
/** Logging settings as stored, with their secrets encrypted. */
type StoredLog = LogSettings & { wrlKeyEnc?: string; wrlKeyPlain?: string; lotwPassEnc?: string; lotwPassPlain?: string; hrdLogPassEnc?: string; hrdLogPassPlain?: string };
/** AI settings as stored, with the key encrypted. */
type StoredAi = AiSettings & { keyEnc?: string; keyPlain?: string };
/** Remote access settings as stored. */
type StoredRemote = RemoteSettings & { password?: StoredPassword; keyEnc?: string; keyPlain?: string };
/** settings.json. Secrets stay in this file: getSettings leaves them out. */
type StoredSettings = Omit<Settings, 'profiles' | 'web' | 'logging'> & { profiles: StoredProfile[]; web: StoredWeb; logging?: StoredLog };

const defaultWeb = (): StoredWeb => ({ enabled: false, port: 8073, bindAll: false, username: '' });

/** Check a web login against the stored scrypt hash. */
export function checkWebLogin(user: string, pass: string): boolean {
  const w = load().web;
  if (!w?.passwordHash || !w.passwordSalt) return false;
  const want = Buffer.from(w.passwordHash, 'hex');
  const got = scryptSync(pass, Buffer.from(w.passwordSalt, 'hex'), want.length);
  const userOk = user.trim().toUpperCase() === (w.username || load().mycall).trim().toUpperCase();
  return timingSafeEqual(got, want) && userOk;
}

export function webConfig(): StoredWeb {
  return { ...defaultWeb(), ...load().web };
}

const file = () => path.join(app.getPath('userData'), 'settings.json');

/** The settings of a fresh install. A new setting needs its default here, or must be optional. */
export function defaults(): StoredSettings {
  return {
    mycall: '',
    dataDir: path.join(app.getPath('documents'), 'DigiStation'),
    theme: 'dark',
    fontSize: 14,
    auto7plus: true,
    yappAuto: true,
    linesPerPart: 138,
    sevenPlusHead: '',
    sevenPlusFoot: '',
    logSessions: true,
    recentSends: [],
    web: defaultWeb(),
    ft8: { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false },
    profiles: [
      {
        id: 'monitor-local', name: 'Monitor (Direwolf on this PC)', kind: 'monitor',
        host: '127.0.0.1', port: 8000, eol: 'CR', charset: 'latin1',
      },
    ],
  };
}

let cache: StoredSettings | null = null;
let loadWarning: string | null = null;

/** A one-time message if the settings file was corrupt and had to be set aside (the UI shows it at startup). */
export function takeSettingsWarning(): string | null {
  const w = loadWarning;
  loadWarning = null;
  return w;
}

/** Reads settings.json once. One that cannot be read is kept beside it as a copy, not overwritten. */
function load(): StoredSettings {
  if (cache) return cache;
  let raw = '';
  try { raw = fs.readFileSync(file(), 'utf8'); } catch { /* no file yet: use defaults quietly */ }
  const { settings, corrupt } = parseSettings(raw, defaults());
  cache = settings as StoredSettings;
  if (corrupt) {
    // Do not overwrite the unreadable file on the next save: keep it so the user can recover their settings.
    const bad = `${file()}.bad-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.renameSync(file(), bad);
      loadWarning = `Your settings file could not be read and was set aside as\n${bad}\nDigiStation started with default settings.`;
    } catch (e) {
      loadWarning = `Your settings file could not be read (${(e as Error).message}). DigiStation started with default settings.`;
    }
    console.error(`settings: ${loadWarning.replace(/\n/g, ' ')}`);
  }
  return cache!;
}

/** Writes settings.json in one step. */
function persist(s: StoredSettings) {
  // owner read/write only: the file holds the web password hash (and, where safeStorage is absent, in clear).
  // mode on writeFileSync only applies when the file is created, so chmod the result too. No-op on Windows.
  saveFile(file(), JSON.stringify(s, null, 2), 0o600);
  try { fs.chmodSync(file(), 0o600); } catch { /* not POSIX, or already right */ }
  cache = s;
}

/** Settings as the renderer sees them: no secrets. */
export function getSettings(): Settings {
  const s = load();
  const { passwordHash, passwordSalt, newPassword, ...web } = { ...defaultWeb(), ...s.web };
  return {
    ...s,
    web: { ...web, hasPassword: !!passwordHash },
    profiles: s.profiles.map(({ loginPassEnc, loginPassPlain, loginPassword, ...p }) => ({
      ...p, hasPassword: !!(loginPassEnc || loginPassPlain),
    })),
    logging: s.logging ? (({ wrlKeyEnc, wrlKeyPlain, wrlKey, lotwPassEnc, lotwPassPlain, lotwPassword, hrdLogPassEnc, hrdLogPassPlain, hrdLogPassword, ...l }) =>
      ({ ...l, hasWrlKey: !!(wrlKeyEnc || wrlKeyPlain), hasLotwPassword: !!(lotwPassEnc || lotwPassPlain), hasHrdLogPassword: !!(hrdLogPassEnc || hrdLogPassPlain) }))(s.logging) : undefined,
    remote: s.remote ? (({ password, keyEnc, keyPlain, newPassword, ...r }) => ({ ...r, hasPassword: !!password }))(s.remote as StoredRemote) : undefined,
    scanAi: s.scanAi ? (({ keyEnc, keyPlain, key, ...a }) => ({ ...a, hasKey: !!(keyEnc || keyPlain) }))(s.scanAi as StoredAi) : undefined,
  };
}

// ------------------------------------------------------------ secrets
//
// Electron encrypts and decrypts them only with calls that must be waited for. They are asked for in many places that
// can't wait, so all of them are decrypted once at the start (openSecrets), and new ones are encrypted before the save
// (sealSecrets). In clear they are only in memory, in the main process.

/** a secret as settings.json has it: encrypted, or plain where the system has no keyring */
type Sealed = { enc?: string; plain?: string };
/** encrypted (as stored) → in clear */
const opened = new Map<string, string>();
/** new secrets, ready to be saved */
const sealed = new Map<string, Sealed>();
/** a key for remote access, made and encrypted before it is needed */
let spareKey = '';
let encrypted: boolean | undefined;
/** what could not be decrypted, said once each: some secrets are asked for again and again */
const unreadable = new Set<string>();
const why = new Map<string, string>();

/** Encrypts one text; null when the system has no keyring. */
async function encrypt(text: string): Promise<Buffer | null> {
  if (!await safeStorage.isAsyncEncryptionAvailable()) return null;
  const b = await safeStorage.encryptStringAsync(text);
  // on Linux without a keyring Electron "encrypts" with a key that everybody knows, and marks that v10
  return process.platform === 'linux' && b.subarray(0, 3).toString('latin1') === 'v10' ? null : b;
}

/** Whether passwords and keys are really stored encrypted here. On Linux without a keyring they are not. Known after openSecrets. */
export function secretsEncrypted(): boolean { return encrypted ?? process.platform !== 'linux'; }

/** Decrypts the stored secrets, for the calls below. At the start, when Electron is ready. One that can't be read is named when it is asked for. */
export async function openSecrets(): Promise<void> {
  const s = load(), l = s.logging, a = s.scanAi as StoredAi | undefined, r = s.remote as StoredRemote | undefined;
  opened.clear();
  try { encrypted = !!await encrypt('test'); } catch { encrypted = false; }
  await Promise.all([...s.profiles.map(p => p.loginPassEnc), l?.wrlKeyEnc, l?.lotwPassEnc, l?.hrdLogPassEnc, a?.keyEnc, r?.keyEnc].map(async enc => {
    if (!enc) return;
    try { opened.set(enc, (await safeStorage.decryptStringAsync(Buffer.from(enc, 'base64'))).result); } catch (e) { why.set(enc, (e as Error).message); }
  }));
}

/** Encrypts the new passwords and keys in settings that are about to be saved. A locked keyring gets `wait` ms to be unlocked. */
export async function sealSecrets(next: Settings, wait = 60_000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('Nothing is saved: the system\'s keyring does not answer. Unlock it and save again.')), wait); });
  try { await Promise.race([sealAll(next), late]); } finally { clearTimeout(timer); }
}
/** The work of sealSecrets. */
async function sealAll(next: Settings): Promise<void> {
  const l = next.logging, r = load().remote as StoredRemote | undefined;
  // saveSettings makes a key when there is none, or when an unreadable one is replaced by turning remote access off and on
  const needKey = !!next.remote?.enabled && (!r?.enabled || !(r.keyEnc || r.keyPlain));
  if (needKey && !spareKey) spareKey = randomBytes(32).toString('hex');
  for (const text of [...next.profiles.map(p => p.loginPassword), l?.hrdLogPassword, l?.lotwPassword, l?.wrlKey?.trim(), next.scanAi?.key?.trim(), needKey ? spareKey : undefined]) {
    if (!text) continue;
    const b = await encrypt(text), enc = b?.toString('base64');
    encrypted = !!enc;
    if (enc) opened.set(enc, text);
    sealed.set(text, enc ? { enc } : { plain: text });
  }
}
/** A new secret as it is stored. sealSecrets has been given it before. */
function seal(text: string): Sealed {
  const s = sealed.get(text);
  if (!s) throw new Error('settings: a new password has to go through sealSecrets');
  return s;
}

/** A stored secret in clear, or undefined when it can't be read here (settings from another computer or user). The log says which. */
function unlock(what: string, enc: string): string | undefined {
  const text = opened.get(enc);
  if (text === undefined && !unreadable.has(what)) {
    console.error(`settings: ${what} is saved but can't be decrypted (${why.get(enc) ?? 'the keyring has not answered yet'}). Type it again in Settings.`);
    unreadable.add(what);
  }
  return text;
}

/** The station's key for the introduction server and what its password is checked against (never given to the windows). */
export function remoteSecret(): { key?: string; password?: StoredPassword } {
  const r = load().remote as StoredRemote | undefined;
  let key = r?.keyPlain;
  if (r?.keyEnc) key = unlock('the remote access key', r.keyEnc);
  return { key, password: r?.password };
}

/** The AI's API key, for asking about the mode scanner's clips (never given to the windows). */
export function aiSecret(): string | undefined {
  const a = load().scanAi as StoredAi | undefined;
  if (a?.keyEnc) return unlock('the AI key', a.keyEnc);
  return a?.keyPlain;
}

/** The World Radio League API key, for sending QSOs (never given to the windows). */
export function wrlSecret(): string | undefined {
  const l = load().logging;
  if (l?.wrlKeyEnc) return unlock('the World Radio League key', l.wrlKeyEnc);
  return l?.wrlKeyPlain;
}

/** The LoTW website password, for downloading the user's log (never given to the windows). */
export function lotwSecret(): string | undefined {
  const l = load().logging;
  if (l?.lotwPassEnc) return unlock('the LoTW password', l.lotwPassEnc);
  return l?.lotwPassPlain;
}

/** HRD Logbook's MySQL password (never given to the windows). */
export function hrdLogSecret(): string | undefined {
  const l = load().logging;
  if (l?.hrdLogPassEnc) return unlock('the HRD Logbook password', l.hrdLogPassEnc);
  return l?.hrdLogPassPlain;
}

/** Saves settings. Secrets come in only when changed, and through sealSecrets first; an absent one keeps the stored one. */
export function saveSettings(next: Settings): Settings {
  const old = load();
  const profiles: StoredProfile[] = next.profiles.map(p => {
    const prev = old.profiles.find(o => o.id === p.id);
    const { loginPassword, hasPassword, ...rest } = p;
    const stored: StoredProfile = { ...rest };
    if (loginPassword) {
      ({ enc: stored.loginPassEnc, plain: stored.loginPassPlain } = seal(loginPassword));
    } else if (hasPassword && prev) {
      stored.loginPassEnc = prev.loginPassEnc;
      stored.loginPassPlain = prev.loginPassPlain;
    }
    return stored;
  });
  const prevWeb = { ...defaultWeb(), ...old.web };
  const { newPassword, hasPassword, ...webIn } = { ...defaultWeb(), ...next.web };
  const web: StoredWeb = { ...webIn, passwordHash: prevWeb.passwordHash, passwordSalt: prevWeb.passwordSalt };
  if (newPassword) {
    const salt = randomBytes(16);
    web.passwordSalt = salt.toString('hex');
    web.passwordHash = scryptSync(newPassword, salt, 32).toString('hex');
  }
  web.port = Math.min(65535, Math.max(1024, Number(web.port) || 8073));
  if (web.enabled && !web.passwordHash) web.enabled = false; // never run the web interface without a password
  // the WRL key: a new one is encrypted; none given keeps the old one, unless it was cleared
  let logging: StoredLog | undefined;
  if (next.logging) {
    const { wrlKey, hasWrlKey, lotwPassword, hasLotwPassword, hrdLogPassword, hasHrdLogPassword, ...l } = next.logging;
    logging = { ...l };
    if (hrdLogPassword) {
      ({ enc: logging.hrdLogPassEnc, plain: logging.hrdLogPassPlain } = seal(hrdLogPassword));
    } else if (hasHrdLogPassword !== false && old.logging) {
      logging.hrdLogPassEnc = old.logging.hrdLogPassEnc;
      logging.hrdLogPassPlain = old.logging.hrdLogPassPlain;
    }
    if (lotwPassword) {
      ({ enc: logging.lotwPassEnc, plain: logging.lotwPassPlain } = seal(lotwPassword));
    } else if (hasLotwPassword !== false && old.logging) {
      logging.lotwPassEnc = old.logging.lotwPassEnc;
      logging.lotwPassPlain = old.logging.lotwPassPlain;
    }
    if (wrlKey) {
      ({ enc: logging.wrlKeyEnc, plain: logging.wrlKeyPlain } = seal(wrlKey.trim()));
    } else if (hasWrlKey !== false && old.logging) {
      logging.wrlKeyEnc = old.logging.wrlKeyEnc;
      logging.wrlKeyPlain = old.logging.wrlKeyPlain;
    }
  }
  // the AI key: the same way
  let scanAi: StoredAi | undefined;
  if (next.scanAi) {
    const { key, hasKey, ...a } = next.scanAi;
    scanAi = { ...a, provider: (['claude', 'openai'] as const).find(p => p === a.provider) ?? 'off' };
    const was = old.scanAi as StoredAi | undefined;
    if (key) {
      ({ enc: scanAi.keyEnc, plain: scanAi.keyPlain } = seal(key.trim()));
    } else if (hasKey !== false && was) {
      scanAi.keyEnc = was.keyEnc;
      scanAi.keyPlain = was.keyPlain;
    }
  }
  // remote access: the key is made the first time it is turned on; a new password replaces the old one, none given keeps it
  let remote: StoredRemote | undefined;
  if (next.remote) {
    const { newPassword: pw, hasPassword: _h, ...r } = next.remote, was = old.remote as StoredRemote | undefined;
    remote = { ...r, password: pw ? makePassword(pw) : was?.password, keyEnc: was?.keyEnc, keyPlain: was?.keyPlain };
    // turned off and on again: a key that can't be read here (settings from another computer or user) gives way to a new one
    if (remote.enabled && !was?.enabled && remote.keyEnc && !remoteSecret().key) remote.keyEnc = undefined;
    if (remote.enabled && !remote.keyEnc && !remote.keyPlain) {
      ({ enc: remote.keyEnc, plain: remote.keyPlain } = seal(spareKey));
      spareKey = '';
    }
  }
  // window places and the waterfall's palettes have their own calls; the renderer's copy may be older
  persist({ ...next, mycall: next.mycall.trim().toUpperCase(), profiles, web, logging, scanAi, remote, windowBounds: old.windowBounds, palettes: old.palettes });
  return getSettings();
}

/** Remember where an extra window was (DX cluster windows). */
export function setWindowBounds(key: string, b: WindowBounds | undefined) {
  const s = load();
  const all = { ...s.windowBounds };
  if (b) all[key] = b; else delete all[key];
  persist({ ...s, windowBounds: all });
}

/** Saves the waterfall palettes the user imported; what is not right is left out. */
export function setPalettes(raw: unknown): OwnPalette[] {
  const palettes = cleanPalettes(raw);
  persist({ ...load(), palettes });
  return palettes;
}

/** A connection's password. For the main process only: never send it to a window. */
export function profileSecret(id: string): string | undefined {
  const p = load().profiles.find(x => x.id === id);
  if (!p) return undefined;
  if (p.loginPassEnc) return unlock(`the password of "${p.name}"`, p.loginPassEnc);
  return p.loginPassPlain;
}

export const dirs = {
  data: () => load().dataDir,
  downloads: () => path.join(load().dataDir, 'Downloads'),
  incoming: () => path.join(load().dataDir, '7plus', 'incoming'),
  outgoing: () => path.join(load().dataDir, '7plus', 'outgoing'),
  logs: () => path.join(load().dataDir, 'Logs'),
  mail: () => path.join(load().dataDir, 'Mail'),
  ft8: () => path.join(load().dataDir, 'FT8'),
  wefax: () => path.join(load().dataDir, 'WEFAX'),
  clips: () => path.join(load().dataDir, 'Scan clips'),
  sstv: () => path.join(load().dataDir, 'SSTV'),
  ft8Work: () => path.join(app.getPath('temp'), 'digistation-jt9'),
};
