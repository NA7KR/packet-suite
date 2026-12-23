/**
 * File Name ardop.ts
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
 * Purpose : ARDOP (ardopcf) as a node port.
 *
 * ARDOP (ardopcf, the free sound-card modem used by Winlink and BPQ) as a node port.
 *
 * Like VARA it carries one connected (ARQ) session at a time, and the node talks to it over
 * two TCP ports (ardopcf's src/common/TCPHostInterface.c):
 *   command port (8515): CR-terminated text. INITIALIZE first, then MYCALL, MYAUX, PROTOCOLMODE ARQ,
 *     ARQBW 500MAX, LISTEN TRUE|FALSE, ARQCALL <call> <repeats>, DISCONNECT, ABORT. ardopcf sends
 *     NEWSTATE <state>, PTT TRUE|FALSE, BUSY TRUE|FALSE, BUFFER n, TARGET <call>, CONNECTED <call> <bw>,
 *     DISCONNECTED, PENDING / CANCELPENDING, PING a>b sn q, STATUS ..., FAULT ...
 *   data port (command port + 1): host → ardopcf is <2-byte big-endian length><data>; ardopcf → host is
 *     <2-byte length><3-byte tag ARQ|FEC|IDF|ERR><data>, the length counting the tag.
 * ardopcf can key the radio itself (-p / -c on its command line); otherwise the node keys it on PTT TRUE.
 */
import { VaraPort } from './vara';
import type { ChannelKind } from '../channel';
import { bus } from '../bus';

/**
 * A VARA port with ardopcf's own words for the same things. Only what differs is here; sessions, holding and keying
 * are in vara.ts.
 */
export class ArdopPort extends VaraPort {
  override readonly channelKind: ChannelKind = 'ardop';
  protected override label = 'ARDOP';
  protected override tag = 'ardop';
  protected override defaultPort = 8515;
  private rxBuf = Buffer.alloc(0);
  /** the call an incoming request is for (TARGET comes before CONNECTED) */
  private target = '';
  /** ardopcf's protocol state: DISC, ISS (sending), IRS (receiving), IDLE ... */
  state = '';

  /**
   * ardopcf forgets everything at INITIALIZE, so the calls, bandwidth and time-out are sent again on every
   * connection. LISTEN comes last.
   */
  protected override hello() {
    const [mine, ...aux] = this.myCalls;
    this.send('INITIALIZE');
    this.send('VERSION');
    if (mine) this.send(`MYCALL ${mine}`);
    if (aux.length) this.send(`MYAUX ${aux.join(',')}`);
    this.send('PROTOCOLMODE ARQ');
    this.send(`ARQBW ${this.cfg.bandwidth || 500}MAX`);
    this.send(`ARQTIMEOUT ${this.cfg.arqTimeout || 120}`);
    this.send(this.listenCmd(this.listening));
  }

  /** Answer calls or not. */
  protected override listenCmd(on: boolean) { return `LISTEN ${on ? 'TRUE' : 'FALSE'}`; }

  /** Why this path cannot be used; '' = it can. */
  protected override digiProblem(digis: string[]): string { return digis.length ? 'ARDOP cannot go via digipeaters' : ''; }

  /** The command that calls a station. The from-call is always MYCALL. */
  protected override connectCmd(_from: string, target: string) { return `ARQCALL ${target} ${this.cfg.arqRepeats || 10}`; }

  /** To the data port. */
  override sendData(b: Buffer) {
    // frames of up to 2000 bytes, each with its length in front
    for (let i = 0; i < b.length; i += 2000) {
      const part = b.subarray(i, i + 2000);
      const head = Buffer.alloc(2);
      head.writeUInt16BE(part.length);
      super.sendData(Buffer.concat([head, part]));
    }
  }

  /** From the data port: take whole blocks out of the stream. Only ARQ blocks belong to the session. */
  protected override onDataBytes(d: Buffer) {
    this.rxBuf = Buffer.concat([this.rxBuf, d]);
    while (this.rxBuf.length >= 2) {
      const len = this.rxBuf.readUInt16BE(0);
      if (this.rxBuf.length < 2 + len) return;
      const tag = this.rxBuf.subarray(2, 5).toString('latin1');
      const body = this.rxBuf.subarray(5, 2 + len);
      this.rxBuf = this.rxBuf.subarray(2 + len);
      this.rxFrames++;
      if (tag === 'ARQ') { if (this.current) this.current.rx(Buffer.from(body)); else this.rxErrors++; }
      else if (tag === 'IDF') this.note(`station ID heard: ${body.toString('latin1').replace(/[\r\n]+/g, ' ').trim()}`);
      else if (tag === 'FEC') this.note(`FEC broadcast heard (${body.length} bytes)`);
      else this.rxErrors++;
    }
  }

  /** One line from the command port. What VARA has too is left to vara.ts. */
  protected override onLine(line: string) {
    const [word, ...rest] = line.split(/\s+/);
    switch (word.toUpperCase()) {
      case 'NEWSTATE': this.state = rest[0] ?? ''; this.lastInfo = this.state; bus.emit('ports:changed'); return;
      case 'TARGET': this.target = (rest[0] ?? '').toUpperCase(); return;
      case 'CONNECTED': {
        // CONNECTED <their call> <bandwidth>
        const them = (rest[0] ?? '').toUpperCase();
        const to = this.target || this.myCalls[0] || '';
        this.target = '';
        return this.onConnected([them, to, ...(rest[1] ? [`${rest[1]} Hz`] : [])]);
      }
      case 'DISCONNECTED': this.target = ''; return this.onDisconnected();
      case 'PING': this.note(`ping ${rest[0] ?? ''}${rest[1] ? ` (S/N ${rest[1]} dB, quality ${rest[2] ?? '?'})` : ''}`); return;
      case 'PINGACK': this.note(`ping answered (S/N ${rest[0] ?? '?'} dB, quality ${rest[1] ?? '?'})`); this.sn = rest[0] ?? ''; return;
      case 'REJECTEDBW': this.note(`${rest[0] ?? 'a station'} called but its bandwidth does not fit ours`, true); return;
      case 'REJECTEDBUSY': this.note(`${rest[0] ?? 'a station'} called while the channel was busy: refused`, true); return;
      case 'STATUS': {
        const text = rest.join(' ');
        // an ARQCALL that got no answer: ardopcf gives up after its repeats
        if (/CONNECT TO .* FAILED|END ARQ CALL/i.test(text) && this.outgoing && !this.current) return this.onDisconnected();
        this.note(text.toLowerCase());
        return;
      }
      case 'FAULT': bus.warn(this.tag, `${this.name}: ardopcf says ${line}`); return;
      case 'VERSION': this.version = rest.join(' '); bus.emit('ports:changed'); return;
      default: return super.onLine(line); // BUFFER, BUSY, PTT, PENDING, CANCELPENDING; command replies ("MYCALL now ...") are ignored
    }
  }

  /** Also shows ardopcf's state. */
  override detail() {
    return super.detail() + (this.state && this.state !== 'DISC' ? ` · ${this.state}` : '');
  }
}
