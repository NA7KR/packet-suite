/**
 * File Name wsjtxudp.ts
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
 * Purpose : Talks with other programs over WSJT-X's UDP protocol.
 *
 * The WSJT-X UDP protocol (WSJT-X's Settings → Reporting → UDP Server), written from its published message
 * list (NetworkMessage.hpp). Programs that work with WSJT-X this way (JTAlert, GridTracker, HRD Logbook,
 * N1MM Logger+, Log4OM …) see DigiStation as one more WSJT-X: heartbeat, status, decodes, logged QSOs.
 * With "accept requests" on, their Reply (call this station), Halt TX, Free text and Replay are acted on.
 *
 * Every message: magic 0xADBCCBDA, schema (2), type, id; then the fields, big-endian, in Qt's QDataStream
 * form: utf8 = uint32 length + bytes (0xFFFFFFFF = null), bool = 1 byte, QTime = uint32 ms since midnight,
 * QDateTime = int64 Julian day + QTime + 1 byte time spec (1 = UTC).
 */
import dgram from 'node:dgram';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { adifDatagram } from './adif';
import type { Ft8Decode, Ft8Qso, ReportSettings } from '../shared/types';

export const MAGIC = 0xadbccbda;
const SCHEMA = 2;
export const T = {
  Heartbeat: 0, Status: 1, Decode: 2, Clear: 3, Reply: 4, QSOLogged: 5, Close: 6, Replay: 7, HaltTx: 8,
  FreeText: 9, WSPRDecode: 10, Location: 11, LoggedADIF: 12, HighlightCallsign: 13, SwitchConfiguration: 14, Configure: 15,
} as const;

export const UDP_DEFAULTS: Required<Pick<ReportSettings, 'udpHost' | 'udpPort' | 'udpTtl' | 'udpInterfaces'>> = {
  udpHost: '224.0.0.1', udpPort: 2237, udpTtl: 1, udpInterfaces: [],
};

// ------------------------------------------------------------------ encoding

/** Builds a message in Qt's format: big-endian numbers, text with its length in front. */
export class Writer {
  private parts: Buffer[] = [];
  /** Adds a byte. */
  u8(v: number) { const b = Buffer.alloc(1); b.writeUInt8(v & 0xff); this.parts.push(b); return this; }
  /** Adds yes or no, as a byte. */
  bool(v: boolean) { return this.u8(v ? 1 : 0); }
  /** Adds an unsigned 32-bit number. */
  u32(v: number) { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); this.parts.push(b); return this; }
  /** Adds a signed 32-bit number. */
  i32(v: number) { const b = Buffer.alloc(4); b.writeInt32BE(v | 0); this.parts.push(b); return this; }
  /** Adds an unsigned 64-bit number. */
  u64(v: number) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(Math.max(0, Math.round(v)))); this.parts.push(b); return this; }
  /** Adds a signed 64-bit number. */
  i64(v: number) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(Math.round(v))); this.parts.push(b); return this; }
  /** Adds a floating-point number. */
  f64(v: number) { const b = Buffer.alloc(8); b.writeDoubleBE(v); this.parts.push(b); return this; }
  /** nothing to say is sent as null, as WSJT-X does: HRD Alert loses a status with an empty string in it, band and all */
  utf8(s: string | null | undefined) {
    if (!s) return this.u32(0xffffffff);
    const b = Buffer.from(s, 'utf8');
    this.u32(b.length); this.parts.push(b); return this;
  }
  /** QTime: ms since midnight UTC */
  time(ms: number) { return this.u32(((ms % 86_400_000) + 86_400_000) % 86_400_000); }
  /** QDateTime in UTC */
  dateTime(ms: number) { return this.i64(Math.floor(ms / 86_400_000) + 2_440_588).time(ms).u8(1); }
  /** The message. */
  buf() { return Buffer.concat(this.parts); }
}

export function header(type: number, id: string) { return new Writer().u32(MAGIC).u32(SCHEMA).u32(type).utf8(id); }

/** Reads a message in the same format; throws at its end. */
export class Reader {
  private o = 0;
  constructor(private b: Buffer) {}
  /** Reads a byte. */
  u8() { const v = this.b.readUInt8(this.o); this.o += 1; return v; }
  /** Reads yes or no. */
  bool() { return this.u8() !== 0; }
  /** Reads an unsigned 32-bit number. */
  u32() { const v = this.b.readUInt32BE(this.o); this.o += 4; return v; }
  /** Reads a signed 32-bit number. */
  i32() { const v = this.b.readInt32BE(this.o); this.o += 4; return v; }
  /** Reads an unsigned 64-bit number. */
  u64() { const v = Number(this.b.readBigUInt64BE(this.o)); this.o += 8; return v; }
  /** Reads a signed 64-bit number. */
  i64() { const v = Number(this.b.readBigInt64BE(this.o)); this.o += 8; return v; }
  /** Reads a floating-point number. */
  f64() { const v = this.b.readDoubleBE(this.o); this.o += 8; return v; }
  /** Reads text; null when there is none. */
  utf8(): string | null {
    const n = this.u32();
    if (n === 0xffffffff) return null;
    const s = this.b.subarray(this.o, this.o + n).toString('utf8'); this.o += n; return s;
  }
  /** Reads a time, in ms since midnight. */
  time() { return this.u32(); }
  /** Reads Qt's date and time (Julian day), as ms since 1970. */
  dateTime() { const jd = this.i64(); const ms = this.time(); const spec = this.u8(); if (spec === 2) this.i32(); return (jd - 2_440_588) * 86_400_000 + ms; }
  /** Whether anything is left: older programs send fewer fields. */
  get more() { return this.o < this.b.length; }
}

/** a message's type and id, or null if it isn't a WSJT-X message */
export function readHeader(b: Buffer): { type: number; id: string; r: Reader } | null {
  try {
    const r = new Reader(b);
    if (r.u32() !== MAGIC) return null;
    r.u32(); // schema
    const type = r.u32();
    return { type, id: r.utf8() ?? '', r };
  } catch { return null; }
}

// ------------------------------------------------------------------ what DigiStation tells the clients

/** The state that goes out in a status message. */
export interface UdpStatus {
  dialHz: number; mode: string; dxCall: string; report: string; txMode: string;
  txEnabled: boolean; transmitting: boolean; decoding: boolean; rxDf: number; txDf: number;
  deCall: string; deGrid: string; dxGrid: string; watchdog: boolean; submode: string;
  /** only where the mode has a choice of periods; else none, as WSJT-X */
  periodS?: number; txMessage: string;
}

/** requests from a client, after "accept UDP requests" */
export type UdpRequest =
  | { kind: 'reply'; from: string; time: number; snr: number; dt: number; df: number; mode: string; message: string; lowConfidence: boolean; modifiers: number }
  | { kind: 'halt'; from: string; autoOnly: boolean }
  | { kind: 'freeText'; from: string; text: string; send: boolean }
  | { kind: 'replay'; from: string }
  | { kind: 'clear'; from: string; window: number }
  | { kind: 'location'; from: string; grid: string };

/** WSJT-X sends decode times as ms since midnight; this finds the matching slot of the last day */
export function slotFromTime(ms: number, now = Date.now()) {
  const day = Math.floor(now / 86_400_000) * 86_400_000;
  const t = day + ms;
  return t > now + 60_000 ? t - 86_400_000 : t;
}

/**
 * Speaks WSJT-X's UDP protocol with other programs (loggers, JTAlert, GridTracker). What they ask for comes out as
 * 'request' events.
 */
export class WsjtxUdp extends EventEmitter {
  private socks: dgram.Socket[] = [];
  private beat: NodeJS.Timeout | null = null;
  private lastStatus = '';
  private lastStatusMsg: Buffer | null = null;
  /**
   * The name and version WSJT-X gives: some programs only know that one (HRD Alert showed our decodes, but on the
   * wrong band). Who it really is goes in the revision.
   */
  readonly id = 'WSJT-X';
  private cfgKey = '';
  error = '';

  constructor(private revision: string) { super(); }

  /** start, stop or re-set the server from the settings (no change, nothing done) */
  apply(r: ReportSettings | undefined) {
    const on = !!r?.udpServer;
    const c = { ...UDP_DEFAULTS, ...r };
    const key = on ? JSON.stringify([c.udpHost, c.udpPort, c.udpTtl, c.udpInterfaces]) : '';
    if (key === this.cfgKey) return;
    this.stop();
    this.cfgKey = key;
    if (!on) return;
    this.host = c.udpHost.trim() || UDP_DEFAULTS.udpHost;
    this.port = c.udpPort || 2237;
    const multicast = /^2(2[4-9]|3\d)\./.test(this.host);
    // one socket per interface for multicast (WSJT-X sends on each one chosen); replies come back to it
    const addrs = multicast ? interfaceAddrs(c.udpInterfaces) : [null];
    for (const a of addrs) {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('error', e => { this.error = e.message; this.emit('error', e); });
      s.on('message', (m, from) => this.onMessage(m, `${from.address}:${from.port}`));
      s.bind(0, () => {
        try {
          if (multicast) {
            s.setMulticastTTL(Math.max(0, Math.min(255, c.udpTtl)));
            s.setMulticastLoopback(true);
            if (a) s.setMulticastInterface(a);
          }
        } catch (e) { this.error = (e as Error).message; }
        this.heartbeat();
      });
      this.socks.push(s);
    }
    this.error = '';
    this.beat = setInterval(() => this.heartbeat(), 15_000);
  }

  private host = UDP_DEFAULTS.udpHost;
  private port = UDP_DEFAULTS.udpPort;

  /** Whether it is on. */
  get running() { return this.socks.length > 0; }

  /** Says goodbye and closes the sockets. */
  stop() {
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
    if (this.socks.length) {
      const close = header(T.Close, this.id).buf();
      for (const s of this.socks) { try { s.send(close, this.port, this.host, () => s.close()); } catch { /* closed */ } }
    }
    this.socks = [];
    this.lastStatus = '';
    this.lastStatusMsg = null;
    this.cfgKey = '';
  }

  /** Sends a message on every socket. */
  private send(b: Buffer) {
    for (const s of this.socks) { try { s.send(b, this.port, this.host); } catch { /* not bound yet */ } }
  }

  /** with the status again: a program started after DigiStation learns the band from it */
  heartbeat() {
    this.send(header(T.Heartbeat, this.id).u32(3).utf8('2.7.0').utf8(this.revision).buf());
    if (this.lastStatusMsg) this.send(this.lastStatusMsg);
  }

  /** Sends the state, when it changed or `force` is set. */
  status(st: UdpStatus, force = false) {
    if (!this.running) return;
    const b = header(T.Status, this.id).u64(st.dialHz).utf8(st.mode).utf8(st.dxCall).utf8(st.report).utf8(st.txMode)
      .bool(st.txEnabled).bool(st.transmitting).bool(st.decoding).u32(st.rxDf).u32(st.txDf)
      .utf8(st.deCall).utf8(st.deGrid).utf8(st.dxGrid).bool(st.watchdog).utf8(st.submode).bool(false)
      .u8(0).u32(0xffffffff).u32(st.periodS ?? 0xffffffff).utf8('Default').utf8(st.txMessage).buf();
    const k = b.toString('base64');
    if (!force && k === this.lastStatus) return;
    this.lastStatus = k;
    this.lastStatusMsg = b;
    this.send(b);
  }

  /** Sends decodes; `isNew` is false when they are sent again on request. */
  decodes(list: Ft8Decode[], isNew = true) {
    if (!this.running) return;
    for (const d of list) {
      const ms = d.slot % 86_400_000;
      if (d.mode === 'WSPR' || d.mode === 'FST4W') {
        // "K1ABC FN42 37": call, grid, power
        const [call = '', grid = '', dbm = '0'] = d.msg.trim().split(/\s+/);
        this.send(header(T.WSPRDecode, this.id).bool(isNew).time(ms).i32(d.snr).f64(d.dt).u64(d.freq)
          .i32(d.drift ?? 0).utf8(call).utf8(grid).i32(Number(dbm) || 0).bool(false).buf());
      } else {
        this.send(header(T.Decode, this.id).bool(isNew).time(ms).i32(d.snr).f64(d.dt).u32(Math.round(d.freq))
          .utf8(modeChar(d.mode)).utf8(d.msg).bool(d.doubtful).bool(false).buf());
      }
    }
  }

  /** Sends a logged contact, in both forms WSJT-X has. */
  logged(q: Ft8Qso) {
    if (!this.running) return;
    this.send(header(T.QSOLogged, this.id).dateTime(q.timeOff).utf8(q.call).utf8(q.grid ?? '').u64(q.freqHz)
      .utf8(q.mode).utf8(q.rstSent ?? '').utf8(q.rstRcvd ?? '').utf8('').utf8(q.notes ?? '').utf8(q.name ?? '')
      .dateTime(q.timeOn).utf8(q.operator ?? '').utf8(q.myCall).utf8(q.myGrid ?? '').utf8('').utf8('').utf8('').buf());
    this.send(header(T.LoggedADIF, this.id).utf8(adifDatagram(q).toString('utf8')).buf());
  }

  /** A message from another program. One that is cut short is ignored. */
  private onMessage(m: Buffer, from: string) {
    const h = readHeader(m);
    if (!h) return;
    const r = h.r;
    try {
      switch (h.type) {
        case T.Reply: this.emit('request', { kind: 'reply', from, time: r.time(), snr: r.i32(), dt: r.f64(), df: r.u32(), mode: r.utf8() ?? '', message: r.utf8() ?? '', lowConfidence: r.bool(), modifiers: r.more ? r.u8() : 0 } satisfies UdpRequest); break;
        case T.HaltTx: this.emit('request', { kind: 'halt', from, autoOnly: r.bool() } satisfies UdpRequest); break;
        case T.FreeText: this.emit('request', { kind: 'freeText', from, text: r.utf8() ?? '', send: r.more ? r.bool() : false } satisfies UdpRequest); break;
        case T.Replay: this.emit('request', { kind: 'replay', from } satisfies UdpRequest); break;
        case T.Clear: this.emit('request', { kind: 'clear', from, window: r.more ? r.u8() : 0 } satisfies UdpRequest); break;
        case T.Location: this.emit('request', { kind: 'location', from, grid: r.utf8() ?? '' } satisfies UdpRequest); break;
        default: break; // our own messages coming back on multicast, highlight, configure: not used
      }
    } catch { /* short or odd message: ignore */ }
  }
}

/** WSJT-X marks the mode in decodes with one character */
export function modeChar(mode: string) {
  return ({ FT8: '~', FT4: '+', JT65: '#', JT9: '@', JT4: '$', Q65: ':', MSK144: '&', FST4: '`' } as Record<string, string>)[mode] ?? mode;
}

/** IPv4 addresses of the chosen interfaces; none chosen = loopback (as WSJT-X's default) */
export function interfaceAddrs(names: string[]): (string | null)[] {
  const all = os.networkInterfaces();
  const pick = (n: string) => (all[n] ?? []).filter(a => a.family === 'IPv4').map(a => a.address);
  const out = names.length ? names.flatMap(pick) : Object.values(all).flat().filter(a => a && a.family === 'IPv4' && a.internal).map(a => a!.address);
  return out.length ? [...new Set(out)] : [null];
}

/** interfaces the user can choose for multicast */
export function listInterfaces(): { name: string; address: string; loopback: boolean }[] {
  return Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    (list ?? []).filter(a => a.family === 'IPv4').map(a => ({ name, address: a.address, loopback: a.internal })));
}
