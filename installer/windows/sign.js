#!/usr/bin/env node
/**
 * File Name sign.js
 * NA7KR Packet Suite - Installer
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
 *
 */
/*
 * Code signing for the Windows builds (Packet Suite and DigiStation), see SIGNING.md.
 * Off unless WIN_SIGN_SHA1 holds the thumbprint of a certificate in the Windows certificate store.
 *   WIN_SIGN_TIMESTAMP  RFC 3161 time stamp server (default: Certum's)
 *   SIGNTOOL            path of signtool.exe (default: the copy in DigiStation's build dependencies)
 * By hand: node installer/windows/sign.js <file> ...
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const top = path.resolve(__dirname, '..', '..');

/** The certificate's thumbprint, or '' when signing is off. A value that is no thumbprint is an error, not "off". */
function thumbprint() {
  const raw = process.env.WIN_SIGN_SHA1 ?? '';
  // copied from the Windows certificate dialog it has spaces and an invisible mark in front
  const sha1 = raw.replace(/[\s:\u200e\u200f]/g, '').toUpperCase();
  if (sha1 && !/^[0-9A-F]{40}$/.test(sha1)) throw new Error('WIN_SIGN_SHA1 is not a certificate thumbprint (40 hex digits)');
  return sha1;
}

function signtool() {
  if (process.env.SIGNTOOL) return process.env.SIGNTOOL;
  for (const dir of [path.join(top, 'apps', 'digistation'), top]) {
    for (const pkg of ['@electron/windows-sign', 'electron-winstaller']) {
      const exe = path.join(dir, 'node_modules', pkg, 'vendor', 'signtool.exe');
      if (fs.existsSync(exe)) return exe;
    }
  }
  throw new Error('signtool.exe not found: run npm install in apps/digistation, or set SIGNTOOL');
}

/** Sign one file and check the signature. Returns false (file untouched) when signing is off; throws when it fails. */
function sign(file) {
  const sha1 = thumbprint();
  if (!sha1) return false;
  const tool = signtool();
  const server = process.env.WIN_SIGN_TIMESTAMP || 'http://time.certum.pl';
  console.log(`== sign ${path.basename(file)}`);
  execFileSync(tool, ['sign', '/sha1', sha1, '/fd', 'sha256', '/tr', server, '/td', 'sha256', file], { stdio: 'inherit' });
  execFileSync(tool, ['verify', '/pa', '/tw', file], { stdio: 'inherit' });
  return true;
}

module.exports = { sign, thumbprint };

if (require.main === module) {
  try {
    if (!thumbprint()) throw new Error('WIN_SIGN_SHA1 is not set');
    if (process.argv.length < 3) throw new Error('no files given');
    for (const f of process.argv.slice(2)) sign(f);
  } catch (e) { console.error(`sign: ${e.message}`); process.exit(1); }
}
