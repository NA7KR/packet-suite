#!/usr/bin/env node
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
 * Part of : Program core
 * Purpose : Starts the chat server and stops it again.
 *
 * Chat-NG entry point.
 *
 *   node dist/main.js [--data DIR]                  start the chat server
 *   node dist/main.js --data DIR --passwd CALL PW   set a password (add --sysop for sysop rights)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ConfigStore } from './config';
import { Store } from './store';
import { SharedAccounts } from './accounts';
import { ChatStats } from './stats';
import { ChatServer, SOFTWARE, VERSION } from './chat';
import { dialLink } from './link';
import { bus } from './bus';
import { startTelnetServer } from './transports/telnet';
import { runTelnet } from './session';
import { WebConsole } from './web/server';
import { onStopRequest } from '@na7kr/packet-common/dist/stopfile';

/** The value after an option on the command line. */
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** onExit: what "Restart" in the web page does once everything is closed (75 = restart). */
export function boot(dataDir: string, onExit: (code: number) => void = code => process.exit(code)) {
  fs.mkdirSync(dataDir, { recursive: true });
  bus.setLogDir(path.join(dataDir, 'logs'));
  const conf = new ConfigStore(dataDir);
  const store = new Store(dataDir);
  if (conf.cfg.accounts?.file) store.shared = new SharedAccounts(conf.cfg.accounts.file, 'chat');
  const chat = new ChatServer(conf, store);
  chat.stats = new ChatStats(chat, dataDir);
  chat.stats.start();
  chat.dial = link => { void dialLink(chat, link); };
  bus.info('main', `${SOFTWARE} ${VERSION} starting as ${chat.alias}:${chat.call}, data in ${path.resolve(dataDir)}`);
  if (chat.call.startsWith('N0CALL')) bus.warn('main', `edit ${conf.file} (or Settings on the web page) to set the chat server's callsign`);

  // first run: a password for the sysop, so the web page can be used
  const sysopCall = Store.base(chat.sysop);
  store.ensureUser(sysopCall);
  const sysop = store.getUser(sysopCall)!;
  if (!sysop.password && !store.shared?.ensureApp(sysopCall, 'chat start-up')) {
    const pw = crypto.randomBytes(9).toString('base64url');
    store.updateUser(sysopCall, { password: Store.hashPassword(pw), sysop: true, name: conf.cfg.chat.sysopName || sysop.name });
    store.flush();
    const f = path.join(dataDir, 'INITIAL-SYSOP-PASSWORD.txt');
    fs.writeFileSync(f, `Sysop sign-in for the web page and telnet:\n  callsign: ${sysopCall}\n  password: ${pw}\nChange it under My account on the web page, then delete this file.\n`);
    bus.warn('main', `sysop ${sysopCall} password written to ${f}`);
  } else if (!sysop.sysop) store.updateUser(sysopCall, { sysop: true });
  if (!sysop.name && conf.cfg.chat.sysopName) store.updateUser(sysopCall, { name: conf.cfg.chat.sysopName });

  chat.start();
  const closers: (() => void)[] = [];
  if (conf.cfg.telnet.enabled) {
    const srv = startTelnetServer(conf.cfg.telnet.bind, conf.cfg.telnet.port, ch => void runTelnet(chat, ch, ch.remote));
    closers.push(() => srv.close());
  }

  let shutdown: (restart?: unknown) => void = () => {};
  let web: WebConsole | null = null;
  if (conf.cfg.web.enabled) {
    web = new WebConsole(chat, dataDir, () => shutdown(true));
    web.listen(conf.cfg.web.bind, conf.cfg.web.port);
    closers.push(() => web!.close());
  }

  let stopping = false;
  /** Close everything, without ending the process (the desktop app uses it again). */
  const stop = () => new Promise<void>(resolve => {
    if (stopping) { resolve(); return; }
    stopping = true;
    bus.info('main', 'shutting down');
    chat.stop();
    for (const c of closers) { try { c(); } catch { /* ignore */ } }
    setTimeout(() => { chat.stats?.stop(); store.close(); resolve(); }, 1200);
  });
  shutdown = (restart: unknown = false) => { void stop().then(() => onExit(restart === true ? 75 : 0)); };
  return { chat, web, shutdown, stop };
}

if (require.main === module) {
  const dataDir = arg('--data') ?? process.env.CHAT_DATA ?? path.join(process.cwd(), 'data');

  if (process.argv.includes('--passwd')) {
    const call = arg('--passwd'), pw = process.argv[process.argv.indexOf('--passwd') + 2];
    if (!call || !pw) { console.error('usage: --passwd CALL PASSWORD [--sysop]'); process.exit(1); }
    const store = new Store(dataDir);
    const accFile = new ConfigStore(dataDir).cfg.accounts?.file;
    if (accFile) store.shared = new SharedAccounts(accFile, 'chat');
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
