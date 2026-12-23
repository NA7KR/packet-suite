/**
 * File Name packet.ts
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
 * Part of : APRS
 * Purpose : Reads and builds APRS packets.
 *
 * APRS packets: positions out of the info field (plain, compressed, Mic-E, objects and items,
 * third-party), position and object beacons, the WIDEn-N digipeater path rules, and the
 * APRS-IS text form of a frame ("SRC>DEST,PATH,qAR,IGATE:info"). Written from the APRS 1.0.1
 * specification and the New-N paradigm; no code from other APRS programs.
 */
import { Addr, Frame, callStr, parseCall } from '../ax25/frame';

/** The APRS destination ("tocall") of everything the node sends: APZ = experimental software. */
export const TOCALL = 'APZURN';

/** A place found in a packet. */
export interface Position {
  lat: number;
  lon: number;
  /** symbol table ('/', '\\' or an overlay) and code */
  symbol: string;
  comment: string;
  /** the object / item name when this is one */
  name?: string;
  /** objects / items: false when the object was killed */
  alive?: boolean;
}

// ---------------------------------------------------------------- positions in the info field

/** "4903.50N" → 49.0583; null if it is not an APRS latitude. Spaces (position ambiguity) count as 0. */
function lat(s: string): number | null {
  const m = /^(\d{2})([\d ]{2})\.([\d ]{2})([NS])$/.exec(s);
  if (!m) return null;
  const v = Number(m[1]) + Number((m[2] + '.' + m[3]).replace(/ /g, '0')) / 60;
  return v > 90 ? null : m[4] === 'S' ? -v : v;
}
/** "07201.75W" → -72.0292; null if it is not an APRS longitude. */
function lon(s: string): number | null {
  const m = /^(\d{3})([\d ]{2})\.([\d ]{2})([EW])$/.exec(s);
  if (!m) return null;
  const v = Number(m[1]) + Number((m[2] + '.' + m[3]).replace(/ /g, '0')) / 60;
  return v > 180 ? null : m[4] === 'W' ? -v : v;
}

const b91 = (s: string) => [...s].reduce((a, c) => a * 91 + (c.charCodeAt(0) - 33), 0);

/** A plain ("4903.50N/07201.75W-") or compressed ("/5L!!<*e7>7P[") position at the start of s. */
function position(s: string): Position | null {
  if (/^\d/.test(s)) {
    if (s.length < 19) return null;
    const la = lat(s.slice(0, 8)), lo = lon(s.slice(9, 18));
    if (la === null || lo === null) return null;
    return { lat: la, lon: lo, symbol: s[8] + s[18], comment: s.slice(19) };
  }
  if (/^[\/\\A-Za-j]/.test(s) && s.length >= 13) {
    const y = s.slice(1, 5), x = s.slice(5, 9);
    if (![...y + x].every(c => c >= '!' && c <= '{')) return null;
    const table = /[a-j]/.test(s[0]) ? String.fromCharCode(s.charCodeAt(0) - 49) : s[0];
    return { lat: 90 - b91(y) / 380926, lon: -180 + b91(x) / 190463, symbol: table + s[9], comment: s.slice(13) };
  }
  return null;
}

/**
 * Mic-E: the latitude and message bits are in the destination call, the longitude, speed, course and
 * symbol in the info field (which starts with ` or ').
 */
function micE(dest: string, info: string): Position | null {
  const d = dest.replace(/-\d+$/, '');
  if (d.length !== 6 || info.length < 9) return null;
  let digits = '';
  for (const c of d) {
    if (c >= '0' && c <= '9') digits += c;
    else if (c >= 'A' && c <= 'J') digits += String.fromCharCode(c.charCodeAt(0) - 17);
    else if (c >= 'P' && c <= 'Y') digits += String.fromCharCode(c.charCodeAt(0) - 32);
    else if (c === 'K' || c === 'L' || c === 'Z') digits += '0';
    else return null;
  }
  const north = d[3] >= 'P', plus100 = d[4] >= 'P', west = d[5] >= 'P';
  let la = Number(digits.slice(0, 2)) + Number(digits.slice(2, 4) + '.' + digits.slice(4, 6)) / 60;
  if (la > 90) return null;
  if (!north) la = -la;
  let deg = info.charCodeAt(1) - 28;
  if (plus100) deg += 100;
  if (deg >= 180 && deg <= 189) deg -= 80;
  else if (deg >= 190 && deg <= 199) deg -= 190;
  let min = info.charCodeAt(2) - 28;
  if (min >= 60) min -= 60;
  const hun = info.charCodeAt(3) - 28;
  let lo = deg + (min + hun / 100) / 60;
  if (lo > 180 || deg < 0 || hun < 0 || hun > 99) return null;
  if (west) lo = -lo;
  return { lat: la, lon: lo, symbol: info[8] + info[7], comment: info.slice(9).trim() };
}

/**
 * The position in an APRS packet, or null when it carries none (messages, status, weather without
 * position, telemetry...). `dest` is the AX.25 destination (needed for Mic-E).
 */
export function parsePosition(dest: string, info: string): Position | null {
  if (!info) return null;
  const t = info[0];
  if (t === '}') {
    const inner = parseTnc2(info.slice(1));
    return inner ? parsePosition(inner.dest, inner.info) : null;
  }
  if (t === '!' || t === '=') return position(info.slice(1));
  if (t === '/' || t === '@') return info.length > 8 ? position(info.slice(8)) : null;
  if (t === '`' || t === "'") return micE(dest, info);
  if (t === ';' && info.length > 18) {
    const p = position(info.slice(18));
    return p ? { ...p, name: info.slice(1, 10).trimEnd(), alive: info[10] === '*' } : null;
  }
  if (t === ')') {
    const m = /^\)([^!_]{3,9})([!_])/.exec(info);
    if (!m) return null;
    const p = position(info.slice(m[0].length));
    return p ? { ...p, name: m[1].trimEnd(), alive: m[2] === '!' } : null;
  }
  return null;
}

// ---------------------------------------------------------------- beacons

const two = (n: number) => String(n).padStart(2, '0');

/** 49.0583 → "4903.50N" */
export function fmtLat(v: number): string {
  const a = Math.abs(v);
  let d = Math.floor(a), m = Math.round((a - d) * 6000) / 100;
  if (m >= 60) { d++; m = 0; }
  return `${two(d)}${m.toFixed(2).padStart(5, '0')}${v < 0 ? 'S' : 'N'}`;
}
/** -72.0292 → "07201.75W" */
export function fmtLon(v: number): string {
  const a = Math.abs(v);
  let d = Math.floor(a), m = Math.round((a - d) * 6000) / 100;
  if (m >= 60) { d++; m = 0; }
  return `${String(d).padStart(3, '0')}${m.toFixed(2).padStart(5, '0')}${v < 0 ? 'W' : 'E'}`;
}

/** Symbol table and code; "/#" (digipeater) when none is set. */
function symbolOf(s: string): [string, string] {
  const t = s.length >= 2 ? s : '/#';
  return [t[0], t[1]];
}

/** "!4903.50N/07201.75W#comment" (no messaging: the node does not answer APRS messages) */
export function stationInfo(la: number, lo: number, symbol: string, comment: string): string {
  const [t, c] = symbolOf(symbol);
  return `!${fmtLat(la)}${t}${fmtLon(lo)}${c}${comment.slice(0, 43)}`;
}

/** ";NAME     *092345z4903.50N/07201.75W#comment"; alive false kills the object */
export function objectInfo(name: string, la: number, lo: number, symbol: string, comment: string, now = new Date(), alive = true): string {
  const [t, c] = symbolOf(symbol);
  const ts = `${two(now.getUTCDate())}${two(now.getUTCHours())}${two(now.getUTCMinutes())}z`;
  return `;${name.slice(0, 9).padEnd(9, ' ')}${alive ? '*' : '_'}${ts}${fmtLat(la)}${t}${fmtLon(lo)}${c}${comment.slice(0, 43)}`;
}

// ---------------------------------------------------------------- digipeating (New-N paradigm)

/** How far a digipeater goes: nothing, WIDE1-1 only, or all WIDEn-N. */
export type DigiMode = 'off' | 'fillin' | 'wide';

/**
 * What the digipeater does with a frame heard on a port. Returns the frame to send (path changed),
 * or null when it is not ours to repeat. Rules:
 * - our call / alias as the next hop: repeat, mark it used (both modes);
 * - WIDE1-1: repeat as MYCALL*,WIDE1* (both modes: the fill-in rule);
 * - WIDEn-N (wide mode only, n ≤ maxHops, N ≤ n): repeat with N - 1, MYCALL* inserted in front
 *   (traced); at N = 0 the WIDEn is marked used. A frame asking for more than maxHops is not repeated.
 */
export function digiPath(f: Frame, me: Addr, mine: (call: string) => boolean, mode: DigiMode, maxHops: number): Frame | null {
  if (mode === 'off') return null;
  const i = f.digis.findIndex(d => !d.h);
  if (i < 0) return null;
  const next = f.digis[i];
  const digis = f.digis.map(d => ({ ...d }));
  if (mine(callStr(next))) {
    digis[i] = { ...me, h: true };
    return { ...f, digis };
  }
  const m = /^WIDE([1-7])$/.exec(next.call);
  if (!m || next.ssid < 1) return null;
  const n = Number(m[1]);
  if (next.ssid > n) return null;
  if (n === 1 ? next.ssid !== 1 : mode !== 'wide' || n > maxHops) return null;
  const left = next.ssid - 1;
  digis[i] = { call: next.call, ssid: left, h: left === 0 };
  // traced: our call goes in front of the WIDEn-N (when there is room for one more address)
  if (digis.length < 8) digis.splice(i, 0, { ...me, h: true });
  else if (left === 0) digis[i] = { ...me, h: true };
  return { ...f, digis };
}

// ---------------------------------------------------------------- APRS-IS text form

/** "SRC>DEST,DIGI1,DIGI2*,WIDE2-1" — only the last used digipeater carries the star */
export function tnc2Header(f: Frame): string {
  const lastUsed = f.digis.map(d => d.h).lastIndexOf(true);
  const path = f.digis.map((d, k) => callStr(d) + (k === lastUsed ? '*' : ''));
  return [`${callStr(f.src)}>${callStr(f.dest)}`, ...path].join(',');
}

/** A packet in its APRS-IS text form, taken apart. */
export interface Tnc2 { src: string; dest: string; path: string[]; info: string }

/** "SRC>DEST,PATH:info" → its parts; null if it is not one. */
export function parseTnc2(line: string): Tnc2 | null {
  const colon = line.indexOf(':');
  if (colon < 0) return null;
  const head = line.slice(0, colon), info = line.slice(colon + 1);
  const gt = head.indexOf('>');
  if (gt < 1) return null;
  const [dest, ...path] = head.slice(gt + 1).split(',');
  if (!dest) return null;
  return { src: head.slice(0, gt), dest, path, info };
}

/** path words that keep a packet off APRS-IS */
const NO_GATE = /^(TCPIP|TCPXX|NOGATE|RFONLY)\*?$/;

/**
 * The APRS-IS line for a frame heard on RF, or null when it must not be gated: generic
 * queries, NOGATE / RFONLY / TCPIP paths, and third-party packets that came from the internet.
 */
export function rfToIsLine(f: Frame, igate: string): string | null {
  if (!f.info?.length) return null;
  let info = f.info.toString('latin1');
  const cut = info.search(/[\r\n]/);
  if (cut >= 0) info = info.slice(0, cut);
  if (!info || info[0] === '?') return null;
  if (f.digis.some(d => NO_GATE.test(d.call))) return null;
  let header = tnc2Header(f);
  if (info[0] === '}') {
    // third party: gate the packet inside, unless it came from the internet in the first place
    const inner = parseTnc2(info.slice(1));
    if (!inner || inner.path.some(p => NO_GATE.test(p))) return null;
    header = [`${inner.src}>${inner.dest}`, ...inner.path].join(',');
    info = inner.info;
  }
  return `${header},qAR,${igate}:${info}`;
}

/** The addressee of an APRS message (":ADDRESSEE:text"), or '' */
export function messageTo(info: string): string {
  return info.length >= 11 && info[0] === ':' && info[10] === ':' ? info.slice(1, 10).trim().toUpperCase() : '';
}

/** Parse "WIDE1-1,WIDE2-1" into digipeater addresses (unused), skipping anything that is not a call. */
export function parsePath(s: string): Addr[] {
  return s.split(/[\s,]+/).filter(Boolean).map(x => parseCall(x)).filter((a): a is Addr => !!a).slice(0, 8);
}

// ---------------------------------------------------------------- geography

/** Maidenhead locator (4, 6 or 8 characters) → the middle of the square */
export function locatorToLatLon(loc: string): { lat: number; lon: number } | null {
  const s = loc.trim().toUpperCase();
  if (!/^[A-R]{2}\d{2}([A-X]{2}(\d{2})?)?$/.test(s)) return null;
  let lo = (s.charCodeAt(0) - 65) * 20 - 180, la = (s.charCodeAt(1) - 65) * 10 - 90;
  lo += Number(s[2]) * 2; la += Number(s[3]);
  let w = 2, hgt = 1;
  if (s.length >= 6) { w = 2 / 24; hgt = 1 / 24; lo += (s.charCodeAt(4) - 65) * w; la += (s.charCodeAt(5) - 65) * hgt; }
  if (s.length >= 8) { w /= 10; hgt /= 10; lo += Number(s[6]) * w; la += Number(s[7]) * hgt; }
  return { lat: la + hgt / 2, lon: lo + w / 2 };
}

/** lat/lon → 6-character locator */
export function latLonToLocator(la: number, lo: number): string {
  const x = lo + 180, y = la + 90;
  const A = (n: number) => String.fromCharCode(65 + n), a = (n: number) => String.fromCharCode(97 + n);
  return A(Math.floor(x / 20)) + A(Math.floor(y / 10)) + Math.floor((x % 20) / 2) + Math.floor(y % 10)
    + a(Math.floor((x % 2) * 12)) + a(Math.floor((y % 1) * 24));
}

/** great-circle distance (km) and bearing (degrees) from a to b */
export function distBearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }): { km: number; bearing: number } {
  const r = Math.PI / 180, f1 = a.lat * r, f2 = b.lat * r, dl = (b.lon - a.lon) * r;
  const h = Math.sin((f2 - f1) / 2) ** 2 + Math.cos(f1) * Math.cos(f2) * Math.sin(dl / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  const y = Math.sin(dl) * Math.cos(f2), x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return { km, bearing: (Math.atan2(y, x) / r + 360) % 360 };
}
