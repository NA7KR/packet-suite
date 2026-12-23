/**
 * File Name config.ts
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
 * Purpose : Every setting of the chat server with its default value, and the file they are kept in.
 *
 * chat.json in the data directory. Created with defaults on first run and
 * editable from the web console (Settings, Links).
 */
import fs from 'node:fs';
import path from 'node:path';
import { defaultMysql, type MysqlCfg } from '@na7kr/packet-common/dist/stats';

/** One step of a telnet login on an outgoing link: wait for `expect` (anywhere in the input), then send `send`. */
export interface LoginStep { expect: string; send: string }

/**
 * Another chat server to link with, BPQ Chat style. Links come up while
 * someone is on the chat and close when the last user leaves (as in BPQ).
 */
export interface ChatLink {
  /** the other chat server's callsign, e.g. GB7RDG-1 (the call it connects to us with) */
  call: string;
  /** its alias, e.g. RDGCHT */
  alias: string;
  enabled: boolean;
  /** we call it (outgoing); off = we only accept it when it calls us */
  outbound: boolean;
  connect: {
    via: 'telnet';
    host: string;
    port: number;
    /** telnet login, e.g. a BPQ telnet port: [{expect:'user:',send:'NA7KR'},{expect:'password:',send:'…'}] */
    login: LoginStep[];
    /**
     * Node commands after the login, one per step, like BPQ's connect script:
     * "C SALEM", "C GB7RDG", "RDGCHT". Each waits for a "Connected" (or OK / link made) line.
     * Empty when host:port is the other chat server itself.
     */
    script: string[];
  };
  /** an incoming link over telnet that is not from a trusted host must give this password ('' = only from trusted hosts) */
  password: string;
}

/** All settings. A new one needs a default in defaultConfig() too. */
export interface Config {
  chat: {
    /** this chat server's callsign, e.g. NA7KR-4 */
    call: string;
    /** its alias, e.g. SALCHT */
    alias: string;
    sysopCall: string;
    sysopName: string;
    qth: string;
    hostName: string;
    /** shown when a user joins; $C chat call, $A alias, $U user, $W new line */
    welcome: string;
    /** on /B and /QUIT */
    signoff: string;
    /** a user who sends nothing for this many minutes is disconnected (BPQ: 120) */
    idleMin: number;
    /** hours of messages kept for /HISTORY and the web page (BPQ: 24) */
    historyHours: number;
  };
  telnet: {
    enabled: boolean;
    bind: string;
    port: number;
    /** packet nodes on these addresses (URONode-NG's CHAT alias) log users in by callsign only, as on RF; never as sysop */
    trustedHosts: string[];
  };
  web: { enabled: boolean; bind: string; port: number; trustProxy: string[] };
  links: ChatLink[];
  /** shared accounts with the other packet apps (one password per call) */
  accounts?: { file: string };
  /** Stats page: copy the stats to MySQL / MariaDB, kept for years */
  mysql: MysqlCfg;
}

/** What a new chat server starts with. */
export function defaultConfig(): Config {
  return {
    chat: {
      call: 'N0CALL-4', alias: 'CHAT', sysopCall: 'N0CALL', sysopName: '', qth: '', hostName: '',
      welcome: 'Welcome to the $A:$C chat server.$WType /h for the commands. The /p command shows what nodes are linked.',
      signoff: '73 de $C',
      idleMin: 120,
      historyHours: 24,
    },
    telnet: { enabled: true, bind: '0.0.0.0', port: 3600, trustedHosts: ['127.0.0.1'] },
    web: { enabled: true, bind: '0.0.0.0', port: 8078, trustProxy: [] },
    links: [],
    accounts: { file: '' },
    mysql: defaultMysql('chat'),
  };
}

/** Fill in $C, $A, $U and $W in a text of the sysop. */
export function expand(text: string, c: Config, user = ''): string {
  return String(text ?? '')
    .replace(/\$W/g, '\n').replace(/\$C/g, c.chat.call).replace(/\$A/g, c.chat.alias).replace(/\$U/g, user);
}

/** Fill in anything missing from an older or hand-edited file. */
function merge(base: any, over: any): any {
  if (Array.isArray(base)) return Array.isArray(over) ? over : base;
  if (base && typeof base === 'object') {
    const out: any = { ...base };
    for (const k of Object.keys(over ?? {})) out[k] = k in base ? merge(base[k], over[k]) : over[k];
    return out;
  }
  return over === undefined ? base : over;
}

/** A link with every field there and the calls in upper case. */
export function normLink(l: Partial<ChatLink>): ChatLink {
  const c: any = l.connect ?? {};
  return {
    call: String(l.call ?? '').trim().toUpperCase(),
    alias: String(l.alias ?? '').trim().toUpperCase(),
    enabled: l.enabled !== false,
    outbound: l.outbound !== false,
    connect: {
      via: 'telnet',
      host: String(c.host ?? '').trim(),
      port: Number(c.port) || 23,
      login: Array.isArray(c.login) ? c.login.map((s: any) => ({ expect: String(s.expect ?? ''), send: String(s.send ?? '') })).filter((s: LoginStep) => s.expect || s.send) : [],
      script: Array.isArray(c.script) ? c.script.map((s: any) => String(s).trim()).filter(Boolean) : [],
    },
    password: String(l.password ?? ''),
  };
}

/** The settings in memory and in chat.json. */
export class ConfigStore {
  readonly file: string;
  cfg: Config;

  /** Read the file, or write one with the defaults on the first start. */
  constructor(dir: string) {
    this.file = path.join(dir, 'chat.json');
    let raw: any = null;
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run */ }
    this.cfg = merge(defaultConfig(), raw ?? {});
    this.cfg.links = (this.cfg.links ?? []).map(normLink);
    if (!raw) this.save();
  }

  /** Write to a second file and rename it, so a power cut cannot leave half a file. */
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.cfg, null, 2) + '\n');
    fs.renameSync(tmp, this.file);
  }

  /** New settings from the web page. */
  replace(next: Config) {
    const c = merge(defaultConfig(), next);
    c.links = (c.links ?? []).map(normLink);
    c.chat.call = String(c.chat.call).trim().toUpperCase();
    c.chat.alias = String(c.chat.alias).trim().toUpperCase().slice(0, 6);
    c.chat.sysopCall = String(c.chat.sysopCall).trim().toUpperCase();
    this.cfg = c;
    this.save();
  }
}
