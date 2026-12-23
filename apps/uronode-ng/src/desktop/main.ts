/**
 * File Name main.ts
 * NA7KR Packet Suite - URONode-NG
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
/* URONode-NG desktop app (Electron). `npm run desktop`, or the installer from `npm run dist:win`. */
import path from 'node:path';
import { runDesktop } from './shell';
import { boot } from '../main';

runDesktop({
  name: 'URONode-NG',
  slug: 'uronode-ng',
  cookie: 'urosess',
  configFile: 'uronode.json',
  defaultWebPort: 8076,
  webPort: c => Number(c?.web?.port) || 8076,
  portsText: c => `Telnet ${c?.telnet?.port ?? 3694} · AXUDP ${c?.ports?.find((p: any) => p.kind === 'axudp')?.udpPort ?? 10093} · console ${c?.web?.port ?? 8076}`,
  boot: (dataDir, onExit) => boot(dataDir, onExit),
  root: path.join(__dirname, '..', '..'),
});
