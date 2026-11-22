/*
 * Telnet: inbound users/BBSs (server) and outbound forwarding (client).
 */
import net from 'node:net';
import { Channel } from '../channel';
import { bus } from '../bus';

const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
const OPT_BINARY = 0, OPT_ECHO = 1, OPT_SGA = 3;

export class TelnetChannel extends Channel {
  private st = 0;
  private verb = 0;

  constructor(private sock: net.Socket, outgoing: boolean, call = '') {
    super(call, `telnet:${sock.remotePort ?? ''}`, 'telnet', outgoing ? '\r' : '\r\n', outgoing);
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 60_000);
    sock.on('data', d => this.onData(d));
    sock.on('error', e => bus.warn('telnet', `${this.call || sock.remoteAddress}: ${e.message}`));
    sock.on('close', () => this.ended('closed'));
  }

  get remote() { return `${this.sock.remoteAddress}:${this.sock.remotePort}`; }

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

  private negotiate(verb: number, opt: number) {
    let reply: number | null = null;
    if (verb === WILL) reply = opt === OPT_SGA || opt === OPT_BINARY ? DO : DONT;
    else if (verb === DO) reply = opt === OPT_SGA || opt === OPT_BINARY || opt === OPT_ECHO ? null : WONT;
    if (reply !== null) this.sock.write(Buffer.from([IAC, reply, opt]));
  }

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

  queued() { return this.sock.writableLength; }

  disconnect() {
    if (this.sock.destroyed) return;
    this.sock.end();
    setTimeout(() => this.sock.destroy(), 2000);
  }
}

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

export function telnetConnect(host: string, port: number, call: string, timeoutMs = 30000): Promise<TelnetChannel> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    const t = setTimeout(() => { sock.destroy(); reject(new Error(`timeout connecting to ${host}:${port}`)); }, timeoutMs);
    sock.once('connect', () => { clearTimeout(t); resolve(new TelnetChannel(sock, true, call)); });
    sock.once('error', e => { clearTimeout(t); reject(e); });
  });
}
