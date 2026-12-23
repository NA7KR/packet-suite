/**
 * File Name aprs.ts
 * DigiStation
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
 * Part of : Main process – Packet and terminal
 * Purpose : APRS: decodes packets, and sends messages and beacons.
 *
 * APRS on a KISS link (a TNC, Direwolf, or DigiStation's own sound card modem): what is heard, decoded to a line
 * (positions with distance and bearing, Mic-E, messages, status, objects, items), messages to and from us with
 * acks and retries, and a position beacon.
 *
 * Typed in the connection's box:  :CALL text  sends a message;  /beacon  sends the position now;  /status text;
 * /stations  lists who was heard;  /help.
 */
import { encodeFrame, type Frame } from './ax25';

/** One decoded APRS packet; which fields are set depends on `kind`. */
export interface AprsPacket {
  kind: 'position' | 'mic-e' | 'message' | 'ack' | 'rej' | 'status' | 'object' | 'item' | 'other';
  lat?: number; lon?: number;
  /** symbol table ('/' or '\' or an overlay) and code */
  symbol?: string;
  comment?: string;
  /** degrees and knots, when sent */
  course?: number; speed?: number;
  /** feet */
  alt?: number;
  /** message: to whom, the text, its number */
  to?: string; text?: string; id?: string;
  /** an object or item's name; killed when sent with _ */
  name?: string; killed?: boolean;
  /** Mic-E's status (En route, Emergency …) */
  status?: string;
  /** the station can take messages */
  messaging?: boolean;
}

const b91 = (s: string) => [...s].reduce((v, c) => v * 91 + c.charCodeAt(0) - 33, 0);

/** An uncompressed position ("4903.50N/07201.75W-"). Spaces for left-out digits (position ambiguity) are read as 0. */
function plainPos(s: string): { lat: number; lon: number; symbol: string; rest: string } | null {
  const m = /^(\d{2})([\d ]{2}\.[\d ]{2})([NS])(.)(\d{3})([\d ]{2}\.[\d ]{2})([EW])(.)/.exec(s);
  if (!m) return null;
  const lat = (+m[1] + parseFloat(m[2].replace(/ /g, '0')) / 60) * (m[3] === 'S' ? -1 : 1);
  const lon = (+m[5] + parseFloat(m[6].replace(/ /g, '0')) / 60) * (m[7] === 'W' ? -1 : 1);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon, symbol: m[4] + m[8], rest: s.slice(19) };
}

/** A compressed position (13 characters, base 91), with course and speed or range when it has them. */
function compressedPos(s: string): (AprsPacket & { rest: string }) | null {
  if (s.length < 13 || !/^[\/\\A-Za-j]/.test(s) || !/^[!-{]{8}$/.test(s.slice(1, 9))) return null;
  const p: AprsPacket & { rest: string } = {
    kind: 'position', lat: 90 - b91(s.slice(1, 5)) / 380926, lon: -180 + b91(s.slice(5, 9)) / 190463,
    symbol: s[0] + s[9], rest: s.slice(13),
  };
  const c = s.charCodeAt(10) - 33, sp = s.charCodeAt(11) - 33, t = s.charCodeAt(12) - 33;
  if (s[10] !== ' ') {
    if ((t & 0x18) === 0x10) p.alt = Math.round(1.002 ** (c * 91 + sp));
    else if (c >= 0 && c <= 89) { p.course = c * 4; p.speed = Math.round(1.08 ** sp - 1); }
  }
  return p;
}

/** course/speed and altitude written in the comment */
function extras(p: AprsPacket, rest: string): string {
  const cs = /^(\d{3})\/(\d{3})/.exec(rest);
  if (cs && p.symbol?.[1] !== '_') { p.course = +cs[1]; p.speed = +cs[2]; rest = rest.slice(7); }
  const a = /\/A=(-?\d{6})/.exec(rest);
  if (a) { p.alt = +a[1]; rest = rest.replace(a[0], ''); }
  return rest.trim();
}

/** A position, compressed or plain; the compressed form is tried first because its first character tells them apart. */
function position(s: string, messaging: boolean): AprsPacket | null {
  const c = compressedPos(s);
  if (c) { const { rest, ...p } = c; p.messaging = messaging; p.comment = extras(p, rest); return p; }
  const u = plainPos(s);
  if (!u) return null;
  const p: AprsPacket = { kind: 'position', lat: u.lat, lon: u.lon, symbol: u.symbol, messaging };
  p.comment = extras(p, u.rest);
  return p;
}

const MICE_STATUS = ['Emergency', 'Priority', 'Special', 'Committed', 'Returning', 'In service', 'En route', 'Off duty'];

/** A Mic-E position: the latitude and flags are in the destination address, the rest in the information field. */
function micE(dest: string, info: string): AprsPacket | null {
  const d = dest.slice(0, 6);
  if (d.length < 6 || info.length < 9) return null;
  const dig = (ch: string) => (/[0-9]/.test(ch) ? +ch : /[A-J]/.test(ch) ? ch.charCodeAt(0) - 65 : /[P-Y]/.test(ch) ? ch.charCodeAt(0) - 80 : /[KLZ]/.test(ch) ? 0 : NaN);
  const ds = [...d].map(dig);
  if (ds.some(Number.isNaN)) return null;
  const hi = (ch: string) => /[P-Z]/.test(ch);
  let lat = ds[0] * 10 + ds[1] + (ds[2] * 10 + ds[3] + (ds[4] * 10 + ds[5]) / 100) / 60;
  if (!hi(d[3])) lat = -lat;
  const b = (i: number) => info.charCodeAt(i) - 28;
  let deg = b(1);
  if (hi(d[4])) deg += 100;
  if (deg >= 180 && deg <= 189) deg -= 80; else if (deg >= 190 && deg <= 199) deg -= 190;
  let min = b(2);
  if (min >= 60) min -= 60;
  let lon = deg + (min + b(3) / 100) / 60;
  if (hi(d[5])) lon = -lon;
  let speed = b(4) * 10 + Math.floor(b(5) / 10);
  if (speed >= 800) speed -= 800;
  let course = (b(5) % 10) * 100 + b(6);
  if (course >= 400) course -= 400;
  const bit = (ch: string) => (/[0-9L]/.test(ch) ? 0 : 1);
  const msg = (bit(d[0]) << 2) | (bit(d[1]) << 1) | bit(d[2]);
  let comment = info.slice(9);
  const p: AprsPacket = { kind: 'mic-e', lat, lon, symbol: info[8] + info[7], speed, course, status: MICE_STATUS[msg] };
  const alt = /^(.{3})\}/.exec(comment.replace(/^[`'>\]]/, ''));
  if (alt) { p.alt = Math.round((b91(alt[1]) - 10000) * 3.28084); comment = comment.replace(alt[0], ''); }
  p.comment = comment.replace(/^[`'>\]]/, '').replace(/[`'_=^~-]$/, '').trim();
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? p : null;
}

/** what an APRS packet says (its info field; the destination for Mic-E), or null if it is not APRS */
export function parseAprs(dest: string, info: string): AprsPacket | null {
  const t = info[0];
  if (t === '!' || t === '=') return position(info.slice(1), t === '=');
  if (t === '/' || t === '@') return position(info.slice(8), t === '@');
  if (t === '`' || t === "'" || t === '\x1c' || t === '\x1d') return micE(dest, info);
  if (t === ':') {
    const m = /^:(.{9}):(.*)$/s.exec(info);
    if (!m) return null;
    const to = m[1].trim(), body = m[2].replace(/[\r\n]+$/, '');
    const ack = /^(ack|rej)([A-Za-z0-9]{1,5})/.exec(body);
    if (ack) return { kind: ack[1] as 'ack' | 'rej', to, id: ack[2] };
    const id = /\{([A-Za-z0-9]{1,5})(\}.*)?$/.exec(body);
    return { kind: 'message', to, text: id ? body.slice(0, id.index) : body, id: id?.[1] };
  }
  if (t === '>') return { kind: 'status', comment: info.slice(1).trim() };
  if (t === ';') {
    const m = /^;(.{9})([*_])(.{7})(.*)$/s.exec(info);
    const p = m && position(m[4], false);
    return p ? { ...p, kind: 'object', name: m![1].trim(), killed: m![2] === '_' } : null;
  }
  if (t === ')') {
    const m = /^\)([^!_]{3,9})([!_])(.*)$/s.exec(info);
    const p = m && position(m[3], false);
    return p ? { ...p, kind: 'item', name: m![1].trim(), killed: m![2] === '_' } : null;
  }
  return null;
}

// ------------------------------------------------------------------ sending

const pad = (n: number, w: number) => String(Math.floor(n)).padStart(w, '0');
/** the position as APRS writes it: DDMM.mmN and DDDMM.mmW (hundredths of a minute) */
export function aprsLatLon(lat: number, lon: number): [string, string] {
  /** One coordinate as degrees and minutes with two decimals; rounding up to 60.00 minutes carries into the degrees. */
  const f = (v: number, w: number, pos: string, neg: string) => {
    const a = Math.abs(v), hund = Math.round((a - Math.floor(a)) * 6000), d = Math.floor(a) + Math.floor(hund / 6000), h = hund % 6000;
    return `${pad(d, w)}${pad(h / 100, 2)}.${pad(h % 100, 2)}${v < 0 ? neg : pos}`;
  };
  return [f(lat, 2, 'N', 'S'), f(lon, 3, 'E', 'W')];
}
/** The information field of our position report ("=": a station that takes messages). */
export function positionInfo(lat: number, lon: number, symbol = '/-', comment = ''): string {
  const [la, lo] = aprsLatLon(lat, lon);
  return `=${la}${symbol[0]}${lo}${symbol[1] ?? '-'}${comment}`;
}
export function messageInfo(to: string, text: string, id?: string): string {
  return `:${to.toUpperCase().padEnd(9).slice(0, 9)}:${text.replace(/[|~{]/g, '').slice(0, 67)}${id ? '{' + id : ''}`;
}

// ------------------------------------------------------------------ distance

/** Great-circle distance (haversine), km. */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
/** Initial bearing from a to b, degrees 0 to 360. */
export function bearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const r = Math.PI / 180, y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** a few common symbols, by name */
const SYMBOLS: Record<string, string> = {
  '/-': 'home', '/>': 'car', '/k': 'truck', '/u': 'truck', '/v': 'van', '/j': 'jeep', '/<': 'motorcycle', '/b': 'bicycle',
  '/[': 'walker', '/Y': 'yacht', '/s': 'boat', '/\'': 'aircraft', '/^': 'aircraft', '/X': 'helicopter', '/O': 'balloon',
  '/_': 'weather', '\\_': 'weather', '/#': 'digipeater', '\\#': 'digipeater', '/&': 'gateway', '\\&': 'gateway', '/r': 'repeater',
  '/y': 'house (yagi)', '/a': 'ambulance', '/f': 'fire truck', '/U': 'bus', '/R': 'RV', '/p': 'rover', '/n': 'node',
};

/** Our own position. */
export interface Here { lat: number; lon: number }

/** one line for the screen */
export function describe(from: string, p: AprsPacket, here?: Here): string {
  /** The place in words: coordinates, distance and direction from here, and the symbol's name. */
  const where = (q: AprsPacket) => {
    if (q.lat === undefined || q.lon === undefined) return '';
    const parts = [`${Math.abs(q.lat).toFixed(4)}${q.lat < 0 ? 'S' : 'N'} ${Math.abs(q.lon).toFixed(4)}${q.lon < 0 ? 'W' : 'E'}`];
    if (here && (here.lat || here.lon)) {
      const km = distanceKm(here, q as Here);
      parts.push(`${km < 10 ? km.toFixed(1) : Math.round(km)} km ${COMPASS[Math.round(bearing(here, q as Here) / 45) % 8]}`);
    }
    const sym = q.symbol && (SYMBOLS[q.symbol] ?? (q.symbol[1] ? SYMBOLS['/' + q.symbol[1]] : undefined));
    if (sym) parts.push(sym);
    if (q.speed) parts.push(`${Math.round(q.speed * 1.852)} km/h ${q.course ?? 0}°`);
    if (q.alt !== undefined) parts.push(`${Math.round(q.alt * 0.3048)} m`);
    return parts.join(', ');
  };
  const c = (s?: string) => (s ? ` "${s}"` : '');
  switch (p.kind) {
    case 'position': return `${from}: ${where(p)}${c(p.comment)}`;
    case 'mic-e': return `${from}: ${where(p)}${p.status && p.status !== 'Off duty' ? `, ${p.status}` : ''}${c(p.comment)}`;
    case 'object': case 'item': return `${from}: ${p.kind} ${p.name}${p.killed ? ' (removed)' : ''}: ${where(p)}${c(p.comment)}`;
    case 'status': return `${from}: status${c(p.comment)}`;
    case 'message': return `${from} to ${p.to}: ${p.text}${p.id ? `  [#${p.id}]` : ''}`;
    case 'ack': return `${from} to ${p.to}: ack #${p.id}`;
    case 'rej': return `${from} to ${p.to}: rejected #${p.id}`;
    default: return `${from}: APRS`;
  }
}

// ------------------------------------------------------------------ the station

/** The APRS settings of one connection. */
export interface AprsOptions {
  /** our position (0, 0 = not set: no distances, no beacon) */
  lat?: number; lon?: number;
  symbol?: string;
  comment?: string;
  /** position beacon every so many minutes (0 = off; at least 10) */
  beaconMin?: number;
  /** the digipeater path, e.g. WIDE1-1,WIDE2-1 */
  path?: string;
}

/** A message of ours waiting for its ack. */
interface Outgoing { to: string; text: string; id: string; tries: number; timer?: NodeJS.Timeout }
/** A station heard, with its last packet that was not a message or an ack. */
export interface Heard { call: string; at: number; p: AprsPacket }

const TOCALL = 'APZDGS';   // APZ…: experimental software
/** a message goes out up to 5 times, waiting longer each time for the ack */
const RETRY_S = [30, 60, 120, 240, 240];

/**
 * The APRS side of a KISS link: `send` puts an AX.25 frame on the air, `out` a line on the screen
 * (kind 'mine' for messages to us). heard(frame) for every frame; command(text) for what is typed.
 */
export class AprsStation {
  private me: string;
  private nextId = 1;
  private pending = new Map<string, Outgoing>();
  private acked = new Map<string, number>();
  private beaconTimer?: NodeJS.Timeout;
  readonly heardList = new Map<string, Heard>();

  /** `send` puts an AX.25 frame on the air, `out` prints a line in the terminal. */
  constructor(mycall: string, private o: AprsOptions, private send: (frame: Buffer) => void,
    private out: (line: string, kind?: 'mine' | 'sent' | 'info') => void, private now = () => Date.now()) {
    this.me = mycall.toUpperCase();
  }
  /** Our position, or nothing while latitude and longitude are both 0 (not set). */
  private get here(): Here | undefined { return this.o.lat || this.o.lon ? { lat: this.o.lat!, lon: this.o.lon! } : undefined; }
  /** An AX.25 UI frame (control 03, PID F0) to DigiStation's APRS destination over the configured path. */
  private frame(info: string): Buffer {
    const path = (this.o.path ?? 'WIDE1-1,WIDE2-1').split(/[\s,]+/).filter(Boolean).map(callSsid);
    return encodeFrame({ dest: callSsid(TOCALL), src: callSsid(this.me), digis: path, command: true, control: 0x03, pid: 0xf0, info: Buffer.from(info, 'latin1') });
  }

  /** Starts the beacon, if one is set and the position is known: first after 5 s, then at least 10 minutes apart. */
  start() {
    const min = this.o.beaconMin ?? 0;
    if (min > 0 && this.here) {
      const every = Math.max(10, min) * 60_000;
      this.beaconTimer = setTimeout(() => { this.beacon(); this.beaconTimer = setInterval(() => this.beacon(), every); }, 5000);
      this.out(`Position beacon every ${Math.max(10, min)} minutes.`, 'info');
    }
  }
  /**
   * Stops the beacon and gives up on messages not yet acked. The timer may be a timeout or an interval, so both are
   * cleared.
   */
  stop() {
    if (this.beaconTimer) { clearTimeout(this.beaconTimer); clearInterval(this.beaconTimer); }
    for (const m of this.pending.values()) if (m.timer) clearTimeout(m.timer);
    this.pending.clear();
  }

  /** Sends our position once. */
  beacon() {
    const h = this.here;
    if (!h) { this.out('Set this connection\'s latitude and longitude first (Edit).', 'info'); return; }
    const info = positionInfo(h.lat, h.lon, this.o.symbol || '/-', this.o.comment ?? '');
    this.send(this.frame(info));
    this.out(`${this.me}: beacon ${info}`, 'sent');
  }

  /** A frame off the air: prints it, keeps the station in the heard list, and acks messages to us. */
  heard(f: Frame) {
    const from = callText(f.src), dest = f.dest.call;
    const p = parseAprs(dest, f.info.toString('latin1'));
    if (!p) return;
    if (p.kind !== 'message' && p.kind !== 'ack' && p.kind !== 'rej') this.heardList.set(from, { call: from, at: this.now(), p });
    const forMe = p.to?.toUpperCase() === this.me;
    if (p.kind === 'ack' || p.kind === 'rej') {
      if (forMe) {
        const m = this.pending.get(p.id!);
        if (m && m.to === from.toUpperCase()) {
          if (m.timer) clearTimeout(m.timer);
          this.pending.delete(p.id!);
          this.out(`${from} ${p.kind === 'ack' ? 'got' : 'refused'} your message #${p.id}`, 'mine');
          return;
        }
      }
    }
    if (p.kind === 'message' && forMe) {
      if (p.id) {
        this.send(this.frame(`:${from.padEnd(9)}:ack${p.id}`));
        const key = `${from}#${p.id}`, seen = this.acked.get(key);
        this.acked.set(key, this.now());
        if (seen && this.now() - seen < 30 * 60_000) return;   // a repeat: acked again, shown once
      }
      this.out(describe(from, p, this.here), 'mine');
      return;
    }
    this.out(describe(from, p, this.here));
  }

  /** what was typed: a message, or a command */
  command(line: string) {
    const t = line.trim();
    if (!t) return;
    const msg = /^:\s*([A-Za-z0-9]{1,6}(?:-\d{1,2})?)[\s:]+(.+)$/.exec(t);
    if (msg) { this.message(msg[1].toUpperCase(), msg[2]); return; }
    const [cmd, ...rest] = t.split(/\s+/);
    switch (cmd.toLowerCase()) {
      case '/beacon': this.beacon(); return;
      case '/status': {
        const s = rest.join(' ');
        this.send(this.frame('>' + s));
        this.out(`${this.me}: status "${s}"`, 'sent');
        return;
      }
      case '/stations': {
        const list = [...this.heardList.values()].sort((a, b) => b.at - a.at);
        if (!list.length) { this.out('No stations heard yet.', 'info'); return; }
        for (const h of list) {
          const ago = Math.round((this.now() - h.at) / 60_000);
          this.out(`${ago < 1 ? 'now' : ago + ' min'}  ${describe(h.call, h.p, this.here)}`, 'info');
        }
        return;
      }
      default:
        this.out('APRS: ":CALL text" sends a message (acked, retried), /beacon sends your position, /status text, /stations lists who was heard.', 'info');
    }
  }

  /** Sends a message and repeats it on the RETRY_S schedule until its ack comes. */
  message(to: string, text: string) {
    const id = String(this.nextId++);
    const m: Outgoing = { to, text, id, tries: 0 };
    this.pending.set(id, m);
    const go = () => {
      if (m.tries >= RETRY_S.length) { this.pending.delete(id); this.out(`No ack from ${to} for #${id}.`, 'info'); return; }
      this.send(this.frame(messageInfo(to, text, id)));
      m.tries++;
      m.timer = setTimeout(go, RETRY_S[m.tries - 1] * 1000);
    };
    go();
    this.out(`${this.me} to ${to}: ${text}  [#${id}]`, 'sent');
  }
}

/** "CALL-5" into call and SSID, without checks (ax25.ts parseCall throws on a bad call; this does not). */
function callSsid(s: string) {
  const [c, n] = s.toUpperCase().split('-');
  return { call: c, ssid: n ? Math.min(15, +n || 0) : 0 };
}
function callText(a: { call: string; ssid: number }) { return a.ssid ? `${a.call}-${a.ssid}` : a.call; }
