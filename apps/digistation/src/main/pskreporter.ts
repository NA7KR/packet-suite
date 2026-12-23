/**
 * File Name pskreporter.ts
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
 * Part of : Main process – Logging and reporting
 * Purpose : Sends the stations heard to PSK Reporter.
 *
 * PSK Reporter spotting: the stations DigiStation decodes go to report.pskreporter.info (port 4739), as
 * WSJT-X and fldigi send them, in the IPFIX format pskreporter.info documents: a receiver record (my call,
 * grid, program) and one sender record per station heard (call, frequency, SNR, mode, grid, time).
 * Spots are collected and sent every 5 minutes (each station once per band in a batch), over UDP or TCP.
 */
import dgram from 'node:dgram';
import net from 'node:net';
import crypto from 'node:crypto';
import { bandOf } from './adif';
import type { Ft8Decode } from '../shared/types';

export const PSKR_HOST = 'report.pskreporter.info';
export const PSKR_PORT = 4739;
const ENTERPRISE = 30351; // pskreporter.info's IPFIX enterprise number
const RX_SET = 0x9992, TX_SET = 0x9993;

// Template sets: what the records below contain (sent with the first packets and then every hour)
const fieldSpec = (id: number, len: number) => {
  const b = Buffer.alloc(8);
  b.writeUInt16BE(0x8000 | id, 0); b.writeUInt16BE(len, 2); b.writeUInt32BE(ENTERPRISE, 4);
  return b;
};
const VAR = 0xffff;
/** Says which fields the receiver record has. */
function rxTemplate() {
  // options template set (id 3): template 0x9992, 4 fields, 0 scope fields
  const body = Buffer.concat([u16(RX_SET), u16(4), u16(0),
    fieldSpec(2, VAR), fieldSpec(4, VAR), fieldSpec(8, VAR), fieldSpec(9, VAR)]);
  return set(3, body);
}
/** Says which fields a sender record has. */
function txTemplate() {
  // template set (id 2): template 0x9993, 7 fields
  const flowStart = Buffer.alloc(4); flowStart.writeUInt16BE(150, 0); flowStart.writeUInt16BE(4, 2); // IANA flowStartSeconds
  const body = Buffer.concat([u16(TX_SET), u16(7),
    fieldSpec(1, VAR), fieldSpec(5, 5), fieldSpec(6, 1), fieldSpec(10, VAR), fieldSpec(3, VAR), fieldSpec(11, 1), flowStart]);
  return set(2, body);
}

function u16(v: number) { const b = Buffer.alloc(2); b.writeUInt16BE(v); return b; }
function str(s: string) { const v = Buffer.from(s, 'utf8').subarray(0, 254); return Buffer.concat([Buffer.from([v.length]), v]); }
/** a set: id, length, body padded to a multiple of 4 */
function set(id: number, body: Buffer) {
  const pad = (4 - ((body.length + 4) % 4)) % 4;
  const h = Buffer.alloc(4); h.writeUInt16BE(id, 0); h.writeUInt16BE(body.length + 4 + pad, 2);
  return Buffer.concat([h, body, Buffer.alloc(pad)]);
}

/** A station heard. */
export interface Spot { call: string; freqHz: number; snr: number; mode: string; grid: string; time: number }

/** Who heard it. */
export interface Receiver { call: string; grid: string; software: string; antenna?: string }

/** one IPFIX message with the receiver record and the spots (templates included when asked) */
export function buildPacket(rx: Receiver, spots: Spot[], seq: number, domain: number, withTemplates: boolean, now = Date.now()): Buffer {
  const rxRec = set(RX_SET, Buffer.concat([str(rx.call), str(rx.grid), str(rx.software), str(rx.antenna ?? '')]));
  const txBody = Buffer.concat(spots.map(s => {
    const f = Buffer.alloc(5); f.writeUIntBE(Math.round(s.freqHz), 0, 5);
    const t = Buffer.alloc(4); t.writeUInt32BE(Math.floor(s.time / 1000));
    return Buffer.concat([str(s.call), f, Buffer.from([s.snr & 0xff]), str(s.mode), str(s.grid), Buffer.from([1]), t]);
  }));
  const sets = [...(withTemplates ? [rxTemplate(), txTemplate()] : []), rxRec, ...(spots.length ? [set(TX_SET, txBody)] : [])];
  const body = Buffer.concat(sets);
  const h = Buffer.alloc(16);
  h.writeUInt16BE(10, 0); h.writeUInt16BE(16 + body.length, 2);
  h.writeUInt32BE(Math.floor(now / 1000), 4); h.writeUInt32BE(seq >>> 0, 8); h.writeUInt32BE(domain >>> 0, 12);
  return Buffer.concat([h, body]);
}

const CALL = /^(?:[A-Z0-9]{1,4}\/)?[A-Z0-9]{1,3}[0-9][A-Z0-9]{0,4}[A-Z](?:\/[A-Z0-9]{1,4})?$/;
const GRID = /^[A-R]{2}[0-9]{2}$/;

/** who sent a decoded FT8-style message, and their grid if it says ("CQ DX K1ABC FN42", "K1ABC W9XYZ EN37", "K1ABC W9XYZ -10") */
export function senderOf(msg: string, mode: string): { call: string; grid: string } | null {
  const w = msg.trim().toUpperCase().split(/\s+/);
  if (mode === 'WSPR' || mode === 'FST4W') {
    const [call, grid] = w;
    return call && CALL.test(call) ? { call, grid: grid && GRID.test(grid) ? grid : '' } : null;
  }
  if (w[1] === 'RR73;' && w[3]) { // a Fox to two Hounds: K1ABC RR73; W9XYZ <KH7Z> -08
    const fox = w[3].replace(/^<|>$/g, '');
    return CALL.test(fox) && !fox.includes('.') ? { call: fox, grid: '' } : null;
  }
  let i: number;
  if (w[0] === 'CQ' || w[0] === 'QRZ' || w[0] === 'DE') i = w.length >= 3 && !CALL.test(w[1] ?? '') ? 2 : 1;
  else i = 1;
  const call = (w[i] ?? '').replace(/^<|>$/g, '');
  if (!call || call.includes('.') || !CALL.test(call)) return null; // hashed (<...>) or not a call
  const g = w[i + 1] ?? '';
  return { call, grid: GRID.test(g) && g !== 'RR73' ? g : '' };
}

/** Collects spots and sends them every five minutes. */
export class PskReporter {
  private spots = new Map<string, Spot>();
  private timer: NodeJS.Timeout | null = null;
  private seq = 0;
  private domain = crypto.randomBytes(4).readUInt32BE();
  private sentTemplatesAt = 0;
  private packetsSent = 0;
  private udp: dgram.Socket | null = null;
  private tcp: net.Socket | null = null;
  private on = false;
  private useTcp = false;
  lastError = '';
  sentSpots = 0;
  /** for tests: where to send */
  constructor(private rx: () => Receiver, private host = PSKR_HOST, private port = PSKR_PORT, private intervalMs = 300_000) {}

  /** Settings changed: what is waiting is sent before switching off or between UDP and TCP. */
  apply(enabled: boolean, tcp: boolean) {
    if (enabled === this.on && tcp === this.useTcp) return;
    if (this.on) void this.flush();
    this.close();
    this.on = enabled;
    this.useTcp = tcp;
    if (!enabled) { this.spots.clear(); return; }
    this.sentTemplatesAt = 0;
    this.packetsSent = 0;
    // WSJT-X sends about every 5 minutes, with a little randomness so stations don't all send at once
    this.timer = setInterval(() => void this.flush(), this.intervalMs + Math.floor(Math.random() * 10_000));
  }

  /** Whether spots are collected. */
  get enabled() { return this.on; }

  /**
   * Collect the senders of these decodes (dial frequency + audio offset). Doubtful decodes are never spotted.
   * all = true: every station decoded (WSJT-Z's "band activity feedback"); false: as WSJT-X, only CQs and
   * messages that carry a grid.
   */
  add(decodes: Ft8Decode[], dialHz: number, all = true) {
    if (!this.on) return;
    const me = this.rx().call.toUpperCase();
    for (const d of decodes) {
      if (d.doubtful) continue;
      const s = senderOf(d.msg, d.mode);
      if (!s || s.call === me) continue;
      if (!all && !s.grid && !/^CQs/i.test(d.msg.trim())) continue;
      const freqHz = d.mode === 'WSPR' || d.mode === 'FST4W' ? d.freq : dialHz + d.freq;
      const key = `${s.call}|${bandOf(freqHz)}`;
      const old = this.spots.get(key);
      this.spots.set(key, { call: s.call, freqHz, snr: d.snr, mode: d.mode, grid: s.grid || old?.grid || '', time: d.slot });
    }
  }

  /** send what has been collected; returns the number of spots sent */
  async flush(): Promise<number> {
    const r = this.rx();
    if (!r.call || !r.grid || !this.spots.size) return 0;
    const spots = [...this.spots.values()];
    this.spots.clear();
    // keep each packet under ~1400 bytes for UDP
    let sent = 0;
    for (let i = 0; i < spots.length;) {
      const batch: Spot[] = [];
      while (i < spots.length && batch.length < 40) batch.push(spots[i++]);
      const now = Date.now();
      const templates = this.packetsSent < 3 || now - this.sentTemplatesAt > 3600_000 || this.useTcp && this.packetsSent === 0;
      const pkt = buildPacket(r, batch, this.seq++, this.domain, templates, now);
      try {
        await this.send(pkt);
        if (templates) this.sentTemplatesAt = now;
        this.packetsSent++;
        sent += batch.length;
        this.lastError = '';
      } catch (e) {
        this.lastError = (e as Error).message;
        break;
      }
    }
    this.sentSpots += sent;
    return sent;
  }

  /** Sends one packet, connecting first for TCP. */
  private send(pkt: Buffer): Promise<void> {
    if (!this.useTcp) {
      this.udp ??= dgram.createSocket('udp4').on('error', e => { this.lastError = e.message; });
      return new Promise((res, rej) => this.udp!.send(pkt, this.port, this.host, e => (e ? rej(e) : res())));
    }
    return new Promise((res, rej) => {
      const go = () => this.tcp!.write(pkt, e => (e ? rej(e) : res()));
      if (this.tcp && !this.tcp.destroyed) { go(); return; }
      this.packetsSent = 0; // a new connection needs the templates again
      this.tcp = net.connect(this.port, this.host);
      this.tcp.setTimeout(30_000, () => this.tcp?.destroy(new Error('timed out')));
      this.tcp.once('connect', () => { this.tcp!.setTimeout(0); go(); });
      this.tcp.once('error', e => { this.lastError = e.message; rej(e); });
      this.tcp.on('close', () => { this.tcp = null; });
    });
  }

  /** Stops the timer and closes the connection. */
  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try { this.udp?.close(); } catch { /* closed */ }
    this.udp = null;
    this.tcp?.end();
    this.tcp = null;
  }
}
