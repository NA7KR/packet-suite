/* DXCluster-NG desktop app (Electron). `npm run desktop`, or the installer from `npm run dist:win`. */
import path from 'node:path';
import { runDesktop } from './shell';
import { boot } from '../main';

runDesktop({
  name: 'DXCluster-NG',
  slug: 'dxcluster-ng',
  cookie: 'dxcsess',
  configFile: 'dxcluster.json',
  defaultWebPort: 8074,
  webPort: c => Number(c?.web?.port) || 8074,
  portsText: c => `Telnet ${c?.telnet?.port ?? 7300} · console ${c?.web?.port ?? 8074}`,
  boot: (dataDir, onExit) => boot(dataDir, onExit),
  root: path.join(__dirname, '..', '..'),
});
