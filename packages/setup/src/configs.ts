/**
 * File Name configs.ts
 * NA7KR Packet Suite - Setup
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
 *
 */
/*
 * The suite's one-step setup: from a station's answers (call, locator, which apps, SSIDs …)
 * build the settings for each of the four apps. Only identity, ports and links between the
 * apps are written; everything else stays at each app's own defaults, and settings already in
 * an existing file are kept (merge).
 */

export type AppKey = 'bbs' | 'node' | 'cluster' | 'chat';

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
}

export const DEFAULT_PORTS: Answers['ports'] = {
  bbs: 6300, bbsWeb: 8088, node: 3694, nodeWeb: 8076, axudp: 10093, cluster: 7300, clusterWeb: 8074, chat: 3600, chatWeb: 8078,
};

const CALL_RE = /^[A-Z0-9]{1,2}[0-9][A-Z0-9]{0,4}$/;
const LOC_RE = /^[A-R]{2}[0-9]{2}([A-X]{2})?$/i;
const ALIAS_RE = /^[A-Z0-9#]{1,6}$/;

/** "SALEM" → "SAL": the start the BBS / cluster / chat aliases are built from */
export function aliasStem(nodeAlias: string): string {
  return nodeAlias.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 3) || 'PKT';
}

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
  const ports = Object.values(a.ports);
  if (ports.some(p => !Number.isInteger(p) || p < 1 || p > 65535)) e.push('ports must be 1-65535');
  if (new Set(ports).size !== ports.length) e.push('two services share a port');
  return e;
}

const callOf = (a: Answers, k: AppKey) => (a.ssid[k] ? `${a.call}-${a.ssid[k]}` : a.call);

/** Partial settings per app (only what setup owns). */
export function buildConfigs(a: Answers): Partial<Record<AppKey, any>> {
  const has = (k: AppKey) => a.apps.includes(k);
  const webBind = a.webOnLan ? '0.0.0.0' : '127.0.0.1';
  const accounts = { file: a.accountsFile };
  const loc = a.locator ? a.locator.slice(0, 4).toUpperCase() + a.locator.slice(4).toLowerCase() : '';
  const out: Partial<Record<AppKey, any>> = {};

  if (has('bbs')) {
    out.bbs = {
      bbs: { call: callOf(a, 'bbs'), hierarchy: a.hierarchy.toUpperCase(), qth: a.qth, locator: loc, zip: a.zip, sysopCall: a.call, sysopName: a.name },
      // the node on this machine logs RF / NET/ROM users in by callsign, and forwarding scripts go through it
      telnet: { enabled: true, bind: '::', port: a.ports.bbs, trustedHosts: has('node') ? ['127.0.0.1'] : [] },
      web: { enabled: true, bind: webBind, port: a.ports.bbsWeb },
      accounts,
    };
  }
  if (has('node')) {
    const telnet = (port: number) => `telnet 127.0.0.1 ${port}`;
    const applications = [
      has('chat') && { call: callOf(a, 'chat'), alias: a.chatAlias, command: telnet(a.ports.chat), sendCall: true, quality: 255 },
      has('bbs') && { call: callOf(a, 'bbs'), alias: a.bbsAlias, command: telnet(a.ports.bbs), sendCall: true, quality: 255 },
      has('cluster') && { call: callOf(a, 'cluster'), alias: a.clusterAlias, command: telnet(a.ports.cluster), sendCall: true, quality: 255 },
    ].filter(Boolean);
    const aliases = [
      has('bbs') && { name: 'BBS', minLen: 3, command: telnet(a.ports.bbs), sendCall: true, description: 'Mailbox (FBB-NG)' },
      has('cluster') && { name: 'DXCluster', minLen: 2, command: telnet(a.ports.cluster), sendCall: true, description: 'DX cluster' },
      has('chat') && { name: 'CHAT', minLen: 4, command: telnet(a.ports.chat), sendCall: true, description: 'Chat (Chat-NG)' },
    ].filter(Boolean);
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
      applications,
      aliases,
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
      telnet: { enabled: true, bind: '::', port: a.ports.chat, trustedHosts: ['127.0.0.1'] },
      web: { enabled: true, bind: webBind, port: a.ports.chatWeb },
      accounts,
    };
  }
  return out;
}

/**
 * Lay setup's settings over a file that's already there: objects merge key by key, arrays and
 * plain values from setup win. Exception: the node's ports list — an existing node keeps its
 * own ports and peers, setup only changes the AXUDP port number of the 'udp' port.
 */
export function mergeInto(existing: any, fresh: any, key: AppKey): any {
  if (!existing || typeof existing !== 'object') return fresh;
  const merge = (a: any, b: any): any => {
    if (Array.isArray(b) || b === null || typeof b !== 'object') return b;
    const out: any = { ...(a && typeof a === 'object' && !Array.isArray(a) ? a : {}) };
    for (const k of Object.keys(b)) out[k] = merge(out[k], b[k]);
    return out;
  };
  const f = { ...fresh };
  if (key === 'node' && Array.isArray(existing.ports) && existing.ports.length) {
    const udp = f.ports?.find((p: any) => p.name === 'udp');
    f.ports = existing.ports.map((p: any) => (p.name === 'udp' && udp ? { ...p, udpPort: udp.udpPort } : p));
  }
  return merge(existing, f);
}
