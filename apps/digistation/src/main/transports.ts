/**
 * File Name transports.ts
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
 * Purpose : The connections themselves: telnet, AGW and serial TNC.
 *
 * Connections: Telnet/TCP, AGWPE (Direwolf, SoundModem, AGW Packet Engine,
 * BPQ's AGW port) and serial TNCs in terminal mode.
 *
 * Every transport emits:
 *   'data'    Buffer       bytes for the terminal
 *   'system'  string       status line for the user
 *   'open'                 link is up
 *   'close'   string?      link is gone
 */
import { EventEmitter } from 'node:events';
import net from 'node:net';

/**
 * A way to reach a station or node. Events: 'open', 'data', 'system' (a line for the user) and 'close'. session.ts
 * uses only this, so a new kind of link needs no change to the terminal.
 */
export interface Transport extends EventEmitter {
  open(): void;
  write(buf: Buffer): void;
  /** bytes queued but not yet handed to the link */
  queued(): number;
  close(): void;
}

// ---------------------------------------------------------------- Telnet

const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
const OPT_ECHO = 1, OPT_SGA = 3, OPT_BINARY = 0;

/** Telnet, with its options. */
export class TelnetTransport extends EventEmitter implements Transport {
  private sock: net.Socket | null = null;
  private state = 0; // 0 data, 1 IAC, 2 option verb, 3 SB, 4 SB-IAC
  private verb = 0;

  constructor(private host: string, private port: number) { super(); }

  /** Connects. */
  open() {
    this.emit('system', `Connecting to ${this.host}:${this.port} …`);
    const s = net.connect({ host: this.host, port: this.port });
    this.sock = s;
    s.setNoDelay(true);
    s.setKeepAlive(true, 60_000);
    s.on('connect', () => { this.emit('system', 'Connected.'); this.emit('open'); });
    s.on('data', d => this.onData(d));
    s.on('error', e => this.emit('system', `Error: ${e.message}`));
    s.on('close', () => { this.sock = null; this.emit('close'); });
  }

  /** Takes the telnet commands out of the data. */
  private onData(d: Buffer) {
    const out: number[] = [];
    for (const b of d) {
      switch (this.state) {
        case 0:
          if (b === IAC) this.state = 1; else out.push(b);
          break;
        case 1:
          if (b === IAC) { out.push(IAC); this.state = 0; }
          else if (b === SB) this.state = 3;
          else if (b >= WILL && b <= DONT) { this.verb = b; this.state = 2; }
          else this.state = 0;
          break;
        case 2:
          this.negotiate(this.verb, b);
          this.state = 0;
          break;
        case 3:
          if (b === IAC) this.state = 4;
          break;
        case 4:
          this.state = b === SE ? 0 : 3;
          break;
      }
    }
    if (out.length) this.emit('data', Buffer.from(out));
  }

  /** Answers an option: echo, suppress go-ahead and binary, no others. */
  private negotiate(verb: number, opt: number) {
    let reply: number | null = null;
    if (verb === WILL) reply = opt === OPT_ECHO || opt === OPT_SGA || opt === OPT_BINARY ? DO : DONT;
    else if (verb === DO) reply = opt === OPT_SGA || opt === OPT_BINARY ? WILL : WONT;
    if (reply !== null) this.sock?.write(Buffer.from([IAC, reply, opt]));
  }

  /** Sends data; a byte 255 goes out twice, as telnet asks. */
  write(buf: Buffer) {
    if (!this.sock) return;
    const parts: number[] = [];
    for (const b of buf) { parts.push(b); if (b === IAC) parts.push(IAC); }
    this.sock.write(Buffer.from(parts));
  }

  /** Bytes not sent yet. */
  queued() { return this.sock?.writableLength ?? 0; }

  /** Ends the connection, by force after a second. */
  close() { this.sock?.end(); setTimeout(() => this.sock?.destroy(), 1000); }
}

// ---------------------------------------------------------------- AGWPE

/** One message of the AGW protocol. */
interface AgwFrame { port: number; kind: string; pid: number; from: string; to: string; data: Buffer }

/** A message with its 36-byte header. */
function agwFrame(kind: string, opts: { port?: number; pid?: number; from?: string; to?: string; data?: Buffer } = {}): Buffer {
  const data = opts.data ?? Buffer.alloc(0);
  const h = Buffer.alloc(36);
  h[0] = opts.port ?? 0;
  h[4] = kind.charCodeAt(0);
  h[6] = opts.pid ?? 0;
  h.write((opts.from ?? '').toUpperCase().slice(0, 9), 8, 'ascii');
  h.write((opts.to ?? '').toUpperCase().slice(0, 9), 18, 'ascii');
  h.writeUInt32LE(data.length, 28);
  return Buffer.concat([h, data]);
}

const cstr = (b: Buffer) => { const z = b.indexOf(0); return b.subarray(0, z < 0 ? b.length : z).toString('ascii').trim(); };

/** Where the AGW engine is, and who connects to whom. */
export interface AgwOptions {
  host: string;
  port: number;
  mycall: string;
  radioPort: number;
  /** omitted for monitor-only */
  target?: string;
  via?: string[];
  monitor?: boolean;
}

/** A packet connection, or a monitor, through an AGW engine (Direwolf, SoundModem, AGWPE). */
export class AgwTransport extends EventEmitter implements Transport {
  private sock: net.Socket | null = null;
  private rx: Buffer = Buffer.alloc(0);
  private connected = false;
  private queue: Buffer[] = [];
  private queuedBytes = 0;
  private outstanding = 0;
  private pollTimer: NodeJS.Timeout | null = null;
  private endTimer: NodeJS.Timeout | null = null;
  private readonly paclen = 236;
  private readonly window = 4;

  constructor(private o: AgwOptions) { super(); }

  /** Connects to the engine and signs on; the packet connection follows. */
  open() {
    const { host, port } = this.o;
    this.emit('system', `Connecting to AGW at ${host}:${port} …`);
    const s = net.connect({ host, port });
    this.sock = s;
    s.setNoDelay(true);
    s.on('connect', () => {
      this.send(agwFrame('R'));
      this.send(agwFrame('G'));
      if (this.o.monitor) {
        this.send(agwFrame('m'));
        this.emit('system', 'Monitoring all radio ports.');
        this.emit('open');
      } else {
        this.send(agwFrame('X', { from: this.o.mycall }));
      }
    });
    s.on('data', d => this.onData(d));
    s.on('error', e => this.emit('system', `AGW error: ${e.message}`));
    s.on('close', () => {
      this.sock = null;
      this.stopPoll();
      this.emit('close');
    });
  }

  /** Sends a message to the engine. */
  private send(b: Buffer) { this.sock?.write(b); }

  /** Cuts what comes in into messages. */
  private onData(d: Buffer) {
    this.rx = this.rx.length ? Buffer.concat([this.rx, d]) : d;
    while (this.rx.length >= 36) {
      const len = this.rx.readUInt32LE(28);
      if (this.rx.length < 36 + len) break;
      const f: AgwFrame = {
        port: this.rx[0], kind: String.fromCharCode(this.rx[4]), pid: this.rx[6],
        from: cstr(this.rx.subarray(8, 18)), to: cstr(this.rx.subarray(18, 28)),
        data: Buffer.from(this.rx.subarray(36, 36 + len)),
      };
      this.rx = this.rx.subarray(36 + len);
      this.handle(f);
    }
  }

  /** One message from the engine. */
  private handle(f: AgwFrame) {
    const { mycall, target, radioPort } = this.o;
    switch (f.kind) {
      case 'R':
        if (f.data.length >= 8) this.emit('system', `AGW engine version ${f.data.readUInt16LE(0)}.${f.data.readUInt16LE(4)}`);
        break;
      case 'G': {
        const txt = f.data.toString('latin1').replace(/\0.*$/s, '');
        const ports = txt.split(';').slice(1).filter(Boolean);
        if (ports.length) this.emit('system', 'Radio ports: ' + ports.map((p, i) => `${i}: ${p.trim()}`).join(' · '));
        break;
      }
      case 'X':
        if (f.data[0] === 1) {
          if (target) {
            this.emit('system', `Registered ${mycall}. Calling ${target}${this.o.via?.length ? ' via ' + this.o.via.join(',') : ''} on port ${radioPort} …`);
            this.connect();
          }
        } else {
          this.emit('system', `AGW refused to register ${mycall} (already in use by another program?)`);
        }
        break;
      case 'C':
        this.connected = true;
        this.outstanding = 0;
        this.emit('system', f.data.toString('latin1').replace(/[\r\n\0]+/g, ' ').trim());
        this.emit('open');
        this.pump();
        break;
      case 'D':
        this.emit('data', f.data);
        break;
      case 'd':
        this.connected = false;
        this.emit('system', f.data.toString('latin1').replace(/[\r\n\0]+/g, ' ').trim() || 'Disconnected.');
        this.queue = []; this.queuedBytes = 0;
        this.stopPoll();
        this.emit('close', 'link');
        break;
      case 'Y':
        if (f.data.length >= 4) { this.outstanding = f.data.readUInt32LE(0); this.pump(); }
        break;
      case 'U': case 'I': case 'S': case 'T':
        if (this.o.monitor) this.emit('data', Buffer.concat([f.data, Buffer.from('\r')]));
        break;
    }
  }

  /** Asks for the packet connection, directly or through digipeaters. */
  private connect() {
    const { mycall, target, radioPort } = this.o;
    const via = (this.o.via ?? []).filter(Boolean).slice(0, 7);
    if (!via.length) {
      this.send(agwFrame('C', { port: radioPort, from: mycall, to: target, pid: 0xf0 }));
    } else {
      const data = Buffer.alloc(1 + via.length * 10);
      data[0] = via.length;
      via.forEach((v, i) => data.write(v.toUpperCase().slice(0, 9), 1 + i * 10, 'ascii'));
      this.send(agwFrame('v', { port: radioPort, from: mycall, to: target, pid: 0xf0, data }));
    }
  }

  /** Queues data in pieces of one packet. */
  write(buf: Buffer) {
    if (this.o.monitor) return;
    for (let i = 0; i < buf.length; i += this.paclen) {
      const c = buf.subarray(i, i + this.paclen);
      this.queue.push(c);
      this.queuedBytes += c.length;
    }
    this.pump();
  }

  /** Hand frames to the engine while its outstanding count stays inside our window. */
  private pump() {
    if (!this.connected) return;
    const { mycall, target, radioPort } = this.o;
    while (this.queue.length && this.outstanding < this.window) {
      const c = this.queue.shift()!;
      this.queuedBytes -= c.length;
      this.send(agwFrame('D', { port: radioPort, from: mycall, to: target, pid: 0xf0, data: c }));
      this.outstanding++;
    }
    if (this.queue.length) this.startPoll(); else this.stopPoll();
  }

  /** Asks the engine every second how many frames are waiting. */
  private startPoll() {
    if (this.pollTimer) return;
    const { mycall, target, radioPort } = this.o;
    this.pollTimer = setInterval(() => this.send(agwFrame('Y', { port: radioPort, from: mycall, to: target })), 1000);
  }

  /** Stops asking. */
  private stopPoll() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  /** Bytes not handed to the engine yet. */
  queued() { return this.queuedBytes; }

  /** Disconnects from the station, then from the engine. */
  close() {
    const { mycall, target, radioPort } = this.o;
    if (this.endTimer) clearTimeout(this.endTimer);
    if (this.connected) {
      this.send(agwFrame('d', { port: radioPort, from: mycall, to: target }));
      // let the disconnect go out, then end the socket; unref so this never keeps the process alive
      this.endTimer = setTimeout(() => this.sock?.end(), 3000);
      this.endTimer.unref?.();
    } else {
      if (!this.o.monitor) this.send(agwFrame('x', { from: mycall }));
      this.sock?.end();
    }
  }
}

// ---------------------------------------------------------------- Serial

/** The serialport package's class. */
type SerialPortCtor = typeof import('serialport').SerialPort;
let SerialPortClass: SerialPortCtor | null = null;
/** The serialport package, loaded only when it is needed: it is native code. */
export function serialModule(): SerialPortCtor {
  if (!SerialPortClass) SerialPortClass = (require('serialport') as typeof import('serialport')).SerialPort;
  return SerialPortClass;
}

/** A plain serial port (a TNC in terminal mode). */
export class SerialTransport extends EventEmitter implements Transport {
  private port: InstanceType<SerialPortCtor> | null = null;

  constructor(private path: string, private baud: number, private rtscts: boolean) { super(); }

  /** Opens the port. */
  open() {
    this.emit('system', `Opening ${this.path} at ${this.baud} baud …`);
    try {
      const SP = serialModule();
      const p = new SP({ path: this.path, baudRate: this.baud, rtscts: this.rtscts, autoOpen: false });
      this.port = p;
      p.on('data', (d: Buffer) => this.emit('data', d));
      p.on('error', (e: Error) => this.emit('system', `Serial error: ${e.message}`));
      p.on('close', () => { this.port = null; this.emit('close'); });
      p.open(err => {
        if (err) { this.emit('system', `Can't open ${this.path}: ${err.message}`); this.port = null; this.emit('close'); return; }
        this.emit('system', `${this.path} open. You are talking to the TNC.`);
        this.emit('open');
      });
    } catch (e) {
      this.emit('system', `Serial support unavailable: ${(e as Error).message}`);
      this.emit('close');
    }
  }

  /** Sends data. */
  write(buf: Buffer) { this.port?.write(buf); }

  /** Bytes not sent yet. */
  queued() { return this.port?.writableLength ?? 0; }

  /** Closes the port. */
  close() { if (this.port?.isOpen) this.port.close(); }
}
