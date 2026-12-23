/**
 * File Name main.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Part of : Desktop program
 * Purpose : Starts this app as a desktop program: its name, settings file, ports and boot function.
 */
/* FBB-NG desktop app (Electron). `npm run desktop`, or the installer from `npm run dist:win`. */
import path from 'node:path';
import { runDesktop } from './shell';
import { boot } from '../main';

runDesktop({
  name: 'FBB-NG',
  slug: 'fbb-ng',
  cookie: 'fbbsess',
  configFile: 'fbb.json',
  defaultWebPort: 8088,
  webPort: c => Number(c?.web?.port) || 8088,
  portsText: c => `Telnet ${c?.telnet?.port ?? 6300} · console ${c?.web?.port ?? 8088}`,
  boot: (dataDir, onExit) => { void onExit; return boot(dataDir); },
  root: path.join(__dirname, '..', '..'),
});
