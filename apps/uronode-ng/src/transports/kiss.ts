/**
 * File Name kiss.ts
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
 * Part of : Ports
 * Purpose : A port on a KISS modem or TNC over TCP.
 *
 * KISS over TCP: Direwolf (port 8001), SoundModem / QtSoundModem, LinBPQ's
 * KISS server, or a serial TNC behind a TCP bridge. Reconnects by itself.
 */
import net from 'node:net';
import { Port } from './port';
import { bus } from '../bus';
import type { PortConfig } from '../config';

const FEND = 0xc0, FESC = 0xdb, TFEND = 0xdc, TFESC = 0xdd;

/** Wrap a frame for KISS (data frame on `channel`), with FEND and FESC in the data replaced. */
export function kissEncode(frame: Buffer, channel = 0): Buffer {
  const out: number[] = [FEND, (channel & 0x0f) << 4];
  for (const b of frame) {
    if (b === FEND) out.push(FESC, TFEND);
    else if (b === FESC) out.push(FESC, TFESC);
    else out.push(b);
  }
  out.push(FEND);
  return Buffer.from(out);
}

/** Splits a KISS byte stream into frames. */
export class KissDecoder {
  private cur: number[] = [];
  private esc = false;
  private inFrame = false;

  /** Take in bytes and call `onFrame` for each whole frame. A frame over 4096 bytes is dropped, up to the next FEND. */
  push(d: Buffer, onFrame: (channel: number, cmd: number, data: Buffer) => void) {
    for (const b of d) {
      if (b === FEND) {
        if (this.inFrame && this.cur.length > 1) onFrame(this.cur[0] >> 4, this.cur[0] & 0x0f, Buffer.from(this.cur.slice(1)));
        this.cur = []; this.esc = false; this.inFrame = true;
        continue;
      }
      if (!this.inFrame) continue;
      if (this.esc) { this.cur.push(b === TFEND ? FEND : b === TFESC ? FESC : b); this.esc = false; }
      else if (b === FESC) this.esc = true;
      else this.cur.push(b);
      if (this.cur.length > 4096) { this.cur = []; this.inFrame = false; }
    }
  }
}

/** KISS over TCP. Tries again 15 s after the connection is lost or refused. */
export class KissTcpPort extends Port {
  private sock: net.Socket | null = null;
  private dec = new KissDecoder();
  private retry: NodeJS.Timeout | null = null;
  private stopped = true;

  constructor(cfg: PortConfig) { super(cfg); }

  /** Connect. Only data frames on our channel are taken; other channels belong to other ports. */
  start() {
    this.stopped = false;
    const host = this.cfg.host || '127.0.0.1', port = this.cfg.tcpPort ?? 8001;
    const s = net.connect({ host, port });
    this.sock = s;
    s.setNoDelay(true);
    s.on('connect', () => {
      this.up = true;
      this.dec = new KissDecoder();
      bus.info('kiss', `${this.name}: connected to ${host}:${port}`);
      bus.emit('ports:changed');
      this.emit('up');
    });
    s.on('data', d => this.dec.push(d, (ch, cmd, data) => {
      if (cmd !== 0 || ch !== (this.cfg.channel ?? 0)) return;
      this.received(data);
    }));
    s.on('error', e => { if (!this.stopped) bus.warn('kiss', `${this.name}: ${host}:${port}: ${e.message}`); });
    s.on('close', () => {
      const was = this.up;
      this.up = false;
      this.sock = null;
      if (was) { bus.warn('kiss', `${this.name}: connection to ${host}:${port} closed`); bus.emit('ports:changed'); }
      if (!this.stopped) this.retry = setTimeout(() => this.start(), 15_000);
    });
  }

  /** Close and do not connect again. */
  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.sock?.destroy();
    this.sock = null;
    this.up = false;
  }

  /** Send one frame. While not connected it is dropped; AX.25 sends it again. */
  send(frame: Buffer) {
    if (!this.sock || !this.up) return;
    this.sock.write(kissEncode(frame, this.cfg.channel ?? 0));
    this.txFrames++;
  }

  /** Where the TNC is, for the Ports page. */
  detail() { return `KISS ${this.cfg.host || '127.0.0.1'}:${this.cfg.tcpPort ?? 8001} channel ${this.cfg.channel ?? 0}`; }
}
