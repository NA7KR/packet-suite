/**
 * File Name config.ts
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
 * Purpose : Every setting of the BBS with its default value, and the file they are kept in.
 *
 * fbb.json in the data directory. Created with defaults on first run.
 * Everything here is editable from the web console (Settings).
 */
import fs from 'node:fs';
import path from 'node:path';
import { defaultMysql, type MysqlCfg } from '@na7kr/packet-common/dist/stats';
import type { ConnectFilterConfig } from './bbs/access';
import type { MsgFilterConfig } from './msgfilter';
import type { SatConfig } from './satellites';
import type { EmailConfig } from './email/gateway';

/** One step of a connect script: wait for a text, send a line, or both. */
export interface ConnectStep { send?: string; expect?: string; timeoutSec?: number }

/** How we reach a partner. */
export interface PartnerConnect {
  via: 'telnet' | 'agw';
  /** telnet */
  host?: string;
  port?: number;
  /** agw: name of an entry in config.agw */
  agw?: string;
  radioPort?: number;
  /** callsign to connect to (with SSID) */
  target?: string;
  digis?: string[];
  /** telnet login on the partner: answered to "Callsign"/"Password" prompts if no script is given */
  password?: string;
  /** steps after the link is up: log in, hop through nodes … */
  script?: ConnectStep[];
}

/** A BBS we forward with. */
export interface Partner {
  call: string;
  enabled: boolean;
  connect: PartnerConnect;
  /** minutes between automatic forward sessions; 0 = only on demand / when they call us */
  intervalMin: number;
  /** connect at every interval even with nothing to send, to pick up their mail (default true) */
  poll?: boolean;
  /** 'auto' takes the best both sides offer: B1 compressed > FBB ascii > MBL/RLI */
  protocol: 'auto' | 'b1' | 'b' | 'fbb' | 'mbl';
  /** private routing: patterns on the @BBS address (N7*, *.#WOR.*, OR, USA …) */
  routes: string[];
  /** bulletin flood areas this partner gets (WW, USA, NOAM, ALLUS, #WOR …) */
  bulletins: string[];
  /** max bytes proposed in one FBB block */
  blockSize?: number;
  /** password for incoming telnet logins from this BBS */
  password?: string;
}

/** One AGW packet engine (Direwolf, SoundModem ...). */
export interface AgwConfig {
  name: string;
  enabled: boolean;
  host: string;
  port: number;
  /** callsigns registered on this engine; the first is the BBS's RF call */
  calls: string[];
  monitor: boolean;
  /** only accept users on these radio ports; empty = all */
  radioPorts?: number[];
}

/** The whole of fbb.json. A new setting needs a default below; merge() then gives it to stations that update. */
export interface Config {
  bbs: {
    call: string;
    hierarchy: string;
    qth: string;
    locator: string;
    zip: string;
    sysopCall: string;
    sysopName: string;
    /** shown to everyone after the SID; $C $N $D $T are expanded */
    welcome: string;
    /** shown to first-time users */
    newUserText: string;
    /** the classic FBB SYS challenge string for RF sysop rights */
    sysPassword: string;
    firstMessageNumber: number;
  };
  /** trustedHosts: addresses of packet nodes (e.g. URONode-NG on 127.0.0.1) whose users log in by callsign only, as on RF; never as sysop */
  telnet: { enabled: boolean; bind: string; port: number; allowNewUsers: boolean; trustedHosts?: string[] };
  /** trustProxy: reverse proxies (Apache on .50 for https) whose X-Forwarded-For is believed */
  web: { enabled: boolean; bind: string; port: number; trustProxy?: string[] };
  /** shared accounts with DXCluster-NG and URONode-NG on this computer: one password per call (empty = this app's own) */
  accounts?: { file: string };
  /** Stats page: copy the stats to MySQL / MariaDB, kept for years */
  mysql: MysqlCfg;
  agw: AgwConfig[];
  forwarding: { enabled: boolean; blockSize: number; partners: Partner[] };
  housekeeping: {
    hour: number;
    bulletinDays: number;
    /** per-category override, matched on the TO field (WX, DX, SALE …) */
    bulletinDaysByTo: Record<string, number>;
    privateReadDays: number;
    privateUnreadDays: number;
    killedPurgeDays: number;
    bidKeepDays: number;
    /** count bulletin / unread-private lifetimes from arrival here (default) or from the original date (oldest R: line) */
    expireFrom?: 'received' | 'origin';
  };
  limits: { maxMessageSize: number; idleTimeoutMin: number; maxChannels: number; /** on stop, wait this long for users and forwarding to finish (default 5) */ shutdownWaitMin?: number };
  files: { enabled: boolean; root: string; uploads: boolean; maxUpload: number };
  wp: { enabled: boolean; sendUpdates: boolean; updateTo: string };
  sevenPlus: {
    /** collect 7PLUS parts from all incoming mail and decode them */
    enabled: boolean;
    /** folder under the file server root for decoded files; parts go in its 'parts' subfolder */
    dir: string;
    /** keep the .p01… parts after a file decodes (so users can fetch them too) */
    keepParts: boolean;
    /** ask the sender for missing or damaged lines when nothing new arrived for this long */
    requestAfterHours: number;
    /** how many error reports to send per file before giving up asking */
    maxRequests: number;
    /** delete unfinished files after this many days */
    giveUpDays: number;
    /** lines per part when we encode (REQFIL of a binary file, 7PLSRV) */
    linesPerPart: number;
  };
  /** who may connect (FBB C_FILTER / CON_FILT) */
  connectFilter: ConnectFilterConfig;
  /** rules for new messages (FBB M_FILTER) */
  messageFilter: MsgFilterConfig;
  /** keps, passes and REQKEP (FBB satellite server, SATUPDAT) */
  satellites: SatConfig;
  /** personal mail to approved users' email, and their replies / new personal mail back by email */
  email: EmailConfig;
  servers: {
    /** REQDIR, REQFIL and 7PLSRV (7PSERV) mail servers */
    enabled: boolean;
    /** largest file REQFIL / 7PLSRV will send */
    maxFileBytes: number;
  };
}

/** A new station's settings. An update never changes what a station has already saved. */
export function defaultConfig(): Config {
  return {
    bbs: {
      call: 'N0CALL',
      hierarchy: 'N0CALL.#XX.XX.USA.NOAM',
      qth: 'Somewhere',
      locator: 'AA00aa',
      zip: '00000',
      sysopCall: 'N0CALL',
      sysopName: 'Sysop',
      welcome: 'Hello $N, welcome to $C BBS in $Q.\nType H for help.',
      newUserText: 'Welcome, new user! Please set your name with N <name>, your home BBS with NH <bbs>\nand your QTH with NQ <city>.',
      sysPassword: 'CHANGE-ME-SYS-PASSWORD-0123456789',
      firstMessageNumber: 1,
    },
    telnet: { enabled: true, bind: '0.0.0.0', port: 6300, allowNewUsers: true, trustedHosts: [] },
    web: { enabled: true, bind: '127.0.0.1', port: 8088 },
    accounts: { file: '' },
    mysql: defaultMysql('fbb'),
    agw: [
      { name: 'radio', enabled: false, host: '127.0.0.1', port: 8000, calls: ['N0CALL-1'], monitor: true },
    ],
    forwarding: { enabled: true, blockSize: 10000, partners: [] },
    housekeeping: {
      hour: 3,
      bulletinDays: 30,
      bulletinDaysByTo: { WX: 3, DX: 7, SALE: 14, KEPS: 10 },
      privateReadDays: 30,
      privateUnreadDays: 90,
      killedPurgeDays: 7,
      bidKeepDays: 180,
      expireFrom: 'received',
    },
    limits: { maxMessageSize: 150000, idleTimeoutMin: 20, maxChannels: 40 },
    files: { enabled: true, root: 'files', uploads: true, maxUpload: 500000 },
    wp: { enabled: true, sendUpdates: false, updateTo: 'WP' },
    sevenPlus: { enabled: true, dir: 'public/7plus', keepParts: true, requestAfterHours: 24, maxRequests: 2, giveUpDays: 30, linesPerPart: 138 },
    servers: { enabled: true, maxFileBytes: 250000 },
    connectFilter: { mode: 'open', calls: [], program: '' },
    messageFilter: { rules: [], program: '' },
    satellites: { enabled: true, fromBulletins: true, celestrakGroup: 'amateur', updateHours: 24, dropAfterDays: 100, minElevation: 5, reqkep: true },
    email: {
      enabled: false, address: '', fromName: '$C BBS',
      smtp: { host: '127.0.0.1', port: 25 },
      imap: { host: '', port: 993, tls: true, user: '', pass: '' },
      pollSec: 60, allowNew: true, repliesPerEmail: 5, perUserPerDay: 30, keepDays: 30,
      webUrl: '', telnetHint: '',
    },
  };
}

/** Saved settings over the defaults. Lists are taken whole, not merged item by item. */
function merge<T>(base: T, over: any): T {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return (over ?? base) as T;
  const out: any = { ...base };
  for (const k of Object.keys(over ?? {})) {
    const b = (base as any)[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) ? merge(b, over[k]) : over[k];
  }
  return out;
}

/** fbb.json on disk and in memory. */
export class ConfigStore {
  cfg: Config;
  readonly file: string;

  /** Read the file, or write a new one with the defaults. */
  constructor(readonly dataDir: string) {
    this.file = path.join(dataDir, 'fbb.json');
    if (fs.existsSync(this.file)) {
      this.cfg = merge(defaultConfig(), JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } else {
      this.cfg = defaultConfig();
      this.save();
    }
  }

  /** Write by way of a second file, so a power cut cannot leave half a file. */
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.cfg, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** New settings from the web console. */
  replace(next: Config) {
    this.cfg = merge(defaultConfig(), next);
    this.save();
  }

  /** The file server's folder; a relative one is inside the data folder. */
  get filesRoot() {
    const r = this.cfg.files.root;
    return path.isAbsolute(r) ? r : path.join(this.dataDir, r);
  }
}
