#!/usr/bin/env node
/**
 * File Name main.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Purpose : Starts the cluster and stops it again.
 *
 * DXCluster-NG entry point.
 *
 *   node dist/main.js [--data DIR]                  start the node
 *   node dist/main.js --data DIR --passwd CALL PW   set a password (add --sysop for privilege 9)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ConfigStore, Partner } from './config';
import { Store } from './db';
import { SharedAccounts } from './accounts';
import { Cluster } from './node';
import { bus } from './bus';
import { cty } from './prefix';
import { CtyUpdater } from './ctyupdate';
import { startTelnetServer, telnetConnect } from './transports/telnet';
import { AgwEngine } from './transports/agw';
import { runInbound } from './user/session';
import { NodeLink } from './links';
import { RbnFeed } from './rbn';
import { WatchService } from './watch';
import { MysqlArchive } from './archive';
import { Stats } from './stats';
import { WebConsole } from './web/server';
import { SOFTWARE, VERSION } from './protocol';
import type { Channel } from './channel';
import { onStopRequest } from '@na7kr/packet-common/dist/stopfile';

// node:sqlite still prints an ExperimentalWarning on some Node versions
const emitWarning = process.emitWarning;
process.emitWarning = ((w: any, ...rest: any[]) => {
  if (String(w).includes('SQLite')) return;
  return (emitWarning as any).call(process, w, ...rest);
}) as typeof process.emitWarning;

/** The value after an option on the command line. */
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** cty.dat: the data folder's copy if there is one (LOAD/CTY after updating it), else the bundled one. */
export function loadCountryFile(dataDir: string): string {
  const own = path.join(dataDir, 'cty.dat');
  const bundled = path.join(__dirname, '..', 'data-default', 'cty.dat');
  const file = fs.existsSync(own) ? own : bundled;
  cty.load(file);
  return `${cty.entities.length} countries loaded from ${file}${cty.version ? ` (${cty.version})` : ''}`;
}

/** onExit: what SHUTDOWN / "Restart node" does once everything is closed (75 = restart). */
export function boot(dataDir: string, onExit: (code: number) => void = code => process.exit(code)) {
  fs.mkdirSync(dataDir, { recursive: true });
  bus.setLogDir(path.join(dataDir, 'logs'));
  const conf = new ConfigStore(dataDir);
  const store = new Store(path.join(dataDir, 'dxcluster.db'));
  const node = new Cluster(conf, store);
  bus.info('main', `${SOFTWARE} ${VERSION} starting as ${node.call}, data in ${path.resolve(dataDir)}`);
  if (node.call.startsWith('N0CALL')) bus.warn('main', `edit ${conf.file} (or Settings in the web console) to set the node's callsign`);
  bus.info('main', loadCountryFile(dataDir));
  const filled = store.fillSpotDetails();
  if (filled) bus.info('main', `added band, mode and country to ${filled} stored spots`);
  if (conf.cfg.accounts?.file) {
    store.shared = new SharedAccounts(conf.cfg.accounts.file, 'cluster');
    bus.info('main', `passwords are shared with the other packet apps in ${conf.cfg.accounts.file}`);
  }
  node.ensureSysop();

  // first run: a password for the sysop, so the web console can be used (not when the shared accounts already have one)
  const sysop = store.getUser(node.sysop)!;
  if (!sysop.password && !store.shared?.ensureApp(node.sysop, 'cluster start-up')) {
    const pw = crypto.randomBytes(9).toString('base64url');
    store.updateUser(node.sysop, { password: Store.hashPassword(pw) });
    const f = path.join(dataDir, 'INITIAL-SYSOP-PASSWORD.txt');
    fs.writeFileSync(f, `Sysop login for the web console and telnet:\n  callsign: ${node.sysop}\n  password: ${pw}\nChange it with SET/PASSWORD (telnet) or under Users in the web console, then delete this file.\n`);
    bus.warn('main', `sysop ${node.sysop} password written to ${f}`);
  }

  const closers: (() => void)[] = [];
  const engines: AgwEngine[] = [];

  if (conf.cfg.telnet.enabled) {
    const srv = startTelnetServer(conf.cfg.telnet.bind, conf.cfg.telnet.port, ch => void runInbound(node, ch, ch.remote));
    closers.push(() => srv.close());
  }

  for (const a of conf.cfg.agw.filter(x => x.enabled)) {
    const eng = new AgwEngine(a, ch => void runInbound(node, ch, `AGW ${a.name}:${ch.radioPort}`, ch.call));
    eng.start();
    engines.push(eng);
    closers.push(() => eng.stop());
  }

  // ---- outbound links to partner nodes
  const connecting = new Set<string>();
  /** Call a partner and log in. Gives a line for the sysop; the link itself runs on by itself. */
  async function connectPartner(p: Partner): Promise<string> {
    if (node.links.has(p.call)) return `${p.call} is already linked`;
    if (connecting.has(p.call)) return `already connecting to ${p.call}`;
    connecting.add(p.call);
    let ch: Channel;
    try {
      if (p.connect.via === 'agw') {
        const eng = engines.find(e => e.cfg.name === p.connect.agw) ?? engines[0];
        if (!eng) throw new Error('no AGW engine is enabled');
        ch = await eng.connect(p.connect.radioPort ?? 0, eng.cfg.calls[0] ?? node.call, p.connect.target ?? p.call, p.connect.digis ?? []);
      } else {
        ch = await telnetConnect(p.connect.host ?? '', p.connect.port ?? 7300, p.call);
        // cluster nodes read lines up to LF (DXSpider's ExtMsg ignores a lone CR)
        ch.eol = '\r\n';
      }
    } catch (e) {
      connecting.delete(p.call);
      bus.warn('link', `connect to ${p.call} failed: ${(e as Error).message}`);
      return `connect to ${p.call} failed: ${(e as Error).message}`;
    }
    bus.info('link', `connected to ${p.call}, logging in`);
    try {
      const script = p.connect.script?.length ? p.connect.script : [{ expect: 'login', timeoutSec: 60 }, { send: node.call }];
      for (const step of script) {
        if (step.expect && !(await ch.expect(step.expect, (step.timeoutSec ?? 60) * 1000))) throw new Error(`did not get '${step.expect}'`);
        if (step.send) ch.writeLine(step.send.replace(/\$C/g, node.call));
      }
    } catch (e) {
      connecting.delete(p.call);
      ch.disconnect();
      bus.warn('link', `login to ${p.call} failed: ${(e as Error).message}`);
      return `login to ${p.call} failed: ${(e as Error).message}`;
    }
    // stay "connecting" until the link closes: a link only joins node.links once the handshake is done,
    // and some nodes (AR-Cluster 6.6 on its DX Spider port) take over 2 minutes to send PC18, so the
    // retry timer would otherwise open a second login that the far side then drops
    const link = new NodeLink(node, ch, p.call, true, p);
    void link.run().finally(() => connecting.delete(p.call));
    return `connecting to ${p.call}`;
  }
  node.connectPartner = async call => {
    const p = conf.cfg.partners.find(x => x.call === call.toUpperCase());
    if (!p) return `${call} is not set up as a partner node (web console → Links)`;
    return connectPartner(p);
  };
  const retry = setInterval(() => {
    for (const p of conf.cfg.partners) if (p.enabled && p.outbound && !node.links.has(p.call)) void connectPartner(p);
  }, conf.cfg.links.retrySec * 1000);
  setTimeout(() => { for (const p of conf.cfg.partners) if (p.enabled && p.outbound) void connectPartner(p); }, 3000);
  closers.push(() => clearInterval(retry));

  const watch = new WatchService(node);
  const archive = new MysqlArchive(node);
  archive.start();
  closers.push(() => archive.stop());
  const stats = new Stats(node, archive);
  const rbn = new RbnFeed(node);
  rbn.start();
  closers.push(() => rbn.stop());

  const ctyUpd = new CtyUpdater(node, dataDir, () => loadCountryFile(dataDir), () => archive.namesChanged());
  ctyUpd.start();
  closers.push(() => ctyUpd.stop());

  node.on('reload-cty', (reply: (m: string) => void) => {
    try { reply(loadCountryFile(dataDir)); } catch (e) { reply(`Could not load cty.dat: ${(e as Error).message}`); }
  });

  let web: WebConsole | null = null;
  if (conf.cfg.web.enabled) {
    web = new WebConsole(node, { rbn, watch, archive, stats, ctyUpd, dataDir, connectPartner: c => node.connectPartner!(c) });
    web.listen(conf.cfg.web.bind, conf.cfg.web.port);
    closers.push(() => web!.close());
  }

  /** Stop everything and close the database, without ending the process (the desktop app reuses it). */
  const stop = () => new Promise<void>(resolve => {
    if (node.shuttingDown) { resolve(); return; }
    node.shuttingDown = true;
    bus.info('main', 'shutting down');
    node.broadcastLocal(`*** ${node.call} is shutting down. 73!`);
    for (const l of node.links.values()) { l.send(`PC39^${node.call}^Shutdown^`); l.close(); }
    for (const u of node.locals.values()) u.channel.disconnect();
    for (const c of closers) { try { c(); } catch { /* ignore */ } }
    setTimeout(() => { store.close(); resolve(); }, 1500);
  });
  /** restart: exit with 75 so the scheduled task / systemd unit (or the desktop app) starts us again */
  const shutdown = (restart: unknown = false) => {
    if (node.shuttingDown) return;
    void stop().then(() => onExit(restart === true ? 75 : 0));
  };
  node.on('shutdown', shutdown);
  return { node, web, rbn, watch, archive, stats, ctyUpd, shutdown, stop };
}

if (require.main === module) {
  const dataDir = arg('--data') ?? process.env.DXC_DATA ?? path.join(process.cwd(), 'data');

  if (process.argv.includes('--passwd')) {
    const call = arg('--passwd'), pw = process.argv[process.argv.indexOf('--passwd') + 2];
    if (!call || !pw) { console.error('usage: --passwd CALL PASSWORD [--sysop]'); process.exit(1); }
    const store = new Store(path.join(dataDir, 'dxcluster.db'));
    const accFile = new ConfigStore(dataDir).cfg.accounts?.file;
    if (accFile) store.shared = new SharedAccounts(accFile, 'cluster');
    store.ensureUser(call);
    store.updateUser(call, { password: Store.hashPassword(pw), ...(process.argv.includes('--sysop') ? { priv: 9 } : {}) });
    console.log(`password set for ${call.toUpperCase()}${process.argv.includes('--sysop') ? ' (privilege 9)' : ''}`);
    store.close();
    process.exit(0);
  }

  const { shutdown } = boot(dataDir);
  process.on('SIGINT', () => shutdown());
  process.on('SIGTERM', () => shutdown());
  onStopRequest(() => shutdown());
  process.on('uncaughtException', e => bus.error('main', `uncaught: ${e.stack || e}`));
  process.on('unhandledRejection', e => bus.error('main', `unhandled: ${(e as Error)?.stack || e}`));
}
