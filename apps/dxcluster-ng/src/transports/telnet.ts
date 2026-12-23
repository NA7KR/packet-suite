/**
 * File Name telnet.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Part of : Links
 * Purpose : Telnet in (users, other systems) and out (partners).
 *
 * Telnet: inbound users/BBSs (server) and outbound forwarding (client).
 */
import net from 'node:net';
import { Channel } from '../channel';
import { bus } from '../bus';

const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
const OPT_BINARY = 0, OPT_ECHO = 1, OPT_SGA = 3;

/**
 * A telnet link. Telnet's own commands (IAC ...) are answered and taken out here, so the session sees only text and
 * data.
 */
export class TelnetChannel extends Channel {
  private st = 0;
  private verb = 0;

  /** Outgoing links end lines with CR, as packet programs expect; incoming ones with CR LF, for telnet programs. */
  constructor(private sock: net.Socket, outgoing: boolean, call = '') {
    super(call, `telnet:${sock.remotePort ?? ''}`, 'telnet', outgoing ? '\r' : '\r\n', outgoing);
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 60_000);
    sock.on('data', d => this.onData(d));
    sock.on('error', e => bus.warn('telnet', `${this.call || sock.remoteAddress}: ${e.message}`));
    sock.on('close', () => this.ended('closed'));
  }

  /** The address of the other side. */
  get remote() { return `${this.sock.remoteAddress}:${this.sock.remotePort}`; }

  /**
   * Take telnet commands out of the data. `st`: 0 data, 1 after IAC, 2 the option byte, 3 inside a subnegotiation, 4
   * IAC inside one. Kept between calls, as a command can be split over two packets.
   */
  private onData(d: Buffer) {
    const out: number[] = [];
    for (const b of d) {
      switch (this.st) {
        case 0: if (b === IAC) this.st = 1; else out.push(b); break;
        case 1:
          if (b === IAC) { out.push(IAC); this.st = 0; }
          else if (b === SB) this.st = 3;
          else if (b >= WILL && b <= DONT) { this.verb = b; this.st = 2; }
          else this.st = 0;
          break;
        case 2: this.negotiate(this.verb, b); this.st = 0; break;
        case 3: if (b === IAC) this.st = 4; break;
        case 4: this.st = b === SE ? 0 : 3; break;
      }
    }
    if (out.length) this.feed(Buffer.from(out));
  }

  /** Answer an option offer. Only suppress-go-ahead, binary and echo are known; anything else is refused. */
  private negotiate(verb: number, opt: number) {
    let reply: number | null = null;
    if (verb === WILL) reply = opt === OPT_SGA || opt === OPT_BINARY ? DO : DONT;
    else if (verb === DO) reply = opt === OPT_SGA || opt === OPT_BINARY || opt === OPT_ECHO ? null : WONT;
    if (reply !== null) this.sock.write(Buffer.from([IAC, reply, opt]));
  }

  /** Send, with every 255 byte doubled so that it is not taken for a command. */
  protected sendRaw(b: Buffer) {
    if (this.sock.destroyed) return;
    if (b.includes(IAC)) {
      const parts: number[] = [];
      for (const x of b) { parts.push(x); if (x === IAC) parts.push(IAC); }
      b = Buffer.from(parts);
    }
    this.sock.write(b);
  }

  /** Server-side echo control: off while a password is typed. */
  echo(on: boolean) {
    if (this.outgoing || this.sock.destroyed) return;
    this.sock.write(Buffer.from([IAC, on ? WONT : WILL, OPT_ECHO]));
  }

  /** Bytes that still have to go out. */
  queued() { return this.sock.writableLength; }

  /** Close after what is written has gone out; cut off after 2 s if the other side does not answer. */
  disconnect() {
    if (this.sock.destroyed) return;
    this.sock.end();
    setTimeout(() => this.sock.destroy(), 2000);
  }
}

/** Listen for telnet and hand over each connection. A port in use is logged; the program goes on without telnet. */
export function startTelnetServer(bind: string, port: number, onChannel: (ch: TelnetChannel) => void): net.Server {
  const srv = net.createServer(sock => {
    const ch = new TelnetChannel(sock, false);
    bus.info('telnet', `connection from ${ch.remote}`);
    onChannel(ch);
  });
  srv.on('error', e => bus.error('telnet', `server: ${e.message}`));
  srv.listen(port, bind, () => bus.info('telnet', `listening on ${bind}:${port}`));
  return srv;
}

/** Connect to a partner; rejects when it is refused or takes longer than `timeoutMs`. */
export function telnetConnect(host: string, port: number, call: string, timeoutMs = 30000): Promise<TelnetChannel> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    const t = setTimeout(() => { sock.destroy(); reject(new Error(`timeout connecting to ${host}:${port}`)); }, timeoutMs);
    sock.once('connect', () => { clearTimeout(t); resolve(new TelnetChannel(sock, true, call)); });
    sock.once('error', e => { clearTimeout(t); reject(e); });
  });
}
