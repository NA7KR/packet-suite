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
