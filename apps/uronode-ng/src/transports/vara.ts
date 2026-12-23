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
 */
/*
 * Part of : Ports
 * Purpose : VARA, Mercury, Data2G and FreeDATA as a node port; the base of the ARDOP and Pactor ports.
 *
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
import { Channel, ChannelKind } from '../channel';
import { bus } from '../bus';
import type { PortConfig } from '../config';
import type { PortStatus } from './port';
import { makePtt, Ptt } from './ptt';
import { holdText, type HoldKey } from './hold';

/** One VARA session, read and written like any other channel. */
export class VaraChannel extends Channel {
  constructor(private vp: VaraPort, call: string, outgoing: boolean) {
    super(call, vp.name, vp.channelKind, '\r', outgoing);
  }
  /** port → channel */
  rx(d: Buffer) { this.feed(d); }
  /** port → channel: the session is over. */
  gone(why: string) { this.ended(why); }
  /** channel → port. */
  protected sendRaw(b: Buffer) { this.vp.sendData(b); }
  /** what VARA still has to send (its BUFFER report) plus what is still on the way to it */
  queued() { return this.vp.buffer + this.vp.dataQueued(); }
  /** Hang up; VARA sends what is queued first. */
  disconnect() { this.vp.hangup(this); }
}

/** A station that has connected: its session, the call it asked for, and the digipeaters. */
export interface VaraIncoming { ch: VaraChannel; to: string; via: string[] }

/**
 * One modem program with one session at a time. Emits 'up', 'incoming' (VaraIncoming), 'active' (does it need the
 * radio?) and 'ptt'.
 */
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
  protected cmd: net.Socket | null = null;
  protected data: net.Socket | null = null;
  protected lineBuf = '';
  protected stopped = false;
  protected retry: NodeJS.Timeout | null = null;
  protected outgoing: { target: string; resolve: (ch: VaraChannel) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null = null;
  /** calls VARA answers to; set by the node (its call and application calls) */
  myCalls: string[] = [];
  /** keys the radio on VARA's PTT ON / OFF (VARA HF has no CAT PTT of its own) */
  readonly ptt: Ptt | null;
  protected keyed = false;
  protected keyTimer: NodeJS.Timeout | null = null;
  /** what VARA has reported, newest last: the Ports page's activity list */
  readonly activity: { ts: number; what: string }[] = [];
  protected busySince = 0;
  protected sn = '';

  /** what this port is (ARDOP ports reuse all of this) */
  readonly channelKind: ChannelKind = 'vara';
  protected label = 'VARA';
  protected tag = 'vara';
  protected defaultPort = 8300;
  /**
   * Why this port may not listen or call now (Ports → "Radio", Radios page): 'session' = the
   * name of another port on the same radio that has a session; 'schedule' = the radio is on a
   * channel this port is not set for (the text says which).
   */
  protected holds = new Map<HoldKey, string>();
  protected wasActive = false;
  /** a station's connect request heard (PENDING): the radio must not be retuned under it */
  protected pendingUntil = 0;

  /** Opens nothing yet. */
  constructor(public cfg: PortConfig) {
    super();
    this.ptt = makePtt(cfg.name, cfg.pttKind, cfg.pttHost, cfg.pttPort);
    // FreeDATA's socket interface: VARA's commands on its own ports (9000 / 9001)
    if (cfg.kind === 'vara' && cfg.varaMode === 'freedata') { this.label = 'FreeDATA'; this.defaultPort = 9000; }
  }

  /** The short name users type. */
  get name() { return this.cfg.name; }
  /** The modem's command port. */
  protected get cmdPort() { return this.cfg.tcpPort || this.defaultPort; }
  /** The modem's data port, normally the one after the command port. */
  protected get dataPortNo() { return this.cfg.dataPort || this.cmdPort + 1; }
  /** The computer the modem runs on. */
  protected get host() { return this.cfg.host || '127.0.0.1'; }

  /** Connect to the modem and to the rig control. */
  start() {
    this.stopped = false;
    this.ptt?.start();
    this.open();
  }

  /** End the session and close everything. */
  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.fail('port stopped');
    this.cmd?.destroy();
    this.data?.destroy();
    // unkey before letting go of the radio; stop() waits for it, also when the connection is down
    void this.key(false);
    this.ptt?.stop();
  }

  /** VARA's PTT ON / OFF to the radio, with a cut-off so a lost PTT OFF can't leave it transmitting. */
  protected async key(on: boolean) {
    if (this.keyTimer) { clearTimeout(this.keyTimer); this.keyTimer = null; }
    if (!this.ptt) return;
    if (!on && !this.keyed) return;
    this.keyed = on;
    if (on) {
      const max = (this.cfg.pttMaxSec || 60) * 1000;
      this.keyTimer = setTimeout(() => {
        bus.warn('ptt', `${this.name}: keyed for ${max / 1000} s without PTT OFF from ${this.label}: unkeying the radio`);
        void this.key(false);
      }, max);
    }
    await this.ptt.set(on);
  }

  /** One line for the Ports page. */
  detail() {
    return `${this.host}:${this.cmdPort}/${this.dataPortNo}${this.version ? ' · ' + this.version : ''}${this.ptt ? ' · PTT ' + this.ptt.detail() : ''}` +
      (this.current ? ` · connected to ${this.current.call}` : this.heldBy ? ` · ${this.holdText}` : this.busy ? ' · channel busy' : '');
  }

  /** All about the port for the web console. */
  status(): PortStatus {
    return {
      name: this.cfg.name, kind: this.cfg.kind, description: this.cfg.description, enabled: this.cfg.enabled, up: this.up,
      detail: this.detail(), rxFrames: this.rxFrames, txFrames: this.txFrames, rxErrors: this.rxErrors,
      vara: { busy: this.busy, busySince: this.busySince, sn: this.sn, bitrate: this.lastInfo, keyed: this.keyed, heldBy: this.heldBy, held: this.heldBy ? this.holdText : '', radio: this.cfg.radio || '', activity: this.activity.slice(-60) },
    };
  }

  /** Something worth showing on the Ports page (and, if `log`, in the node's log). */
  protected note(what: string, log = false) {
    this.activity.push({ ts: Date.now(), what });
    if (this.activity.length > 300) this.activity.splice(0, this.activity.length - 300);
    if (log) bus.info(this.tag, `${this.name}: ${what}`);
    bus.emit('ports:changed');
  }

  /** Open both connections. The port is up when both are; when either goes, both are closed and tried again in 30 s. */
  protected open() {
    if (this.stopped) return;
    const cmd = net.connect({ host: this.host, port: this.cmdPort });
    const data = net.connect({ host: this.host, port: this.dataPortNo });
    this.cmd = cmd; this.data = data;
    let ready = 0;
    const both = () => {
      if (++ready < 2) return;
      this.up = true;
      bus.info(this.tag, `${this.name}: connected to ${this.label} at ${this.host}:${this.cmdPort}`);
      this.hello();
      bus.emit('ports:changed');
      this.emit('up');
    };
    const down = (why: string) => {
      if (this.cmd !== cmd) return;
      this.cmd = null; this.data = null;
      cmd.destroy(); data.destroy();
      void this.key(false);
      if (this.stopped) { this.up = false; return; }
      if (this.up) bus.warn(this.tag, `${this.name}: lost ${this.label} (${why}); retrying`);
      else if (!this.stopped) bus.warn(this.tag, `${this.name}: cannot reach ${this.label} at ${this.host}:${this.cmdPort} (${why}); retrying every 30 s`);
      this.up = false;
      this.fail(`${this.label} went away (${why})`);
      bus.emit('ports:changed');
      if (!this.stopped) this.retry = setTimeout(() => this.open(), 30_000);
    };
    cmd.on('connect', both);
    data.on('connect', both);
    cmd.setNoDelay(true);
    data.setNoDelay(true);
    cmd.on('data', d => this.onCmd(d.toString('latin1')));
    data.on('data', d => this.onDataBytes(d));
    for (const s of [cmd, data]) {
      s.on('error', e => down((e as NodeJS.ErrnoException).code ?? e.message));
      s.on('close', () => down('closed'));
    }
  }

  /** first words to the modem once both sockets are up */
  protected hello() {
    this.send('VERSION');
    this.send(`MYCALL ${this.myCalls.slice(0, 5).join(' ')}`);
    if (this.cfg.varaMode === 'hf' || this.cfg.varaMode === 'mercury' || this.cfg.varaMode === 'data2g') this.send(`BW${this.cfg.bandwidth ?? 2300}`);
    this.send(this.listenCmd(this.listening));
  }

  /** answer calls: set on the port, and not while another port has the radio */
  get listening() { return !this.heldBy && !!(this.cfg.users || this.cfg.quality > 0); }
  /** The command to answer calls or not. */
  protected listenCmd(on: boolean) { return `LISTEN ${on ? 'ON' : 'OFF'}`; }

  /** Bytes from the station we are connected to. */
  protected onDataBytes(d: Buffer) {
    this.rxFrames++;
    if (this.current) this.current.rx(d);
    else this.rxErrors++;
  }

  /** a session up or being set up: the other ports on the same radio must keep off it */
  get active() { return !!(this.current || this.outgoing); }
  /** a station is calling (PENDING heard, CONNECTED not yet) */
  get pending() { return this.pendingUntil > Date.now(); }
  /** the port that has the radio, or else the schedule's reason; null = free */
  get heldBy(): string | null { return this.holds.get('session') ?? this.holds.get('schedule') ?? null; }
  /** "radio in use by <port>" or the schedule's reason, for the Ports page and refusals */
  get holdText(): string { return holdText(this.holds); }
  /** Tell the radio group (radio.ts) when we start or stop needing the radio. */
  protected checkActive() {
    const a = this.active;
    if (a === this.wasActive) return;
    this.wasActive = a;
    this.emit('active', a);
  }

  /** Another port on this radio started a session, or the radio went to a channel that is not this port's: stop answering calls. */
  hold(by: string, key: HoldKey = 'session') {
    if (this.holds.get(key) === by) return;
    const was = this.holds.size > 0;
    this.holds.set(key, by);
    if (!was && this.up) this.send(this.listenCmd(false));
    this.note(`${holdText(new Map([[key, by]]))}: not listening`, key === 'session');
  }

  /** One reason to keep off the radio is gone. `by` null = whoever set it. We listen again when no reason is left. */
  release(by: string | null, key: HoldKey = 'session') {
    if (!this.holds.has(key) || (by !== null && this.holds.get(key) !== by)) return;
    this.holds.delete(key);
    if (this.holds.size) return;
    if (this.up) this.send(this.listenCmd(this.listening));
    this.note(`radio free again${this.listening ? ': listening' : ''}`, key === 'session');
  }

  /** One command to the modem. */
  protected send(line: string) {
    if (!this.cmd || this.cmd.destroyed) return;
    this.cmd.write(line + '\r');
  }

  /** Session data to the modem. */
  sendData(b: Buffer) {
    if (!this.data || this.data.destroyed) return;
    this.txFrames++;
    this.data.write(b);
  }

  /** Bytes that have not even reached the modem; `buffer` is what the modem still has to send. */
  dataQueued() { return this.data?.writableLength ?? 0; }

  /** Cut the command port's text into lines. */
  protected onCmd(text: string) {
    this.lineBuf += text;
    let i: number;
    while ((i = this.lineBuf.search(/[\r\n]/)) >= 0) {
      const line = this.lineBuf.slice(0, i).trim();
      this.lineBuf = this.lineBuf.slice(i + 1);
      if (line) this.onLine(line);
    }
  }

  /** One line from the modem. BUSY also comes from our own transmissions. */
  protected onLine(line: string) {
    const [word, ...rest] = line.split(/\s+/);
    switch (word.toUpperCase()) {
      case 'CONNECTED': return this.onConnected(rest);
      case 'DISCONNECTED': return this.onDisconnected();
      case 'BUFFER': this.buffer = Number(rest[0]) || 0; return;
      case 'BUSY': {
        const on = /^(ON|TRUE)$/i.test(rest[0] ?? '');
        if (on === this.busy) return;
        this.busy = on;
        if (on) { this.busySince = Date.now(); bus.emit('ports:changed'); return; }
        // our own transmissions also make the channel busy: only signals heard while we were quiet count
        const secs = Math.round((Date.now() - this.busySince) / 1000);
        if (!this.current && !this.outgoing && !this.heldBy && secs >= 1) this.note(`signal on the frequency for ${secs} s`);
        else bus.emit('ports:changed');
        return;
      }
      case 'CQFRAME': this.note(`CQ from ${rest.join(' ')}`, true); return;
      case 'PENDING': if (!this.outgoing) { this.pendingUntil = Date.now() + 30_000; this.note('a station is calling (connect request heard)', true); } return;
      case 'CANCELPENDING': this.pendingUntil = 0; if (!this.current && !this.outgoing) this.note('the call did not complete'); return;
      case 'SN': this.sn = rest[0] ?? ''; return;
      case 'PTT': { const on = /^(ON|TRUE)$/i.test(rest[0] ?? ''); this.emit('ptt', on); void this.key(on); return; }
      case 'VERSION': this.version = rest.join(' '); bus.emit('ports:changed'); return;
      case 'BITRATE': this.lastInfo = rest.join(' '); return;
      case 'MISSING': this.note(line, false); bus.error('vara', `${this.name}: VARA reports ${line} (its sound card driver stopped; restart that PC)`); return;
      case 'WRONG': bus.warn('vara', `${this.name}: VARA refused a command`); return;
      default: return; // OK, IAMALIVE, PENDING, CANCELPENDING, SN, REGISTERED, LINK ..., ENCRYPTION ...
    }
  }

  /** CONNECTED <source> <destination> [VIA d1 d2] [bandwidth] */
  protected onConnected(args: string[]) {
    const [src = '', dst = '', ...more] = args.map(a => a.toUpperCase());
    const via: string[] = [];
    if (more[0] === 'VIA') for (const d of more.slice(1)) if (/\d/.test(d) && !/^(NARROW|WIDE|\d+)$/.test(d)) via.push(d);
    this.buffer = 0;
    this.pendingUntil = 0;
    if (this.outgoing) {
      const o = this.outgoing;
      this.outgoing = null;
      clearTimeout(o.timer);
      const ch = new VaraChannel(this, o.target, true);
      this.current = ch;
      this.note(`connected to ${o.target}${via.length ? ' via ' + via.join(',') : ''}${more.length ? ' (' + more.filter(x => !via.includes(x) && x !== 'VIA').join(' ') + ')' : ''}`, true);
      bus.emit('ports:changed');
      this.checkActive();
      o.resolve(ch);
      return;
    }
    if (this.current) { bus.warn(this.tag, `${this.name}: CONNECTED while a session is up; ignored`); return; }
    if (this.heldBy) {
      // got in before LISTEN OFF took effect: the radio is busy with another port
      this.note(`${src} connected while this port may not take calls (${this.holdText}): dropped`, true);
      this.send('ABORT');
      return;
    }
    const ch = new VaraChannel(this, src, false);
    this.current = ch;
    this.note(`${src} connected to ${dst}${via.length ? ' via ' + via.join(',') : ''}`, true);
    bus.emit('ports:changed');
    this.checkActive();
    this.emit('incoming', { ch, to: dst, via } as VaraIncoming);
  }

  /** The session is over, or our call was not answered. */
  protected onDisconnected() {
    this.buffer = 0;
    if (this.outgoing) {
      const o = this.outgoing;
      this.outgoing = null;
      clearTimeout(o.timer);
      o.reject(new Error('no answer'));
      this.note(`no answer from ${o.target}`, true);
    }
    const ch = this.current;
    this.current = null;
    if (ch) { this.note(`${ch.call} disconnected${this.sn ? ` (last S/N ${this.sn} dB)` : ''}`, true); ch.gone('disconnected'); }
    this.sn = '';
    bus.emit('ports:changed');
    this.checkActive();
  }

  /** The modem itself is gone: end what was going on. */
  protected fail(why: string) {
    if (this.outgoing) { const o = this.outgoing; this.outgoing = null; clearTimeout(o.timer); o.reject(new Error(why)); }
    const ch = this.current;
    this.current = null;
    ch?.gone(why);
    this.checkActive();
  }

  /** Call a station: resolves with the session once VARA says CONNECTED. One session at a time. */
  connect(from: string, target: string, digis: string[] = [], timeoutMs = 120_000): Promise<VaraChannel> {
    if (!this.up) return Promise.reject(new Error(`${this.label} on port ${this.name} is not running`));
    if (this.current || this.outgoing) return Promise.reject(new Error(`port ${this.name} is in use (${this.label} carries one session at a time)`));
    if (this.holds.has('session')) return Promise.reject(new Error(`the radio is in use by port ${this.holds.get('session')}; try again when it is free`));
    if (this.heldBy) return Promise.reject(new Error(`${this.holdText}; try again later`));
    const bad = this.digiProblem(digis);
    if (bad) return Promise.reject(new Error(bad));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.outgoing?.timer !== timer) return;
        this.outgoing = null;
        this.send('ABORT');
        this.checkActive();
        reject(new Error('no answer'));
      }, timeoutMs);
      this.outgoing = { target, resolve, reject, timer };
      this.checkActive();
      this.note(`calling ${target}${digis.length ? ' via ' + digis.join(',') : ''}`);
      this.send(this.connectCmd(from, target, digis));
    });
  }

  /** Why this path cannot be used; '' = it can. */
  protected digiProblem(digis: string[]): string {
    if (digis.length && this.cfg.varaMode !== 'fm') return 'only VARA FM can go via digipeaters';
    // (Mercury, Data2G, VARA HF and SAT: none)
    if (digis.length > 2) return 'VARA FM takes at most two digipeaters';
    return '';
  }

  /** The command that calls a station. */
  protected connectCmd(from: string, target: string, digis: string[]) {
    return `CONNECT ${from} ${target}${digis.length ? ' VIA ' + digis.join(' ') : ''}`;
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
