/**
 * File Name hflinks.ts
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
 * Purpose : ARDOP and VARA connections.
 *
 * HF (and VARA FM) connected links through an outside modem's host interface, as Pat and Winlink Express use them:
 *
 *  - ARDOP (ardopcf): commands on a TCP port (8515), CR-ended lines; data on the next port, each block a 2-byte
 *    length (high byte first) and the data; blocks from the modem carry a 3-byte type (ARQ, FEC, IDF, ERR) first.
 *  - VARA HF and VARA FM (and modems that copy VARA's interface, e.g. Mercury): commands on 8300, CR-ended lines;
 *    data on 8301 as plain bytes.
 *
 * The modem does the radio and the protocol; this connects, carries the text both ways and disconnects.
 */
import { EventEmitter } from 'node:events';
import net from 'node:net';
import type { Transport } from './transports';

/** Which host interface the modem speaks; both VARAs are 'vara'. */
export type HfModem = 'ardop' | 'vara';

/** One HF connection. */
export interface HfLinkOptions {
  modem: HfModem;
  host: string;
  /** the command port; data is the next one */
  port: number;
  mycall: string;
  target: string;
  /** VARA FM: digipeaters */
  via?: string[];
  /** ARDOP: 200, 500, 1000, 2000 (Hz, the most it may use); VARA HF: 500, 2300, 2750; none for VARA FM */
  bandwidth?: string;
  /** how long to wait for a connect, s */
  connectTimeoutS?: number;
}

/** the command lines to start a call */
export function callCommands(o: HfLinkOptions): string[] {
  const me = o.mycall.toUpperCase(), to = o.target.toUpperCase();
  if (o.modem === 'ardop') {
    return ['INITIALIZE', 'PROTOCOLMODE ARQ', `MYCALL ${me}`, `ARQBW ${o.bandwidth || '500'}MAX`, 'LISTEN FALSE', `ARQCALL ${to} 10`];
  }
  const via = (o.via ?? []).filter(Boolean).map(v => v.toUpperCase());
  return [`MYCALL ${me}`, 'LISTEN OFF', ...(o.bandwidth ? [`BW${o.bandwidth}`] : []), `CONNECT ${me} ${to}${via.length ? ' VIA ' + via.join(' ') : ''}`];
}

/** ARDOP's data port: blocks out of a byte stream */
export class ArdopBlocks {
  private buf = Buffer.alloc(0);
  /** Adds bytes and gives the complete blocks; the rest is kept. */
  push(d: Buffer): { type: string; data: Buffer }[] {
    this.buf = Buffer.concat([this.buf, d]);
    const out: { type: string; data: Buffer }[] = [];
    while (this.buf.length >= 2) {
      const n = this.buf.readUInt16BE(0);
      if (this.buf.length < 2 + n) break;
      const b = this.buf.subarray(2, 2 + n);
      out.push({ type: b.subarray(0, 3).toString('latin1'), data: Buffer.from(b.subarray(3)) });
      this.buf = this.buf.subarray(2 + n);
    }
    return out;
  }
}
/** Data for ARDOP with its length in front. */
export function ardopBlock(data: Buffer): Buffer {
  const h = Buffer.alloc(2);
  h.writeUInt16BE(data.length);
  return Buffer.concat([h, data]);
}

const NAME: Record<HfModem, string> = { ardop: 'ARDOP', vara: 'VARA' };

/** a Transport (for Session) through ARDOP or VARA */
export class HfLinkTransport extends EventEmitter implements Transport {
  private cmd: net.Socket | null = null;
  private data: net.Socket | null = null;
  private cbuf = '';
  private blocks = new ArdopBlocks();
  private connected = false;
  private closing = false;
  private done = false;
  private buffered = 0;
  private timer?: NodeJS.Timeout;
  constructor(private o: HfLinkOptions) { super(); }

  /** Connects both ports, sets the modem up and calls the station. */
  open() {
    const o = this.o, name = NAME[o.modem];
    if (!o.target) { this.emit('system', 'Set the station to call (Edit).'); this.finish(); return; }
    const c = net.connect({ host: o.host, port: o.port });
    this.cmd = c;
    c.setEncoding('latin1');
    c.on('connect', () => {
      const d = net.connect({ host: o.host, port: o.port + 1 });
      this.data = d;
      d.on('data', (b: Buffer) => this.fromModem(b));
      d.on('error', e => this.emit('system', `${name} data port: ${e.message}`));
      d.on('connect', () => {
        this.emit('system', `${name} at ${o.host}:${o.port}. Calling ${o.target.toUpperCase()} as ${o.mycall.toUpperCase()} …`);
        for (const l of callCommands(o)) this.send(l);
        this.timer = setTimeout(() => {
          if (this.connected) return;
          this.emit('system', `No answer from ${o.target.toUpperCase()}.`);
          this.send(o.modem === 'ardop' ? 'ABORT' : 'ABORT');
          this.finish();
        }, (o.connectTimeoutS ?? 120) * 1000);
      });
    });
    c.on('data', (s: string) => {
      this.cbuf += s;
      let i: number;
      while ((i = this.cbuf.indexOf('\r')) >= 0) {
        const line = this.cbuf.slice(0, i).trim();
        this.cbuf = this.cbuf.slice(i + 1);
        if (line) this.onLine(line);
      }
    });
    c.on('error', e => {
      const code = (e as NodeJS.ErrnoException).code;
      this.emit('system', code === 'ECONNREFUSED' ? `Nothing at ${o.host}:${o.port}: is ${name} running?` : `${name}: ${e.message}`);
    });
    c.on('close', () => this.finish());
  }

  /** A command line for the modem. */
  private send(line: string) { this.cmd?.write(line + '\r'); }

  /** Data from the other station; ARDOP's blocks are unpacked first. */
  private fromModem(b: Buffer) {
    if (this.o.modem === 'vara') { this.emit('data', b); return; }
    for (const blk of this.blocks.push(b)) {
      if (blk.type === 'ARQ' || blk.type === 'FEC') this.emit('data', blk.data);
      else if (blk.type === 'ERR') this.emit('system', `ARDOP: ${blk.data.toString('latin1').trim()}`);
    }
  }

  /** A status line from the modem: connected, disconnected, buffer, PTT and errors. */
  private onLine(line: string) {
    const [word, ...rest] = line.split(/\s+/), up = word.toUpperCase();
    if (up === 'CONNECTED') {
      this.connected = true;
      if (this.timer) clearTimeout(this.timer);
      const bw = this.o.modem === 'ardop' ? rest[1] : rest[2];
      this.emit('system', `*** CONNECTED to ${this.o.modem === 'ardop' ? rest[0] : rest[1] ?? rest[0]}${bw ? ` (${bw} Hz)` : ''}`);
      this.emit('open');
    } else if (up === 'DISCONNECTED') {
      if (this.connected || this.closing) this.emit('system', '*** DISCONNECTED');
      this.connected = false;
      this.finish();
    } else if (up === 'BUFFER') {
      this.buffered = +rest[0] || 0;
    } else if (up === 'PTT' || up === 'BUSY' || up === 'NEWSTATE' || up === 'OK' || up === 'IAMALIVE' || up === 'PENDING' || up === 'CANCELPENDING' || up === 'INPUTPEAKS') {
      // routine
    } else if (up === 'STATUS' && /END ARQ CALL|CONNECT TO .* FAILED/i.test(line)) {
      this.emit('system', `${NAME[this.o.modem]}: ${line}`);
      if (!this.connected) this.finish();
    } else if (up === 'FAULT' || up === 'WRONG' || up === 'STATUS' || up === 'REJECTEDBW' || up === 'REJECTEDBUSY' || up.startsWith('REJECTED')) {
      this.emit('system', `${NAME[this.o.modem]}: ${line}`);
    }
  }

  /** Data for the other station; ARDOP gets it in blocks of up to 1000 bytes. */
  write(buf: Buffer) {
    if (!this.connected || !this.data) return;
    if (this.o.modem === 'vara') { this.data.write(buf); return; }
    for (let i = 0; i < buf.length; i += 1000) this.data.write(ardopBlock(buf.subarray(i, i + 1000)));
  }

  /** Bytes the modem says it still has to send. */
  queued() { return this.buffered; }

  /** Disconnects politely, and breaks off after 20 s. While still calling it breaks off at once. */
  close() {
    if (this.done) return;
    if (!this.connected) { this.send('ABORT'); this.finish(); return; }
    this.closing = true;
    this.send('DISCONNECT');
    setTimeout(() => { if (!this.done) { this.send('ABORT'); this.finish(); } }, 20_000).unref();
  }

  /** Closes both ports and tells the session, once. */
  private finish() {
    if (this.done) return;
    this.done = true;
    if (this.timer) clearTimeout(this.timer);
    this.connected = false;
    this.data?.destroy();
    this.cmd?.end();
    this.cmd = null; this.data = null;
    this.emit('close');
  }
}
