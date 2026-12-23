/**
 * File Name main.ts
 * NA7KR Packet Suite - Chat-NG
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
/* Chat-NG desktop app (Electron). `npm run desktop`, or the installer from `npm run dist:win`. */
import path from 'node:path';
import { runDesktop } from './shell';
import { boot } from '../main';

runDesktop({
  name: 'Chat-NG',
  slug: 'chat-ng',
  cookie: 'chatsess',
  configFile: 'chat.json',
  defaultWebPort: 8078,
  webPort: c => Number(c?.web?.port) || 8078,
  portsText: c => `Telnet ${c?.telnet?.port ?? 3600} · web ${c?.web?.port ?? 8078}`,
  boot: (dataDir, onExit) => boot(dataDir, onExit),
  root: path.join(__dirname, '..', '..'),
});
