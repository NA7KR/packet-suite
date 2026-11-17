import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { Profile, Settings } from '../shared/types';

type StoredProfile = Profile & { loginPassEnc?: string; loginPassPlain?: string };
type StoredSettings = Omit<Settings, 'profiles'> & { profiles: StoredProfile[] };

const file = () => path.join(app.getPath('userData'), 'settings.json');

export function defaults(): StoredSettings {
  return {
    mycall: '',
    dataDir: path.join(app.getPath('documents'), 'Packet Terminal'),
    theme: 'dark',
    fontSize: 14,
    auto7plus: true,
    linesPerPart: 138,
    sevenPlusHead: '',
    sevenPlusFoot: '',
    logSessions: true,
    recentSends: [],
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
  return {
    ...s,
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
  persist({ ...next, mycall: next.mycall.trim().toUpperCase(), profiles });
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
};
