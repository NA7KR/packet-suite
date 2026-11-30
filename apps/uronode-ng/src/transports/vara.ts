/**
 * File Name vara.ts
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
 *
/*
 * VARA (EA5HVK's sound-card modem: VARA FM, HF and SAT) as a node port.
 *
 * VARA is not AX.25: it carries one connected session at a time between two
 * stations, like a telnet link over the radio. The node talks to the VARA
 * program over two TCP ports (from VARA's "TNC commands" document):
 *   command port (8300): CR-terminated text, e.g. MYCALL, LISTEN ON,
 *     CONNECT <us> <them> [VIA d1 d2], DISCONNECT, ABORT; VARA answers
 *     CONNECTED / DISCONNECTED / PTT ON|OFF / BUFFER n / BUSY ON|OFF / PENDING ...
 *   data port (command port + 1): the connected session's bytes.
 * VARA keys the radio itself (CAT, RTS/DTR or VOX, set in VARA).
 */
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { Channel } from '../channel';
import { bus } from '../bus';
import type { PortConfig } from '../config';
import type { PortStatus } from './port';
import { makePtt, Ptt } from './ptt';

/** One VARA session, read and written like any other channel. */
export class VaraChannel extends Channel {
  constructor(private vp: VaraPort, call: string, outgoing: boolean) {
    super(call, vp.name, 'vara', '\r', outgoing);
  }
  /** port → channel */
  rx(d: Buffer) { this.feed(d); }
  gone(why: string) { this.ended(why); }
  protected sendRaw(b: Buffer) { this.vp.sendData(b); }
  /** what VARA still has to send (its BUFFER report) plus what is still on the way to it */
  queued() { return this.vp.buffer + this.vp.dataQueued(); }
  disconnect() { this.vp.hangup(this); }
}

export interface VaraIncoming { ch: VaraChannel; to: string; via: string[] }

export class VaraPort extends EventEmitter {
  up = false;
  rxFrames = 0;
  txFrames = 0;
  rxErrors = 0;
  /** bytes VARA reports still waiting to go out */
  buffer = 0;
  busy = false;
  version = '';
  /** what VARA said last about the link ("NARROW", bitrate ...) */
  lastInfo = '';
  current: VaraChannel | null = null;
  private cmd: net.Socket | null = null;
  private data: net.Socket | null = null;
  private lineBuf = '';
  private stopped = false;
  private retry: NodeJS.Timeout | null = null;
  private outgoing: { target: string; resolve: (ch: VaraChannel) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null = null;
  /** calls VARA answers to; set by the node (its call and application calls) */
  myCalls: string[] = [];
  /** keys the radio on VARA's PTT ON / OFF (VARA HF has no CAT PTT of its own) */
  readonly ptt: Ptt | null;
  private keyed = false;
  private keyTimer: NodeJS.Timeout | null = null;

  constructor(public cfg: PortConfig) {
    super();
    this.ptt = makePtt(cfg.name, cfg.pttKind, cfg.pttHost, cfg.pttPort);
  }

  get name() { return this.cfg.name; }
  private get cmdPort() { return this.cfg.tcpPort ?? 8300; }
  private get dataPortNo() { return this.cfg.dataPort || this.cmdPort + 1; }
  private get host() { return this.cfg.host || '127.0.0.1'; }

  start() {
    this.stopped = false;
    this.ptt?.start();
    this.open();
  }

  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.fail('port stopped');
    this.cmd?.destroy();
    this.data?.destroy();
    // unkey before letting go of the radio
    const p = this.ptt;
    if (p) void this.key(false).finally(() => p.stop());
  }

  /** VARA's PTT ON / OFF to the radio, with a cut-off so a lost PTT OFF can't leave it transmitting. */
  private async key(on: boolean) {
    if (this.keyTimer) { clearTimeout(this.keyTimer); this.keyTimer = null; }
    if (!this.ptt) return;
    if (!on && !this.keyed) return;
    this.keyed = on;
    if (on) {
      const max = (this.cfg.pttMaxSec || 60) * 1000;
      this.keyTimer = setTimeout(() => {
        bus.warn('ptt', `${this.name}: keyed for ${max / 1000} s without PTT OFF from VARA: unkeying the radio`);
        void this.key(false);
      }, max);
    }
    await this.ptt.set(on);
  }

  detail() {
    return `${this.host}:${this.cmdPort}/${this.dataPortNo}${this.version ? ' · ' + this.version : ''}${this.ptt ? ' · PTT ' + this.ptt.detail() : ''}` +
      (this.current ? ` · connected to ${this.current.call}` : this.busy ? ' · channel busy' : '');
  }

  status(): PortStatus {
    return {
      name: this.cfg.name, kind: this.cfg.kind, description: this.cfg.description, enabled: this.cfg.enabled, up: this.up,
      detail: this.detail(), rxFrames: this.rxFrames, txFrames: this.txFrames, rxErrors: this.rxErrors,
    };
  }

  private open() {
    if (this.stopped) return;
    const cmd = net.connect({ host: this.host, port: this.cmdPort });
    const data = net.connect({ host: this.host, port: this.dataPortNo });
    this.cmd = cmd; this.data = data;
    let ready = 0;
    const both = () => {
      if (++ready < 2) return;
      this.up = true;
      bus.info('vara', `${this.name}: connected to VARA at ${this.host}:${this.cmdPort}`);
      this.send('VERSION');
      this.send(`MYCALL ${this.myCalls.slice(0, 5).join(' ')}`);
      if (this.cfg.varaMode === 'hf') this.send(`BW${this.cfg.bandwidth ?? 2300}`);
      this.send(`LISTEN ${this.cfg.users || this.cfg.quality > 0 ? 'ON' : 'OFF'}`);
      bus.emit('ports:changed');
      this.emit('up');
    };
    const down = (why: string) => {
      if (this.cmd !== cmd) return;
      this.cmd = null; this.data = null;
      cmd.destroy(); data.destroy();
      void this.key(false);
      if (this.stopped) { this.up = false; return; }
      if (this.up) bus.warn('vara', `${this.name}: lost VARA (${why}); retrying`);
      else if (!this.stopped) bus.warn('vara', `${this.name}: cannot reach VARA at ${this.host}:${this.cmdPort} (${why}); retrying every 30 s`);
      this.up = false;
      this.fail(`VARA went away (${why})`);
      bus.emit('ports:changed');
      if (!this.stopped) this.retry = setTimeout(() => this.open(), 30_000);
    };
    cmd.on('connect', both);
    data.on('connect', both);
    cmd.setNoDelay(true);
    data.setNoDelay(true);
    cmd.on('data', d => this.onCmd(d.toString('latin1')));
    data.on('data', d => {
      this.rxFrames++;
      if (this.current) this.current.rx(d);
      else this.rxErrors++;
    });
    for (const s of [cmd, data]) {
      s.on('error', e => down((e as NodeJS.ErrnoException).code ?? e.message));
      s.on('close', () => down('closed'));
    }
  }

  private send(line: string) {
    if (!this.cmd || this.cmd.destroyed) return;
    this.cmd.write(line + '\r');
  }

  sendData(b: Buffer) {
    if (!this.data || this.data.destroyed) return;
    this.txFrames++;
    this.data.write(b);
  }

  dataQueued() { return this.data?.writableLength ?? 0; }

  private onCmd(text: string) {
    this.lineBuf += text;
    let i: number;
    while ((i = this.lineBuf.search(/[\r\n]/)) >= 0) {
      const line = this.lineBuf.slice(0, i).trim();
      this.lineBuf = this.lineBuf.slice(i + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string) {
    const [word, ...rest] = line.split(/\s+/);
    switch (word.toUpperCase()) {
      case 'CONNECTED': return this.onConnected(rest);
      case 'DISCONNECTED': return this.onDisconnected();
      case 'BUFFER': this.buffer = Number(rest[0]) || 0; return;
      case 'BUSY': this.busy = /^ON$/i.test(rest[0] ?? ''); return;
      case 'PTT': { const on = /^ON$/i.test(rest[0] ?? ''); this.emit('ptt', on); void this.key(on); return; }
      case 'VERSION': this.version = rest.join(' '); bus.emit('ports:changed'); return;
      case 'BITRATE': this.lastInfo = line; return;
      case 'MISSING': bus.error('vara', `${this.name}: VARA reports ${line} (its sound card driver stopped; restart that PC)`); return;
      case 'WRONG': bus.warn('vara', `${this.name}: VARA refused a command`); return;
      default: return; // OK, IAMALIVE, PENDING, CANCELPENDING, SN, REGISTERED, LINK ..., ENCRYPTION ...
    }
  }

  /** CONNECTED <source> <destination> [VIA d1 d2] [bandwidth] */
  private onConnected(args: string[]) {
    const [src = '', dst = '', ...more] = args.map(a => a.toUpperCase());
    const via: string[] = [];
    if (more[0] === 'VIA') for (const d of more.slice(1)) if (/\d/.test(d) && !/^(NARROW|WIDE|\d+)$/.test(d)) via.push(d);
    this.buffer = 0;
    if (this.outgoing) {
      const o = this.outgoing;
      this.outgoing = null;
      clearTimeout(o.timer);
      const ch = new VaraChannel(this, o.target, true);
      this.current = ch;
      bus.info('vara', `${this.name}: connected to ${o.target}${via.length ? ' via ' + via.join(',') : ''}`);
      bus.emit('ports:changed');
      o.resolve(ch);
      return;
    }
    if (this.current) { bus.warn('vara', `${this.name}: CONNECTED while a session is up; ignored`); return; }
    const ch = new VaraChannel(this, src, false);
    this.current = ch;
    bus.info('vara', `${this.name}: ${src} connected to ${dst}${via.length ? ' via ' + via.join(',') : ''}`);
    bus.emit('ports:changed');
    this.emit('incoming', { ch, to: dst, via } as VaraIncoming);
  }

  private onDisconnected() {
    this.buffer = 0;
    if (this.outgoing) {
      const o = this.outgoing;
      this.outgoing = null;
      clearTimeout(o.timer);
      o.reject(new Error('no answer'));
    }
    const ch = this.current;
    this.current = null;
    if (ch) { bus.info('vara', `${this.name}: ${ch.call} disconnected`); ch.gone('disconnected'); }
    bus.emit('ports:changed');
  }

  private fail(why: string) {
    if (this.outgoing) { const o = this.outgoing; this.outgoing = null; clearTimeout(o.timer); o.reject(new Error(why)); }
    const ch = this.current;
    this.current = null;
    ch?.gone(why);
  }

  /** Call a station: resolves with the session once VARA says CONNECTED. One session at a time. */
  connect(from: string, target: string, digis: string[] = [], timeoutMs = 120_000): Promise<VaraChannel> {
    if (!this.up) return Promise.reject(new Error(`VARA on port ${this.name} is not running`));
    if (this.current || this.outgoing) return Promise.reject(new Error(`port ${this.name} is in use (VARA carries one session at a time)`));
    if (digis.length && this.cfg.varaMode !== 'fm') return Promise.reject(new Error('only VARA FM can go via digipeaters'));
    if (digis.length > 2) return Promise.reject(new Error('VARA FM takes at most two digipeaters'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.outgoing?.timer !== timer) return;
        this.outgoing = null;
        this.send('ABORT');
        reject(new Error('no answer'));
      }, timeoutMs);
      this.outgoing = { target, resolve, reject, timer };
      this.send(`CONNECT ${from} ${target}${digis.length ? ' VIA ' + digis.join(' ') : ''}`);
    });
  }

  /** Our end hangs up: VARA sends what is queued, then disconnects. */
  hangup(ch: VaraChannel) {
    if (this.current !== ch) return;
    this.send('DISCONNECT');
    // a link that never answers again: drop it hard after a while
    const t = setTimeout(() => { if (this.current === ch) { this.send('ABORT'); this.onDisconnected(); } }, 60_000);
    ch.once('closed', () => clearTimeout(t));
  }
}
