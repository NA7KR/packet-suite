/**
 * File Name jtty.ts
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
 * Part of : Main process – Keyboard modes
 * Purpose : JTTY modem.
 *
 * JTTY (WSJT-X 3.3), ported to TypeScript from the WSJT-X v3.3.0-beta11 source (GPL-3.0):
 * lib/jtty/jtty_source_codec.f90, jtty_mod.f90, genjtty.f90, tbcc.f90, jtty_tbcc_code_profile.f90,
 * jtty_fec_mod.f90 and the standard-call parts of lib/77bit/packjt77.f90 and lib/chkcall.f90.
 * The protocol itself is lib/jtty/jtty_source_encoding.txt.
 *
 *   frame      34 source bits (32 grammar + reserved zero + end-of-message) + CRC-12 (poly 0x80F)
 *              = 46 bits, tail-biting rate-1/2 convolutional code K=10 (generators 1167, 1545 octal)
 *              = 92 bits = 46 four-tone symbols (Gray 00/01/11/10 -> 0/1/2/3), after 13 sync symbols
 *   waveform   4-GFSK, BT 2.0, 31.25 baud (384 samples at 12 kHz), tone spacing 31.25 Hz,
 *              1.888 s a frame, 1-16 frames a transmission, no time slots
 *   source     a frame carries one atom: a call action (CQ K1ABC CQ, K1ABC, TU K1ABC CQ, K1ABC TU,
 *              K1ABC AGN?, TU NOW K1ABC), a typed exchange or control phrase (STRUCT30) or five
 *              characters of text (TEXT5). Typed text is packed into the fewest frames.
 *
 * The protocol is still changing between WSJT-X betas: this follows beta11.
 */

import { gfskWave } from './ft8tx';

// ------------------------------------------------------------------ constants

export const JTTY_BAUD = 31.25;
export const JTTY_TONES = 4;
export const JTTY_SYNC = [0, 2, 2, 3, 0, 0, 3, 2, 1, 3, 1, 2, 0];
export const JTTY_DATA_SYMBOLS = 46;
export const JTTY_FRAME_SYMBOLS = 59;
export const JTTY_MAX_FRAMES = 16;
export const JTTY_MAX_TEXT = 80;
/** Payload bits, CRC bits, information bits (payload + CRC) */
export const JTTY_PAYLOAD_BITS = 34;
export const JTTY_CRC_BITS = 12;
export const JTTY_INFO_BITS = 46;

export const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ +-./?!"#$%,&*()_\'=[]{}<>|:;';
const B36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const enum AtomKind { Call = 0, ExchNum = 1, ExchLoc = 2, ExchPair = 3, ExchNumTime = 4, Control = 5, Grid4 = 6, Text5 = 7 }
export const enum CallAction { Cq = 0, Call = 1, TuCq = 2, CallTu = 3, CallAgn = 4, TuNow = 5 }
export const enum NumKind { Serial = 0, CqZone = 1, ItuZone = 2, Age = 3, Power = 4, Check = 5, LicenseYear = 6, Generic = 7 }
export const enum LocKind { StateProvince = 0, Section = 1, CountryPrefix = 2, Qth = 3, AdminCode = 4 }
export const enum PairKind { ZoneLoc3 = 0, ClassSection = 1 }
export const ROLE_FIELD = 0;
export const ROLE_FULL = 1;

/** The contest whose exchange a number or word is read as. */
export type ExchangeProfile = 'unknown' | 'field-day' | 'rtty-roundup';

export const CONTROL_TEXT = ['AGN?', 'CALL?', 'AGN CALL', 'NR?', 'AGN NR', 'EXCH?', 'STATE?', 'SECTION?',
  'ZONE?', 'GRID?', 'RPRT?', 'QSL TU', 'TU', 'QRZ?', 'QSO B4', 'WAIT', 'NIL?', 'OK?'];

/** PACK77_ARRL_SECTIONS (lib/77bit/packjt77_grammar.f90): index 1-86 */
export const ARRL_SECTIONS = [
  'AB', 'AK', 'AL', 'AR', 'AZ', 'BC', 'CO', 'CT', 'DE', 'EB',
  'EMA', 'ENY', 'EPA', 'EWA', 'GA', 'GH', 'IA', 'ID', 'IL', 'IN',
  'KS', 'KY', 'LA', 'LAX', 'NS', 'MB', 'MDC', 'ME', 'MI', 'MN',
  'MO', 'MS', 'MT', 'NC', 'ND', 'NE', 'NFL', 'NH', 'NL', 'NLI',
  'NM', 'NNJ', 'NNY', 'TER', 'NTX', 'NV', 'OH', 'OK', 'ONE', 'ONN',
  'ONS', 'OR', 'ORG', 'PAC', 'PR', 'QC', 'RI', 'SB', 'SC', 'SCV',
  'SD', 'SDG', 'SF', 'SFL', 'SJV', 'SK', 'SNJ', 'STX', 'SV', 'TN',
  'UT', 'VA', 'VI', 'VT', 'WCF', 'WI', 'WMA', 'WNY', 'WPA', 'WTX',
  'WV', 'WWA', 'WY', 'DX', 'PE', 'NB'];

/** One thing a frame carries: a call action, an exchange or five characters. */
export interface Atom {
  kind: AtomKind;
  subtype: number;
  role: number;
  value: number;
  value2: number;
  text: string;
}

const atom = (kind: AtomKind, o: Partial<Atom> = {}): Atom =>
  ({ kind, subtype: 0, role: ROLE_FIELD, value: 0, value2: 0, text: '', ...o });

export const callAtom = (action: CallAction, call: string) => atom(AtomKind.Call, { subtype: action, text: call });
export const numAtom = (role: number, kind: NumKind, value: number) => atom(AtomKind.ExchNum, { role, subtype: kind, value });
export const locAtom = (role: number, kind: LocKind, token: string) => atom(AtomKind.ExchLoc, { role, subtype: kind, text: token });
export const zoneLocAtom = (zone: number, token: string) => atom(AtomKind.ExchPair, { subtype: PairKind.ZoneLoc3, value: zone, text: token });
export const classSectionAtom = (count: number, cls: string, section: number) =>
  atom(AtomKind.ExchPair, { subtype: PairKind.ClassSection, value: count, value2: section, text: cls });
export const numTimeAtom = (role: number, serial: number, minuteOfDay: number) =>
  atom(AtomKind.ExchNumTime, { role, value: serial, value2: minuteOfDay });
export const controlAtom = (phrase: number) => atom(AtomKind.Control, { subtype: phrase });
export const grid4Atom = (role: number, grid: string) => atom(AtomKind.Grid4, { role, text: grid });
export const text5Atom = (text: string) => atom(AtomKind.Text5, { text: text.slice(0, 5) });

// ------------------------------------------------------------------ small helpers

const isDigit = (c: string | undefined) => !!c && c >= '0' && c <= '9';
const isUpper = (c: string | undefined) => !!c && c >= 'A' && c <= 'Z';
const pow2 = (n: number) => 2 ** n;
/** bits `pos`..`pos+len-1` of a non-negative integer below 2^53 (Fortran ibits) */
const ibits = (v: number, pos: number, len: number) => Math.floor(v / pow2(pos)) % pow2(len);

/** `width` bits of `v`, most significant first */
function toBits(v: number, width: number): number[] {
  const out: number[] = new Array(width);
  for (let i = width - 1; i >= 0; i--) { out[i] = v % 2; v = Math.floor(v / 2); }
  return out;
}
/** `len` bits as a number, highest first. */
function fromBits(bits: ArrayLike<number>, start: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 2 + (bits[start + i] ? 1 : 0);
  return v;
}

export const sourceIndex = (c: string) => ALPHABET.indexOf(c);

// ------------------------------------------------------------------ standard callsigns (pack28)

const NTOKENS = 2063592;
const MAX22 = 4194304;
const A1 = ' 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const A2 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const A3 = '0123456789';
const A4 = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** lib/chkcall.f90 for a call without '/' */
function chkcall(w: string): boolean {
  const n1 = w.length;
  if (n1 > 11 || /[.+\-?]/.test(w)) return false;
  if (n1 > 6 && !w.includes('/')) return false;
  if (w.includes('/')) return false;           // compound calls are never JTTY call atoms
  const bc = w.slice(0, 6);
  const nbc = bc.length;
  if (!isUpper(bc[0]) && !isUpper(bc[1])) return false;
  if (bc[0] === 'Q' && bc.slice(0, 5) !== 'QU1RK') return false;
  let i1 = 0;
  if (isDigit(bc[1])) i1 = 2;
  if (isDigit(bc[2])) i1 = 3;
  if (i1 === 0 || i1 === nbc) return false;
  let n = 0;
  for (let i = i1; i < nbc; i++) { if (!isUpper(bc[i])) return false; n++; }
  return n >= 1 && n <= 3;
}

/** pack77_c28_standard_shape */
function standardShape(t: string): boolean {
  const n = t.length;
  if (n < 3 || n > 6 || !/^[A-Z0-9]+$/.test(t)) return false;
  let iarea = 0;
  for (let i = n; i >= 2; i--) if (isDigit(t[i - 1])) { iarea = i; break; }
  if (iarea !== 2 && iarea !== 3) return false;
  let npdig = 0, nplet = 0;
  for (let i = 1; i < iarea; i++) { if (isDigit(t[i - 1])) npdig++; else nplet++; }
  if (nplet === 0 || npdig >= iarea - 1) return false;
  let nslet = 0;
  for (let i = iarea + 1; i <= n; i++) { if (!isUpper(t[i - 1])) return false; nslet++; }
  return nslet <= 3;
}

/** callok (packjt77.f90) */
function callok(w: string): boolean {
  const n = w.length;
  if (n < 3 || w[0] === 'Q') return false;
  let i0 = 0;
  for (let i = n; i >= 1; i--) if (isDigit(w[i - 1])) { i0 = i; break; }
  if (i0 !== 2 && i0 !== 3) return false;
  const pfx = w.slice(0, i0 - 1);
  if (!/^[A-Z0-9]*$/.test(pfx) || !/[A-Z]/.test(pfx)) return false;
  const ns = n - i0;
  if (ns < 1 || ns > 3) return false;
  return /^[A-Z]+$/.test(w.slice(i0));
}

/** The 28-bit code of a standard call, or -1 (anything that would need a hash) */
export function pack28(c: string): number {
  if (!standardShape(c)) return -1;
  const n = c.length;
  let iarea = 0;
  for (let i = n; i >= 2; i--) if (isDigit(c[i - 1])) { iarea = i; break; }
  const cs = (iarea === 2 ? ' ' + c.slice(0, 5) : c.slice(0, 6)).padEnd(6, ' ');
  const i1 = A1.indexOf(cs[0]), i2 = A2.indexOf(cs[1]), i3 = A3.indexOf(cs[2]);
  const i4 = A4.indexOf(cs[3]), i5 = A4.indexOf(cs[4]), i6 = A4.indexOf(cs[5]);
  if (i1 < 0 || i2 < 0 || i3 < 0 || i4 < 0 || i5 < 0 || i6 < 0) return -1;
  const n28 = 36 * 10 * 27 * 27 * 27 * i1 + 10 * 27 * 27 * 27 * i2 + 27 * 27 * 27 * i3 + 27 * 27 * i4 + 27 * i5 + i6;
  return (n28 + NTOKENS + MAX22) % pow2(28);
}

/** The standard call for a 28-bit code, or null (tokens, hashes and malformed calls) */
export function unpack28(n28: number): string | null {
  if (n28 < NTOKENS) return null;
  let n = n28 - NTOKENS;
  if (n < MAX22) return null;
  n -= MAX22;
  const i1 = Math.floor(n / (36 * 10 * 27 * 27 * 27)); n -= 36 * 10 * 27 * 27 * 27 * i1;
  const i2 = Math.floor(n / (10 * 27 * 27 * 27)); n -= 10 * 27 * 27 * 27 * i2;
  const i3 = Math.floor(n / (27 * 27 * 27)); n -= 27 * 27 * 27 * i3;
  const i4 = Math.floor(n / (27 * 27)); n -= 27 * 27 * i4;
  const i5 = Math.floor(n / 27);
  const i6 = n - 27 * i5;
  if (i1 > 36 || i2 > 35 || i3 > 9) return null;
  const c = (A1[i1] + A2[i2] + A3[i3] + A4[i4] + A4[i5] + A4[i6]).trimStart().trimEnd();
  if (!callok(c) || c.includes(' ')) return null;
  return c;
}

/** A call that JTTY can carry: standard, and the same after pack28/unpack28 */
export function standardCall(c: string): boolean {
  if (!c || !chkcall(c) || c.includes('/') || c[0] === 'Q' || !/^[A-Z0-9]+$/.test(c)) return false;
  const n28 = pack28(c);
  return n28 >= 0 && unpack28(n28) === c;
}

// ------------------------------------------------------------------ atoms <-> 34 bits

const validRole = (r: number) => r === ROLE_FIELD || r === ROLE_FULL;
/** Whether a number fits its kind; JTTY has 17 bits for it. */
function validNumber(kind: number, v: number): boolean {
  if (!(kind >= 0 && kind <= 7 && v >= 0 && v <= 131071 && Number.isInteger(v))) return false;
  if (kind === NumKind.CqZone) return v >= 1 && v <= 40;
  if (kind === NumKind.ItuZone) return v >= 1 && v <= 90;
  if (kind === NumKind.LicenseYear) return v <= 9999;
  return true;
}
/** Two or three characters 0-9, A-Z as a number, or -1. */
function packBase36(t: string): number {
  if (t.length !== 2 && t.length !== 3) return -1;
  let v = 0;
  for (const ch of t) { const d = B36.indexOf(ch); if (d < 0) return -1; v = 36 * v + d; }
  if (t.length === 3 && v < 36 * 36) return -1;
  return v;
}
/** The reverse of packBase36. */
function unpackBase36(v: number, n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) { s = B36[v % 36] + s; v = Math.floor(v / 36); }
  return s;
}
/** A four-character grid square as a number, or -1. */
function grid4Index(g: string): number {
  if (g.length !== 4) return -1;
  const a = g.charCodeAt(0) - 65, b = g.charCodeAt(1) - 65, c = g.charCodeAt(2) - 48, d = g.charCodeAt(3) - 48;
  if (!(a >= 0 && a < 18 && b >= 0 && b < 18 && c >= 0 && c < 10 && d >= 0 && d < 10)) return -1;
  return ((a * 18 + b) * 10 + c) * 10 + d;
}
/** The reverse of grid4Index. */
function indexGrid4(i: number): string {
  const d = i % 10; i = Math.floor(i / 10);
  const c = i % 10; i = Math.floor(i / 10);
  const b = i % 18; const a = Math.floor(i / 18);
  return String.fromCharCode(65 + a, 65 + b, 48 + c, 48 + d);
}
const struct = (body: number, family: number) => 4 * (8 * body + family) + 2;

/** The 34 bits of an atom (bit 33 zero, bit 34 the end-of-message flag), or null when it is not valid */
export function packAtom(a: Atom, eom: boolean): number[] | null {
  let n32: number;
  switch (a.kind) {
    case AtomKind.Call: {
      if (a.subtype < 0 || a.subtype > 5 || !standardCall(a.text)) return null;
      const n28 = pack28(a.text);
      const [i2, n2] = a.subtype <= 3 ? [0, a.subtype] : [1, a.subtype - 4];
      n32 = n28 * 16 + 4 * n2 + i2;
      break;
    }
    case AtomKind.ExchNum:
      if (!validRole(a.role) || !validNumber(a.subtype, a.value)) return null;
      n32 = struct(a.role * pow2(26) + a.subtype * pow2(22) + a.value * pow2(5), 0);
      break;
    case AtomKind.ExchLoc: {
      if (!validRole(a.role) || a.subtype < 0 || a.subtype > 4) return null;
      const v = packBase36(a.text);
      if (v < 0) return null;
      n32 = struct(a.role * pow2(26) + a.subtype * pow2(22) + (a.text.length - 2) * pow2(21) + v * pow2(5), 1);
      break;
    }
    case AtomKind.ExchPair: {
      let pair: number;
      if (a.subtype === PairKind.ZoneLoc3) {
        if (a.value < 1 || a.value > 40) return null;
        const v = packBase36(a.text);
        if (v < 0) return null;
        pair = a.value * pow2(17) + (a.text.length - 2) * pow2(16) + v;
      } else if (a.subtype === PairKind.ClassSection) {
        if (a.value < 1 || a.value > 32 || a.value2 < 1 || a.value2 > ARRL_SECTIONS.length || a.text.length !== 1) return null;
        const cls = a.text.charCodeAt(0) - 65;
        if (cls < 0 || cls > 5) return null;
        pair = a.value * pow2(17) + cls * pow2(14) + a.value2 * pow2(7);
      } else return null;
      n32 = struct(a.subtype * pow2(24) + pair * 2, 2);
      break;
    }
    case AtomKind.ExchNumTime:
      if (!validRole(a.role) || a.value < 0 || a.value > 16383 || a.value2 < 0 || a.value2 > 1439) return null;
      n32 = struct(a.role * pow2(26) + a.value * pow2(12) + a.value2 * 2, 3);
      break;
    case AtomKind.Control:
      if (a.subtype < 0 || a.subtype > 17) return null;
      n32 = struct(0 * pow2(23) + a.subtype * pow2(16), 4);
      break;
    case AtomKind.Grid4: {
      if (!validRole(a.role)) return null;
      const g = grid4Index(a.text);
      if (g < 0) return null;
      n32 = struct(1 * pow2(23) + a.role * pow2(22) + g * pow2(7), 4);
      break;
    }
    case AtomKind.Text5: {
      const t = a.text.padEnd(5, ' ').slice(0, 5);
      let top30 = 0;
      for (const ch of t) { const i = sourceIndex(ch); if (i < 0) return null; top30 = 64 * top30 + i; }
      n32 = 4 * top30 + 3;
      break;
    }
    default:
      return null;
  }
  return [...toBits(n32, 32), 0, eom ? 1 : 0];
}

/** The atom in 34 bits, or null when the source word is not valid (it must then be thrown away) */
export function unpackAtom(bits: ArrayLike<number>): { atom: Atom; eom: boolean } | null {
  if (bits.length < 34 || bits[32] !== 0) return null;
  const n32 = fromBits(bits, 0, 32);
  if (n32 === 0) return null;
  const top30 = fromBits(bits, 0, 30);
  const i2 = fromBits(bits, 30, 2);
  let a: Atom;
  if (i2 === 0 || i2 === 1) {
    const n28 = fromBits(bits, 0, 28), n2 = fromBits(bits, 28, 2);
    if (i2 === 1 && n2 > 1) return null;
    const c = unpack28(n28);
    if (!c || !standardCall(c)) return null;
    a = callAtom(i2 === 0 ? n2 : n2 + 4, c);
  } else if (i2 === 2) {
    const family = top30 % 8, body = Math.floor(top30 / 8);
    switch (family) {
      case 0: {
        a = numAtom(ibits(body, 26, 1), ibits(body, 22, 4), ibits(body, 5, 17));
        if (ibits(body, 0, 5) !== 0 || !validNumber(a.subtype, a.value)) return null;
        break;
      }
      case 1: {
        const kind = ibits(body, 22, 4), n = ibits(body, 21, 1) + 2, v = ibits(body, 5, 16);
        if (ibits(body, 0, 5) !== 0 || kind > 4 || v >= 36 ** n || (n === 3 && v < 36 * 36)) return null;
        a = locAtom(ibits(body, 26, 1), kind, unpackBase36(v, n));
        break;
      }
      case 2: {
        const sub = ibits(body, 24, 3), pair = ibits(body, 1, 23);
        if (ibits(body, 0, 1) !== 0) return null;
        if (sub === PairKind.ZoneLoc3) {
          const zone = ibits(pair, 17, 6), n = ibits(pair, 16, 1) + 2, v = ibits(pair, 0, 16);
          if (zone < 1 || zone > 40 || v >= 36 ** n || (n === 3 && v < 36 * 36)) return null;
          a = zoneLocAtom(zone, unpackBase36(v, n));
        } else if (sub === PairKind.ClassSection) {
          const count = ibits(pair, 17, 6), cls = ibits(pair, 14, 3), sec = ibits(pair, 7, 7);
          if (count < 1 || count > 32 || cls > 5 || sec < 1 || sec > ARRL_SECTIONS.length || ibits(pair, 0, 7) !== 0) return null;
          a = classSectionAtom(count, String.fromCharCode(65 + cls), sec);
        } else return null;
        break;
      }
      case 3: {
        a = numTimeAtom(ibits(body, 26, 1), ibits(body, 12, 14), ibits(body, 1, 11));
        if (ibits(body, 0, 1) !== 0 || a.value2 > 1439) return null;
        break;
      }
      case 4: {
        const sub = ibits(body, 23, 4), data = ibits(body, 0, 23);
        if (sub === 0) {
          a = controlAtom(ibits(data, 16, 7));
          if (ibits(data, 0, 16) !== 0 || a.subtype > 17) return null;
        } else if (sub === 1) {
          const g = ibits(data, 7, 15);
          if (ibits(data, 0, 7) !== 0 || g >= 32400) return null;
          a = grid4Atom(ibits(data, 22, 1), indexGrid4(g));
        } else return null;
        break;
      }
      default:
        return null;
    }
  } else {
    let t = '';
    for (let i = 0; i < 5; i++) t += ALPHABET[ibits(top30, 6 * (4 - i), 6)];
    a = text5Atom(t);
  }
  return { atom: a, eom: bits[33] === 1 };
}

const pad = (v: number, w: number) => String(v).padStart(w, '0');
/** A number as it is printed: serials with 3 digits, zones and checks with 2, years with 4. */
function renderNumber(kind: number, v: number): string {
  if (kind === NumKind.Serial) return v < 1000 ? pad(v, 3) : String(v);
  if (kind === NumKind.CqZone || kind === NumKind.ItuZone || kind === NumKind.Check) return v < 100 ? pad(v, 2) : String(v);
  if (kind === NumKind.LicenseYear) return pad(v, 4);
  return String(v);
}
const role599 = (role: number, field: string) => (role === ROLE_FULL ? '599 ' + field : field);

/** How an atom reads on screen (TEXT5: its five characters, padding included); null when not valid */
export function renderAtom(a: Atom): string | null {
  switch (a.kind) {
    case AtomKind.Call:
      switch (a.subtype) {
        case CallAction.Cq: return `CQ ${a.text} CQ`;
        case CallAction.Call: return a.text;
        case CallAction.TuCq: return `TU ${a.text} CQ`;
        case CallAction.CallTu: return `${a.text} TU`;
        case CallAction.CallAgn: return `${a.text} AGN?`;
        case CallAction.TuNow: return `TU NOW ${a.text}`;
        default: return null;
      }
    case AtomKind.ExchNum:
      if (!validRole(a.role) || !validNumber(a.subtype, a.value)) return null;
      return role599(a.role, renderNumber(a.subtype, a.value));
    case AtomKind.ExchLoc:
      if (a.subtype < 0 || a.subtype > 4) return null;
      return role599(a.role, a.text);
    case AtomKind.ExchPair:
      if (a.subtype === PairKind.ZoneLoc3) return `599 ${pad(a.value, 2)} ${a.text}`;
      if (a.subtype === PairKind.ClassSection) {
        if (a.value2 < 1 || a.value2 > ARRL_SECTIONS.length) return null;
        return `${a.value}${a.text[0]} ${ARRL_SECTIONS[a.value2 - 1]}`;
      }
      return null;
    case AtomKind.ExchNumTime:
      if (!validRole(a.role) || a.value < 0 || a.value > 16383 || a.value2 < 0 || a.value2 > 1439) return null;
      return role599(a.role, `${renderNumber(NumKind.Serial, a.value)} ${pad(Math.floor(a.value2 / 60), 2)}${pad(a.value2 % 60, 2)}`);
    case AtomKind.Control:
      return a.subtype >= 0 && a.subtype <= 17 ? CONTROL_TEXT[a.subtype] : null;
    case AtomKind.Grid4:
      return role599(a.role, a.text.slice(0, 4));
    case AtomKind.Text5:
      return a.text.padEnd(5, ' ').slice(0, 5);
    default:
      return null;
  }
}

// ------------------------------------------------------------------ text <-> frames

/** Upper case, single spaces, no leading or trailing space, anything outside the alphabet -> '#' */
export function normalizeJtty(raw: string): string {
  let out = '';
  let lastSpace = true;
  for (let ch of raw.slice(0, JTTY_MAX_TEXT)) {
    if (ch === '\0' || ch === '~' || ch === '\t' || ch === '\r' || ch === '\n') ch = ' ';
    if (ch >= 'a' && ch <= 'z') ch = ch.toUpperCase();
    if (sourceIndex(ch) < 0) ch = '#';
    if (ch === ' ') { if (lastSpace) continue; out += ' '; lastSpace = true; } else { out += ch; lastSpace = false; }
  }
  return out.trimEnd();
}

/** A number of up to 6 digits that fits in 17 bits, or -1. */
function decimalValue(t: string): number {
  if (t.length < 1 || t.length > 6 || !/^[0-9]+$/.test(t)) return -1;
  const v = Number(t);
  return v <= 131071 ? v : -1;
}

/** An ARRL section's number from 1, or -1. Only three characters are compared, as WSJT-X does. */
function sectionIndex(word: string): number {
  if (word.length < 3) {
    // Fortran compares the first three characters of a blank-padded word
    return ARRL_SECTIONS.indexOf(word) + 1 || -1;
  }
  return ARRL_SECTIONS.indexOf(word.slice(0, 3)) + 1 || -1;
}

/** RTTY Roundup: "599 5" -> "599 005" (serials after a 599 get at least three digits); null when too long */
function normalizeSerials(msg: string): string | null {
  const tokens = msg.split(' ');
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    let rendered = tokens[i];
    if (rendered === '599' && i + 1 < tokens.length) {
      const v = decimalValue(tokens[i + 1]);
      if (v >= 0) { rendered = '599 ' + renderNumber(NumKind.Serial, v); i++; }
    }
    out.push(rendered);
  }
  const s = out.join(' ');
  return s.length > JTTY_MAX_TEXT ? null : s;
}

/** A text packed into frames. */
export interface Packed {
  /** the text the frames carry (normalised) */
  text: string;
  atoms: Atom[];
  /** 34 bits each */
  frames: number[][];
  /** 0-based column in `text` where each frame starts */
  starts: number[];
}

/** pack_jtty: the fewest frames that carry the text exactly; null when it cannot be sent */
export function packText(message: string, profile: ExchangeProfile = 'unknown', isFinal = true): Packed | null {
  let msg = normalizeJtty(message);
  if (profile === 'rtty-roundup') {
    const s = normalizeSerials(msg);
    if (s === null) return null;
    msg = s;
  }
  const n = msg.length;
  if (n === 0) return null;
  const INF = 999;
  const dp = new Array<number>(n + 2).fill(INF);     // 1-based like the Fortran
  const successor = new Array<number>(n + 2).fill(0);
  const choice: (Atom | null)[] = new Array(n + 2).fill(null);
  dp[n + 1] = 0;
  const at = (i: number) => msg[i - 1];
  const slice = (a: number, b: number) => msg.slice(a - 1, b);   // inclusive 1-based

  let ipos = 0;
  /** Keeps this atom for position `ipos` if it needs fewer frames, or as many with a better rank (WSJT-X's order). */
  const consider = (a: Atom, next: number) => {
    const cost = 1 + dp[next];
    if (cost > JTTY_MAX_FRAMES || cost > dp[ipos]) return;
    const best = choice[ipos];
    const rank = a.kind === AtomKind.Text5 ? 1 : 0;
    const bestRank = best && best.kind === AtomKind.Text5 ? 1 : 0;
    const key = 100 * a.kind + 2 * a.subtype + a.role;
    const bestKey = best ? 100 * best.kind + 2 * best.subtype + best.role : -1;
    if (cost === dp[ipos]) {
      if (rank > bestRank) return;
      if (rank === bestRank) {
        if (next < successor[ipos]) return;
        if (next === successor[ipos] && key >= bestKey) return;
      }
    }
    dp[ipos] = cost;
    successor[ipos] = next;
    choice[ipos] = a;
  };
  /** Tries an atom: packed, unpacked and printed it must give exactly the text at this position. */
  const offer = (a: Atom) => {
    const bits = packAtom(a, false);
    if (!bits) return;
    const dec = unpackAtom(bits);
    if (!dec) return;
    const r = renderAtom(dec.atom);
    if (!r) return;
    const rendered = r.trimEnd();
    if (!rendered.length) return;
    const last = ipos + rendered.length - 1;
    if (last > n || slice(ipos, last) !== rendered) return;
    let next = n + 1;
    if (last < n) {
      if (at(last + 1) !== ' ') return;
      next = last + 2;
    }
    consider(a, next);
  };
  /** Tries the exchanges of up to three words that fit one frame. */
  const tryCompact = () => {
    const words: string[] = [];
    let first = ipos;
    for (let j = 0; j < 3 && first <= n; j++) {
      const sp = msg.indexOf(' ', first - 1);
      const last = sp < 0 ? n : sp;            // 1-based index of the word's last char
      words.push(slice(first, last));
      first = last + 2;
    }
    for (const w of words) {
      if (w.length > 13) continue;
      for (let act = CallAction.Cq; act <= CallAction.TuNow; act++) offer(callAtom(act, w));
    }
    for (let j = 0; j < CONTROL_TEXT.length; j++) offer(controlAtom(j));
    for (let role = ROLE_FIELD; role <= ROLE_FULL; role++) {
      let field = 0;
      if (role === ROLE_FULL) {
        if (words[0] !== '599' || words.length < 2) continue;
        field = 1;
      }
      const w = words[field];
      const v = decimalValue(w);
      if (v >= 0) offer(numAtom(role, NumKind.Generic, v));
      if (v >= 0 && role === ROLE_FULL && profile === 'rtty-roundup') offer(numAtom(role, NumKind.Serial, v));
      if (w.length === 4) offer(grid4Atom(role, w));
      if (role !== ROLE_FULL || w.length < 2 || w.length > 3) continue;
      if (!/[A-Z]/.test(w)) continue;
      offer(locAtom(role, LocKind.Qth, w));
      if (profile === 'rtty-roundup') offer(locAtom(role, LocKind.StateProvince, w));
    }
    const w0 = words[0];
    if (words.length < 2 || w0.length < 2 || w0.length > 3) return;
    const count = decimalValue(w0.slice(0, -1));
    if (count < 0) return;
    offer(classSectionAtom(count, w0[w0.length - 1], sectionIndex(words[1])));
  };

  for (ipos = n; ipos >= 1; ipos--) {
    const inext = Math.min(n + 1, ipos + 5);
    consider(text5Atom(slice(ipos, inext - 1)), inext);
    if (ipos > 1 && at(ipos - 1) !== ' ') continue;
    tryCompact();
  }
  if (dp[1] > JTTY_MAX_FRAMES) return null;
  const atoms: Atom[] = [];
  const starts: number[] = [];
  for (let p = 1; p <= n; p = successor[p]) { atoms.push(choice[p]!); starts.push(p - 1); }
  const frames: number[][] = [];
  for (let i = 0; i < atoms.length; i++) {
    const bits = packAtom(atoms[i], i === atoms.length - 1 && isFinal);
    if (!bits) return null;
    frames.push(bits);
  }
  return { text: msg, atoms, frames, starts };
}

/** The text one decoded frame adds to the screen; the final frame's TEXT5 padding is dropped */
export function frameText(a: Atom, eom: boolean): string {
  const r = renderAtom(a) ?? '';
  if (a.kind === AtomKind.Text5) return eom ? r.trimEnd() : r;
  return eom ? r : r + ' ';
}

/** unpack_jtty: frames back to text (invalid frames are skipped), truncated at 80 characters */
export function unpackFrames(frames: ArrayLike<number>[]): { text: string; eom: boolean; valid: boolean } {
  let text = '';
  let eom = false;
  let valid = frames.length >= 1 && frames.length <= JTTY_MAX_FRAMES;
  for (const f of frames) {
    const d = unpackAtom(f);
    if (!d) { valid = false; continue; }
    eom = d.eom;
    text += frameText(d.atom, false);
  }
  return { text: text.trimEnd().slice(0, JTTY_MAX_TEXT), eom: eom && valid, valid };
}

// ------------------------------------------------------------------ CRC-12 and the tail-biting code

const NU = 9;
const STATES = 1 << NU;          // 512
const G0 = 0o1167;
const G1 = 0o1545;
const CRC_POLY = 0x80f;

const parity = (v: number) => { let p = 0; while (v) { p ^= v & 1; v >>>= 1; } return p; };

/** The 12 CRC bits for a 34-bit payload, most significant first */
export function crc12(payload: ArrayLike<number>, n = JTTY_PAYLOAD_BITS): number[] {
  let crc = 0;
  for (let i = 0; i < n; i++) {
    crc ^= (payload[i] & 1) << 11;
    crc = crc & 0x800 ? (crc << 1) ^ CRC_POLY : crc << 1;
    crc &= 0xfff;
  }
  return toBits(crc, 12);
}
/** True when 46 information bits carry a correct CRC (the register ends at zero) */
export function crcOk(info: ArrayLike<number>): boolean {
  let crc = 0;
  for (let i = 0; i < JTTY_INFO_BITS; i++) {
    crc ^= (info[i] & 1) << 11;
    crc = crc & 0x800 ? (crc << 1) ^ CRC_POLY : crc << 1;
    crc &= 0xfff;
  }
  return crc === 0;
}

const GRAY = [0, 1, 3, 2];       // 2*b0+b1 -> tone (00 01 11 10 -> 0 1 2 3)

/** tbcc_encode: CRC-12 appended, then the K=10 tail-biting code, two bits a tone -> 46 tones */
export function tbccEncode(payload: ArrayLike<number>): number[] {
  const info = [...Array.from(payload).slice(0, JTTY_PAYLOAD_BITS), ...crc12(payload)];
  let state = 0;
  for (let t = 0; t < NU; t++) state = ((state << 1) | info[JTTY_INFO_BITS - NU + t]) & (STATES - 1);
  const tones: number[] = [];
  for (let t = 0; t < JTTY_INFO_BITS; t++) {
    const bit = info[t];
    const reg = ((state << 1) | bit) & 0x3ff;
    const b0 = parity(reg & G0), b1 = parity(reg & G1);
    state = ((state << 1) | bit) & (STATES - 1);
    tones.push(GRAY[2 * b0 + b1]);
  }
  return tones;
}

/** genjtty_frames: sync + 46 coded tones for every frame */
export function frameTones(frames: ArrayLike<number>[]): number[] {
  const out: number[] = [];
  for (const f of frames) out.push(...JTTY_SYNC, ...tbccEncode(f));
  return out;
}

/** incoming_tones(dropped bit, state): the tone sent on the branch into `state` */
const INCOMING: Int8Array[] = [new Int8Array(STATES), new Int8Array(STATES)];
for (let s = 0; s < STATES; s++) {
  for (let d = 0; d < 2; d++) {
    const reg = s | (d << NU);
    INCOMING[d][s] = GRAY[2 * parity(reg & G0) + parity(reg & G1)];
  }
}

/**
 * tbcc_wava_fsk_decode: the wrap-around Viterbi decoder of WSJT-X (2 passes round the circular
 * trellis), keeping the `listSize` best tail-biting paths and taking the first whose CRC checks and
 * whose reserved bit 33 is zero. `energies[t][tone]` are the tone energies (or log-likelihoods) of
 * the 46 data symbols. Returns the 34 payload bits, or null.
 */
export function tbccDecode(energies: ArrayLike<ArrayLike<number>>, listSize = 16, iters = 2): number[] | null {
  const T = JTTY_INFO_BITS;
  let prev = new Float64Array(STATES);
  let curr = new Float64Array(STATES);
  const tb = new Uint8Array(STATES * T);
  for (let it = 0; it < iters; it++) {
    for (let t = 0; t < T; t++) {
      const e = energies[t];
      for (let s = 0; s < STATES; s++) {
        const p0 = s >> 1;
        const p1 = p0 | (1 << (NU - 1));
        const m0 = prev[p0] + e[INCOMING[0][s]];
        const m1 = prev[p1] + e[INCOMING[1][s]];
        if (m0 > m1) { curr[s] = m0; tb[s * T + t] = 0; } else { curr[s] = m1; tb[s * T + t] = 1; }
      }
      const x = prev; prev = curr; curr = x;
    }
  }
  const metric = prev;     // the last pass's end metrics
  const list: { m: number; bits: Uint8Array }[] = [];
  const bits = new Uint8Array(T);
  for (let s = 0; s < STATES; s++) {
    let cs = s;
    for (let t = T - 1; t >= 0; t--) {
      bits[t] = cs & 1;
      let ps = cs >> 1;
      if (tb[cs * T + t]) ps |= 1 << (NU - 1);
      cs = ps;
    }
    if (cs !== s) continue;                 // not a tail-biting path
    const m = metric[s];
    if (list.length < listSize || m > list[list.length - 1].m) {
      let i = list.findIndex(c => m > c.m);
      if (i < 0) i = list.length;
      list.splice(i, 0, { m, bits: bits.slice() });
      if (list.length > listSize) list.pop();
    }
  }
  for (const c of list) {
    if (c.bits[32] !== 0) continue;         // reserved bit 33
    if (crcOk(c.bits)) return Array.from(c.bits.subarray(0, JTTY_PAYLOAD_BITS));
  }
  return null;
}

// ------------------------------------------------------------------ audio

/** Samples a symbol at `rate` (384 at 12 kHz) */
export const jttyNsps = (rate: number) => Math.round((384 * rate) / 12000);

/** The audio of a whole transmission: tone 0 at `f0` Hz, tones 31.25 Hz apart (the signal is f0 .. f0+125 Hz) */
export function jttyWave(frames: ArrayLike<number>[], f0: number, rate = 48000, amplitude = 0.5): Float32Array {
  return gfskWave(frameTones(frames), f0, jttyNsps(rate), rate, amplitude);
}

/** Tone 0 for a signal whose middle is at `centerHz` (the four tones sit at ±15.6 and ±46.9 Hz) */
export const jttyF0 = (centerHz: number) => centerHz - 1.5 * JTTY_BAUD;

// ------------------------------------------------------------------ receive

/** radix-2 complex FFT in place (forward, no scaling) */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** Receiver settings. */
export interface JttyDemodOptions {
  /** the middle of the signal (Hz): where the operator clicked */
  centerHz: number;
  /** how far from centerHz (Hz) a signal is looked for */
  tolHz?: number;
  /** least sync SNR (dB, in the 31.25 Hz tone bandwidth) for a frame to be tried */
  minSnr?: number;
  /** least correct sync tones (of 13) for a frame to be tried */
  minSync?: number;
  /** most data tones (of 46) a decode may disagree with */
  maxHardErrors?: number;
  /** branch metric from a symbol's tone power over the mean: amplitude (default), power or log */
  metric?: 'amp' | 'pow' | 'log';
}

/** One decoded frame. */
export interface JttyFrameInfo {
  text: string;
  eom: boolean;
  /** SNR in a 2500 Hz bandwidth (as WSJT-X reports), dB */
  snr: number;
  /** where the signal's middle was found, Hz */
  hz: number;
  /** correct sync tones of 13 */
  sync: number;
  atom: Atom;
}

const FS = 1000;                 // baseband rate
const NSS = 32;                  // samples a symbol at FS
const DEC = 12;                  // 12 kHz / FS
const STEP = 4;                  // sync search step: 1/8 symbol
const NSYNC = 13 * NSS;          // 416
const NFRAME = JTTY_FRAME_SYMBOLS * NSS;  // 1888
const NFFT = 1024;               // ~0.98 Hz bins
const TAPS = 121;

/**
 * JTTY receiver: 12 kHz sound card samples in, decoded frames out. Looks for frames whose middle
 * is within tolHz of centerHz, any time (no slots), one signal at a time.
 */
export class JttyDemodulator {
  private o: Required<JttyDemodOptions>;
  private lp = new Float64Array(TAPS);
  private inRing = new Float64Array(TAPS);
  private inPos = 0;
  private decim = 0;
  private ph = 0;
  private dph = 0;
  private bre: Float64Array;
  private bim: Float64Array;
  private n = 0;                 // baseband samples so far (absolute index of the next one)
  // absolute index of the next sync offset to look at: a symbol before the first sample (the ring
  // holds zeros there), so a frame that starts with the audio, as in a WSJT-X .wav, is still a peak
  private next = -NSS;
  private syncRe = new Float64Array(NSYNC);
  private syncIm = new Float64Array(NSYNC);
  private toneRe: Float64Array[] = [];
  private toneIm: Float64Array[] = [];
  private fr = new Float64Array(NFFT);
  private fi = new Float64Array(NFFT);
  private hist: { t: number; m: number; f: number }[] = [];
  private eomPending = false;
  quality = 0;
  /** why tried frames were dropped (for tests and tuning) */
  stats = { gate: 0, fec: 0, hard: 0, grammar: 0, ok: 0 };
  lastSnr = -99;
  lastHz = 0;

  /** `onFrame` gets every decoded frame. */
  constructor(o: JttyDemodOptions, private onFrame: (f: JttyFrameInfo) => void, private rate = 12000) {
    this.o = { tolHz: 60, minSnr: -3, minSync: 7, maxHardErrors: 26, metric: 'amp', ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) } as Required<JttyDemodOptions>;
    const len = 4 * NFRAME;
    this.bre = new Float64Array(len);
    this.bim = new Float64Array(len);
    // low-pass for the 12 kHz -> 1 kHz step: windowed sinc, cut-off 220 Hz
    const fc = 220 / rate;
    let sum = 0;
    for (let i = 0; i < TAPS; i++) {
      const k = i - (TAPS - 1) / 2;
      const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (TAPS - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (TAPS - 1));
      this.lp[i] = (k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k)) * w;
      sum += this.lp[i];
    }
    for (let i = 0; i < TAPS; i++) this.lp[i] /= sum;
    // the sync waveform and the four tones at baseband (tone k at (k - 1.5) * baud)
    let phi = 0;
    for (let j = 0; j < 13; j++) {
      const d = (2 * Math.PI * (JTTY_SYNC[j] - 1.5) * JTTY_BAUD) / FS;
      for (let i = 0; i < NSS; i++) { this.syncRe[j * NSS + i] = Math.cos(phi); this.syncIm[j * NSS + i] = Math.sin(phi); phi += d; }
    }
    for (let k = 0; k < 4; k++) {
      const re = new Float64Array(NSS), im = new Float64Array(NSS);
      const d = (2 * Math.PI * (k - 1.5) * JTTY_BAUD) / FS;
      for (let i = 0; i < NSS; i++) { re[i] = Math.cos(d * i); im[i] = Math.sin(d * i); }
      this.toneRe.push(re); this.toneIm.push(im);
    }
    this.setMixer();
  }

  /** The settings in use (a copy). */
  get params(): Required<JttyDemodOptions> { return { ...this.o }; }

  /** Changes settings; a new frequency forgets what was heard. */
  set(o: Partial<JttyDemodOptions>) {
    const before = this.o.centerHz;
    this.o = { ...this.o, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) };
    if (this.o.centerHz !== before) { this.setMixer(); this.reset(); }
  }

  /** Starts looking afresh from here. */
  reset() { this.hist = []; this.next = this.n; this.eomPending = false; this.quality = 0; }

  /** A tone's power as the soft decision uses it. */
  private metric(v: number): number {
    if (this.o.metric === 'pow') return v;
    if (this.o.metric === 'log') return Math.log(1 + v);
    return Math.sqrt(v);
  }

  /** The mixing step for the centre frequency. */
  private setMixer() { this.dph = (-2 * Math.PI * this.o.centerHz) / this.rate; }

  /** Takes audio at 12 kHz, brings it to 1 kHz around the centre and looks for frames. */
  push(samples: ArrayLike<number>, scale = 1 / 32768) {
    for (let i = 0; i < samples.length; i++) {
      this.inRing[this.inPos] = samples[i] * scale;
      this.inPos = (this.inPos + 1) % TAPS;
      if (++this.decim < DEC) continue;
      this.decim = 0;
      // mix only the samples the filter needs: y = sum lp[k] * x[n-k] * e^{-j w (n-k)}
      let re = 0, im = 0;
      let p = this.ph - this.dph * (TAPS - 1);
      for (let k = 0; k < TAPS; k++) {
        const x = this.inRing[(this.inPos + k) % TAPS] * this.lp[TAPS - 1 - k];
        re += x * Math.cos(p); im += x * Math.sin(p);
        p += this.dph;
      }
      const len = this.bre.length;
      this.bre[this.n % len] = re;
      this.bim[this.n % len] = im;
      this.n++;
      this.ph = (this.ph + DEC * this.dph) % (2 * Math.PI);
      while (this.next + NFRAME <= this.n) this.search();
    }
  }

  /** A sample number's place in the ring. */
  private at(i: number) { const len = this.bre.length; return (i % len + len) % len; }

  /** Coherent sync at offset t over the frequency window: best smoothed power, its offset in Hz */
  private syncAt(t: number): { m: number; f: number } {
    const { fr, fi } = this;
    fr.fill(0); fi.fill(0);
    for (let i = 0; i < NSYNC; i++) {
      const j = this.at(t + i);
      const xr = this.bre[j], xi = this.bim[j];
      const sr = this.syncRe[i], si = -this.syncIm[i];
      fr[i] = xr * sr - xi * si; fi[i] = xr * si + xi * sr;
    }
    fft(fr, fi);
    const df = FS / NFFT;
    const kb = Math.min(NFFT / 2 - 3, Math.ceil(this.o.tolHz / df));
    const p = (k: number) => { const j = (k + NFFT) % NFFT; return fr[j] * fr[j] + fi[j] * fi[j]; };
    let best = -1, bestK = 0;
    for (let k = -kb; k <= kb; k++) {
      const sm = p(k - 2) + 2 * p(k - 1) + 3 * p(k) + 2 * p(k + 1) + p(k + 2);
      if (sm > best) { best = sm; bestK = k; }
    }
    // parabolic peak on the raw bins
    const a = p(bestK - 1), b = p(bestK), c = p(bestK + 1);
    const den = a - 2 * b + c;
    const frac = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
    return { m: best, f: (bestK + frac) * df };
  }

  /** Tone powers of `count` symbols from t, with the signal shifted by -f Hz */
  private tones(t: number, f: number, count: number): number[][] {
    const out: number[][] = [];
    const d = (-2 * Math.PI * f) / FS;
    for (let s = 0; s < count; s++) {
      const row = [0, 0, 0, 0];
      const base = t + s * NSS;
      for (let k = 0; k < 4; k++) {
        let zr = 0, zi = 0;
        const tr = this.toneRe[k], ti = this.toneIm[k];
        for (let i = 0; i < NSS; i++) {
          const j = this.at(base + i);
          const ang = d * (base + i - t);
          const cr = Math.cos(ang), ci = Math.sin(ang);
          const xr = this.bre[j] * cr - this.bim[j] * ci, xi = this.bre[j] * ci + this.bim[j] * cr;
          zr += xr * tr[i] + xi * ti[i];
          zi += xi * tr[i] - xr * ti[i];
        }
        row[k] = zr * zr + zi * zi;
      }
      out.push(row);
    }
    return out;
  }

  /** Tests one start time for the sync tones; a peak among its neighbours is tried as a frame. */
  private search() {
    const t = this.next;
    this.next += STEP;
    const s = this.syncAt(t);
    this.hist.push({ t, ...s });
    // a peak is the best within half a symbol either side; decide once the later half is in
    const W = NSS / 2 / STEP;
    if (this.hist.length > 2 * W + 1) this.hist.shift();
    if (this.hist.length < 2 * W + 1) return;
    const mid = this.hist[W];
    if (!this.hist.every(h => h.m <= mid.m)) return;
    this.tryFrame(mid.t, mid.f);
  }

  /** Decodes a frame that starts at t0 on frequency f, also a little earlier and later. The CRC decides. */
  private tryFrame(t0: number, f: number) {
    const tries = [0, -2, 2, -1, 1];
    for (const dt of tries) {
      const t = t0 + dt;
      const sync = this.tones(t, f, 13);
      let pt = 0, pa = 0, nsync = 0;
      for (let j = 0; j < 13; j++) {
        const row = sync[j];
        let mx = 0;
        for (let k = 1; k < 4; k++) if (row[k] > row[mx]) mx = k;
        if (mx === JTTY_SYNC[j]) nsync++;
        pt += row[JTTY_SYNC[j]];
        pa += row[0] + row[1] + row[2] + row[3];
      }
      const pn = (pa - pt) / 3;
      const snr = pn > 0 ? 10 * Math.log10(pt / pn) : -99;
      if (dt === 0) this.quality = Math.max(0, Math.min(1, (snr + 3) / 15));
      if (nsync < this.o.minSync || snr < this.o.minSnr) { this.stats.gate++; continue; }
      const data = this.tones(t + NSYNC, f, JTTY_DATA_SYMBOLS);
      let mean = 0;
      for (const r of data) mean += r[0] + r[1] + r[2] + r[3];
      mean /= 4 * JTTY_DATA_SYMBOLS;
      const e = data.map(r => r.map(v => this.metric(v / (mean || 1))));
      const payload = tbccDecode(e);
      if (!payload) { this.stats.fec++; continue; }
      // a wrong path that happens to pass the CRC disagrees with about 3/4 of the hard tone decisions
      const tones = tbccEncode(payload);
      let hard = 0;
      for (let s = 0; s < JTTY_DATA_SYMBOLS; s++) {
        const r = data[s];
        let mx = 0;
        for (let k = 1; k < 4; k++) if (r[k] > r[mx]) mx = k;
        if (mx !== tones[s]) hard++;
      }
      if (hard > this.o.maxHardErrors) { this.stats.hard++; continue; }
      const d = unpackAtom(payload);
      if (!d) { this.stats.grammar++; continue; }
      this.stats.ok++;
      // SNR in 2500 Hz: per-symbol sync SNR is in the 31.25 Hz tone bandwidth
      const snr2500 = Math.round(snr - 10 * Math.log10(2500 / JTTY_BAUD));
      const hz = this.o.centerHz + f;
      this.lastSnr = snr2500; this.lastHz = hz;
      this.quality = Math.max(this.quality, 0.5);
      this.onFrame({ text: frameText(d.atom, d.eom), eom: d.eom, snr: snr2500, hz, sync: nsync, atom: d.atom });
      // the next frame cannot start before this one ends; look again a symbol early, so its peak has
      // a full half symbol of offsets either side
      this.next = Math.max(this.next, t + NFRAME - 2 * NSS);
      this.hist = [];
      return;
    }
  }
}
