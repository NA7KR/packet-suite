/**
 * File Name protocol.ts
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
 * Part of : Node network
 * Purpose : Makes and reads the PC lines nodes say to each other.
 *
 * The PC protocol spoken between cluster nodes (DXSpider, AR-Cluster, CC
 * Cluster, CLX). Lines look like  PC11^14025.0^K1ABC^20-Nov-2026^1234Z^cq^G4XYZ^GB7NODE^H27^~
 * Fields are split on ^; ^ inside text travels as ~.
 */
import { cldate, ztime, secondsOfDay } from './util';

export const SOFTWARE = 'DXCluster-NG';
export const VERSION = '0.1.0';
/** what we tell other nodes in PC18; "pc9x" switches DXSpider partners to PC92/PC93 routing */
export const PC18_TEXT = `${SOFTWARE} Version: ${VERSION} pc9x`;
export const PROT_VERSION = '5457';
/** version number we report in PC19 / PC92 */
export const NODE_VERSION = 5457;

export const DEFAULT_HOPS: Record<number, number> = {
  10: 6, 11: 25, 12: 25, 16: 25, 17: 25, 19: 25, 21: 25, 23: 25, 24: 25, 41: 25, 50: 6, 61: 25, 73: 25,
};

/** One received PC line split into fields; f[0] is "PCnn". */
export interface Pc { no: number; f: string[]; line: string }

/** Take a PC line apart, or null when it is something else. */
export function parsePc(line: string): Pc | null {
  const m = /^PC(\d\d)\^/.exec(line);
  if (!m) return null;
  let body = line.replace(/\^~?\s*$/, '');
  const f = body.split('^');
  return { no: Number(m[1]), f, line };
}

/** The hop field ("H25") if present: its index in f, and the count. */
export function hops(pc: Pc): { i: number; n: number } | null {
  for (let i = pc.f.length - 1; i > 0; i--) {
    const m = /^H(\d+)$/.exec(pc.f[i]);
    if (m) return { i, n: Number(m[1]) };
  }
  return null;
}

/** Line with one hop taken off, or null when the hops have run out. */
export function decHops(pc: Pc): string | null {
  const h = hops(pc);
  if (!h) return pc.line;
  if (h.n <= 1) return null;
  const f = pc.f.slice();
  f[h.i] = `H${h.n - 1}`;
  return f.join('^') + '^' + (pc.line.trimEnd().endsWith('~') ? '~' : '');
}

/** A line we make out of one that came from another node: it gets no more hops than that one has left. */
export function keepHops(line: string, from?: string): string {
  const h = from ? hops(parsePc(from)!) : null;
  return h ? line.replace(/\^H(\d+)(\^~?)$/, (_, n: string, end: string) => `^H${Math.min(Number(n), h.n)}${end}`) : line;
}

/** Dupe key: the line without its hop count. */
export function dupeKey(pc: Pc): string {
  const h = hops(pc);
  const f = h ? pc.f.filter((_, i) => i !== h.i) : pc.f;
  return f.join('^').replace(/\s+/g, ' ').toUpperCase();
}

const clean = (s: string) => (s && s.length ? s : ' ').replace(/\^/g, '~');
const H = (n: number) => `H${DEFAULT_HOPS[n] ?? 25}`;

let lastT = -1, occurs = 0;
/** PC9x time stamp: seconds of the day, with .01, .02 … for several in one second. */
export function pc9xT(ms = Date.now()): string {
  const t = secondsOfDay(ms);
  if (t !== lastT) { lastT = t; occurs = 0; return String(t); }
  occurs++;
  return `${t}.${String(occurs).padStart(2, '0')}`;
}

export const pc = {
  10: (from: string, to: string, text: string, via: string, origin: string) => {
    const [u1, u2] = via && via !== to && via !== '*' ? [via, to] : [to, ' '];
    return `PC10^${from}^${u1}^${clean(text)}^*^${u2}^${origin}^~`;
  },
  11: (freq: number, dx: string, t: number, text: string, spotter: string, origin: string) =>
    `PC11^${freq.toFixed(1)}^${dx}^${cldate(t)}^${ztime(t)}^${clean(text)}^${spotter}^${origin}^${H(11)}^~`,
  61: (freq: number, dx: string, t: number, text: string, spotter: string, origin: string, ip: string) =>
    `PC61^${freq.toFixed(1)}^${dx}^${cldate(t)}^${ztime(t)}^${clean(text)}^${spotter}^${origin}^${ip || ' '}^${H(61)}^~`,
  12: (from: string, to: string, text: string, sysop: boolean, origin: string, wx = false) =>
    `PC12^${from}^${to || '*'}^${clean(text)}^${sysop ? '*' : ' '}^${origin}^${wx ? '1' : '0'}^${H(12)}^~`,
  16: (node: string, users: { call: string; here: boolean }[]) =>
    `PC16^${node}${users.map(u => `^${u.call} - ${u.here ? 1 : 0}`).join('')}^${H(16)}^`,
  17: (user: string, node: string) => `PC17^${user}^${node}^${H(17)}^`,
  18: () => `PC18^${PC18_TEXT}^${PROT_VERSION}^`,
  19: (nodes: { call: string; here: boolean; version: number }[]) =>
    `PC19${nodes.map(n => `^${n.here ? 1 : 0}^${n.call}^0^${n.version}`).join('')}^${H(19)}^`,
  20: () => 'PC20^',
  21: (node: string, reason = 'Gone') => `PC21^${node}^${reason}^${H(21)}^`,
  22: () => 'PC22^',
  23: (t: number, sfi: number, a: number, k: number, forecast: string, logger: string, origin: string) =>
    `PC23^${cldate(t)}^${new Date(t).getUTCHours()}^${sfi}^${a}^${k}^${clean(forecast)}^${logger}^${origin}^${H(23)}^~`,
  24: (call: string, here: boolean) => `PC24^${call}^${here ? 1 : 0}^${H(24)}^`,
  39: (call: string, reason = 'Gone.') => `PC39^${call}^${reason}^`,
  41: (call: string, sort: number, info: string) => `PC41^${call}^${sort}^${clean(info)}^${H(41)}^~`,
  50: (call: string, n: number) => `PC50^${call}^${n}^H6^`,
  51: (to: string, from: string, val: 0 | 1) => `PC51^${to}^${from}^${val}^`,
  73: (t: number, w: { sfi: number; a: number; k: number; expk: number; r: number; sa: string; gmf: string; aurora: string }, logger: string, origin: string) =>
    `PC73^${cldate(t)}^${new Date(t).getUTCHours()}^${w.sfi}^${w.a}^${w.k}^${w.expk}^${w.r}^${w.sa}^${w.gmf}^${w.aurora}^${logger}^${origin}^${H(73)}^`,
  /** PC92 A/D/C: slot strings already encoded with encode92 */
  /** t: the event's time stamp — pass the same one when the event goes to several links (DXSpider dedupes on origin + t) */
  92: (origin: string, sort: 'A' | 'D' | 'C' | 'K', slots: string[], t = pc9xT()) =>
    `PC92^${origin}^${t}^${sort}${slots.map(s => '^' + s).join('')}^H99^`,
  93: (origin: string, to: string, from: string, via: string, text: string, onode?: string, t = pc9xT()) =>
    `PC93^${origin}^${t}^${to}^${from}^${via || '*'}^${clean(text)}${onode ? '^' + onode : ''}^H99^`,
};

/** PC92 slot: flag digit (4 node, 2 external/old-protocol node, 1 here) + call [+ :version]. */
export function encode92(call: string, node: boolean, here: boolean, version?: number, ext = false): string {
  const flag = (node ? 4 : 0) | (ext ? 2 : 0) | (here ? 1 : 0);
  return `${flag}${call}${version ? ':' + version : ''}`;
}

/** One entry of a PC92 line; the opposite of encode92(). */
export function decode92(slot: string): { call: string; node: boolean; ext: boolean; here: boolean; version: number } | null {
  const parts = slot.split(':');
  const m = /^([0-7])([A-Z0-9/-]+)$/i.exec(parts[0] ?? '');
  if (!m) return null;
  const flag = Number(m[1]);
  return { call: m[2].toUpperCase(), node: !!(flag & 4), ext: !!(flag & 2), here: !!(flag & 1), version: Number((parts[1] ?? '').replace(/\D/g, '')) || 0 };
}
