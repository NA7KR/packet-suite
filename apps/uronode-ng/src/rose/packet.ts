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
 * Part of : ROSE
 * Purpose : Builds and reads ROSE packets.
 *
 * ROSE packets: building and reading them. Written from "ROSE packet layer: a descriptive specification"
 * by Bernard Pidoux, F6BVP (draft 1, 2026-12-03, CC BY 4.0, https://github.com/f6bvp/rose-spec).
 * Section numbers in the comments are that document's.
 */
import crypto from 'node:crypto';
import { normCall, parseCall } from '../ax25/frame';

/** AX.25 protocol identifier of a ROSE packet (3.1) */
export const PID_ROSE = 0x01;
/** AX.25 segmentation: a packet longer than one frame (3.1) */
export const PID_SEGMENT = 0x08;

/** packet types, byte 2 (5.2) */
export const T = {
  CALL_REQUEST: 0x0b, CALL_ACCEPTED: 0x0f, CLEAR_REQUEST: 0x13, CLEAR_CONFIRMATION: 0x17,
  RR: 0x01, RNR: 0x05, RESET_REQUEST: 0x1b, RESET_CONFIRMATION: 0x1f, INTERRUPT: 0x23, INTERRUPT_CONFIRMATION: 0x27,
  RESTART_REQUEST: 0xfb, RESTART_CONFIRMATION: 0xff, DIAGNOSTIC: 0xf1,
} as const;

/** clear causes (9.1) */
export const CAUSE = {
  NORMAL: 0x00, INVALID_FACILITY: 0x03, CONGESTION: 0x05, NOT_OBTAINABLE: 0x0d, LOCAL_ERROR: 0x13,
} as const;

const CAUSE_TEXT: Record<number, string> = {
  0x00: 'cleared by the other end', 0x01: 'number busy', 0x03: 'invalid facility', 0x05: 'network congestion', 0x09: 'out of order',
  0x0b: 'access barred', 0x0d: 'not obtainable', 0x11: 'remote procedure error', 0x13: 'local procedure error', 0x39: 'ship absent',
};
/** Why a call was cleared, in words for the user. Diagnostic 120 has a meaning of its own with two of the causes. */
export function clearText(cause: number, diag: number): string {
  if (cause === CAUSE.CONGESTION && diag === 120) return 'nothing answers to that call there';
  if (cause === CAUSE.NOT_OBTAINABLE && diag === 120) return 'the call went round in a loop';
  return `${CAUSE_TEXT[cause] ?? `cause ${cause}`}${diag ? ` (diagnostic ${diag})` : ''}`;
}

/** The start of every packet: channel number, type, and the Q bit (data for a program, not for the user). */
export interface Header { lci: number; type: number; q: boolean }

/** The 3-byte header (5.1); null = not a ROSE packet. */
export function readHeader(b: Buffer): Header | null {
  if (b.length < 3 || (b[0] & 0x30) !== 0x10) return null;
  return { lci: ((b[0] & 0x0f) << 8) | b[1], type: b[2], q: (b[0] & 0x80) !== 0 };
}

/** A packet without user data. */
export function packet(lci: number, type: number, ...rest: number[]): Buffer {
  return Buffer.from([0x10 | ((lci >> 8) & 0x0f), lci & 0xff, type, ...rest]);
}

/** A data packet: `pr` is the next number we expect, `ps` the number of this one. */
export function dataPacket(lci: number, pr: number, ps: number, data: Buffer): Buffer {
  return Buffer.concat([packet(lci, ((pr & 7) << 5) | ((ps & 7) << 1)), data]);
}

// ---------------------------------------------------------------- addresses (4.1)

/** "3100 503123", "3100,503123" → "3100503123"; '' = not a ROSE address */
export function normAddress(s: string): string {
  const d = String(s ?? '').replace(/[\s,.-]+/g, '');
  return /^\d{10}$/.test(d) ? d : '';
}
export const showAddress = (a: string) => (a.length > 4 ? `${a.slice(0, 4)} ${a.slice(4)}` : a);

const bcd = (a: string) => Buffer.from(a, 'hex');
function unbcd(b: Buffer): string { const s = b.toString('hex'); return /^\d+$/.test(s) ? s : ''; }

// ---------------------------------------------------------------- Call Request (5.3, 5.4)

/** Who calls whom, with the ROSE address of both. */
export interface CallRequest {
  called: { address: string; call: string };
  calling: { address: string; call: string };
  /** routing tag for loop detection (7.5) */
  tag: number;
}

/** One address block of a Call Request: the length twice, fixed bytes, the 10 digits and the callsign. */
function addressFacility(code: number, address: string, call: string): Buffer {
  const a = parseCall(call)!;
  const text = Buffer.from(`${a.call}-${a.ssid}`, 'latin1'); // "-0" is written too (5.4.2)
  return Buffer.concat([Buffer.from([code, 10 + text.length, 2 * (9 + text.length), 0x47, 0x00, 0x11, 0x0a]), bcd(address), text]);
}

/** The whole Call Request packet. */
export function buildCallRequest(lci: number, r: CallRequest): Buffer {
  const fac = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x7f, r.tag >> 8, r.tag & 0xff]),
    Buffer.from([0x00, 0x0f]),
    addressFacility(0xc9, r.called.address, r.called.call),
    addressFacility(0xcb, r.calling.address, r.calling.call),
  ]);
  return Buffer.concat([packet(lci, T.CALL_REQUEST, 0xaa), bcd(r.called.address), bcd(r.calling.address), Buffer.from([fac.length]), fac]);
}

export const newTag = () => crypto.randomInt(0x10000);

/**
 * Read a Call Request. 'bad' = not one at all (drop it); request null = its facilities can't be decoded
 * (clear it with "invalid facility").
 */
export function readCallRequest(b: Buffer): { address: string; request: CallRequest | null } | 'bad' {
  if (b.length < 15 || b[3] !== 0xaa) return 'bad';
  const address = unbcd(b.subarray(4, 9));
  if (!address || !unbcd(b.subarray(9, 14))) return 'bad';
  const end = 15 + b[14];
  const undecodable = { address, request: null };
  if (end > b.length) return undecodable;
  let tag = 0;
  let called: CallRequest['called'] | null = null;
  let calling: CallRequest['calling'] | null = null;
  let p = 15;
  while (p < end) {
    // each set opens with a two-byte marker: 00 00 (ROSE) or 00 0F (addresses)
    if (b[p] !== 0x00 || p + 1 >= end) return undecodable;
    const addresses = b[p + 1] === 0x0f;
    p += 2;
    while (p < end && b[p] !== 0x00) {
      const code = b[p];
      let at = p + 1, len = (code >> 6) + 1;
      if (len === 4) { if (at >= end) return undecodable; len = b[at++]; }
      if (at + len > end) return undecodable;
      const v = b.subarray(at, at + len);
      if (!addresses && code === 0x7f) tag = v.readUInt16BE(0);
      else if (addresses && (code === 0xc9 || code === 0xcb)) {
        const a = len >= 11 && len <= 20 ? unbcd(v.subarray(5, 10)) : '';
        const call = a ? normCall(v.subarray(10).toString('latin1')) : '';
        if (!call) return undecodable;
        if (code === 0xc9) called = { address: a, call }; else calling = { address: a, call };
      }
      p = at + len;
    }
  }
  return { address, request: called && calling ? { called, calling, tag } : null };
}

// ---------------------------------------------------------------- AX.25 segments (3.1)

/** Puts segmented packets back together. Each segment starts with the number still to come (0x80 added on the first); the PID follows on the first. */
export class Reassembler {
  private parts: Buffer[] = [];
  private left = -1;

  /** one segment; returns the whole packet with its PID once the last one is in */
  add(d: Buffer): { pid: number; data: Buffer } | null {
    const n = d.length >= 2 ? d[0] & 0x7f : -1;
    if (n >= 0 && d[0] & 0x80) this.parts = [];
    else if (n < 0 || this.left < 1 || n !== this.left - 1) { this.left = -1; this.parts = []; return null; }
    this.left = n;
    this.parts.push(Buffer.from(d.subarray(1)));
    if (n > 0) return null;
    this.left = -1;
    const all = Buffer.concat(this.parts);
    this.parts = [];
    return { pid: all[0], data: all.subarray(1) };
  }
}
