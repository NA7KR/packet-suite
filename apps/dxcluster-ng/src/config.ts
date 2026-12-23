/**
 * File Name config.ts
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
 * Purpose : Every setting of the cluster with its default value, and the file they are kept in.
 *
 * dxcluster.json in the data directory. Created with defaults on first run.
 * Everything here is editable from the web console (Settings).
 */
import fs from 'node:fs';
import path from 'node:path';

/** One step of a login at a partner: wait for a text, then send one. */
export interface ConnectStep { send?: string; expect?: string; timeoutSec?: number }

/** A Direwolf or AGWPE to take radio users with. */
export interface AgwConfig {
  name: string;
  enabled: boolean;
  host: string;
  port: number;
  /** callsigns registered on this engine; the first is the node's RF call */
  calls: string[];
  monitor: boolean;
  radioPorts?: number[];
}

/** Another cluster node we link with. */
export interface Partner {
  call: string;
  enabled: boolean;
  /** DXSpider (pc9x), AR-Cluster / CC Cluster / old DXSpider (pc11/pc16/pc19) */
  kind: 'spider' | 'arcluster' | 'clx' | 'ccluster' | 'other';
  /** we call them (and reconnect when the link drops); otherwise we only accept them */
  outbound: boolean;
  connect: {
    via: 'telnet' | 'agw';
    host?: string;
    port?: number;
    agw?: string;
    radioPort?: number;
    target?: string;
    digis?: string[];
    /** steps after the link is up; default: answer the login prompt with our node call */
    script?: ConnectStep[];
  };
  /** don't pass routing for other nodes to / from this one (DXSpider "isolate") */
  isolate?: boolean;
}

/** All settings. A new one needs a default in defaultConfig() too. */
export interface Config {
  node: {
    call: string;
    sysopCall: string;
    sysopName: string;
    qth: string;
    locator: string;
    email: string;
    /** shown after login; $C node, $N name, $U user */
    motd: string;
  };
  /** trustedHosts: packet nodes whose users come from the radio; the callsign is enough from there, never sysop rights */
  telnet: { enabled: boolean; bind: string; port: number; allowNewUsers: boolean; requirePassword: boolean; trustedHosts?: string[] };
  /** trustProxy: reverse proxies (e.g. Apache in front for https) whose X-Forwarded-For / X-Forwarded-Proto are believed */
  web: { enabled: boolean; bind: string; port: number; trustProxy: string[] };
  agw: AgwConfig[];
  partners: Partner[];
  spots: {
    /** days of spots kept in the database */
    keepDays: number;
    /** a spot of the same call on the same frequency (± 1 kHz) within this many minutes is a dupe */
    dupeMinutes: number;
    /** default number of lines for SH/DX */
    showLines: number;
  };
  rbn: {
    /** Reverse Beacon Network skimmer spots, for users who SET/SKIMMER */
    enabled: boolean;
    host: string;
    port: number;
    ft8Port: number;
    /** call to log in to the RBN with (default: the node call) */
    call: string;
  };
  links: {
    /** seconds between pings to linked nodes */
    pingIntervalSec: number;
    /** pings without an answer before the link is dropped */
    pingObscount: number;
    /** seconds before a dropped outbound link is retried */
    retrySec: number;
  };
  limits: { idleTimeoutMin: number; maxUsers: number };
  /** watch-list alerts (web page → Watch list) */
  alerts: {
    enabled: boolean;
    /** SMTP server for email alerts (the lab VM: its own Postfix on 127.0.0.1:25) */
    smtpHost: string;
    smtpPort: number;
    /** sender address; empty = dxcluster@<hostname> */
    from: string;
    /** ntfy server users' topics live on */
    ntfyServer: string;
    /** the same station on the same band and mode alerts again only after this long */
    repeatMinutes: number;
    /** let ordinary users use a webhook URL (the node then calls any address they type); the sysop always may */
    userWebhooks: boolean;
  };
  /** country file updates from country-files.com */
  cty: {
    auto: 'off' | 'weekly' | 'monthly';
    url: string;
  };
  /** copy every spot and login to a MySQL / MariaDB database (kept for years; the Stats page then reads from it) */
  mysql: {
    enabled: boolean;
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
  };
  /** shared accounts with FBB-NG and URONode-NG on this computer: one password per call (empty = this app's own) */
  accounts: { file: string };
}

/** What a new cluster starts with. */
export function defaultConfig(): Config {
  return {
    node: {
      call: 'N0CALL-2',
      sysopCall: 'N0CALL',
      sysopName: 'Sysop',
      qth: 'Somewhere',
      locator: 'AA00aa',
      email: '',
      motd: 'Welcome to the $C DX Cluster, $N.\nType HELP for a list of commands, SH/DX for the latest spots.',
    },
    telnet: { enabled: true, bind: '0.0.0.0', port: 7300, allowNewUsers: true, requirePassword: false, trustedHosts: ['127.0.0.1'] },
    web: { enabled: true, bind: '127.0.0.1', port: 8074, trustProxy: [] },
    agw: [{ name: 'radio', enabled: false, host: '127.0.0.1', port: 8000, calls: ['N0CALL-2'], monitor: false }],
    partners: [],
    spots: { keepDays: 60, dupeMinutes: 60, showLines: 10 },
    rbn: { enabled: false, host: 'telnet.reversebeacon.net', port: 7000, ft8Port: 7001, call: '' },
    links: { pingIntervalSec: 300, pingObscount: 2, retrySec: 120 },
    limits: { idleTimeoutMin: 0, maxUsers: 200 },
    alerts: { enabled: true, smtpHost: '127.0.0.1', smtpPort: 25, from: '', ntfyServer: 'https://ntfy.sh', repeatMinutes: 30, userWebhooks: false },
    cty: { auto: 'weekly', url: 'https://www.country-files.com/cty/cty.dat' },
    mysql: { enabled: false, host: '', port: 3306, user: '', password: '', database: 'dxcluster' },
    accounts: { file: '' },
  };
}

/** Fill in what an older or hand-edited file does not have. */
function merge<T>(base: T, over: any): T {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return (over ?? base) as T;
  const out: any = { ...base };
  for (const k of Object.keys(over ?? {})) {
    const b = (base as any)[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) ? merge(b, over[k]) : over[k];
  }
  return out;
}

/** The settings in memory and in dxcluster.json. */
export class ConfigStore {
  cfg: Config;
  readonly file: string;

  /** Read the file, or write one with the defaults on the first start. */
  constructor(readonly dataDir: string) {
    this.file = path.join(dataDir, 'dxcluster.json');
    if (fs.existsSync(this.file)) {
      this.cfg = merge(defaultConfig(), JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } else {
      this.cfg = defaultConfig();
      this.save();
    }
  }

  /** Write to a second file and rename it, so a power cut cannot leave half a file. */
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.cfg, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** New settings from the web console. */
  replace(next: Config) {
    this.cfg = merge(defaultConfig(), next);
    this.cfg.node.call = this.cfg.node.call.trim().toUpperCase();
    this.cfg.node.sysopCall = this.cfg.node.sysopCall.trim().toUpperCase();
    for (const p of this.cfg.partners) p.call = p.call.trim().toUpperCase();
    this.save();
  }
}
