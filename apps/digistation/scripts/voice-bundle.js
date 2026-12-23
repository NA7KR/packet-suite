/**
 * File Name voice-bundle.js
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
 * Part of : Scripts – Build
 * Purpose : Collects the digital voice programs for the Windows installer.
 *
 * Collects the digital-voice programs for the Windows installer: codec2, rade_c and m17-tools as built by
 * scripts/freedv-tools-windows.ps1, with their licences, in .voice/voice (package.json, extraResources), and their
 * sources in .voice/DigiStation-voice-sources.zip, which has to go with every release that has the programs.
 *   node scripts/voice-bundle.js C:/freedv-tools      collect
 *   node scripts/voice-bundle.js --check              is everything there? (npm run dist:win)
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const OUT = path.join(__dirname, '..', '.voice'), VOICE = path.join(OUT, 'voice'), SOURCES = path.join(OUT, 'DigiStation-voice-sources.zip');
const SETS = {
  codec2: ['codec2/build/src', ['freedv_rx.exe', 'freedv_tx.exe', 'libcodec2.dll']],
  rade: ['rade_c/build/src', ['rade_rx_iq.exe', 'rade_tx_iq.exe', 'lpcnet_demo.exe', 'librade.dll']],
  m17: ['m17-tools/build/apps', ['m17-mod.exe', 'm17-demod.exe', 'libcodec2.dll', /^libboost_program_options.*\.dll$/]],
};
const LICENCES = {
  'codec2-LGPL-2.1.txt': 'codec2/COPYING', 'rade_c-BSD.txt': 'rade_c/LICENSE', 'opus-BSD.txt': 'rade_c/build/build_opus-prefix/src/build_opus/COPYING',
  'm17-tools-GPL-3.0.txt': 'm17-tools/LICENSE', 'boost.txt': 'boost/LICENSE_1_0.txt', 'mingw-w64-runtime.txt': 'w64devkit/COPYING.MinGW-w64-runtime.txt',
};
const README = `Digital voice programs that come with DigiStation. DigiStation starts them; they are programs of their own.

codec2 1.2.0     github.com/drowe67/codec2, GNU LGPL version 2.1
rade_c           github.com/freedv/rade_c, BSD 2-Clause, with Opus 1.6.1 (BSD 3-Clause, Xiph.Org and others)
m17-tools        github.com/M17-Project/m17-tools, GNU GPL version 3, with codec2 and Boost.Program_options (Boost licence)
Built with GCC and the MinGW-w64 runtime (w64devkit). The licences are in the folder licences.

The source of the programs and the script that builds them are with each DigiStation release, as DigiStation-voice-sources.zip:
https://github.com/NA7KR/packet-suite/releases
`;
const names = (dir, list) => list.flatMap(n => (typeof n === 'string' ? [n] : fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => n.test(f)) : []));

if (process.argv[2] === '--check') {
  const miss = [SOURCES, ...Object.keys(LICENCES).map(l => path.join(VOICE, 'licences', l)), ...Object.entries(SETS).flatMap(([k, [, l]]) => l.filter(x => typeof x === 'string').map(f => path.join(VOICE, k, f)))].filter(f => !fs.existsSync(f));
  if (miss.length) { console.error('The voice programs are not there. Run scripts/freedv-tools-windows.ps1, then node scripts/voice-bundle.js <its folder>. Missing:\n' + miss.join('\n')); process.exit(1); }
  process.exit(0);
}
const from = process.argv[2];
if (!from || !fs.existsSync(from)) { console.error('Give the folder that scripts/freedv-tools-windows.ps1 made.'); process.exit(1); }
fs.rmSync(OUT, { recursive: true, force: true });
const strip = path.join(from, 'w64devkit/bin/strip.exe');
for (const [k, [dir, list]] of Object.entries(SETS)) {
  const to = path.join(VOICE, k), src = path.join(from, dir), all = names(src, list);
  if (all.length < list.length) throw new Error(`not all of ${k} is in ${src}`);
  fs.mkdirSync(to, { recursive: true });
  for (const f of all) { fs.copyFileSync(path.join(src, f), path.join(to, f)); if (spawnSync(strip, [path.join(to, f)]).status !== 0) throw new Error('strip ' + f); }
}
fs.mkdirSync(path.join(VOICE, 'licences'));
for (const [n, f] of Object.entries(LICENCES)) fs.copyFileSync(path.join(from, f), path.join(VOICE, 'licences', n));
fs.writeFileSync(path.join(VOICE, 'README.txt'), README.replace(/\n/g, '\r\n'));
// the sources as they were downloaded (the script has their addresses and checksums)
const src = path.join(OUT, 'sources');
fs.mkdirSync(src);
const dl = path.join(from, 'downloads'), zip = (re, name) => { const f = fs.readdirSync(dl).filter(x => re.test(x)); if (f.length !== 1) throw new Error('source of ' + name); fs.copyFileSync(path.join(dl, f[0]), path.join(src, name + '-' + f[0])); };
const ps = fs.readFileSync(path.join(__dirname, 'freedv-tools-windows.ps1'), 'utf8'), url = v => path.basename(new RegExp('\\$' + v + ' = \'(.+?)\'').exec(ps)[1]).replace(/\./g, '\\.');
zip(new RegExp('^' + url('CODEC2') + '$'), 'codec2'); zip(new RegExp('^' + url('RADE') + '$'), 'rade_c'); zip(new RegExp('^' + url('M17') + '$'), 'm17-tools'); zip(/^boost-.*\.tar\.gz$/, 'boost');
fs.copyFileSync(path.join(from, 'rade_c/build/opus-download/opus-1.6.1.tar.gz'), path.join(src, 'opus-1.6.1.tar.gz'));
fs.copyFileSync(path.join(__dirname, 'freedv-tools-windows.ps1'), path.join(src, 'freedv-tools-windows.ps1'));
fs.writeFileSync(path.join(src, 'README.txt'), README.replace(/\n/g, '\r\n'));
if (spawnSync(path.join(process.env.SystemRoot, 'System32/tar.exe'), ['-a', '-c', '-f', SOURCES, '-C', src, '.'], { stdio: 'inherit' }).status !== 0) throw new Error('zip');
fs.rmSync(src, { recursive: true });
let n = 0; const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) walk(path.join(d, e.name)); else n += fs.statSync(path.join(d, e.name)).size; }; walk(VOICE);
console.log(`voice programs: ${(n / 1e6).toFixed(1)} MB, sources: ${(fs.statSync(SOURCES).size / 1e6).toFixed(1)} MB`);
