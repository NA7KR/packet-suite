/**
 * File Name fec.ts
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
 * Purpose : Error correction for packet frames: FX.25 and IL2P.
 *
 * FX.25 and IL2P: AX.25 frames with Reed-Solomon forward error correction, as Direwolf and UZ7HO's SoundModem send
 * them, so a frame with a few bad bits is still read.
 *
 * FX.25 wraps the normal HDLC frame (flags, stuffed bits, FCS) in a 64-bit correlation tag and RS check bytes; a
 * station without FX.25 still reads the frame inside when it comes through clean. IL2P replaces HDLC: a sync word,
 * a compact header and the payload in RS blocks, scrambled, no bit stuffing and no NRZI.
 *
 * Written from the formats as Direwolf (GPL) implements them; the code here is our own.
 */
import { fcs, fcsOk } from './scandetect';

// ------------------------------------------------------------------ Reed-Solomon over GF(256), polynomial 0x11d

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const div = (a: number, b: number) => (a ? EXP[(LOG[a] + 255 - LOG[b]) % 255] : 0);
const pow = (e: number) => EXP[((e % 255) + 255) % 255];

/** an RS(255, 255−nroots) code; `fcr` the first root's power (FX.25 1, IL2P 0). Blocks are 255 bytes, the parity last. */
export class ReedSolomon {
  private g: Uint8Array;
  /**
   * Makes the generator polynomial for `nroots` check bytes; `fcr` is the first root, which FX.25 and IL2P choose
   * differently.
   */
  constructor(readonly nroots: number, private fcr: number) {
    let g = [1];
    for (let i = 0; i < nroots; i++) {
      const r = pow(fcr + i), n = new Array(g.length + 1).fill(0);
      for (let j = 0; j < g.length; j++) { n[j] ^= g[j]; n[j + 1] ^= mul(g[j], r); }
      g = n;
    }
    this.g = Uint8Array.from(g);
  }
  /** the parity for the block's 255−nroots data bytes */
  parity(data: Uint8Array): Uint8Array {
    const r = this.nroots, p = new Uint8Array(r), g = this.g;
    for (let i = 0; i < 255 - r; i++) {
      const fb = data[i] ^ p[0];
      p.copyWithin(0, 1); p[r - 1] = 0;
      if (fb) for (let j = 0; j < r; j++) p[j] ^= mul(fb, g[j + 1]);
    }
    return p;
  }
  /** All zero when the block has no errors. */
  private syndromes(b: Uint8Array): number[] {
    const s: number[] = [];
    for (let j = 0; j < this.nroots; j++) {
      const a = pow(this.fcr + j);
      let v = 0;
      for (let p = 0; p < 255; p++) v = mul(v, a) ^ b[p];
      s.push(v);
    }
    return s;
  }
  /**
   * Corrects the 255-byte block in place: the number of bytes fixed, or −1 when it cannot be (too many errors, or a
   * fix where the block is known to be zero: `pad` says which places are padding).
   */
  decode(b: Uint8Array, pad: (p: number) => boolean = () => false): number {
    const S = this.syndromes(b), r = this.nroots;
    if (S.every(v => v === 0)) return 0;
    // Berlekamp–Massey: the error locator
    let C = [1], B = [1], L = 0, m = 1, bb = 1;
    for (let n = 0; n < r; n++) {
      let d = S[n];
      for (let i = 1; i <= L; i++) d ^= mul(C[i] ?? 0, S[n - i]);
      if (!d) { m++; continue; }
      const T = C.slice(), coef = div(d, bb);
      const need = B.length + m;
      while (C.length < need) C.push(0);
      for (let i = 0; i < B.length; i++) C[i + m] ^= mul(coef, B[i]);
      if (2 * L <= n) { L = n + 1 - L; B = T; bb = d; m = 1; } else m++;
    }
    while (C.length > 1 && C[C.length - 1] === 0) C.pop();
    if (C.length - 1 !== L || L > r / 2) return -1;
    // Chien search: the places, then Forney: the values
    const omega = new Array(r).fill(0);
    for (let i = 0; i < r; i++) for (let j = 0; j <= i && j < C.length; j++) omega[i] ^= mul(C[j], S[i - j]);
    const evalAt = (poly: number[], x: number) => { let v = 0; for (let i = poly.length - 1; i >= 0; i--) v = mul(v, x) ^ poly[i]; return v; };
    const fixes: [number, number][] = [];
    for (let p = 0; p < 255; p++) {
      const e = 254 - p, xinv = pow(-e);
      if (evalAt(C, xinv)) continue;
      let dl = 0;
      for (let i = 1; i < C.length; i += 2) dl ^= mul(C[i], pow(-e * (i - 1)));
      if (!dl) return -1;
      const val = mul(pow(e * (1 - this.fcr)), div(evalAt(omega, xinv), dl));
      if (pad(p)) return -1;
      fixes.push([p, val]);
    }
    if (fixes.length !== L) return -1;
    for (const [p, v] of fixes) b[p] ^= v;
    return this.syndromes(b).every(v => v === 0) ? fixes.length : -1;
  }
}

// ------------------------------------------------------------------ FX.25

/** the correlation tags 1–11: [tag, bytes sent for data, RS check bytes] */
const FX_TAGS: [bigint, number, number][] = [
  [0x566ED2717946107En, 0, 0],
  [0xB74DB7DF8A532F3En, 239, 16], [0x26FF60A600CC8FDEn, 128, 16], [0xC7DC0508F3D9B09En, 64, 16], [0x8F056EB4369660EEn, 32, 16],
  [0x6E260B1AC5835FAEn, 223, 32], [0xFF94DC634F1CFF4En, 128, 32], [0x1EB7B9CDBC09C00En, 64, 32], [0xDBF869BD2DBB1776n, 32, 32],
  [0x3ADB0C13DEAE2836n, 191, 64], [0xAB69DB6A543188D6n, 128, 64], [0x4A4ABEC4A724B796n, 64, 64],
];
const RS_FX: Record<number, ReedSolomon> = {};
const rsFx = (n: number) => (RS_FX[n] ??= new ReedSolomon(n, 1));
/** the shortest block for the data, with more check bytes for longer frames (as Direwolf and SoundModem choose) */
const FX_PREFER = [4, 3, 6, 9, 5, 1];

/** the frame's bits as FX.25 (before NRZI, low bit first), or null when it is too long (send it as plain AX.25) */
export function fx25Bits(frame: Uint8Array): number[] | null {
  const c = fcs(frame), all = [...frame, c & 255, c >> 8];
  const max = 239, data = new Uint8Array(max);
  let n = 0;
  const put = (v: number) => { if (n >= max * 8) return false; if (v) data[n >> 3] |= 1 << (n & 7); n++; return true; };
  for (let i = 0; i < 8; i++) put((0x7e >> i) & 1);
  let ones = 0;
  for (const v of all) for (let i = 0; i < 8; i++) {
    const b = (v >> i) & 1;
    if (!put(b)) return null;
    if (b) { if (++ones === 5) { if (!put(0)) return null; ones = 0; } } else ones = 0;
  }
  for (let i = 0; i < 8; i++) if (!put((0x7e >> i) & 1)) return null;
  const used = (n + 7) >> 3;
  let k = 0;
  while (n < max * 8) { put((0x7e >> k) & 1); k = (k + 1) & 7; }
  const tag = FX_PREFER.find(t => used <= FX_TAGS[t][1]);
  if (tag === undefined) return null;
  const [value, kRadio, nroots] = FX_TAGS[tag];
  data.fill(0, kRadio);
  const block = new Uint8Array(255 - nroots);
  block.set(data.subarray(0, 255 - nroots));
  const check = rsFx(nroots).parity(block);
  const bits: number[] = [];
  for (let i = 0; i < 64; i++) bits.push(Number((value >> BigInt(i)) & 1n));
  for (let i = 0; i < kRadio; i++) for (let j = 0; j < 8; j++) bits.push((data[i] >> j) & 1);
  for (let i = 0; i < nroots; i++) for (let j = 0; j < 8; j++) bits.push((check[i] >> j) & 1);
  return bits;
}

/** FX.25 frames from the line bits (NRZI decoded here): the tag, then the block, corrected, then the frame inside */
export class Fx25Receiver {
  private last = 0;
  private acc = 0n;
  private state: { tag: number; need: number; got: number[] } | null = null;
  /** bytes corrected in the last frame */
  corrected = 0;
  constructor(private onFrame: (f: Uint8Array, fixed: number) => void) {}
  /** Whether a frame is coming in (the channel is busy). */
  get receiving() { return !!this.state; }
  /**
   * Takes one line bit: NRZI is undone, a correlation tag looked for (up to 8 wrong bits), then the block collected.
   */
  bit(level: number) {
    const b = level === this.last ? 1 : 0;
    this.last = level;
    if (!this.state) {
      this.acc = (this.acc >> 1n) | (BigInt(b) << 63n);
      for (let t = 1; t <= 11; t++) {
        if (popcount64(this.acc ^ FX_TAGS[t][0]) <= 8) { this.state = { tag: t, need: (FX_TAGS[t][1] + FX_TAGS[t][2]) * 8, got: [] }; break; }
      }
      return;
    }
    const s = this.state;
    s.got.push(b);
    if (s.got.length < s.need) return;
    this.state = null;
    this.acc = 0n;
    const [, kRadio, nroots] = FX_TAGS[s.tag], block = new Uint8Array(255);
    for (let i = 0; i < s.got.length; i++) if (s.got[i]) {
      const byte = i >> 3, at = byte < kRadio ? byte : 255 - nroots + (byte - kRadio);
      block[at] |= 1 << (i & 7);
    }
    const fixed = rsFx(nroots).decode(block, p => p >= kRadio && p < 255 - nroots);
    if (fixed < 0) return;
    const f = unstuff(block.subarray(0, kRadio));
    if (f) this.onFrame(f, fixed);
  }
}
function popcount64(x: bigint) { let n = 0; while (x) { n += Number(x & 1n); x >>= 1n; } return n; }

/** the frame between the flags of FX.25's data block (stuffed zeros dropped, FCS checked) */
function unstuff(d: Uint8Array): Uint8Array | null {
  let i = 0;
  while (i < d.length && d[i] === 0x7e) i++;
  if (i === 0) return null;
  const bits: number[] = [];
  let ones = 0;
  for (let k = i * 8; k < d.length * 8; k++) {
    const b = (d[k >> 3] >> (k & 7)) & 1;
    if (b) {
      if (++ones === 6) {
        bits.length -= 6;
        if (bits.length % 8 || bits.length < 8 * 17) return null;
        const f = new Uint8Array(bits.length / 8);
        for (let j = 0; j < bits.length; j++) if (bits[j]) f[j >> 3] |= 1 << (j & 7);
        return fcsOk(f) ? f.subarray(0, f.length - 2) : null;
      }
      bits.push(1);
    } else {
      if (ones !== 5) bits.push(0);
      ones = 0;
    }
  }
  return null;
}

// ------------------------------------------------------------------ IL2P

const IL2P_SYNC = 0xf15e48;
const RS_IL: Record<number, ReedSolomon> = {};
const rsIl = (n: number) => (RS_IL[n] ??= new ReedSolomon(n, 0));

/** Check bytes for a short block, which is padded with zeros in front to 255. */
function ilParity(data: Uint8Array, n: number) {
  const b = new Uint8Array(255 - n);
  b.set(data, 255 - n - data.length);
  return rsIl(n).parity(b);
}
/** Corrects a short block; null when it has too many errors, also when a "correction" falls in the padding. */
function ilDecode(rec: Uint8Array, size: number, n: number): Uint8Array | null {
  const b = new Uint8Array(255), off = 255 - size - n;
  b.set(rec.subarray(0, size + n), off);
  if (rsIl(n).decode(b, p => p < off) < 0) return null;
  return b.slice(off, off + size);
}

/** IL2P's scrambler: a block in, the same number of bytes out (its 5-bit delay flushed at the end) */
export function il2pScramble(inp: Uint8Array): Uint8Array {
  let st = 0x00f;
  const out = new Uint8Array(inp.length);
  const sbit = (b: number) => { const o = ((st >> 4) ^ st) & 1; st = ((((b ^ st) & 1) << 9) | (st ^ ((st & 1) << 4))) >> 1; return o; };
  let ob = 0, om = 0x80, skip = true;
  const emit = (s: number) => { if (s) out[ob] |= om; om >>= 1; if (!om) { om = 0x80; ob++; } };
  for (let ib = 0; ib < inp.length; ib++) for (let im = 0x80; im; im >>= 1) {
    const s = sbit(inp[ib] & im ? 1 : 0);
    if (ib === 0 && im === 0x04) skip = false;
    if (!skip) emit(s);
  }
  for (let k = 0; k < 5; k++) emit(sbit(0));
  return out;
}
/** Undoes IL2P's scrambling; the register starts afresh for each block. */
export function il2pDescramble(inp: Uint8Array): Uint8Array {
  let st = 0x1f0;
  const out = new Uint8Array(inp.length);
  for (let b = 0; b < inp.length; b++) for (let m = 0x80; m; m >>= 1) {
    const i = inp[b] & m ? 1 : 0;
    if ((i ^ st) & 1) out[b] |= m;
    st = ((st >> 1) | (i << 8)) ^ (i << 3);
  }
  return out;
}

/** How a payload is cut into blocks. */
interface Blocks { count: number; small: number; largeCount: number; smallCount: number; parity: number; total: number }
/** Cuts a payload as IL2P's specification says: nearly equal blocks, the larger ones first. */
function blocks(size: number, maxFec: boolean): Blocks | null {
  if (size <= 0 || size > 1023) return null;
  const per = maxFec ? 239 : 247, count = Math.ceil(size / per), small = Math.floor(size / count);
  const largeCount = size - count * small, smallCount = count - largeCount;
  const parity = maxFec ? 16 : small <= 61 ? 2 : small <= 123 ? 4 : small <= 185 ? 6 : 8;
  return { count, small, largeCount, smallCount, parity, total: size + count * parity };
}
/** Scrambles each block and adds its check bytes. */
function encPayload(p: Uint8Array, maxFec: boolean): Uint8Array {
  const k = blocks(p.length, maxFec)!, out: number[] = [];
  let at = 0;
  const one = (n: number) => { const s = il2pScramble(p.subarray(at, at + n)); out.push(...s, ...ilParity(s, k.parity)); at += n; };
  for (let i = 0; i < k.largeCount; i++) one(k.small + 1);
  for (let i = 0; i < k.smallCount; i++) one(k.small);
  return Uint8Array.from(out);
}
/** The reverse of encPayload; null when any block cannot be corrected. */
function decPayload(r: Uint8Array, size: number, maxFec: boolean): Uint8Array | null {
  const k = blocks(size, maxFec);
  if (!k) return null;
  const out: number[] = [];
  let at = 0;
  const one = (n: number) => { const d = ilDecode(r.subarray(at), n, k.parity); at += n + k.parity; if (!d) return false; out.push(...il2pDescramble(d)); return true; };
  for (let i = 0; i < k.largeCount; i++) if (!one(k.small + 1)) return null;
  for (let i = 0; i < k.smallCount; i++) if (!one(k.small)) return null;
  return Uint8Array.from(out);
}

// header fields: bits 6 and 7 of the 13 header bytes, the value's high bit at the lowest byte
function setF(h: Uint8Array, bit: number, lsb: number, width: number, v: number) {
  for (let i = 0; i < width; i++) if ((v >> i) & 1) h[lsb - i] |= 1 << bit;
}
/**
 * Reads a header field, whose bits are spread over one bit position of several bytes; `lsb` is the byte of its last
 * bit.
 */
function getF(h: Uint8Array, bit: number, lsb: number, width: number) {
  let v = 0;
  for (let i = lsb - width + 1; i <= lsb; i++) v = (v << 1) | ((h[i] >> bit) & 1);
  return v;
}
const PID_CODE: Record<number, number> = { 0x01: 3, 0x06: 4, 0x07: 5, 0x08: 6, 0xcc: 0xb, 0xcd: 0xc, 0xce: 0xd, 0xcf: 0xe, 0xf0: 0xf };
const PID_OF = [0xf0, 0xf0, 0x20, 0x01, 0x06, 0x07, 0x08, 0xf0, 0xf0, 0xf0, 0xf0, 0xcc, 0xcd, 0xce, 0xcf, 0xf0];
const pidCode = (pid: number) => ((pid & 0x30) === 0x20 || (pid & 0x30) === 0x10 ? 2 : PID_CODE[pid] ?? -1);
const U_TYPES = [0x2f, 0x43, 0x0f, 0x63, 0x87, 0x03, 0xaf, 0xe3]; // SABM DISC DM UA FRMR UI XID TEST (P/F off)

/** the compact header (type 1) for a frame with no digipeaters and a common type, else null */
function type1(f: Uint8Array, h: Uint8Array): Uint8Array | null {
  if (f.length < 15 || !(f[13] & 1)) return null;
  for (let a = 0; a < 2; a++) for (let i = 0; i < 6; i++) {
    const ch = f[a * 7 + i] >> 1;
    if (ch < 0x20 || ch > 0x5f) return null;
    h[a * 6 + i] = ch - 0x20;
  }
  h[12] = (((f[6] >> 1) & 15) << 4) | ((f[13] >> 1) & 15);
  const cmd = f[6] >> 7;   // command (or both C bits set): the destination's C bit, as Direwolf
  const c = f[14], pf = (c >> 4) & 1;
  let info = f.subarray(15);
  if ((c & 1) === 0) {                                  // I
    const p = pidCode(f[15]);
    if (p < 0 || f.length < 16) return null;
    setF(h, 6, 4, 4, p); setF(h, 6, 11, 7, (pf << 6) | (((c >> 5) & 7) << 3) | ((c >> 1) & 7));
    info = f.subarray(16);
  } else if ((c & 3) === 1) {                           // S
    if (f.length !== 15) return null;
    setF(h, 6, 11, 7, (pf << 6) | (((c >> 5) & 7) << 3) | (cmd << 2) | ((c >> 2) & 3));
  } else {                                              // U
    const t = U_TYPES.indexOf(c & 0xef);
    if (t < 0) return null;
    if (t === 5) {
      const p = pidCode(f[15]);
      if (p < 0 || f.length < 16) return null;
      setF(h, 6, 0, 1, 1); setF(h, 6, 4, 4, p);
      info = f.subarray(16);
    } else setF(h, 6, 4, 4, 1);
    setF(h, 6, 11, 7, (pf << 6) | (t << 3) | (cmd << 2));
  }
  if (info.length > 1023) return null;
  setF(h, 7, 1, 1, 1);
  setF(h, 7, 11, 10, info.length);
  return info;
}

/** the frame as IL2P bytes (sync word, header, payload), sent high bit first, no NRZI; null if too long */
export function il2pBytes(frame: Uint8Array, maxFec = true): Uint8Array | null {
  const h = new Uint8Array(13);
  let payload = type1(frame, h);
  if (!payload) {
    h.fill(0);
    if (frame.length < 14 || frame.length > 1023) return null;
    setF(h, 7, 11, 10, frame.length);
    payload = frame;
  }
  setF(h, 7, 0, 1, maxFec ? 1 : 0);
  const sh = il2pScramble(h), body = payload.length ? encPayload(payload, maxFec) : new Uint8Array(0);
  return Uint8Array.from([IL2P_SYNC >> 16, (IL2P_SYNC >> 8) & 255, IL2P_SYNC & 255, ...sh, ...ilParity(sh, 2), ...body]);
}

/** An AX.25 address field from the header's six-bit call. */
function addr(h: Uint8Array, at: number, ssid: number, c: number, last: boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < 6; i++) out.push(((h[at + i] & 0x3f) + 0x20) << 1);
  out.push(0x60 | (c << 7) | (ssid << 1) | (last ? 1 : 0));
  return out;
}
/** the AX.25 frame from a corrected, descrambled type 1 header and its payload */
function fromType1(h: Uint8Array, info: Uint8Array): Uint8Array | null {
  for (let a = 0; a < 2; a++) {
    const s = String.fromCharCode(...Array.from(h.subarray(a * 6, a * 6 + 6), v => (v & 0x3f) + 0x20)).trimEnd();
    if (!/^[A-Z0-9]+$/.test(s)) return null;
  }
  const pid = getF(h, 6, 4, 4), ui = getF(h, 6, 0, 1), ctl = getF(h, 6, 11, 7), pf = (ctl >> 6) & 1;
  let cmd = (ctl >> 2) & 1, c: number, p: number | null = null;
  if (pid === 0) c = 1 | ((ctl & 3) << 2) | (pf << 4) | (((ctl >> 3) & 7) << 5);
  else if (pid === 1) c = U_TYPES[(ctl >> 3) & 7] | (pf << 4);
  else if (ui) { c = 0x03 | (pf << 4); p = PID_OF[pid]; }
  else { cmd = 1; c = (((ctl >> 3) & 7) << 5) | (pf << 4) | ((ctl & 7) << 1); p = PID_OF[pid]; }
  const bytes = [...addr(h, 0, h[12] >> 4, cmd, false), ...addr(h, 6, h[12] & 15, cmd ? 0 : 1, true), c];
  if (p !== null) bytes.push(p);
  return Uint8Array.from([...bytes, ...info]);
}

/** IL2P frames from the line bits as they come (no NRZI; either polarity) */
export class Il2pReceiver {
  private acc = 0;
  private inv = 0;
  private bc = 0;
  private buf: number[] = [];
  private need = 0;
  private hdr: Uint8Array | null = null;
  constructor(private onFrame: (f: Uint8Array) => void) {}
  /** Whether a frame is coming in (the channel is busy). */
  get receiving() { return this.need > 0; }
  /**
   * Takes one line bit: looks for the sync word (either polarity, one wrong bit allowed), then the header and
   * payload.
   */
  bit(level: number) {
    this.acc = ((this.acc << 1) | (level & 1)) & 0xffffff;
    if (!this.need) {
      if (bits24(this.acc ^ IL2P_SYNC) <= 1) this.inv = 0;
      else if (bits24((~this.acc & 0xffffff) ^ IL2P_SYNC) <= 1) this.inv = 1;
      else return;
      this.need = 15; this.bc = 0; this.buf = []; this.hdr = null;
      return;
    }
    if (++this.bc < 8) return;
    this.bc = 0;
    this.buf.push((this.inv ? ~this.acc : this.acc) & 255);
    if (this.buf.length < this.need) return;
    if (!this.hdr) {
      const d = ilDecode(Uint8Array.from(this.buf), 13, 2);
      if (!d) { this.need = 0; return; }
      const h = il2pDescramble(d), size = getF(h, 7, 11, 10), k = size ? blocks(size, !!getF(h, 7, 0, 1)) : null;
      this.hdr = h;
      if (size && !k) { this.need = 0; return; }
      if (!k) { this.finish(new Uint8Array(0)); return; }
      this.need = 15 + k.total;
      return;
    }
    this.finish(Uint8Array.from(this.buf.slice(15)));
  }
  /** Payload complete: corrects it and hands over the AX.25 frame, if it could be put together. */
  private finish(body: Uint8Array) {
    const h = this.hdr!, size = getF(h, 7, 11, 10), t1 = getF(h, 7, 1, 1);
    this.need = 0;
    const p = size ? decPayload(body, size, !!getF(h, 7, 0, 1)) : new Uint8Array(0);
    if (!p) return;
    const f = t1 ? fromType1(h, p) : p.length >= 15 ? p : null;
    if (f) this.onFrame(f);
  }
}
function bits24(x: number) { let n = 0; while (x) { n += x & 1; x >>>= 1; } return n; }
