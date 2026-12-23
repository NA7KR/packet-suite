#!/usr/bin/env node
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
 * Part of : Start-up
 * Purpose : Starts the node, or sets a password from the command line.
 *
 * URONode-NG entry point.
 *
 *   node dist/main.js [--data DIR]                  start the node
 *   node dist/main.js --data DIR --passwd CALL PW   set a password (add --sysop for sysop rights)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ConfigStore } from './config';
import { Store } from './store';
import { SharedAccounts } from './accounts';
import { Node, SOFTWARE, VERSION } from './node';
import { bus } from './bus';
import { startTelnetServer } from './transports/telnet';
import { radiosReleased, rememberKeyed, unkeyLeftRadios } from './transports/ptt';
import { runSession } from './shell/session';
import { WebConsole } from './web/server';
import { NodeStats } from './stats';
import { onStopRequest } from '@na7kr/packet-common/dist/stopfile';

/** The word after an option on the command line. */
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** onExit: what "Restart node" in the web console does once everything is closed (75 = restart). */
export function boot(dataDir: string, onExit: (code: number) => void = code => process.exit(code)) {
  fs.mkdirSync(dataDir, { recursive: true });
  bus.setLogDir(path.join(dataDir, 'logs'));
  const conf = new ConfigStore(dataDir);
  const store = new Store(dataDir);
  if (conf.cfg.accounts?.file) store.shared = new SharedAccounts(conf.cfg.accounts.file, 'node');
  const node = new Node(conf, store);
  node.runSession = (ch, via, from, call, sysop) => runSession(node, ch, via, from, call, sysop);
  bus.info('main', `${SOFTWARE} ${VERSION} starting as ${node.nodeId}, data in ${path.resolve(dataDir)}`);
  if (node.call.startsWith('N0CALL')) bus.warn('main', `edit ${conf.file} (or Settings in the web console) to set the node's callsign`);

  // first run: a password for the sysop, so the web console can be used
  store.ensureUser(node.sysop);
  const sysop = store.getUser(node.sysop)!;
  if (!sysop.password && !store.shared?.ensureApp(node.sysop, 'node start-up')) {
    const pw = crypto.randomBytes(9).toString('base64url');
    store.updateUser(node.sysop, { password: Store.hashPassword(pw), sysop: true });
    store.flush();
    const f = path.join(dataDir, 'INITIAL-SYSOP-PASSWORD.txt');
    fs.writeFileSync(f, `Sysop login for the web console and telnet:\n  callsign: ${node.sysop}\n  password: ${pw}\nChange it under My account in the web console, then delete this file.\n`);
    bus.warn('main', `sysop ${node.sysop} password written to ${f}`);
  } else if (!sysop.sysop) store.updateUser(node.sysop, { sysop: true });

  node.stats = new NodeStats(node, dataDir);
  node.stats.start();
  // a radio that was keyed when the node last ended without a proper stop: its port unkeys it, or else unkeyLeftRadios()
  rememberKeyed(path.join(dataDir, 'radio-keyed.json'));
  node.start();
  unkeyLeftRadios();
  const closers: (() => void)[] = [];

  if (conf.cfg.telnet.enabled) {
    const srv = startTelnetServer(conf.cfg.telnet.bind, conf.cfg.telnet.port, ch => void runSession(node, ch, 'telnet', ch.remote));
    closers.push(() => srv.close());
  }

  let web: WebConsole | null = null;
  if (conf.cfg.web.enabled) {
    web = new WebConsole(node, dataDir);
    web.listen(conf.cfg.web.bind, conf.cfg.web.port);
    closers.push(() => web!.close());
  }

  /** Stop everything without ending the process (the desktop app reuses it). */
  const stop = () => new Promise<void>(resolve => {
    if (node.shuttingDown) { resolve(); return; }
    bus.info('main', 'shutting down');
    node.stop();
    for (const c of closers) { try { c(); } catch { /* ignore */ } }
    // the ports stop after 1 s; a radio that is still keyed gets up to 10 s more
    setTimeout(() => { void radiosReleased().then(() => { node.stats?.stop(); store.close(); resolve(); }); }, 1500);
  });
  /** Stop, then leave. Exit code 75 asks the service or the desktop app to start us again. */
  const shutdown = (restart: unknown = false) => {
    if (node.shuttingDown) return;
    void stop().then(() => onExit(restart === true ? 75 : 0));
  };
  node.on('shutdown', shutdown);
  return { node, web, shutdown, stop };
}

if (require.main === module) {
  const dataDir = arg('--data') ?? process.env.URO_DATA ?? path.join(process.cwd(), 'data');

  if (process.argv.includes('--passwd')) {
    const call = arg('--passwd'), pw = process.argv[process.argv.indexOf('--passwd') + 2];
    if (!call || !pw) { console.error('usage: --passwd CALL PASSWORD [--sysop]'); process.exit(1); }
    const store = new Store(dataDir);
    const accFile = new ConfigStore(dataDir).cfg.accounts?.file;
    if (accFile) store.shared = new SharedAccounts(accFile, 'node');
    store.updateUser(call, { password: Store.hashPassword(pw), ...(process.argv.includes('--sysop') ? { sysop: true } : {}) });
    store.close();
    console.log(`password set for ${Store.base(call)}${process.argv.includes('--sysop') ? ' (sysop)' : ''}`);
    process.exit(0);
  }

  const { shutdown } = boot(dataDir);
  process.on('SIGINT', () => shutdown());
  process.on('SIGTERM', () => shutdown());
  onStopRequest(() => shutdown());
  process.on('uncaughtException', e => bus.error('main', `uncaught: ${e.stack || e}`));
  process.on('unhandledRejection', e => bus.error('main', `unhandled: ${(e as Error)?.stack || e}`));
}
