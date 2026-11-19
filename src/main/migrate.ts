import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

/** The app was called "Packet Terminal" before it became DigiStation. */
const OLD_NAME = 'Packet Terminal';
export const APP_NAME = 'DigiStation';
export const ADIF_NAME = 'digistation.adi';
const OLD_ADIF = 'packet-terminal.adi';

/**
 * One-time move from the old name, run before settings are read:
 * - settings.json from the old user-data folder (profiles, rig, web login …)
 * - the data folder Documents/Packet Terminal → Documents/DigiStation, if it
 *   was left at the default
 * - Logs/packet-terminal.adi → Logs/digistation.adi
 * Anything that can't be moved (locked, already exists) is left where it is
 * and the old path keeps working.
 */
export function migrateFromPacketTerminal(): void {
  const userData = app.getPath('userData');
  const settingsFile = path.join(userData, 'settings.json');
  const oldSettings = path.join(app.getPath('appData'), OLD_NAME, 'settings.json');
  try {
    if (!fs.existsSync(settingsFile) && fs.existsSync(oldSettings)) {
      fs.mkdirSync(userData, { recursive: true });
      fs.copyFileSync(oldSettings, settingsFile);
    }
  } catch { /* start with defaults */ }

  let s: { dataDir?: string } | null = null;
  try { s = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { /* none yet */ }

  const docs = app.getPath('documents');
  const oldData = path.join(docs, OLD_NAME), newData = path.join(docs, APP_NAME);
  let dataDir = s?.dataDir || newData;
  if (path.resolve(dataDir) === path.resolve(oldData) && fs.existsSync(oldData) && !fs.existsSync(newData)) {
    try { fs.renameSync(oldData, newData); dataDir = newData; } catch { /* in use: keep the old folder */ }
  }
  if (s && s.dataDir !== dataDir) {
    s.dataDir = dataDir;
    try { fs.writeFileSync(settingsFile, JSON.stringify(s, null, 2)); } catch { /* ignore */ }
  }

  const logs = path.join(dataDir, 'Logs');
  const oldAdif = path.join(logs, OLD_ADIF), newAdif = path.join(logs, ADIF_NAME);
  try { if (fs.existsSync(oldAdif) && !fs.existsSync(newAdif)) fs.renameSync(oldAdif, newAdif); } catch { /* keep */ }
}
