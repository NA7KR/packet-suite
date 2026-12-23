/**
 * File Name pk232.ts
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
 * Purpose : A PK-232 as a Pactor port.
 *
 * An AEA / Timewave PK-232MBX (firmware 7.x) as a Pactor I port.
 *
 * The PK-232 is a hardware modem on a serial port; on the radio's computer a small relay
 * (scripts/radio-pc/PK232-Relay.ps1) passes that serial port to a TCP port the node connects to.
 * The node puts the PK-232 into AEA host mode and runs it like BPQ's AEA driver does:
 *   frames:  SOH (0x01) <header> <body> ETB (0x17); DLE (0x10) goes before any SOH, ETB or DLE in it.
 *   header:  high nibble = kind, low nibble = stream (0 = the Pactor link, 15 = the TNC itself).
 *     host → PK-232:  'O' + command (e.g. OGG poll, OPt Pactor standby, OMf<call> Pactor call, ODI
 *                     disconnect, OAG changeover, OOP status), '@' + PG<call> = Pactor call out,
 *                     0x20 + data for the link.
 *     PK-232 → host:  0x4n command reply / status, 0x3n received data, 0x5n link message
 *                     ("CONNECTED to ...", "DISCONNECTED", "Timeout"), 0x5F XX 00 = data taken,
 *                     '/' (0x2F) + data = our data sent and acknowledged over the air.
 * With HPOLL ON the PK-232 only speaks when polled (OGG), so one thing is outstanding at a time.
 * Pactor is half duplex: only the sending station (ISS) sends; when our data is all acknowledged
 * the node sends the PTOVER character (Ctrl-Z, in CONV mode) to hand the link over, and OAG asks
 * for it back when we have something to send while receiving.
 * The PK-232 keys the radio itself (its PTT line), so no PTT is set on this port.
 */
import net from 'node:net';
import { VaraPort } from './vara';
import type { ChannelKind } from '../channel';
import { bus } from '../bus';

const SOH = 0x01, ETB = 0x17, DLE = 0x10;
/** what the OP status reply's state digit means */
const STATES = ['STANDBY', 'PHASING', 'CHANGEOVER', 'IDLE', 'TRAFFIC', 'ERROR', 'REQUEST', '?'];
/** terminal-mode set-up before host mode (as BPQ's AEA driver) */
const INIT = ['EXPERT ON', 'PTHUFF 0', 'PT200 ON', 'WIDESHFT OFF', 'ARQT 30', 'XMITOK ON', 'XFLOW OFF', 'RXREV OFF', 'FLOW OFF',
  'AWLEN 8', 'AUTOBAUD OFF', '8BITCONV ON', 'ALFPAC OFF', 'ALFDISP OFF', 'ACRRTTY 0', 'HPOLL ON', 'EAS ON', 'CONMODE TRANS', 'PTOVER $1A'];

/** Pack a host-mode message: SOH, the bytes with DLE before special ones, ETB. */
export function aeaFrame(body: Buffer | string): Buffer {
  const b = typeof body === 'string' ? Buffer.from(body, 'latin1') : body;
  const out = [SOH];
  for (const c of b) { if (c === SOH || c === ETB || c === DLE) out.push(DLE); out.push(c); }
  out.push(ETB);
  return Buffer.from(out);
}

/** Something to send, and what has to come back before the next may go. */
type Item = { frame: Buffer; wait: 'reply' | 'ack' | 'none'; what: string };

/**
 * A VARA port in its sessions and radio sharing, but with one serial connection for everything and the PK-232's own
 * language.
 */
export class Pk232Port extends VaraPort {
  override readonly channelKind: ChannelKind = 'pactor';
  protected override label = 'PK-232';
  protected override tag = 'pk232';
  protected override defaultPort = 8232;
  /** Pactor state from the OP status reply: STANDBY, TRAFFIC, IDLE ... */
  state = '';
  /** we are the sending station (ISS) */
  sender = false;
  private sock: net.Socket | null = null;
  private hostMode = false;
  private text = '';
  private frameBuf: number[] | null = null;
  private esc = false;
  private queue: Item[] = [];
  private outstanding: { what: string; wait: Item['wait']; since: number } | null = null;
  private tick: NodeJS.Timeout | null = null;
  private lastRx = 0;
  private lastPoll = 0;
  private lastStatus = 0;
  private lastOver = 0;
  private txQueue: Buffer[] = [];
  private txed = 0;
  private acked = 0;
  private needOver = false;

  /** The call Pactor answers to. */
  private get pactorCall() { return (this.cfg.pactorCall || this.myCalls[0] || '').toUpperCase(); }

  /** Hang up and close. */
  override stop() {
    if (this.tick) { clearInterval(this.tick); this.tick = null; }
    // leave the PK-232 in terminal mode for whoever uses it next
    if (this.sock && this.hostMode && !this.sock.destroyed) this.sock.write(aeaFrame('OHON'));
    super.stop();
  }

  /** Connect to the relay on the radio's computer. After a drop it is tried again in 30 s. */
  protected override open() {
    if (this.stopped) return;
    const s = net.connect({ host: this.host, port: this.cmdPort });
    this.sock = s; this.cmd = s; this.data = s;
    this.hostMode = false; this.text = ''; this.frameBuf = null; this.queue = []; this.outstanding = null;
    s.setNoDelay(true);
    s.on('connect', () => { void this.init(s); });
    s.on('data', d => this.onBytes(d));
    const down = (why: string) => {
      if (this.sock !== s) return;
      this.sock = null; this.cmd = null; this.data = null;
      if (this.tick) { clearInterval(this.tick); this.tick = null; }
      s.destroy();
      this.hostMode = false;
      if (this.stopped) { this.up = false; return; }
      if (this.up) bus.warn(this.tag, `${this.name}: lost the PK-232 (${why}); retrying`);
      else bus.warn(this.tag, `${this.name}: cannot reach the PK-232 at ${this.host}:${this.cmdPort} (${why}); retrying every 30 s`);
      this.up = false;
      this.fail(`the PK-232 went away (${why})`);
      bus.emit('ports:changed');
      this.retry = setTimeout(() => this.open(), 30_000);
    };
    s.on('error', e => down((e as NodeJS.ErrnoException).code ?? e.message));
    s.on('close', () => down('closed'));
  }

  /** Bytes to this connection. `s` is passed along because init() may outlive its own connection. */
  private raw(s: net.Socket, b: Buffer | string) { if (!s.destroyed) s.write(b); }

  /** Wait until the terminal-mode text matches; false after `ms`, or when the connection was replaced. */
  private async waitText(s: net.Socket, re: RegExp, ms: number) {
    const end = Date.now() + ms;
    while (Date.now() < end && this.sock === s) {
      if (re.test(this.text)) return true;
      await new Promise(r => setTimeout(r, 50));
    }
    return re.test(this.text);
  }

  /** Find the PK-232 at its cmd: prompt (bringing it out of host mode if needed), set it up, enter host mode. */
  private async init(s: net.Socket) {
    let found = false;
    for (let i = 0; i < 3 && this.sock === s && !found; i++) {
      this.text = '';
      this.raw(s, '*');                     // sets the speed if it is waiting to autobaud
      await new Promise(r => setTimeout(r, 300));
      this.raw(s, '\r');
      if ((found = await this.waitText(s, /cmd:/, 2000))) break;
      this.raw(s, aeaFrame('OHON'));        // still in host mode from last time: HOST N
      await new Promise(r => setTimeout(r, 1500));
      this.text = '';
      this.raw(s, '\x11\x18\x03\r');
      found = await this.waitText(s, /cmd:/, 2000);
    }
    if (this.sock !== s) return;
    if (!found) { bus.warn(this.tag, `${this.name}: no cmd: prompt from the PK-232 (is it on, and the relay at the right speed?)`); s.destroy(); return; }
    for (const line of [...INIT, `MYCALL ${this.pactorCall}`]) {
      this.text = '';
      this.raw(s, line + '\r');
      await this.waitText(s, /cmd:/, 1500);
      if (this.sock !== s) return;
    }
    this.raw(s, '\x11\x18\x03HOST Y\r');
    await new Promise(r => setTimeout(r, 500));
    if (this.sock !== s) return;
    this.hostMode = true;
    this.lastRx = Date.now();
    this.up = true;
    bus.info(this.tag, `${this.name}: PK-232 in host mode at ${this.host}:${this.cmdPort} (Pactor call ${this.pactorCall})`);
    this.version = 'PK-232MBX';
    this.hello();
    this.tick = setInterval(() => this.pump(), 200);
    bus.emit('ports:changed');
    this.emit('up');
  }

  /** Set the Pactor call, pass all bytes unchanged, and go into standby if we answer calls. */
  protected override hello() {
    this.send(`OMf${this.pactorCall}`);
    this.send('OCETRANS');
    this.send(this.listenCmd(this.listening));
  }

  /** Pactor standby (answers calls) or packet mode (doesn't) */
  protected override listenCmd(on: boolean) { return on ? 'OPt' : 'OPA'; }

  /** Why this path cannot be used; '' = it can. */
  protected override digiProblem(digis: string[]): string { return digis.length ? 'Pactor cannot go via digipeaters' : ''; }

  /** The Pactor call. Its from-call was set by hello(). */
  protected override connectCmd(_from: string, target: string) { return `@PG${target}`; }

  /** commands from the shared code (DISCONNECT / ABORT) and our own host-mode commands */
  protected override send(line: string) {
    if (line === 'DISCONNECT' || line === 'ABORT') line = 'ODI';
    if (line === 'VERSION') return;
    this.queue.push({ frame: aeaFrame(line), wait: 'reply', what: line });
    this.pump();
  }

  /** Queue data in blocks of 100 bytes; pump() sends them when it is our turn. */
  override sendData(b: Buffer) {
    for (let i = 0; i < b.length; i += 100) this.txQueue.push(b.subarray(i, i + 100));
    this.needOver = true;
    this.pump();
  }

  /** Bytes the other station has not acknowledged yet. */
  override dataQueued() { return this.txQueue.reduce((n, b) => n + b.length, 0) + Math.max(0, this.txed - this.acked); }

  /** Send the next thing: a queued command, link data, a status query, or a poll. One at a time. */
  private pump() {
    const s = this.sock;
    if (!s || !this.hostMode || s.destroyed) return;
    const now = Date.now();
    if (now - this.lastRx > 20_000) { bus.warn(this.tag, `${this.name}: no answer from the PK-232 for 20 s; starting again`); s.destroy(); return; }
    if (this.outstanding) {
      if (now - this.outstanding.since < 3000) return;
      this.outstanding = null;  // no answer: carry on
    }
    const go = (it: Item) => { this.txFrames++; s.write(it.frame); this.outstanding = it.wait === 'none' ? null : { what: it.what, wait: it.wait, since: now }; };
    const item = this.queue.shift();
    if (item) return go(item);
    if (this.current) {
      if (now - this.lastStatus > 2000) { this.lastStatus = now; return go({ frame: aeaFrame('OOP'), wait: 'reply', what: 'OOP' }); }
      if (this.txQueue.length) {
        if (!this.sender) {
          // receiving: ask for the link (at most every 10 s)
          if (now - this.lastOver > 10_000) { this.lastOver = now; return go({ frame: aeaFrame('OAG'), wait: 'reply', what: 'OAG' }); }
        } else if (this.txed - this.acked <= 200) {
          const part = this.txQueue.shift()!;
          this.txed += part.length;
          return go({ frame: aeaFrame(Buffer.concat([Buffer.from([0x20]), part])), wait: 'ack', what: 'data' });
        }
      } else if (this.needOver && this.sender && this.acked >= this.txed && this.txed > 0) {
        // all sent and acknowledged: hand the link over (PTOVER Ctrl-Z works in CONV mode)
        this.needOver = false;
        this.queue.push({ frame: aeaFrame('OCECONV'), wait: 'reply', what: 'OCECONV' },
          { frame: aeaFrame(Buffer.from([0x20, 0x1a])), wait: 'ack', what: 'over' },
          { frame: aeaFrame('OCETRANS'), wait: 'reply', what: 'OCETRANS' });
        return go(this.queue.shift()!);
      }
    }
    if (now - this.lastPoll > 300) { this.lastPoll = now; go({ frame: aeaFrame('OGG'), wait: 'reply', what: 'OGG' }); }
  }

  protected override onDataBytes(_d: Buffer) { /* everything comes through onBytes */ }

  /** Text while setting up, afterwards host-mode frames. Bytes between frames are thrown away. */
  private onBytes(d: Buffer) {
    if (!this.hostMode) { this.text = (this.text + d.toString('latin1')).slice(-2000); return; }
    for (const c of d) {
      if (this.frameBuf === null) { if (c === SOH) { this.frameBuf = []; this.esc = false; } continue; }
      if (this.esc) { this.frameBuf.push(c); this.esc = false; continue; }
      if (c === DLE) { this.esc = true; continue; }
      if (c === SOH) { this.frameBuf = []; continue; }
      if (c === ETB) { const f = Buffer.from(this.frameBuf); this.frameBuf = null; if (f.length) this.onFrame(f); continue; }
      this.frameBuf.push(c);
    }
  }

  /** One host-mode frame. It also decides whether the PK-232 has answered what we sent last. */
  private onFrame(f: Buffer) {
    this.lastRx = Date.now();
    this.rxFrames++;
    const head = f[0], kind = head >> 4, stream = head & 15, body = f.subarray(1);
    // a command's answer is a 0x4n frame; anything at all answers a poll
    const done = (wait: Item['wait']) => {
      const o = this.outstanding;
      if (!o || o.wait !== wait) return;
      if (wait === 'reply' && kind !== 4 && o.what !== 'OGG') return;
      this.outstanding = null;
    };
    if (head === 0x2f) {                                          // our data, sent and acknowledged
      this.acked += body.length;
      done('reply');
    } else if (kind === 3) {                                      // received data
      if (stream === 0 && this.current) this.current.rx(Buffer.from(body));
      else this.rxErrors++;
      done('reply');
    } else if (kind === 4) {                                      // command reply / status
      const what = this.outstanding?.what ?? '';
      if (what === 'OOP' && f.length >= 7) {
        const st = STATES[f[5] - 0x30] ?? '?';
        const snd = f[6] === 0x53;                                 // 'S'
        if (st !== this.state || snd !== this.sender) { this.state = st; this.sender = snd; this.lastInfo = `${st}${this.current ? (snd ? ', sending' : ', receiving') : ''}`; bus.emit('ports:changed'); }
      }
      done('reply');
    } else if (kind === 5 && stream === 15) {                     // the PK-232 has taken our data
      done('ack');
      done('reply');
    } else if (kind === 5) {                                      // link message
      done('reply');
      this.onLink(body.toString('latin1').replace(/[\r\n]+/g, ' ').trim());
    } else {
      done('reply');
    }
    this.pump();
  }

  /** A link message in words: connected, disconnected, or a note for the activity list. */
  private onLink(text: string) {
    const m = /NNECTED to\s+(\S+)/i.exec(text);
    if (m && !/DISCONNECTED/i.test(text)) {
      const call = m[1].toUpperCase().replace(/[^A-Z0-9/-].*$/, '');
      this.txed = 0; this.acked = 0; this.needOver = false; this.txQueue = [];
      // the caller starts as the sender
      this.sender = !!this.outgoing;
      this.state = 'TRAFFIC';
      if (!this.outgoing && !this.listening && !this.heldBy) {
        this.note(`${call} connected while this port does not take calls: dropped`, true);
        this.send('ODI');
        return;
      }
      return this.onConnected(this.outgoing ? [call] : [call, this.pactorCall]);
    }
    if (/DISCONNECTED|Timeout/i.test(text)) {
      if (!this.current && !this.outgoing) return;                // e.g. the answer to going into standby
      this.txQueue = []; this.txed = 0; this.acked = 0; this.needOver = false;
      this.onDisconnected();
      this.state = 'STANDBY';
      this.lastInfo = '';
      // clear what is left in the PK-232, then back to standby (or packet mode)
      this.send('OTC');
      this.send(this.listenCmd(this.listening));
      return;
    }
    if (text) this.note(text.toLowerCase());
  }

  /** Also shows the Pactor state and who is sending. */
  override detail() {
    return super.detail() + (this.current && this.state ? ` · ${this.state}${this.sender ? ' (sending)' : ' (receiving)'}` : '');
  }
}
