#!/usr/bin/env node
/**
 * File Name build-win.js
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
 * Build release/PacketSuite-Setup-<version>.exe on Windows:
 *   node installer/windows/build-win.js
 * Stages the built suite (runtime modules only), its own node.exe (Node 24 from nodejs.org, checksum checked,
 * cached in installer/windows/.cache), the setup launcher and services.ps1, then runs NSIS's makensis
 * (MAKENSIS=<path>, else the copy electron-builder keeps in %LOCALAPPDATA%\electron-builder\Cache).
 * With WIN_SIGN_SHA1 set the uninstaller and the installer are code signed (SIGNING.md).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { sign, thumbprint } = require('./sign');

const top = path.resolve(__dirname, '..', '..');
const win = __dirname;
// VERSION=0.1.19-dev.1 overrides it for a test-box build
const version = process.env.VERSION || require(path.join(top, 'package.json')).version;
const stage = path.join(win, '.stage');
const cache = path.join(win, '.cache');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', ...opts });

async function nodeExe() {
  fs.mkdirSync(cache, { recursive: true });
  const base = 'https://nodejs.org/dist/latest-v24.x/';
  const sums = await (await fetch(base + 'SHASUMS256.txt')).text();
  const line = sums.split('\n').find(l => /node-v24\.\d+\.\d+-win-x64\.zip$/.test(l.trim()));
  if (!line) throw new Error('no win-x64 zip in SHASUMS256.txt');
  const [sha, name] = line.trim().split(/\s+/);
  const zip = path.join(cache, name);
  if (!fs.existsSync(zip)) {
    console.log(`== download ${name}`);
    const buf = Buffer.from(await (await fetch(base + name)).arrayBuffer());
    fs.writeFileSync(zip + '.part', buf);
    fs.renameSync(zip + '.part', zip);
  }
  const got = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
  if (got !== sha) { fs.rmSync(zip); throw new Error(`${name}: checksum mismatch`); }
  const dir = path.join(cache, name.replace(/\.zip$/, ''));
  // Windows' own bsdtar reads zip files (Git's GNU tar on the PATH does not)
  if (!fs.existsSync(path.join(dir, 'node.exe'))) execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', cache], { stdio: 'inherit' });
  console.log(`== ${name} (sha256 ok)`);
  return path.join(dir, 'node.exe');
}

function copy(rel) {
  const from = path.join(top, rel);
  if (fs.existsSync(from)) fs.cpSync(from, path.join(stage, 'app', rel), { recursive: true });
}

function makensis() {
  if (process.env.MAKENSIS) return process.env.MAKENSIS;
  const c = path.join(process.env.LOCALAPPDATA ?? '', 'electron-builder', 'Cache');
  for (const d of fs.existsSync(c) ? fs.readdirSync(c).filter(x => x.startsWith('nsis-')) : []) {
    for (const sub of fs.readdirSync(path.join(c, d))) {
      const exe = path.join(c, d, sub, 'makensis.exe');
      if (fs.existsSync(exe)) return exe;
    }
  }
  throw new Error('makensis not found: install NSIS or set MAKENSIS');
}

(async () => {
  const signing = !!thumbprint();
  console.log('== build');
  run('npm', ['run', 'build'], { cwd: top });

  console.log('== stage');
  fs.rmSync(stage, { recursive: true, force: true });
  for (const f of ['package.json', 'package-lock.json']) copy(f);
  for (const d of ['packages/common', 'packages/setup', 'apps/fbb-ng', 'apps/uronode-ng', 'apps/dxcluster-ng', 'apps/chat-ng']) {
    for (const f of ['package.json', 'dist', 'web', 'data-default', 'README.md']) copy(`${d}/${f}`);
  }
  for (const d of fs.readdirSync(path.join(stage, 'app', 'apps'))) {
    fs.rmSync(path.join(stage, 'app', 'apps', d, 'dist', 'test'), { recursive: true, force: true });
    fs.rmSync(path.join(stage, 'app', 'apps', d, 'dist', 'desktop'), { recursive: true, force: true });
  }
  fs.rmSync(path.join(stage, 'app', 'packages', 'setup', 'dist', 'test'), { recursive: true, force: true });
  // runtime modules only; workspace packages become real folders (no junctions inside an installer)
  run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts', '--install-links'], { cwd: path.join(stage, 'app'), env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' } });
  fs.rmSync(path.join(stage, 'app', 'package-lock.json'));
  fs.mkdirSync(path.join(stage, 'node'));
  const nodeBin = await nodeExe();
  fs.copyFileSync(nodeBin, path.join(stage, 'node', 'node.exe'));
  // licenses travel with the files: the suite's GPL, and Node.js's own (MIT) for the bundled node.exe
  fs.copyFileSync(path.join(path.dirname(nodeBin), 'LICENSE'), path.join(stage, 'node', 'LICENSE'));
  fs.copyFileSync(path.join(top, 'LICENSE'), path.join(stage, 'LICENSE.txt'));
  fs.copyFileSync(path.join(top, 'CREDITS.md'), path.join(stage, 'CREDITS.md'));
  for (const f of ['services.ps1', 'packet-suite-setup.cmd']) {
    // Windows scripts want CR LF
    fs.writeFileSync(path.join(stage, f), fs.readFileSync(path.join(win, f), 'utf8').replace(/\r?\n/g, '\r\n'));
  }

  console.log('== makensis');
  const out = path.join(top, 'release', `PacketSuite-Setup-${version}.exe`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const nsis = (...defines) => run(`"${makensis()}"`, ['/V2', `/DVERSION=${version}`, `"/DSTAGE=${stage}"`, ...defines.map(d => `"/D${d}"`), `"${path.join(win, 'packet-suite.nsi')}"`]);
  if (signing) {
    const writer = path.join(cache, 'write-uninstaller.exe');
    const uninstaller = path.join(cache, 'Uninstall.exe');
    fs.mkdirSync(cache, { recursive: true });
    fs.rmSync(uninstaller, { force: true });
    nsis(`OUT=${writer}`, `WRITE_UNINSTALLER=${uninstaller}`);
    // it asks for administrator rights like the real installer; writing one file here needs none
    execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', writer], { stdio: 'inherit', env: { ...process.env, __COMPAT_LAYER: 'RunAsInvoker' } });
    if (!fs.existsSync(uninstaller)) throw new Error('the uninstaller was not written');
    sign(uninstaller);
    nsis(`OUT=${out}`, `UNINSTALLER=${uninstaller}`);
    sign(out);
  } else {
    nsis(`OUT=${out}`);
    console.log('== not signed (WIN_SIGN_SHA1 is not set)');
  }
  console.log(`== built ${path.relative(top, out)} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
})().catch(e => { console.error(`build-win: ${e.message}`); process.exit(1); });
