/**
 * File Name kiss.ts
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
 * Purpose : KISS connections, with one port shared by the sessions that use it.
 *
 * KISS TNC connections (serial TNC, or Direwolf/SoundModem's KISS TCP port)
 * with the AX.25 link layer in the app.
 *
 * One KissPort per TNC is shared by every session that uses it, so a Monitor
 * tab and connected sessions can run on the same TNC at the same time.
 */
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { Ax25Link, decodeFrame, frameToText, kissEncode, KissDecoder, callText } from './ax25';
import { serialModule, Transport } from './transports';
import type { PacketFec, PacketSpeed } from './soundmodem';
import { AprsStation, type AprsOptions } from './aprs';

/** Which TNC, and how to reach it. The same spec means the same shared port. */
export interface KissLinkSpec {
  /** soundcard: DigiStation's own modem, on the sound card and radio set in Settings */
  link: 'tcp' | 'serial' | 'soundcard';
  /** soundcard: the speed, and the key-up delay before the first frame */
  speed?: PacketSpeed;
  txDelayMs?: number;
  /** soundcard: how frames are sent (all three are heard) */
  fec?: PacketFec;
  host?: string;
  port?: number;
  serialPath?: string;
  baud?: number;
  /** commands sent before KISS starts, for serial TNCs that boot in command mode */
  init?: string;
}

const keyOf = (s: KissLinkSpec) => (s.link === 'tcp' ? `tcp:${s.host}:${s.port}` : s.link === 'soundcard' ? `sound:${s.speed ?? '1200'}` : `serial:${s.serialPath}`);

/** DigiStation's own modem as a TNC: 'frame' (an AX.25 frame heard, Buffer), 'system' (text) */
export interface SoundLink extends EventEmitter { send(frame: Buffer): void; close(): void; describe: string }
let soundProvider: ((spec: KissLinkSpec) => SoundLink) | null = null;
/** the core gives the sound card modem (it owns the sound card and the radio) */
export function setSoundModemProvider(p: (spec: KissLinkSpec) => SoundLink) { soundProvider = p; }

/** Events: 'open', 'frame' ({port, frame: Buffer}), 'system' (text), 'close'. */
class KissPort extends EventEmitter {
  users = 0;
  isOpen = false;
  private sock: net.Socket | null = null;
  private serial: { write(b: Buffer): void; close(): void; isOpen: boolean } | null = null;
  private dec = new KissDecoder();
  private sound: SoundLink | null = null;
  private txDec = new KissDecoder();

  constructor(readonly spec: KissLinkSpec) { super(); this.setMaxListeners(50); }

  /** Opens the sound card modem, the TCP port or the serial port. */
  open() {
    const s = this.spec;
    const onData = (d: Buffer) => { for (const f of this.dec.push(d)) this.emit('frame', f); };
    const opened = (what: string) => { this.isOpen = true; this.emit('system', `KISS TNC ready (${what}).`); this.emit('open'); };
    if (s.link === 'soundcard') {
      try {
        if (!soundProvider) throw new Error('the sound card is not available');
        const m = soundProvider(s);
        this.sound = m;
        m.on('frame', (frame: Buffer) => this.emit('frame', { port: 0, frame }));
        m.on('system', (t: string) => this.emit('system', t));
        setImmediate(() => opened(m.describe));
      } catch (e) {
        this.emit('system', `DigiStation's sound card modem: ${(e as Error).message}`);
        setImmediate(() => this.emit('close'));
      }
      return;
    }
    if (s.link === 'tcp') {
      const host = s.host || '127.0.0.1', port = s.port || 8001;
      this.emit('system', `Connecting to KISS TNC at ${host}:${port} …`);
      const sock = net.connect({ host, port });
      this.sock = sock;
      sock.setNoDelay(true);
      sock.on('connect', () => opened(`${host}:${port}`));
      sock.on('data', onData);
      sock.on('error', e => this.emit('system', `KISS error: ${e.message}`));
      sock.on('close', () => { this.isOpen = false; this.sock = null; this.emit('close'); });
    } else {
      this.emit('system', `Opening KISS TNC on ${s.serialPath} at ${s.baud || 9600} baud …`);
      try {
        const SP = serialModule();
        const p = new SP({ path: s.serialPath || '', baudRate: s.baud || 9600, autoOpen: false });
        this.serial = p;
        p.on('data', onData);
        p.on('error', (e: Error) => this.emit('system', `Serial error: ${e.message}`));
        p.on('close', () => { this.isOpen = false; this.serial = null; this.emit('close'); });
        p.open(err => {
          if (err) { this.emit('system', `Can't open ${s.serialPath}: ${err.message}`); this.serial = null; this.emit('close'); return; }
          const init = (s.init || '').trim();
          if (!init) { opened(s.serialPath || ''); return; }
          // Put a command-mode TNC into KISS first, then give it a moment to switch.
          p.write(Buffer.from(init.split(/\r?\n/).join('\r') + '\r', 'latin1'));
          setTimeout(() => opened(`${s.serialPath}, after init`), 1500);
        });
      } catch (e) {
        this.emit('system', `Serial support unavailable: ${(e as Error).message}`);
        this.emit('close');
      }
    }
  }

  /** Sends a KISS frame; the built-in modem gets the frame inside it. */
  write(kissFrame: Buffer) {
    if (this.sound) { for (const f of this.txDec.push(kissFrame)) this.sound.send(f.frame); return; }
    if (this.sock) this.sock.write(kissFrame);
    else if (this.serial?.isOpen) this.serial.write(kissFrame);
  }

  /** Closes the TNC; 'close' tells every session on it. */
  close() {
    if (this.sound) { this.sound.close(); this.sound = null; this.isOpen = false; this.emit('close'); return; }
    this.sock?.end();
    if (this.serial?.isOpen) this.serial.close();
  }
}

const ports = new Map<string, KissPort>();

/** The port for this TNC, opened when nobody has it yet. Each call needs one release. */
function acquire(spec: KissLinkSpec): KissPort {
  const key = keyOf(spec);
  let p = ports.get(key);
  if (!p) {
    p = new KissPort(spec);
    ports.set(key, p);
    p.once('close', () => { if (ports.get(key) === p) ports.delete(key); });
    p.open();
  }
  p.users++;
  return p;
}

/** One user less; the last one closes the port. */
function release(p: KissPort) {
  if (--p.users <= 0) {
    for (const [k, v] of ports) if (v === p) ports.delete(k);
    p.close();
  }
}

/** One session on a TNC: a link to a station, a monitor (no target) or APRS. */
export interface KissSessionOptions extends KissLinkSpec {
  kissPort: number;
  mycall: string;
  /** station to connect to; omitted for a monitor */
  target?: string;
  via?: string[];
  paclen?: number;
  window?: number;
  monitor?: boolean;
  /** APRS: decode what is heard, send messages and beacons (a monitor that can send) */
  aprs?: AprsOptions;
}

/** A Transport for Session: a connected AX.25 session (or a monitor) over a shared KISS TNC. */
export class KissTransport extends EventEmitter implements Transport {
  private port: KissPort | null = null;
  private link: Ax25Link | null = null;
  private aprs: AprsStation | null = null;
  private released = false;

  constructor(private o: KissSessionOptions) { super(); }

  /** Takes the shared port, and starts when it is ready. */
  open() {
    let p: KissPort;
    try {
      p = acquire(this.o);
    } catch (e) {
      this.emit('system', (e as Error).message);
      this.emit('close');
      return;
    }
    this.port = p;
    this.released = false;
    p.on('system', this.onSystem);
    p.on('frame', this.onFrame);
    p.on('close', this.onPortClose);
    if (p.isOpen) this.start(); else p.once('open', () => this.start());
  }

  private onSystem = (m: string) => this.emit('system', m);
  private onPortClose = () => { this.link = null; this.detach(); this.emit('close'); };

  private onFrame = ({ port, frame }: { port: number; frame: Buffer }) => {
    if (port !== (this.o.kissPort ?? 0)) return;
    const f = decodeFrame(frame);
    if (!f) return;
    if (this.aprs) { this.aprs.heard(f); return; }
    if (this.o.monitor) { this.emit('data', Buffer.from(frameToText(f) + '\r', 'latin1')); return; }
    if (this.link && this.link.accepts(f)) this.link.receive(f);
  };

  /** Starts what this session is: APRS, a monitor, or an AX.25 link. */
  private start() {
    const o = this.o;
    if (o.aprs) {
      const port = o.kissPort ?? 0;
      this.aprs = new AprsStation(o.mycall, o.aprs, b => this.port?.write(kissEncode(b, port)), (line, kind) => {
        if (kind === 'info') this.emit('system', line);
        else this.emit('data', Buffer.from((kind === 'mine' ? '» ' : '') + line + '\r', 'latin1'));
      });
      this.emit('system', `APRS on KISS port ${port} as ${o.mycall}. ":CALL text" sends a message; /help for more.`);
      this.emit('open');
      this.aprs.start();
      return;
    }
    if (o.monitor) {
      this.emit('system', `Monitoring KISS port ${o.kissPort ?? 0}.`);
      this.emit('open');
      return;
    }
    let link: Ax25Link;
    try {
      link = new Ax25Link({ mycall: o.mycall, remote: o.target || '', digis: o.via, paclen: o.paclen, window: o.window });
    } catch (e) {
      this.emit('system', (e as Error).message);
      this.close();
      return;
    }
    this.link = link;
    link.on('frame', (b: Buffer) => this.port?.write(kissEncode(b, o.kissPort ?? 0)));
    link.on('data', (d: Buffer) => this.emit('data', d));
    link.on('status', (m: string) => this.emit('system', m));
    link.on('connected', () => { this.emit('system', `*** CONNECTED to ${callText(link.peer)}`); this.emit('open'); });
    link.on('disconnected', (why: string) => {
      this.emit('system', `*** DISCONNECTED: ${why}`);
      this.link = null;
      this.detach();
      this.emit('close');
    });
    const via = link.path.map(callText).join(',');
    this.emit('system', `Calling ${callText(link.peer)}${via ? ' via ' + via : ''} as ${callText(link.me)} …`);
    link.connect();
  }

  /** Gives the shared port back, once. */
  private detach() {
    if (!this.port || this.released) return;
    this.released = true;
    this.port.off('system', this.onSystem);
    this.port.off('frame', this.onFrame);
    this.port.off('close', this.onPortClose);
    release(this.port);
    this.port = null;
  }

  /** Typed text: APRS commands, or data for the link. A monitor sends nothing. */
  write(buf: Buffer) {
    if (this.aprs) { for (const l of buf.toString('latin1').split(/\r\n|\r|\n/)) this.aprs.command(l); return; }
    this.link?.write(buf);
  }

  /** Bytes not sent yet. */
  queued() { return this.link?.queued() ?? 0; }

  /** Disconnects the link first; its 'disconnected' ends the session. */
  close() {
    this.aprs?.stop(); this.aprs = null;
    if (this.link && this.link.state !== 'disconnected') { this.link.disconnect(); return; }
    this.detach();
    this.emit('close');
  }
}
