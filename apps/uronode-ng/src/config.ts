/**
 * File Name config.ts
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
 * Part of : Settings
 * Purpose : The node's settings: what there is, the defaults, and the file.
 *
 * uronode.json in the data directory. Created with defaults on first run.
 * Everything here is editable from the web console (Settings / Ports / Network).
 */
import fs from 'node:fs';
import path from 'node:path';
import { defaultMysql, type MysqlCfg } from '@na7kr/packet-common/dist/stats';

/** One AXUDP partner: frames to `call` go to host:port over UDP. */
export interface AxudpPeer {
  call: string;
  /** DNS name or IP; empty = dynamic (learned from the first frame that arrives from this call) */
  host: string;
  port: number;
  /** also send broadcasts (NODES, beacons) to this peer */
  broadcast: boolean;
  enabled: boolean;
  /** a NET/ROM neighbour with a fixed quality (0 = learn from its broadcasts, using the port quality) */
  quality?: number;
}

/** One port. Which fields count depends on `kind`. */
export interface PortConfig {
  /** short name used in commands: "Connect udp N0CALL" */
  name: string;
  enabled: boolean;
  kind: 'axudp' | 'kiss-tcp' | 'sixpack' | 'vara' | 'ardop' | 'pk232';
  description: string;
  /** axudp: local UDP port to listen on (BPQ's default is 10093) */
  udpPort?: number;
  udpBind?: string;
  peers?: AxudpPeer[];
  /** kiss-tcp: Direwolf / SoundModem / QtSoundModem KISS over TCP */
  host?: string;
  tcpPort?: number;
  /** KISS channel (radio port) on that TNC */
  channel?: number;
  /** sixpack (a 6PACK TNC behind a serial-to-TCP bridge at host + tcpPort; the node does the channel access): ms the TNC keys up before data (default 250) */
  txDelay?: number;
  /** sixpack: p-persistence, 0-255 (default 63) */
  persist?: number;
  /** sixpack: slot time, ms (default 100) */
  slotTime?: number;
  /** vara: host + tcpPort are VARA's command port (8300); its data port is dataPort, or command port + 1 */
  dataPort?: number;
  /** vara: which VARA program (FM for VHF/UHF, HF, SAT for QO-100), or Mercury (Rhizomatica's free HF modem) / Data2G (free HF modem), both VARA-compatible, or FreeDATA (free HF modem; its socket interface, command port 9000) */
  varaMode?: 'fm' | 'hf' | 'sat' | 'mercury' | 'data2g' | 'freedata';
  /** HF ports (VARA, ARDOP, FreeDATA, Pactor, KISS / 6PACK packet) with the same radio name share one radio: while one has a session the others don't listen, call or send; the Radios page tunes it */
  radio?: string;
  /** pk232: the Pactor call (MYPTCALL); empty = the node call */
  pactorCall?: string;
  /** ardop: ARQCALL repeats (2-15) and seconds without traffic before ardopcf drops a session */
  arqRepeats?: number;
  arqTimeout?: number;
  /** vara hf / mercury / data2g: 500, 2300 or 2750 Hz; ardop: 200, 500, 1000 or 2000 Hz */
  bandwidth?: number;
  /** vara: who keys the radio when VARA says PTT ON (VARA HF can't itself): none = VARA / VOX, hrd = HRD Rig Control, rigctld = Hamlib */
  pttKind?: 'none' | 'hrd' | 'rigctld';
  pttHost?: string;
  /** 7809 for HRD, 4532 for rigctld */
  pttPort?: number;
  /** safety: unkey after this many seconds keyed (default 60) */
  pttMaxSec?: number;
  /** maximum info bytes per frame */
  paclen: number;
  /** I frames outstanding (AX.25 window) */
  maxframe: number;
  /** T1: seconds before an unacknowledged frame is polled / sent again */
  frack: number;
  /** N2 */
  retries: number;
  /** NET/ROM quality for neighbours heard on this port (0 = no NET/ROM on this port) */
  quality: number;
  /** send NODES broadcasts on this port */
  nodesBroadcast: boolean;
  /** tell neighbours on this port only about this node and its application calls (BBS, cluster, chat), not the whole list: for slow radio ports */
  nodesOwnOnly?: boolean;
  /** INP3 with NET/ROM neighbours on this port: L3RTT link times and routing information frames (BPQ, XRouter) */
  inp3?: boolean;
  /** users may connect in on this port */
  users: boolean;
  /** act as a digipeater for our calls */
  digipeat: boolean;
  /** ID beacon text sent every beaconMin minutes (0 = none) */
  beacon: string;
  beaconMin: number;
}

/** One line of a radio's schedule: a dial frequency, the ports that listen there, and when. */
export interface RadioChannel {
  enabled: boolean;
  /** shown on the Radios and Ports pages, e.g. "30 m packet" */
  label: string;
  /** dial frequency, kHz (e.g. 10147.3) */
  freqKhz: number;
  /** ports that listen on this channel (empty = every port on the radio) */
  ports: string[];
  /** UTC days, 0 = Sunday (empty = every day) */
  days: number[];
  /** UTC "HH:MM"; from = to (or both empty) = all day; to before from = over midnight */
  from: string;
  to: string;
}

/** A radio that HF ports share (their Ports → Radio name): how to tune it and its channel schedule. */
export interface RadioConfig {
  name: string;
  /** how the node tunes it: none = never (one fixed frequency), hrd = HRD Rig Control, rigctld = Hamlib */
  rigKind: 'none' | 'hrd' | 'rigctld';
  rigHost: string;
  /** 0 = 7809 HRD, 4532 rigctld */
  rigPort: number;
  /** rigctld only: mode set with each frequency (e.g. PKTUSB, USB; empty = leave it) */
  rigMode: string;
  /** seconds on each channel when more than one is on the schedule at once (scanning) */
  dwellSec: number;
  channels: RadioChannel[];
}

/** A fixed AX.25 destination users can reach by name ("Connect W7XYZ" or an alias). */
export interface FixedLink { name: string; port: string; call: string; digis: string[] }

/**
 * An application call (BPQ's APPLICATION with its own call): advertised in NODES as a destination of
 * its own, and a NET/ROM connect to that call goes straight to the command (e.g. BPQ chat servers
 * linking to SALCHT:NA7KR-4, or a BBS forwarding to NA7KR-1).
 */
export interface AppCall {
  call: string;
  alias: string;
  /** node command run for the caller, usually "telnet 127.0.0.1 <port>" */
  command: string;
  /** answer the program's call / login prompt with the caller's callsign */
  sendCall: boolean;
  /** quality advertised in NODES (0-255) */
  quality: number;
}

/** A command alias: typed name → node command. %u = user call, %U = user call without SSID, %1.. = arguments. */
export interface Alias {
  name: string;
  /** letters that must be typed (BBS: 1 lets "B" work) */
  minLen: number;
  command: string;
  /** after a telnet connect, answer the remote's call / login prompt with the user's callsign */
  sendCall: boolean;
  description: string;
}

/** APRS on one AX.25 port (KISS or AXUDP) */
export interface AprsPort {
  name: string;
  /** off; fillin = WIDE1-1 and our own call only; wide = also WIDEn-N up to maxHops */
  digi: 'off' | 'fillin' | 'wide';
  /** the largest n of WIDEn-N this digipeater repeats (wide mode) */
  maxHops: number;
  /** send what is heard here to APRS-IS */
  igate: boolean;
  /** send APRS-IS messages for stations heard here out on this port */
  isToRf: boolean;
}

/** A position beacon: the station itself, or an object (a repeater, a net, an event) */
export interface AprsBeacon {
  enabled: boolean;
  kind: 'station' | 'object';
  /** object name, up to 9 characters */
  name: string;
  /** decimal degrees; null = the middle of the node's locator */
  lat: number | null;
  lon: number | null;
  /** symbol table + code, e.g. "/#" digipeater, "I&" iGate, "/r" repeater */
  symbol: string;
  comment: string;
  everyMin: number;
  /** AX.25 ports it goes out on */
  ports: string[];
  /** digipeater path on RF, e.g. "WIDE2-1" */
  path: string;
  /** also send it to APRS-IS (when the iGate is connected) */
  toIs: boolean;
}

/** Everything on the APRS page. */
export interface AprsConfig {
  enabled: boolean;
  /** APRS call; empty = the node call */
  call: string;
  ports: AprsPort[];
  /** a packet heard again within this many seconds is not digipeated or gated again */
  dupeSec: number;
  igate: {
    enabled: boolean;
    /** rotate.aprs2.net (worldwide) or a regional rotate, e.g. noam.aprs2.net */
    server: string;
    port: number;
    /** APRS-IS passcode for the call (shown masked in the web console) */
    passcode: string;
    /** APRS-IS server filter, e.g. "r/45.0/-123.0/50" (empty = only what the server sends an iGate anyway) */
    filter: string;
    /** digipeater path of messages gated to RF */
    isToRfPath: string;
    /** a station counts as local (messages for it go to RF) if heard on RF within this many minutes */
    localMin: number;
  };
  beacons: AprsBeacon[];
  /** heard positions: also list stations the APRS-IS filter sends; hours a position is kept */
  positions: { fromIs: boolean; keepHours: number };
}

/** APRS as it comes: off. */
export function defaultAprs(): AprsConfig {
  return {
    enabled: false,
    call: '',
    ports: [],
    dupeSec: 30,
    igate: { enabled: false, server: 'rotate.aprs2.net', port: 14580, passcode: '', filter: '', isToRfPath: 'WIDE1-1', localMin: 30 },
    beacons: [],
    positions: { fromIs: false, keepHours: 24 },
  };
}

/** Winlink RMS gateway: stations connecting to `call` are passed to a Winlink CMS */
export interface WinlinkConfig {
  enabled: boolean;
  /** the gateway call (with its SSID, e.g. N0CALL-10); it needs its own Winlink account */
  call: string;
  /** the Winlink account password of the gateway call (shown masked in the web console) */
  password: string;
  cmsHost: string;
  cmsPort: number;
  /** ports the gateway call answers on (empty = every port where users may connect) */
  ports: string[];
  /** at most this many users through the gateway at once */
  maxUsers: number;
  /** text sent before the CMS answers */
  banner: string;
  /** channel details, sent at login and in the channel report: empty locator = the node locator */
  gridSquare: string;
  /** Hz */
  frequency: number;
  /** Winlink channel mode code (0 = packet 1200 baud) */
  mode: number;
  baud: number;
  power: number;
  height: number;
  gain: number;
  direction: number;
  hours: string;
  serviceCode: string;
  /** Winlink web-service access key for the hourly channel / version report (empty = no report) */
  apiKey: string;
}

/** The gateway as it comes: off. */
export function defaultWinlink(): WinlinkConfig {
  return {
    enabled: false, call: '', password: '', cmsHost: 'cms.winlink.org', cmsPort: 8772, ports: [], maxUsers: 2, banner: '',
    gridSquare: '', frequency: 145050000, mode: 0, baud: 1200, power: 25, height: 10, gain: 3, direction: 0, hours: '24/7', serviceCode: 'PUBLIC', apiKey: '',
  };
}

/** A ROSE neighbour: an FPAC node or RATS switch reached over one AX.25 link. */
export interface RoseNeighbourConfig {
  enabled: boolean;
  /** the callsign of its ROSE side (e.g. F6BVP-9), not of its user access */
  call: string;
  /** our port it is on */
  port: string;
  digis: string[];
}

/** ROSE: calls to and from FPAC nodes and RATS switches. This node is an end point, it relays nothing. */
export interface RoseConfig {
  enabled: boolean;
  /** callsign of this node's ROSE links, with an SSID of its own */
  call: string;
  /** this node's ROSE address: 10 digits, the country (3100 = USA) and six more */
  address: string;
  /** ROSE callers may use the node (off = only application calls answer) */
  users: boolean;
  neighbours: RoseNeighbourConfig[];
  /** address prefix (0-10 digits, empty = everything else) → neighbours, best first */
  routes: { prefix: string; neighbours: string[] }[];
}

/** ROSE as it comes: off. */
export function defaultRose(): RoseConfig {
  return { enabled: false, call: '', address: '', users: true, neighbours: [], routes: [] };
}

/** The whole uronode.json. A new setting needs a default in defaultConfig(), so that older files keep working. */
export interface Config {
  node: {
    /** NET/ROM + AX.25 node callsign, e.g. NA7KR-3 */
    call: string;
    /** NET/ROM alias, up to 6 characters, e.g. SALEM */
    alias: string;
    sysopCall: string;
    hostName: string;
    email: string;
    qth: string;
    locator: string;
    /** shown after login; $C node call, $A alias, $U user */
    motd: string;
    /** INFO command text */
    info: string;
    /** ANNOUNCE command text */
    announce: string;
    /** prompt; $C node call, $A alias, $U user */
    prompt: string;
  };
  /** trustedHosts: programs on these addresses (e.g. 127.0.0.1: the BBS calling out through the node) log in by callsign, never as sysop */
  telnet: { enabled: boolean; bind: string; port: number; requirePassword: boolean; allowNewUsers: boolean; trustedHosts?: string[] };
  web: { enabled: boolean; bind: string; port: number; trustProxy: string[] };
  ports: PortConfig[];
  netrom: {
    enabled: boolean;
    /** minutes between NODES broadcasts */
    nodesIntervalMin: number;
    /** routes below this quality are not kept or broadcast */
    minQuality: number;
    /** broadcasts a learned route survives without being heard again */
    obsInit: number;
    /** routes with obsolescence below this are not broadcast */
    obsMinBroadcast: number;
    ttl: number;
    /** L4 */
    window: number;
    timeoutSec: number;
    retries: number;
    /** minutes an idle NET/ROM neighbour link stays up */
    linkIdleMin: number;
    /** INP3: seconds between L3RTT link-time measurements to neighbours on INP3 ports */
    l3rttSec: number;
  };
  links: FixedLink[];
  aliases: Alias[];
  /** application calls advertised as NET/ROM destinations */
  applications: AppCall[];
  limits: { idleTimeoutMin: number; connTimeoutMin: number; maxUsers: number };
  /** outgoing AX.25 connects from the node: 'invert' = the user's call with SSID 15-n (as the Linux node does), 'node' = the node's call */
  gatewayCall: 'invert' | 'node';
  /** what users may do without a password-protected account (sysop can widen per user) */
  perms: { rf: boolean; netrom: boolean; telnetLocal: boolean; telnetInternet: boolean };
  /** escape back to the node while connected out: a line holding just this (default ^T) */
  escapeChar: string;
  /** shared accounts with FBB-NG and DXCluster-NG on this computer: one password per call (empty = this app's own) */
  accounts: { file: string };
  /** Stats page: copy the stats to MySQL / MariaDB, kept for years */
  mysql: MysqlCfg;
  /** APRS: digipeater, iGate, beacons, heard positions */
  aprs: AprsConfig;
  /** Winlink RMS gateway */
  winlink: WinlinkConfig;
  /** ROSE network layer */
  rose: RoseConfig;
  /** shared HF radios: rig control and channel schedules (ports join one with Ports → Radio) */
  radios: RadioConfig[];
}

/** The settings of a new node. N0CALL is a placeholder: main.ts warns about it. */
export function defaultConfig(): Config {
  return {
    node: {
      call: 'N0CALL-3',
      alias: 'NODE',
      sysopCall: 'N0CALL',
      hostName: 'localhost',
      email: '',
      qth: 'Somewhere',
      locator: 'AA00aa',
      motd: 'Welcome to $A:$C, $U.\nType ? for a list of commands, H <command> for help.',
      info: 'URONode-NG packet node.\nAX.25 over AXUDP and KISS, NET/ROM, telnet.',
      announce: 'No announcements.',
      prompt: '$A:$C} ',
    },
    telnet: { enabled: true, bind: '0.0.0.0', port: 3694, requirePassword: true, allowNewUsers: false, trustedHosts: [] },
    web: { enabled: true, bind: '127.0.0.1', port: 8076, trustProxy: [] },
    ports: [
      {
        name: 'udp', enabled: true, kind: 'axudp', description: 'AXUDP internet links', udpPort: 10093, udpBind: '0.0.0.0', peers: [],
        paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 192, nodesBroadcast: true, users: true, digipeat: false, beacon: '', beaconMin: 0,
      },
      {
        name: 'vhf', enabled: false, kind: 'kiss-tcp', description: '2 m 1200 bd (Direwolf KISS)', host: '127.0.0.1', tcpPort: 8001, channel: 0,
        paclen: 128, maxframe: 2, frack: 4, retries: 10, quality: 192, nodesBroadcast: true, users: true, digipeat: true, beacon: '$A:$C node, connect for ?', beaconMin: 20,
      },
    ],
    netrom: { enabled: true, nodesIntervalMin: 60, minQuality: 50, obsInit: 6, obsMinBroadcast: 3, ttl: 16, window: 4, timeoutSec: 120, retries: 3, linkIdleMin: 30, l3rttSec: 60 },
    links: [],
    aliases: [
      { name: 'BBS', minLen: 3, command: 'telnet 127.0.0.1 6300', sendCall: true, description: 'Mailbox (FBB-NG)' },
      { name: 'DXCluster', minLen: 2, command: 'telnet 127.0.0.1 7300', sendCall: true, description: 'DX cluster' },
      { name: 'CHAT', minLen: 4, command: 'telnet 127.0.0.1 3600', sendCall: true, description: 'Chat (Chat-NG, links with BPQ chat)' },
    ],
    applications: [],
    limits: { idleTimeoutMin: 15, connTimeoutMin: 10, maxUsers: 50 },
    gatewayCall: 'invert',
    perms: { rf: true, netrom: true, telnetLocal: true, telnetInternet: false },
    escapeChar: '^T',
    accounts: { file: '' },
    mysql: defaultMysql('uronode'),
    aprs: defaultAprs(),
    winlink: defaultWinlink(),
    rose: defaultRose(),
    radios: [],
  };
}

/** The saved settings over the defaults. Lists are taken whole, not merged. */
function merge<T>(base: T, over: any): T {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return (over ?? base) as T;
  const out: any = { ...base };
  for (const k of Object.keys(over ?? {})) {
    const b = (base as any)[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) ? merge(b, over[k]) : over[k];
  }
  return out;
}

/** Reads, tidies and saves the settings file. */
export class ConfigStore {
  cfg: Config;
  readonly file: string;

  /**
   * Read the file, or write one with defaults. A file that is no JSON stops the start: it is better than losing the
   * settings.
   */
  constructor(readonly dataDir: string) {
    this.file = path.join(dataDir, 'uronode.json');
    if (fs.existsSync(this.file)) {
      this.cfg = merge(defaultConfig(), JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } else {
      this.cfg = defaultConfig();
      this.save();
    }
    this.tidy();
  }

  /** Upper-case calls, lower-case port names, no empty entries: the rest of the program relies on it. */
  private tidy() {
    const c = this.cfg;
    c.node.call = c.node.call.trim().toUpperCase();
    c.node.alias = c.node.alias.trim().toUpperCase().slice(0, 6);
    c.node.sysopCall = c.node.sysopCall.trim().toUpperCase();
    for (const p of c.ports) {
      p.name = p.name.trim().toLowerCase();
      for (const x of p.peers ?? []) x.call = x.call.trim().toUpperCase();
    }
    const a = c.aprs;
    a.call = (a.call ?? '').trim().toUpperCase();
    for (const p of a.ports ?? []) p.name = p.name.trim().toLowerCase();
    for (const b of a.beacons ?? []) b.ports = (b.ports ?? []).map(x => x.trim().toLowerCase()).filter(Boolean);
    for (const p of c.ports) if (p.radio) p.radio = p.radio.trim();
    c.radios = (c.radios ?? []).filter(r => r && String(r.name ?? '').trim());
    for (const r of c.radios) {
      r.name = r.name.trim();
      r.channels = (r.channels ?? []).filter(ch => ch && Number(ch.freqKhz) > 0);
      for (const ch of r.channels) ch.ports = (ch.ports ?? []).map(x => x.trim().toLowerCase()).filter(Boolean);
    }
    c.winlink.call = (c.winlink.call ?? '').trim().toUpperCase();
    c.winlink.ports = (c.winlink.ports ?? []).map(x => x.trim().toLowerCase()).filter(Boolean);
    const r = c.rose;
    r.call = (r.call ?? '').trim().toUpperCase();
    r.address = String(r.address ?? '').replace(/\D+/g, '');
    r.neighbours = (r.neighbours ?? []).filter(n => n && String(n.call ?? '').trim()).map(n => ({
      enabled: n.enabled !== false, call: n.call.trim().toUpperCase(), port: String(n.port ?? '').trim().toLowerCase(),
      digis: (n.digis ?? []).map(d => d.trim().toUpperCase()).filter(Boolean),
    }));
    r.routes = (r.routes ?? []).filter(Boolean).map(x => ({
      prefix: String(x.prefix ?? '').replace(/\D+/g, '').slice(0, 10), neighbours: (x.neighbours ?? []).map(n => n.trim().toUpperCase()).filter(Boolean),
    }));
    for (const l of c.links) { l.call = l.call.trim().toUpperCase(); l.digis = (l.digis ?? []).map(d => d.trim().toUpperCase()).filter(Boolean); }
  }

  /** Write to a second file and rename it, so that a power cut cannot leave half a file. */
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.cfg, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** Settings from the web console: complete, tidy and save them. */
  replace(next: Config) {
    this.cfg = merge(defaultConfig(), next);
    this.tidy();
    this.save();
  }
}

/** $C node call, $A alias, $U user, $H host name */
export function expand(text: string, cfg: Config, user = ''): string {
  return text.replace(/\$C/g, cfg.node.call).replace(/\$A/g, cfg.node.alias).replace(/\$U/g, user).replace(/\$H/g, cfg.node.hostName);
}
