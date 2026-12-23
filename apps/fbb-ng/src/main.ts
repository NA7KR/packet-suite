#!/usr/bin/env node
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
 * Part of : Program core
 * Purpose : Starts the BBS and stops it again.
 *
 * FBB-NG entry point.
 *
 *   node dist/main.js [--data DIR]                start the BBS
 *   node dist/main.js --data DIR --passwd CALL PW  set a password (and sysop flag with --sysop)
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigStore } from './config';
import { SharedAccounts } from './accounts';
import { Store } from './db';
import { Bbs, baseCall, SOFTWARE, VERSION } from './core';
import { bus } from './bus';
import { startTelnetServer } from './transports/telnet';
import { AgwEngine, HeardEvent } from './transports/agw';
import { runInbound } from './bbs/session';
import { Forwarder } from './forward/forwarder';
import { WebConsole } from './web/server';
import { scheduleHousekeeping } from './housekeeping';
import { SevenPlus } from './sevenplus/service';
import { Satellites } from './satellites';
import { EmailGateway } from './email/gateway';
import { BbsStats } from './stats';
import { onStopRequest } from '@na7kr/packet-common/dist/stopfile';

// node:sqlite still prints an ExperimentalWarning on some Node versions
const emitWarning = process.emitWarning;
process.emitWarning = ((w: any, ...rest: any[]) => {
  if (String(w).includes('SQLite')) return;
  return (emitWarning as any).call(process, w, ...rest);
}) as typeof process.emitWarning;

/** The value after a command line option. */
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Start one BBS with this data folder. The desktop app and the tests call it as well. */
export function boot(dataDir: string) {
  fs.mkdirSync(dataDir, { recursive: true });
  bus.setLogDir(path.join(dataDir, 'logs'));
  const conf = new ConfigStore(dataDir);
  const store = new Store(path.join(dataDir, 'fbb.db'), conf.cfg.bbs.firstMessageNumber);
  if (conf.cfg.accounts?.file) store.shared = new SharedAccounts(conf.cfg.accounts.file, 'bbs');
  const bbs = new Bbs(conf, store);
  fs.mkdirSync(conf.filesRoot, { recursive: true });

  bus.info('main', `${SOFTWARE} ${VERSION} starting for ${bbs.call} (${bbs.hierarchy}), data in ${path.resolve(dataDir)}`);
  if (bbs.call === 'N0CALL') bus.warn('main', `edit ${conf.file} (or Settings in the web console) to set your callsign`);

  const forwarder = new Forwarder(bbs);
  const closers: (() => void)[] = [];

  // Stats page: logins, messages, forwarding; optionally copied to MySQL
  const stats = new BbsStats(bbs);
  bbs.stats = stats;
  bbs.onPost.push(m => stats.message(m));
  stats.start();

  // 7PLUS collector and REQDIR/REQFIL/7PLSRV servers
  const sevenPlus = new SevenPlus(bbs);
  bbs.sevenPlus = sevenPlus;
  bbs.onPost.push(m => sevenPlus.onMessage(m));
  const spFirst = setTimeout(() => sevenPlus.tick(), 60_000);
  const spTimer = setInterval(() => sevenPlus.tick(), 30 * 60_000);
  closers.push(() => { clearTimeout(spFirst); clearInterval(spTimer); });

  // satellites: keps from bulletins and CelesTrak, passes, REQKEP
  const satellites = new Satellites(bbs);
  bbs.satellites = satellites;
  bbs.onPost.push(m => satellites.onMessage(m));
  const satFirst = setTimeout(() => satellites.tick(), 120_000);
  const satTimer = setInterval(() => satellites.tick(), 3600_000);
  satFirst.unref(); satTimer.unref();
  closers.push(() => { clearTimeout(satFirst); clearInterval(satTimer); });

  // email gateway: personal mail to approved users' email, replies and new personal mail back
  const email = new EmailGateway(bbs);
  bbs.email = email;
  bbs.onPost.push(m => email.onMessage(m));
  email.start();
  closers.push(() => email.stop());

  if (conf.cfg.telnet.enabled) {
    const srv = startTelnetServer(conf.cfg.telnet.bind, conf.cfg.telnet.port, ch => void runInbound(bbs, ch));
    closers.push(() => srv.close());
  }

  for (const a of conf.cfg.agw.filter(a => a.enabled)) {
    const eng = new AgwEngine(a, ch => void runInbound(bbs, ch));
    eng.on('heard', (h: HeardEvent) => {
      const port = `${h.engine}:${h.port}`;
      store.heard(baseCall(h.from), port);
      bus.emit('heard', h);
    });
    eng.start();
    bbs.engines.push(eng);
    closers.push(() => eng.stop());
  }

  let web: WebConsole | null = null;
  if (conf.cfg.web.enabled) {
    web = new WebConsole(bbs, forwarder);
    web.listen(conf.cfg.web.bind, conf.cfg.web.port);
    closers.push(() => web!.close());
  }

  if (conf.cfg.forwarding.enabled) forwarder.start();
  closers.push(() => forwarder.stop());
  scheduleHousekeeping(bbs);

  /** Stop everything and close the database, without ending the process (the desktop app reuses it). */
  let stopping: Promise<void> | null = null;
  /** Close everything. */
  const stop = () => stopping ??= new Promise<void>(resolve => {
    bus.info('main', 'shutting down');
    for (const ch of bbs.channels) { ch.writeLine(`\n*** ${bbs.call} BBS is shutting down. 73!`); ch.disconnect(); }
    for (const c of closers) { try { c(); } catch { /* ignore */ } }
    setTimeout(() => { stats.stop(); store.close(); resolve(); }, 1500);
  });
  /**
   * Before stopping: turn new connections away and let the open ones finish (users sign off, forwarding
   * sessions end), up to limits.shutdownWaitMin minutes. A second stop signal stops at once.
   */
  const busy = () => [...bbs.channels].filter(c => !c.closed);
  let draining: Promise<void> | null = null;
  /** Let the open connections finish. */
  const drain = () => draining ??= new Promise<void>(resolve => {
    const waitMs = Math.max(0, conf.cfg.limits.shutdownWaitMin ?? 5) * 60_000;
    if (!busy().length || !waitMs) { resolve(); return; }
    bbs.closing = true;
    forwarder.stop();
    const names = () => busy().map(c => `${c.call || '?'} (${c.state || 'connecting'})`).join(', ');
    bus.info('main', `shutdown: waiting up to ${waitMs / 60_000} min for ${names()} to finish; stop again to stop now`);
    const mins = Math.round(waitMs / 60_000);
    for (const ch of busy()) {
      if (/^(forward|YAPP)/.test(ch.state)) continue; // mid-transfer: text would break it
      ch.writeLine(`
*** ${bbs.call} BBS will shut down when you sign off (in ${mins} minute${mins === 1 ? '' : 's'} at the latest).`);
    }
    const end = Date.now() + waitMs;
    let shown = names();
    const t = setInterval(() => {
      if (!busy().length) { clearInterval(t); bus.info('main', 'shutdown: all connections finished'); resolve(); return; }
      if (Date.now() >= end) { clearInterval(t); bus.warn('main', `shutdown: still connected after ${mins} min, stopping anyway: ${names()}`); resolve(); return; }
      if (names() !== shown) { shown = names(); bus.info('main', `shutdown: still waiting for ${shown}`); }
    }, 1000);
  });
  let signals = 0;
  /** A stop signal: wait for the others first, a second one stops at once. */
  const shutdown = () => {
    if (++signals > 1) bus.warn('main', 'shutdown: second stop signal, stopping now');
    void (signals > 1 ? Promise.resolve() : drain()).then(() => stop()).then(() => process.exit(0));
  };
  return { bbs, forwarder, web, shutdown, stop };
}

if (require.main === module) {
  const dataDir = arg('--data') ?? process.env.FBB_DATA ?? path.join(process.cwd(), 'data');

  if (process.argv.includes('--passwd')) {
    const call = arg('--passwd'), pw = process.argv[process.argv.indexOf('--passwd') + 2];
    if (!call || !pw) { console.error('usage: --passwd CALL PASSWORD [--sysop]'); process.exit(1); }
    const conf = new ConfigStore(dataDir);
    const store = new Store(path.join(dataDir, 'fbb.db'), conf.cfg.bbs.firstMessageNumber);
    if (conf.cfg.accounts?.file) store.shared = new SharedAccounts(conf.cfg.accounts.file, 'bbs');
    store.ensureUser(call);
    store.updateUser(call, { password: Store.hashPassword(pw), ...(process.argv.includes('--sysop') ? { is_sysop: 1 } : {}) });
    console.log(`password set for ${call.toUpperCase()}${process.argv.includes('--sysop') ? ' (sysop)' : ''}`);
    store.close();
    process.exit(0);
  }

  const { shutdown, stop } = boot(dataDir);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // on Windows there are only 15 s, too short to wait until the users have signed off
  onStopRequest(() => void stop().then(() => process.exit(0)));
  process.on('uncaughtException', e => bus.error('main', `uncaught: ${e.stack || e}`));
  process.on('unhandledRejection', e => bus.error('main', `unhandled: ${(e as Error)?.stack || e}`));
}
