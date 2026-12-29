/**
 * File Name secrets-test.js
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
 * Part of : Scripts – Tests in the real app
 * Purpose : Saved passwords with the system's real key store: those of older versions open, and the other way round.
 *
 * Run: npx electron scripts/secrets-test.js
 * On Linux it shows what this session has: with a keyring they are encrypted, without one plain text.
 */
const { app, safeStorage } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const userData = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ds-secrets-')), 'userData'), file = path.join(userData, 'settings.json');
fs.mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
const fail = m => { console.error('SECRETS FAIL: ' + m); app.exit(1); };
setTimeout(() => fail('timed out'), 40_000).unref();
const is = (what, got, want) => { if (got !== want) throw new Error(`${what}: ${got}, not ${want}`); console.log('ok  ' + what); };
const bbs = (id, more) => ({ id, name: id, kind: 'telnet', host: 'h', port: 23, eol: 'CR', charset: 'latin1', ...more });

app.whenReady().then(async () => {
  // gone in Electron 46, and then there is nothing left to compare with
  const old = safeStorage.encryptString && safeStorage.isEncryptionAvailable();
  const was = old ? safeStorage.encryptString('old-example').toString('base64') : undefined;
  fs.writeFileSync(file, JSON.stringify({ profiles: [bbs('old', was ? { loginPassEnc: was } : { loginPassPlain: 'old-example' }), bbs('broken', { loginPassEnc: Buffer.from('v10nonsense').toString('base64') })] }));
  const s = require('../dist/main/settings.js'), t0 = Date.now();
  await s.openSecrets();
  console.log(`old calls ${old ? 'encrypt' : 'do not encrypt'}, new calls ${s.secretsEncrypted() ? 'encrypt' : 'do not encrypt'}, opened in ${Date.now() - t0} ms`);
  is('a password that an older version saved', s.profileSecret('old'), 'old-example');
  is('one that can\'t be read', s.profileSecret('broken'), undefined);
  const now = s.getSettings();
  now.profiles.push(bbs('new', { loginPassword: 'new-example' }));
  await s.sealSecrets(now); s.saveSettings(now);
  is('a new password', s.profileSecret('new'), 'new-example');
  await s.openSecrets();
  is('… after a restart', s.profileSecret('new'), 'new-example');
  is('the old one after a save', s.profileSecret('old'), 'old-example');
  const text = fs.readFileSync(file, 'utf8'), p = JSON.parse(text).profiles.find(x => x.id === 'new');
  is('plain text in the file only when DigiStation says so', text.includes('new-example'), !s.secretsEncrypted());
  if (old && p.loginPassEnc) is('an older version can read the new one', safeStorage.decryptString(Buffer.from(p.loginPassEnc, 'base64')), 'new-example');
  console.log('SECRETS OK');
  try { fs.rmSync(path.dirname(userData), { recursive: true, force: true }); } catch { /* Windows: Electron still has it open */ }
  app.exit(0);
}).catch(e => fail(e.stack || e));
