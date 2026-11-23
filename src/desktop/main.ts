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
