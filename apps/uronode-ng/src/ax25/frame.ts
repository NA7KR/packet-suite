/**
 * File Name frame.ts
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
 * Part of : AX.25
 * Purpose : AX.25 frames: take apart, put together, and check.
 *
 * AX.25 v2.0 frames: addresses, control field (modulo 8), encode / decode,
 * and the CRC-16 (HDLC FCS) that AXUDP and AXIP carry after each frame.
 */

/** A callsign and its SSID (0 to 15). */
export interface Addr { call: string; ssid: number }

/** One AX.25 frame, taken apart. `ns` and `nr` are only meant on the frame types that have them. */
export interface Frame {
  dest: Addr;
  src: Addr;
  /** digipeaters in path order; h = has been repeated */
  digis: (Addr & { h: boolean })[];
  /** command (true) / response (false), from the C bits of dest / src */
  cmd: boolean;
  type: FrameType;
  /** poll / final bit */
  pf: boolean;
  ns: number;
  nr: number;
  /** I and UI frames */
  pid?: number;
  info?: Buffer;
}

/** The frame types of AX.25 v2; '?' is a control byte we do not know. */
export type FrameType = 'I' | 'RR' | 'RNR' | 'REJ' | 'SABM' | 'SABME' | 'DISC' | 'DM' | 'UA' | 'FRMR' | 'UI' | 'XID' | 'TEST' | '?';

export const PID_NONE = 0xf0;
export const PID_NETROM = 0xcf;
export const PID_IP = 0xcc;
export const PID_ARP = 0xcd;

const U_CODES: Record<number, FrameType> = { 0x2f: 'SABM', 0x6f: 'SABME', 0x43: 'DISC', 0x0f: 'DM', 0x63: 'UA', 0x87: 'FRMR', 0x03: 'UI', 0xaf: 'XID', 0xe3: 'TEST' };
const U_BYTES: Partial<Record<FrameType, number>> = { SABM: 0x2f, SABME: 0x6f, DISC: 0x43, DM: 0x0f, UA: 0x63, FRMR: 0x87, UI: 0x03, XID: 0xaf, TEST: 0xe3 };
const S_CODES: Record<number, FrameType> = { 0x01: 'RR', 0x05: 'RNR', 0x09: 'REJ' };
const S_BYTES: Partial<Record<FrameType, number>> = { RR: 0x01, RNR: 0x05, REJ: 0x09 };

/** "N0CALL-7" → { call: 'N0CALL', ssid: 7 }; null if it is not a usable AX.25 callsign. */
export function parseCall(s: string): Addr | null {
  const m = /^([A-Z0-9]{1,6})(?:-(\d{1,2}))?$/i.exec(s.trim());
  if (!m) return null;
  const ssid = m[2] ? Number(m[2]) : 0;
  if (ssid > 15) return null;
  return { call: m[1].toUpperCase(), ssid };
}

/** The call as people write it: no "-0". */
export function callStr(a: Addr): string { return a.ssid ? `${a.call}-${a.ssid}` : a.call; }

/** Normalise "n0call-0" → "N0CALL", or '' when it is not a callsign. */
export function normCall(s: string): string {
  const a = parseCall(s);
  return a ? callStr(a) : '';
}

/** Is it the same station and SSID? Two texts that are no callsigns are never the same. */
export function sameCall(a: string, b: string): boolean { return normCall(a) === normCall(b) && normCall(a) !== ''; }

/**
 * The 7 bytes of an address field: each letter shifted one bit up, then the SSID byte. NET/ROM and INP3 use the same
 * form.
 */
export function encodeAddr(a: Addr, cbit: boolean, last: boolean, hbit = false): Buffer {
  const b = Buffer.alloc(7);
  const c = a.call.toUpperCase().padEnd(6, ' ');
  for (let i = 0; i < 6; i++) b[i] = c.charCodeAt(i) << 1;
  b[6] = 0x60 | ((a.ssid & 0x0f) << 1) | (cbit || hbit ? 0x80 : 0) | (last ? 1 : 0);
  return b;
}

/**
 * Read the 7-byte address field at `off`. `bit7` is the C bit (or "has been repeated" for a digipeater); the caller
 * sees to it that the bytes are there.
 */
export function decodeAddr(b: Buffer, off: number): { a: Addr; bit7: boolean; last: boolean } {
  let call = '';
  for (let i = 0; i < 6; i++) call += String.fromCharCode((b[off + i] >> 1) & 0x7f);
  const s = b[off + 6];
  return { a: { call: call.trim(), ssid: (s >> 1) & 0x0f }, bit7: (s & 0x80) !== 0, last: (s & 1) !== 0 };
}

/** A frame as bytes, without FCS. Throws for a type that cannot be sent. */
export function encode(f: Frame): Buffer {
  const parts: Buffer[] = [];
  const nd = f.digis.length;
  // v2: command = dest C=1 src C=0; response = dest C=0 src C=1
  parts.push(encodeAddr(f.dest, f.cmd, false));
  parts.push(encodeAddr(f.src, !f.cmd, nd === 0));
  f.digis.forEach((d, i) => parts.push(encodeAddr(d, false, i === nd - 1, d.h)));
  let ctl: number;
  const pf = f.pf ? 0x10 : 0;
  if (f.type === 'I') ctl = ((f.nr & 7) << 5) | pf | ((f.ns & 7) << 1);
  else if (S_BYTES[f.type] !== undefined) ctl = ((f.nr & 7) << 5) | pf | S_BYTES[f.type]!;
  else if (U_BYTES[f.type] !== undefined) ctl = U_BYTES[f.type]! | pf;
  else throw new Error(`cannot encode ${f.type}`);
  parts.push(Buffer.from([ctl]));
  if (f.type === 'I' || f.type === 'UI') parts.push(Buffer.from([f.pid ?? PID_NONE]));
  if (f.info && (f.type === 'I' || f.type === 'UI' || f.type === 'TEST' || f.type === 'XID' || f.type === 'FRMR')) parts.push(f.info);
  return Buffer.concat(parts);
}

/**
 * Take a received frame apart (no FCS), or null when it is too short or its address field does not end. The bytes
 * come from the air: every length is checked first.
 */
export function decode(b: Buffer): Frame | null {
  if (b.length < 15) return null;
  const d = decodeAddr(b, 0), s = decodeAddr(b, 7);
  let off = 14, last = s.last;
  const digis: Frame['digis'] = [];
  while (!last) {
    if (off + 7 > b.length || digis.length >= 8) return null;
    const x = decodeAddr(b, off);
    digis.push({ ...x.a, h: x.bit7 });
    last = x.last;
    off += 7;
  }
  if (off >= b.length) return null;
  const ctl = b[off++];
  const pf = (ctl & 0x10) !== 0;
  const f: Frame = { dest: d.a, src: s.a, digis, cmd: d.bit7 && !s.bit7 ? true : !d.bit7 && s.bit7 ? false : true, type: '?', pf, ns: 0, nr: 0 };
  if ((ctl & 1) === 0) {
    f.type = 'I'; f.ns = (ctl >> 1) & 7; f.nr = (ctl >> 5) & 7;
    if (off >= b.length) return null;
    f.pid = b[off++]; f.info = Buffer.from(b.subarray(off));
  } else if ((ctl & 3) === 1) {
    f.type = S_CODES[ctl & 0x0f] ?? '?'; f.nr = (ctl >> 5) & 7;
  } else {
    f.type = U_CODES[ctl & 0xef] ?? '?';
    if (f.type === 'UI') { if (off >= b.length) return null; f.pid = b[off++]; }
    f.info = Buffer.from(b.subarray(off));
  }
  return f;
}

// ---------------------------------------------------------------- CRC (HDLC FCS, as AXUDP/AXIP carry it)

const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x8408 : c >>> 1;
    t[i] = c;
  }
  return t;
})();

/** The CRC-16 of an HDLC frame. */
export function fcs(b: Buffer): number {
  let crc = 0xffff;
  for (const x of b) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ x) & 0xff];
  return (~crc) & 0xffff;
}

/** frame + 2-byte FCS, low byte first */
export function withFcs(b: Buffer): Buffer {
  const c = fcs(b);
  return Buffer.concat([b, Buffer.from([c & 0xff, c >> 8])]);
}

/** strip and check the FCS; null when it is wrong */
export function checkFcs(b: Buffer): Buffer | null {
  if (b.length < 3) return null;
  const body = b.subarray(0, b.length - 2);
  const got = b[b.length - 2] | (b[b.length - 1] << 8);
  return fcs(body) === got ? body : null;
}

// ---------------------------------------------------------------- display (monitor)

/** The frame in one line for the monitor, in the form TNCs show it. */
export function describe(f: Frame): string {
  const path = f.digis.length ? ' via ' + f.digis.map(d => callStr(d) + (d.h ? '*' : '')).join(',') : '';
  let ctl: string = f.type;
  if (f.type === 'I') ctl = `I${f.nr}${f.ns}`;
  else if (f.type === 'RR' || f.type === 'RNR' || f.type === 'REJ') ctl = `${f.type}${f.nr}`;
  const cr = f.type === 'UI' || f.type === 'I' ? '' : f.cmd ? ' C' : ' R';
  const p = f.pf ? (f.cmd ? ' P' : ' F') : '';
  const pid = f.pid !== undefined ? ` pid=${f.pid.toString(16).toUpperCase()}` : '';
  return `${callStr(f.src)}>${callStr(f.dest)}${path} <${ctl}${cr}${p}${pid}>`;
}
