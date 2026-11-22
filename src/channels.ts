/*
 * Channels over our own AX.25 links and NET/ROM circuits, so node sessions
 * and gateway bridges read and write them the same way as telnet.
 */
import { Channel } from './channel';
import type { Ax25Link } from './ax25/link';
import type { NrCircuit } from './netrom/netrom';
import { PID_NONE } from './ax25/frame';

export class Ax25Channel extends Channel {
  constructor(readonly link: Ax25Link) {
    super(link.remoteCall, link.port.name, 'ax25', '\r', link.outgoing);
    link.on('data', (pid: number, d: Buffer) => { if (pid === PID_NONE) this.feed(d); });
    link.once('closed', (why: string) => this.ended(why));
  }

  /** data that arrived before this channel was made (the first I frame) */
  prime(d: Buffer) { this.feed(d); }

  protected sendRaw(b: Buffer) { this.link.send(b, PID_NONE); }
  queued() { return this.link.queued + this.link.outstanding * 64; }
  disconnect() { this.link.disconnect(); }
}

export class NetromChannel extends Channel {
  constructor(readonly circuit: NrCircuit, call: string) {
    super(call, `netrom:${circuit.remoteNode}`, 'netrom', '\r', circuit.outgoing);
    circuit.on('data', (d: Buffer) => this.feed(d));
    circuit.once('closed', (why: string) => this.ended(why));
  }
  protected sendRaw(b: Buffer) { this.circuit.send(b); }
  queued() { return this.circuit.queued; }
  disconnect() { this.circuit.disconnect(); }
}
