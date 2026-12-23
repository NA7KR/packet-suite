/**
 * File Name util.ts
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
 * Purpose : Dates, callsigns, locators, distances and the sun.
 *
 * Small helpers shared by the node, the commands and the web console:
 * DXSpider date/time formats, callsign checks, Maidenhead locators,
 * great-circle distance and bearing, sunrise/sunset.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "20-Nov-2026" (DXSpider cldate) */
export function cldate(ms: number) {
  const d = new Date(ms);
  return `${String(d.getUTCDate()).padStart(2, ' ')}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`.trim();
}
/** "1234Z" */
export function ztime(ms: number) {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`;
}
/** "20-Nov-2026 1234Z" */
export function cldatetime(ms: number) { return `${cldate(ms)} ${ztime(ms)}`; }

/** Parse a PC-protocol date ("20-Nov-2026") and time ("1234Z" or "1234") into ms; NaN when bad. */
export function parseClDate(date: string, time: string): number {
  const m = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{2,4})\s*$/.exec(date);
  const t = /^\s*(\d{2})(\d{2})Z?\s*$/i.exec(time);
  if (!m || !t) return NaN;
  const mon = MONTHS.findIndex(x => x.toLowerCase() === m[2].toLowerCase());
  if (mon < 0) return NaN;
  let y = Number(m[3]);
  if (y < 100) y += 2000;
  return Date.UTC(y, mon, Number(m[1]), Number(t[1]), Number(t[2]));
}

/** Seconds since 00:00 UTC today, for PC9x time stamps. */
export function secondsOfDay(ms = Date.now()) {
  const d = new Date(ms);
  return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
}

const CALL_RE = /^(?:[A-Z0-9]{1,4}\/)?[A-Z0-9]{0,3}[0-9][A-Z0-9]{0,3}[A-Z](?:\/[A-Z0-9]{1,4})?(?:-\d{1,2})?$/;
/** Does this look like a callsign, with or without SSID or a prefix like DL/? */
export function isCallsign(s: string) {
  const c = s.toUpperCase();
  return c.length >= 3 && c.length <= 20 && CALL_RE.test(c) && /[A-Z]/.test(c);
}
/** "G1TLH-2" → "G1TLH" */
export function baseCall(s: string) { return s.toUpperCase().replace(/-\d+$/, ''); }

/** A public internet address? (not loopback, RFC1918, CGNAT, link-local or IPv6 ULA) — DXSpider drops PC61 with private ones */
export function isPublicIp(ip: string): boolean {
  const a = ip.trim().replace(/^::ffff:/i, '');
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])];
    return !(x === 10 || x === 127 || x === 0 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127));
  }
  if (a.includes(':')) return !/^(::1?$|fe[89ab]|f[cd])/i.test(a);
  return false;
}

export function isLocator(s: string) { return /^[A-R]{2}[0-9]{2}([A-X]{2}([0-9]{2})?)?$/i.test(s); }

/** Centre of a Maidenhead square → [lat, lon]. */
export function locatorToLatLon(loc: string): [number, number] | null {
  if (!isLocator(loc)) return null;
  const l = loc.toUpperCase();
  let lon = (l.charCodeAt(0) - 65) * 20 - 180;
  let lat = (l.charCodeAt(1) - 65) * 10 - 90;
  lon += Number(l[2]) * 2;
  lat += Number(l[3]);
  if (l.length >= 6) {
    lon += (l.charCodeAt(4) - 65) * (5 / 60) + 2.5 / 60;
    lat += (l.charCodeAt(5) - 65) * (2.5 / 60) + 1.25 / 60;
  } else {
    lon += 1;
    lat += 0.5;
  }
  return [lat, lon];
}

/** The locator (6 characters) of a position. */
export function latLonToLocator(lat: number, lon: number): string {
  const x = lon + 180, y = lat + 90;
  const a = String.fromCharCode(65 + Math.floor(x / 20)), b = String.fromCharCode(65 + Math.floor(y / 10));
  const c = Math.floor((x % 20) / 2), d = Math.floor(y % 10);
  const e = String.fromCharCode(97 + Math.floor((x % 2) * 12)), f = String.fromCharCode(97 + Math.floor((y % 1) * 24));
  return `${a}${b}${c}${d}${e}${f}`;
}

/** "52 2 N 0 30 W" style, as SH/STATION and SH/HEADING print. */
export function fmtLatLon(lat: number, lon: number) {
  /** Degrees and minutes of one coordinate. */
  const part = (v: number, p: string, n: string) => {
    const a = Math.abs(v);
    return `${Math.floor(a)} ${Math.round((a % 1) * 60)} ${v >= 0 ? p : n}`;
  };
  return `${part(lat, 'N', 'S')} ${part(lon, 'E', 'W')}`;
}

const R_KM = 6371;
const rad = (d: number) => d * Math.PI / 180, deg = (r: number) => r * 180 / Math.PI;

/** Short-path bearing (degrees) and distance (km) from a to b. */
export function bearingDistance(lat1: number, lon1: number, lat2: number, lon2: number) {
  const p1 = rad(lat1), p2 = rad(lat2), dl = rad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  const brg = (deg(Math.atan2(y, x)) + 360) % 360;
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const km = 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  return { bearing: brg, km, longBearing: (brg + 180) % 360, longKm: 2 * Math.PI * R_KM - km };
}

/**
 * Sunrise and sunset (UTC ms) for a day at a position, NOAA's algorithm.
 * null for polar day / night.
 */
export function sunTimes(dayMs: number, lat: number, lon: number): { rise: number | null; set: number | null } {
  const d = new Date(dayMs);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const jd = start / 86400000 + 2440587.5;
  const n = jd - 2451545.0 + 0.0008;
  const jStar = n - lon / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(rad(M)) + 0.02 * Math.sin(rad(2 * M)) + 0.0003 * Math.sin(rad(3 * M));
  const lambda = (M + C + 180 + 102.9372) % 360;
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(rad(M)) - 0.0069 * Math.sin(rad(2 * lambda));
  const dec = Math.asin(Math.sin(rad(lambda)) * Math.sin(rad(23.44)));
  const cosW = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * Math.sin(dec)) / (Math.cos(rad(lat)) * Math.cos(dec));
  if (cosW < -1 || cosW > 1) return { rise: null, set: null };
  const w = deg(Math.acos(cosW));
  const toMs = (j: number) => (j - 2440587.5) * 86400000;
  return { rise: toMs(jTransit - w / 360), set: toMs(jTransit + w / 360) };
}

/** "1234", or dashes when there is no time. */
export function hhmm(ms: number | null) {
  if (ms === null || !Number.isFinite(ms)) return '----';
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

export function pad(s: string | number, n: number) { return String(s).padEnd(n).slice(0, Math.max(n, String(s).length)); }
export function lpad(s: string | number, n: number) { return String(s).padStart(n); }

/** "3d 04h 05m" from milliseconds. */
export function uptime(ms: number) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return `${d}d ${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
}
