/*
 * fbb.json in the data directory. Created with defaults on first run.
 * Everything here is editable from the web console (Settings).
 */
import fs from 'node:fs';
import path from 'node:path';

export interface ConnectStep { send?: string; expect?: string; timeoutSec?: number }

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
  telnet: { enabled: boolean; bind: string; port: number; allowNewUsers: boolean };
  web: { enabled: boolean; bind: string; port: number };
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
  };
  limits: { maxMessageSize: number; idleTimeoutMin: number; maxChannels: number };
  files: { enabled: boolean; root: string; uploads: boolean; maxUpload: number };
  wp: { enabled: boolean; sendUpdates: boolean; updateTo: string };
}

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
    telnet: { enabled: true, bind: '0.0.0.0', port: 6300, allowNewUsers: true },
    web: { enabled: true, bind: '127.0.0.1', port: 8088 },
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
    },
    limits: { maxMessageSize: 150000, idleTimeoutMin: 20, maxChannels: 40 },
    files: { enabled: true, root: 'files', uploads: true, maxUpload: 500000 },
    wp: { enabled: true, sendUpdates: false, updateTo: 'WP' },
  };
}

function merge<T>(base: T, over: any): T {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return (over ?? base) as T;
  const out: any = { ...base };
  for (const k of Object.keys(over ?? {})) {
    const b = (base as any)[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) ? merge(b, over[k]) : over[k];
  }
  return out;
}

export class ConfigStore {
  cfg: Config;
  readonly file: string;

  constructor(readonly dataDir: string) {
    this.file = path.join(dataDir, 'fbb.json');
    if (fs.existsSync(this.file)) {
      this.cfg = merge(defaultConfig(), JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } else {
      this.cfg = defaultConfig();
      this.save();
    }
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.cfg, null, 2));
    fs.renameSync(tmp, this.file);
  }

  replace(next: Config) {
    this.cfg = merge(defaultConfig(), next);
    this.save();
  }

  get filesRoot() {
    const r = this.cfg.files.root;
    return path.isAbsolute(r) ? r : path.join(this.dataDir, r);
  }
}
