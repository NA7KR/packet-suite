import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Profile, Settings, WebSettings } from '../shared/types';

type StoredProfile = Profile & { loginPassEnc?: string; loginPassPlain?: string };
type StoredWeb = WebSettings & { passwordHash?: string; passwordSalt?: string };
type StoredSettings = Omit<Settings, 'profiles' | 'web'> & { profiles: StoredProfile[]; web: StoredWeb };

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

export function defaults(): StoredSettings {
  return {
    mycall: '',
    dataDir: path.join(app.getPath('documents'), 'DigiStation'),
    theme: 'dark',
    fontSize: 14,
    auto7plus: true,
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

function load(): StoredSettings {
  if (cache) return cache;
  try {
    cache = { ...defaults(), ...JSON.parse(fs.readFileSync(file(), 'utf8')) } as StoredSettings;
  } catch {
    cache = defaults();
  }
  return cache!;
}

function persist(s: StoredSettings) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, file());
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
  };
}

export function saveSettings(next: Settings): Settings {
  const old = load();
  const profiles: StoredProfile[] = next.profiles.map(p => {
    const prev = old.profiles.find(o => o.id === p.id);
    const { loginPassword, hasPassword, ...rest } = p;
    const stored: StoredProfile = { ...rest };
    if (loginPassword) {
      if (safeStorage.isEncryptionAvailable()) stored.loginPassEnc = safeStorage.encryptString(loginPassword).toString('base64');
      else stored.loginPassPlain = loginPassword;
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
  persist({ ...next, mycall: next.mycall.trim().toUpperCase(), profiles, web });
  return getSettings();
}

export function profileSecret(id: string): string | undefined {
  const p = load().profiles.find(x => x.id === id);
  if (!p) return undefined;
  if (p.loginPassEnc) {
    try { return safeStorage.decryptString(Buffer.from(p.loginPassEnc, 'base64')); } catch { return undefined; }
  }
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
  ft8Work: () => path.join(app.getPath('temp'), 'digistation-jt9'),
};
