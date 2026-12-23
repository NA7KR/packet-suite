/**
 * File Name suite.ts
 * NA7KR Packet Suite - Common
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
 * Part of : Shared code
 * Purpose : What the apps of a station have in common, and how it gets into each app's settings file.
 *
 * The station: what the four apps share (call, locator, which apps are on, SSIDs, aliases, ports, and how the node
 * reaches the other apps), kept in <data root>/packet-suite/setup.json. From it the settings each app owns are
 * built; the rest of each app's file is the app's own. Used by packet-suite-setup, the apply step and the
 * Settings screen every console shows (see docs/suite-settings.md).
 */
import fs from 'node:fs';
import path from 'node:path';

/** The short name of an app. */
export type AppKey = 'bbs' | 'node' | 'cluster' | 'chat';
/** the apps the node can connect users to */
export type LinkKey = 'bbs' | 'cluster' | 'chat';

/** Where an app keeps its data. */
export interface AppInfo {
  key: AppKey;
  /** service / data folder name */
  name: string;
  /** settings file inside the data folder */
  file: string;
  label: string;
}

export const APPS: AppInfo[] = [
  { key: 'bbs', name: 'fbb-ng', file: 'fbb.json', label: 'BBS (FBB-NG)' },
  { key: 'node', name: 'uronode-ng', file: 'uronode.json', label: 'Node (URONode-NG)' },
  { key: 'cluster', name: 'dxcluster-ng', file: 'dxcluster.json', label: 'DX cluster (DXCluster-NG)' },
  { key: 'chat', name: 'chat-ng', file: 'chat.json', label: 'Chat (Chat-NG)' },
];
export const LINK_KEYS: LinkKey[] = ['bbs', 'cluster', 'chat'];

/** How the node on this computer reaches one of the other apps: the same setting shows under Node and under that app. */
export interface Connect {
  /** the node offers the app: its NET/ROM application call/alias and the node command */
  on: boolean;
  /** node command users type (BBS, DXCluster, CHAT); '' = no command, only the NET/ROM call */
  command: string;
  /** letters of the command needed (BBS = 3: BBS; CHAT = 4) */
  minLen: number;
  /** the app logs users coming through the node in by callsign (trusts 127.0.0.1); the cluster always does */
  trust: boolean;
}

export const DEFAULT_CONNECT: Record<LinkKey, Connect> = {
  bbs: { on: true, command: 'BBS', minLen: 3, trust: true },
  cluster: { on: true, command: 'DXCluster', minLen: 2, trust: false },
  chat: { on: true, command: 'CHAT', minLen: 4, trust: true },
};

/** The station: what setup asks and the Station tab shows. */
export interface Answers {
  /** base call, no SSID: N0ABC */
  call: string;
  name: string;
  qth: string;
  /** Maidenhead locator, 6 characters */
  locator: string;
  /** postcode (FBB R: line Z:), may be empty */
  zip: string;
  /** BBS hierarchical address: N0ABC.#XX.ST.USA.NOAM */
  hierarchy: string;
  /** the apps that are on */
  apps: AppKey[];
  ssid: Record<AppKey, number>;
  /** node alias, up to 6 letters/digits: SALEM */
  nodeAlias: string;
  /** NET/ROM aliases of the BBS, cluster and chat (SALBBS, SALDX, SALCHT) */
  bbsAlias: string;
  clusterAlias: string;
  chatAlias: string;
  /** host name users telnet to (shown in the node's login banner) */
  hostName: string;
  /** web consoles: localhost only, or the whole LAN */
  webOnLan: boolean;
  /** shared account file for one password across the apps ('' = each app keeps its own users) */
  accountsFile: string;
  ports: { bbs: number; bbsWeb: number; node: number; nodeWeb: number; axudp: number; cluster: number; clusterWeb: number; chat: number; chatWeb: number };
  /** the landing page checks packet.na7kr.radio for a newer release (default on; false = never) */
  updateCheck?: boolean;
  /** how the node reaches the BBS, cluster and chat (missing = defaults) */
  connect?: Partial<Record<LinkKey, Connect>>;
  /** the station as it was last written into the apps' files (the apply step writes only what changed since) */
  applied?: Omit<Answers, 'applied'> | null;
}

export const DEFAULT_PORTS: Answers['ports'] = {
  bbs: 6300, bbsWeb: 8088, node: 3694, nodeWeb: 8076, axudp: 10093, cluster: 7300, clusterWeb: 8074, chat: 3600, chatWeb: 8078,
};
/** each app's telnet and web port in Answers.ports */
export const PORT_KEYS: Record<AppKey, { telnet: keyof Answers['ports']; web: keyof Answers['ports'] }> = {
  bbs: { telnet: 'bbs', web: 'bbsWeb' }, node: { telnet: 'node', web: 'nodeWeb' },
  cluster: { telnet: 'cluster', web: 'clusterWeb' }, chat: { telnet: 'chat', web: 'chatWeb' },
};

const CALL_RE = /^[A-Z0-9]{1,2}[0-9][A-Z0-9]{0,4}$/;
const LOC_RE = /^[A-R]{2}[0-9]{2}([A-X]{2})?$/i;
const ALIAS_RE = /^[A-Z0-9#]{1,6}$/;

/** "SALEM" → "SAL": the start the BBS / cluster / chat aliases are built from */
export function aliasStem(nodeAlias: string): string {
  return nodeAlias.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 3) || 'PKT';
}

/** A station with only its call known. */
export function defaultAnswers(call: string): Answers {
  const c = call.trim().toUpperCase();
  const stem = aliasStem(c.replace(/[0-9]/g, '').slice(0, 3) || 'PKT');
  return {
    call: c, name: '', qth: '', locator: '', zip: '',
    hierarchy: `${c}.#XX.XX.USA.NOAM`,
    apps: ['bbs', 'node', 'cluster', 'chat'],
    ssid: { bbs: 1, cluster: 2, node: 3, chat: 4 },
    nodeAlias: stem + 'NOD', bbsAlias: stem + 'BBS', clusterAlias: stem + 'DX', chatAlias: stem + 'CHT',
    hostName: 'localhost', webOnLan: false, accountsFile: '',
    ports: { ...DEFAULT_PORTS },
  };
}

/** The connection settings for one app, defaults filled in. */
export function connectOf(a: Pick<Answers, 'connect'>, k: LinkKey): Connect {
  return { ...DEFAULT_CONNECT[k], ...(a.connect?.[k] ?? {}) };
}

/** Answers as read from a file (any age): every field present, calls upper case, connections filled in. */
export function normalize(given: any): Answers {
  const base = defaultAnswers(String(given?.call ?? ''));
  const a: Answers = { ...base, ...given, ssid: { ...base.ssid, ...(given?.ssid ?? {}) }, ports: { ...base.ports, ...(given?.ports ?? {}) } };
  a.call = String(a.call ?? '').trim().toUpperCase();
  a.apps = APPS.map(x => x.key).filter(k => (Array.isArray(given?.apps) ? given.apps : base.apps).includes(k));
  for (const k of ['nodeAlias', 'bbsAlias', 'clusterAlias', 'chatAlias', 'hierarchy'] as const) a[k] = String(a[k] ?? '').toUpperCase();
  for (const k of Object.keys(a.ssid) as AppKey[]) a.ssid[k] = Number(a.ssid[k]);
  for (const k of Object.keys(a.ports) as (keyof Answers['ports'])[]) a.ports[k] = Number(a.ports[k]);
  a.webOnLan = !!a.webOnLan;
  a.connect = Object.fromEntries(LINK_KEYS.map(k => {
    const c = connectOf(given ?? {}, k);
    return [k, { on: !!c.on, command: String(c.command ?? '').trim(), minLen: Math.max(1, Number(c.minLen) || 1), trust: !!c.trust }];
  })) as Record<LinkKey, Connect>;
  if (given?.applied) a.applied = stripApplied(normalize({ ...given.applied, applied: undefined }));
  else delete a.applied;
  return a;
}

const stripApplied = (a: Answers): Omit<Answers, 'applied'> => { const { applied: _drop, ...rest } = a; return rest; };

/** Problems with the answers, in words for the person running setup ([] = fine). */
export function check(a: Answers): string[] {
  const e: string[] = [];
  if (!CALL_RE.test(a.call)) e.push(`"${a.call}" doesn't look like a callsign (no SSID here)`);
  if (a.locator && !LOC_RE.test(a.locator)) e.push(`"${a.locator}" isn't a Maidenhead locator (like CN84lv)`);
  if (!a.apps.length) e.push('choose at least one app');
  const ssids = a.apps.map(k => a.ssid[k]);
  for (const k of a.apps) if (!Number.isInteger(a.ssid[k]) || a.ssid[k] < 0 || a.ssid[k] > 15) e.push(`SSID for ${k} must be 0-15`);
  if (new Set(ssids).size !== ssids.length) e.push('each app needs its own SSID');
  const aliases: [string, string][] = [['node alias', a.nodeAlias], ['BBS alias', a.bbsAlias], ['cluster alias', a.clusterAlias], ['chat alias', a.chatAlias]];
  for (const [what, v] of aliases) if (!ALIAS_RE.test(v)) e.push(`${what} "${v}" must be 1-6 letters or digits`);
  if (!/^[A-Z0-9]+(\.#?[A-Z0-9]+)+$/i.test(a.hierarchy)) e.push(`hierarchy "${a.hierarchy}" should look like N0ABC.#XX.ST.USA.NOAM`);
  // only the ports of the apps that are on must differ (an app that is off keeps its numbers for later)
  const used: number[] = [];
  for (const k of a.apps) { used.push(a.ports[PORT_KEYS[k].telnet], a.ports[PORT_KEYS[k].web]); if (k === 'node') used.push(a.ports.axudp); }
  if (Object.values(a.ports).some(p => !Number.isInteger(p) || p < 1 || p > 65535)) e.push('ports must be 1-65535');
  if (new Set(used).size !== used.length) e.push('two services share a port');
  for (const k of LINK_KEYS) {
    const c = connectOf(a, k);
    if (c.on && c.command && !/^[A-Za-z0-9]{1,12}$/.test(c.command)) e.push(`node command for the ${k} "${c.command}" must be 1-12 letters or digits`);
    if (c.on && c.command && (c.minLen < 1 || c.minLen > c.command.length)) e.push(`letters needed for "${c.command}" must be 1-${c.command.length}`);
  }
  return e;
}

export const callOf = (a: Answers, k: AppKey) => (a.ssid[k] ? `${a.call}-${a.ssid[k]}` : a.call);
export const aliasOf = (a: Answers, k: AppKey) => ({ bbs: a.bbsAlias, node: a.nodeAlias, cluster: a.clusterAlias, chat: a.chatAlias }[k]);
const LINK_DESC: Record<LinkKey, string> = { bbs: 'Mailbox (FBB-NG)', cluster: 'DX cluster', chat: 'Chat (Chat-NG)' };

/** Partial settings per app (only what setup owns). */
export function buildConfigs(a: Answers): Partial<Record<AppKey, any>> {
  const has = (k: AppKey) => a.apps.includes(k);
  const linked = (k: LinkKey) => has(k) && has('node') && connectOf(a, k).on;
  const webBind = a.webOnLan ? '0.0.0.0' : '127.0.0.1';
  const accounts = { file: a.accountsFile };
  const loc = a.locator ? a.locator.slice(0, 4).toUpperCase() + a.locator.slice(4).toLowerCase() : '';
  const out: Partial<Record<AppKey, any>> = {};

  if (has('bbs')) {
    out.bbs = {
      bbs: { call: callOf(a, 'bbs'), hierarchy: a.hierarchy.toUpperCase(), qth: a.qth, locator: loc, zip: a.zip, sysopCall: a.call, sysopName: a.name },
      // the node on this machine logs RF / NET/ROM users in by callsign, and forwarding scripts go through it
      telnet: { enabled: true, bind: '::', port: a.ports.bbs, trustedHosts: linked('bbs') && connectOf(a, 'bbs').trust ? ['127.0.0.1'] : [] },
      web: { enabled: true, bind: webBind, port: a.ports.bbsWeb },
      accounts,
    };
  }
  if (has('node')) {
    const telnet = (port: number) => `telnet 127.0.0.1 ${port}`;
    const app = (k: LinkKey) => linked(k) && { call: callOf(a, k), alias: aliasOf(a, k), command: telnet(a.ports[PORT_KEYS[k].telnet]), sendCall: true, quality: 255 };
    const alias = (k: LinkKey) => {
      const c = connectOf(a, k);
      return linked(k) && c.command && { name: c.command, minLen: c.minLen, command: telnet(a.ports[PORT_KEYS[k].telnet]), sendCall: true, description: LINK_DESC[k] };
    };
    out.node = {
      node: { call: callOf(a, 'node'), alias: a.nodeAlias, sysopCall: a.call, hostName: a.hostName, qth: a.qth, locator: loc },
      telnet: { enabled: true, bind: '::', port: a.ports.node, trustedHosts: has('bbs') ? ['127.0.0.1'] : [] },
      web: { enabled: true, bind: webBind, port: a.ports.nodeWeb },
      // N2NOV-style NET/ROM: quality 203 on Internet links, NODES every 17 minutes (an odd interval drifts)
      netrom: { nodesIntervalMin: 17, minQuality: 150, obsInit: 5, obsMinBroadcast: 4 },
      ports: [{
        name: 'udp', enabled: true, kind: 'axudp', description: 'AXUDP internet links', udpPort: a.ports.axudp, udpBind: '0.0.0.0', peers: [],
        paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 203, nodesBroadcast: true, users: true, digipeat: false, beacon: '', beaconMin: 0,
      }],
      applications: [app('chat'), app('bbs'), app('cluster')].filter(Boolean),
      aliases: [alias('bbs'), alias('cluster'), alias('chat')].filter(Boolean),
      accounts,
    };
  }
  if (has('cluster')) {
    out.cluster = {
      node: { call: callOf(a, 'cluster'), sysopCall: a.call, sysopName: a.name, qth: a.qth, locator: loc },
      telnet: { enabled: true, bind: '::', port: a.ports.cluster },
      web: { enabled: true, bind: webBind, port: a.ports.clusterWeb },
      accounts,
    };
  }
  if (has('chat')) {
    out.chat = {
      chat: { call: callOf(a, 'chat'), alias: a.chatAlias, sysopCall: a.call, sysopName: a.name, qth: a.qth, hostName: a.hostName },
      telnet: { enabled: true, bind: '::', port: a.ports.chat, trustedHosts: connectOf(a, 'chat').trust ? ['127.0.0.1'] : [] },
      web: { enabled: true, bind: webBind, port: a.ports.chatWeb },
      accounts,
    };
  }
  return out;
}

// ------------------------------------------------------------------ writing the station into an app's file

export function getPath(o: any, p: string): any { return p.split('.').reduce((x, k) => (x == null ? x : x[k]), o); }
/** Set a value by its dotted path; what is missing on the way is made. */
export function setPath(o: any, p: string, v: unknown) {
  const ks = p.split('.'); const last = ks.pop()!;
  const t = ks.reduce((x, k) => (x[k] && typeof x[k] === 'object' ? x[k] : (x[k] = {})), o);
  t[last] = v;
}
/** dotted paths of every plain (non-object, non-array) value */
function leaves(o: any, pre = ''): string[] {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return [];
  return Object.keys(o).flatMap(k => {
    const v = o[k], p = pre ? `${pre}.${k}` : k;
    return v && typeof v === 'object' && !Array.isArray(v) ? leaves(v, p) : Array.isArray(v) ? [] : [p];
  });
}
const same = (x: unknown, y: unknown) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
const LOCAL_CMD = /^telnet\s+(?:127\.0\.0\.1|localhost|::1|\[::1\])\s+(\d+)\s*$/i;
/** the port of a node command that telnets to this computer, or 0 */
export function localPort(command: unknown): number { const m = LOCAL_CMD.exec(String(command ?? '').trim()); return m ? Number(m[1]) : 0; }

/**
 * The node's lists (NET/ROM applications, command aliases): drop the entries for this station's apps, then add the
 * new ones. An entry is the station's if it has one of those calls / command names, or telnets to one of the apps'
 * ports on this computer. Everything else the sysop added stays where it was.
 */
function replaceLocal(list: any[] | undefined, drop: any[], add: any[], keyOf: (x: any) => string, ports: Set<number>): any[] {
  const ids = new Set([...drop, ...add].map(x => keyOf(x).toUpperCase()).filter(Boolean));
  const left = [...add];
  const out: any[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const id = keyOf(x).toUpperCase(), port = localPort(x?.command);
    if (!ids.has(id) && !ports.has(port)) { out.push(x); continue; }
    // the station's entry: its new version goes in the same place (or it goes, if there is none)
    const i = left.findIndex(n => keyOf(n).toUpperCase() === id || (port && localPort(n?.command) === port));
    if (i >= 0) out.push(left.splice(i, 1)[0]);
  }
  return [...out, ...left];
}
const appPorts = (...as: (Answers | null | undefined)[]) =>
  new Set(as.filter(Boolean).flatMap(a => LINK_KEYS.map(k => a!.ports[PORT_KEYS[k].telnet])));
/** The list with this computer in it, or without. */
const with127 = (list: unknown, on: boolean) => {
  const l = (Array.isArray(list) ? list : []).filter(x => x !== '127.0.0.1');
  return on ? ['127.0.0.1', ...l] : l;
};

/**
 * Lay setup's settings over a file that's already there (packet-suite-setup: every answer is written): objects merge
 * key by key, plain values from setup win. The node's ports keep their own peers (setup only changes the AXUDP port
 * number of the 'udp' port), and its applications / aliases and the trusted hosts keep the sysop's own entries.
 */
export function mergeInto(existing: any, fresh: any, key: AppKey, a?: Answers): any {
  if (!existing || typeof existing !== 'object') return fresh;
  /** Lay one settings object over another. A list is replaced as a whole. */
  const merge = (x: any, y: any): any => {
    if (Array.isArray(y) || y === null || typeof y !== 'object') return y;
    const out: any = { ...(x && typeof x === 'object' && !Array.isArray(x) ? x : {}) };
    for (const k of Object.keys(y)) out[k] = merge(out[k], y[k]);
    return out;
  };
  const f = { ...fresh };
  if (key === 'node' && Array.isArray(existing.ports) && existing.ports.length) {
    const udp = f.ports?.find((p: any) => p.name === 'udp');
    f.ports = existing.ports.map((p: any) => (p.name === 'udp' && udp ? { ...p, udpPort: udp.udpPort } : p));
  }
  const out = merge(existing, f);
  if (key === 'node') {
    const ports = appPorts(a);
    out.applications = replaceLocal(existing.applications, [], fresh.applications ?? [], x => String(x?.call ?? ''), ports);
    out.aliases = replaceLocal(existing.aliases, [], fresh.aliases ?? [], x => String(x?.name ?? ''), ports);
  }
  if (fresh.telnet?.trustedHosts) out.telnet.trustedHosts = with127(existing.telnet?.trustedHosts, fresh.telnet.trustedHosts.includes('127.0.0.1'));
  return out;
}

/**
 * The apply step: write into an app's file only what changed on the station since it was last applied (`old`), so a
 * value the sysop made different in one app is kept until it is changed on the Station tab. Returns the new file
 * and the settings that changed ([] = leave the file alone).
 */
export function applyStation(existing: any | null, old: Answers | null, next: Answers, key: AppKey): { cfg: any; changed: string[] } {
  const fn = buildConfigs(next)[key];
  if (!fn) return { cfg: existing, changed: [] };
  if (!existing) return { cfg: fn, changed: ['(new file)'] };
  if (!old) {
    const cfg = mergeInto(existing, fn, key, next);
    return { cfg, changed: leaves(fn).filter(p => !same(getPath(existing, p), getPath(cfg, p))) };
  }
  // what the station would have written then (as if this app had been on), against what it writes now
  const fo = buildConfigs({ ...old, apps: [...new Set([...old.apps, key])] })[key] ?? {};
  const cfg = JSON.parse(JSON.stringify(existing));
  const changed: string[] = [];
  for (const p of new Set([...leaves(fo), ...leaves(fn)])) {
    if (same(getPath(fo, p), getPath(fn, p)) || same(getPath(cfg, p), getPath(fn, p))) continue;
    setPath(cfg, p, getPath(fn, p));
    changed.push(p);
  }
  if (fn.telnet?.trustedHosts) {
    const was = (fo.telnet?.trustedHosts ?? []).includes('127.0.0.1'), now = fn.telnet.trustedHosts.includes('127.0.0.1');
    if (was !== now) {
      const l = with127(cfg.telnet?.trustedHosts, now);
      if (!same(l, cfg.telnet?.trustedHosts)) { setPath(cfg, 'telnet.trustedHosts', l); changed.push('telnet.trustedHosts'); }
    }
  }
  if (key === 'node') {
    const ports = appPorts(old, next);
    for (const [k, id] of [['applications', (x: any) => String(x?.call ?? '')], ['aliases', (x: any) => String(x?.name ?? '')]] as const) {
      if (same(fo[k], fn[k])) continue;
      const l = replaceLocal(cfg[k], fo[k] ?? [], fn[k] ?? [], id, ports);
      if (!same(l, cfg[k])) { cfg[k] = l; changed.push(k); }
    }
    const was = fo.ports?.[0]?.udpPort, now = fn.ports?.[0]?.udpPort;
    const udp = Array.isArray(cfg.ports) ? cfg.ports.find((p: any) => p?.name === 'udp') : null;
    if (was !== now && udp && udp.udpPort !== now) { udp.udpPort = now; changed.push('ports.udp.udpPort'); }
  }
  return { cfg, changed };
}

// ------------------------------------------------------------------ station values shown on the Station tab

/** The settings in each app's file that the Station tab owns (hidden from the app's own cards). */
export const OWNED: Record<AppKey, { path: string; label: string }[]> = {
  bbs: [
    { path: 'bbs.call', label: 'Callsign' }, { path: 'bbs.hierarchy', label: 'Hierarchical address' }, { path: 'bbs.qth', label: 'QTH' },
    { path: 'bbs.locator', label: 'Locator' }, { path: 'bbs.zip', label: 'Postcode' }, { path: 'bbs.sysopCall', label: 'Sysop callsign' },
    { path: 'bbs.sysopName', label: 'Sysop name' }, { path: 'telnet.port', label: 'Telnet port' }, { path: 'web.bind', label: 'Web listen address' },
    { path: 'web.port', label: 'Web port' }, { path: 'accounts.file', label: 'Shared accounts file' },
  ],
  node: [
    { path: 'node.call', label: 'Callsign' }, { path: 'node.alias', label: 'NET/ROM alias' }, { path: 'node.sysopCall', label: 'Sysop callsign' },
    { path: 'node.hostName', label: 'Host name' }, { path: 'node.qth', label: 'QTH' }, { path: 'node.locator', label: 'Locator' },
    { path: 'telnet.port', label: 'Telnet port' }, { path: 'web.bind', label: 'Web listen address' }, { path: 'web.port', label: 'Web port' },
    { path: 'accounts.file', label: 'Shared accounts file' },
  ],
  cluster: [
    { path: 'node.call', label: 'Callsign' }, { path: 'node.sysopCall', label: 'Sysop callsign' }, { path: 'node.sysopName', label: 'Sysop name' },
    { path: 'node.qth', label: 'QTH' }, { path: 'node.locator', label: 'Locator' }, { path: 'telnet.port', label: 'Telnet port' },
    { path: 'web.bind', label: 'Web listen address' }, { path: 'web.port', label: 'Web port' }, { path: 'accounts.file', label: 'Shared accounts file' },
  ],
  chat: [
    { path: 'chat.call', label: 'Callsign' }, { path: 'chat.alias', label: 'NET/ROM alias' }, { path: 'chat.sysopCall', label: 'Sysop callsign' },
    { path: 'chat.sysopName', label: 'Sysop name' }, { path: 'chat.qth', label: 'QTH' }, { path: 'chat.hostName', label: 'Host name' },
    { path: 'telnet.port', label: 'Telnet port' }, { path: 'web.bind', label: 'Web listen address' }, { path: 'web.port', label: 'Web port' },
    { path: 'accounts.file', label: 'Shared accounts file' },
  ],
};
const isLocalBind = (b: unknown) => /^(127\.|::1$|localhost$)/i.test(String(b ?? ''));

/** Station values this app's file holds differently (shown on its tab, so nothing is hidden). */
export function differences(cfg: any, a: Answers, key: AppKey): { path: string; label: string; file: unknown; station: unknown }[] {
  const fn = buildConfigs({ ...a, apps: [...new Set([...a.apps, key])] })[key];
  if (!cfg || !fn) return [];
  return OWNED[key].filter(o => {
    const f = getPath(cfg, o.path), s = getPath(fn, o.path);
    if (o.path === 'web.bind') return isLocalBind(f) !== isLocalBind(s);
    if (o.path === 'bbs.locator' || o.path === 'node.locator') return String(f ?? '').toUpperCase() !== String(s ?? '').toUpperCase();
    return String(f ?? '') !== String(s ?? '');
  }).map(o => ({ ...o, file: getPath(cfg, o.path), station: getPath(fn, o.path) }));
}

// ------------------------------------------------------------------ a station from the apps' files (upgrades)

const baseCall = (c: unknown) => String(c ?? '').toUpperCase().trim().replace(/-\d+$/, '');
const ssidOf = (c: unknown) => { const m = /-(\d+)$/.exec(String(c ?? '').trim()); return m ? Number(m[1]) : 0; };
const appCall = (cfgs: Partial<Record<AppKey, any>>, k: AppKey): string =>
  String({ bbs: cfgs.bbs?.bbs?.call, node: cfgs.node?.node?.call, cluster: cfgs.cluster?.node?.call, chat: cfgs.chat?.chat?.call }[k] ?? '').toUpperCase();

/**
 * The station as the apps' files have it now (stations set up by hand, or set up before the Settings screen):
 * `prev` (an older setup.json) fills in what the files don't say. Which apps are on = which files there are, unless
 * `apps` is given.
 */
export function deriveAnswers(cfgs: Partial<Record<AppKey, any>>, prev?: Partial<Answers> | null, apps?: AppKey[]): Answers {
  const have = APPS.map(x => x.key).filter(k => cfgs[k]);
  const p = normalize(prev ?? { call: baseCall(appCall(cfgs, 'node') || appCall(cfgs, have[0] ?? 'bbs')) });
  const a: Answers = { ...p, ssid: { ...p.ssid }, ports: { ...p.ports }, connect: { ...p.connect } };
  const first = (...v: unknown[]) => { const x = v.find(y => y !== undefined && y !== null && String(y).trim() !== ''); return x === undefined ? undefined : String(x); };
  a.call = baseCall(appCall(cfgs, 'node') || first(...have.map(k => appCall(cfgs, k))) || p.call);
  a.apps = apps ?? (have.length ? have : p.apps);
  for (const k of have) if (baseCall(appCall(cfgs, k)) === a.call) a.ssid[k] = ssidOf(appCall(cfgs, k));
  const { bbs, node, cluster, chat } = cfgs;
  a.name = first(bbs?.bbs?.sysopName, cluster?.node?.sysopName, chat?.chat?.sysopName, p.name) ?? '';
  a.qth = first(node?.node?.qth, bbs?.bbs?.qth, cluster?.node?.qth, chat?.chat?.qth, p.qth) ?? '';
  a.locator = first(node?.node?.locator, bbs?.bbs?.locator, cluster?.node?.locator, p.locator) ?? '';
  a.zip = first(bbs?.bbs?.zip, p.zip) ?? '';
  a.hierarchy = (first(bbs?.bbs?.hierarchy, p.hierarchy) ?? '').toUpperCase();
  a.hostName = first(node?.node?.hostName, chat?.chat?.hostName, p.hostName) ?? 'localhost';
  a.nodeAlias = (first(node?.node?.alias, p.nodeAlias) ?? '').toUpperCase();
  a.accountsFile = first(...have.map(k => cfgs[k]?.accounts?.file), p.accountsFile) ?? '';
  if (have.length) a.webOnLan = have.some(k => cfgs[k]?.web?.bind && !isLocalBind(cfgs[k].web.bind));
  for (const k of have) {
    const t = Number(cfgs[k]?.telnet?.port), w = Number(cfgs[k]?.web?.port);
    if (t) a.ports[PORT_KEYS[k].telnet] = t;
    if (w) a.ports[PORT_KEYS[k].web] = w;
  }
  const udp = Array.isArray(node?.ports) ? node.ports.find((x: any) => x?.name === 'udp') : null;
  if (udp?.udpPort) a.ports.axudp = Number(udp.udpPort);
  // the node's entries for the other apps → the connections, and the aliases those apps answer to
  const apps_ = Array.isArray(node?.applications) ? node.applications : [];
  const aliases = Array.isArray(node?.aliases) ? node.aliases : [];
  for (const k of LINK_KEYS) {
    const call = cfgs[k] ? appCall(cfgs, k) : callOf(a, k);
    const port = a.ports[PORT_KEYS[k].telnet];
    const entry = apps_.find((x: any) => String(x?.call ?? '').toUpperCase() === call) ?? apps_.find((x: any) => localPort(x?.command) === port);
    const cmd = aliases.find((x: any) => localPort(x?.command) === port);
    const aliasKey = ({ bbs: 'bbsAlias', cluster: 'clusterAlias', chat: 'chatAlias' } as const)[k];
    const own = k === 'chat' ? chat?.chat?.alias : undefined;
    a[aliasKey] = String(first(own, entry?.alias, p[aliasKey]) ?? '').toUpperCase();
    const trusted = (cfgs[k]?.telnet?.trustedHosts ?? []).includes('127.0.0.1');
    if (node) {
      a.connect![k] = {
        on: !!(entry || cmd),
        command: cmd ? String(cmd.name ?? '') : (entry ? '' : DEFAULT_CONNECT[k].command),
        minLen: cmd ? Math.max(1, Number(cmd.minLen) || 1) : DEFAULT_CONNECT[k].minLen,
        trust: cfgs[k] ? (k === 'cluster' ? false : trusted) : DEFAULT_CONNECT[k].trust,
      };
    } else if (cfgs[k] && k !== 'cluster') {
      a.connect![k] = { ...connectOf(a, k), trust: trusted };
    }
  }
  delete a.applied;
  return a;
}

// ------------------------------------------------------------------ files

/** <data root>/packet-suite for an app whose data folder is <data root>/<app> */
export function suiteDirFor(dataDir: string): string { return path.join(path.dirname(path.resolve(dataDir)), 'packet-suite'); }

export function readStation(suiteDir: string): Answers | null {
  try { return normalize(JSON.parse(fs.readFileSync(path.join(suiteDir, 'setup.json'), 'utf8'))); } catch { return null; }
}

/** The apps that are on, or null when this computer has no station file (an app on its own). */
export function enabledApps(suiteDir: string): AppKey[] | null { return readStation(suiteDir)?.apps ?? null; }

let keyCache: { file: string; mtime: number; key: string } = { file: '', mtime: 0, key: '' };
/** The key the apps on this computer send each other (packet-suite/suite.key); '' = none yet. */
export function suiteKey(suiteDir: string): string {
  const file = path.join(suiteDir, 'suite.key');
  try {
    const m = fs.statSync(file).mtimeMs;
    if (keyCache.file !== file || keyCache.mtime !== m) keyCache = { file, mtime: m, key: fs.readFileSync(file, 'utf8').trim() };
    return keyCache.key.length >= 32 ? keyCache.key : '';
  } catch { return ''; }
}
