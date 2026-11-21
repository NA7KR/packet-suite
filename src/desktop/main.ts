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
