/**
 * File Name channels.ts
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
 * Part of : Links
 * Purpose : Radio links, NET/ROM circuits and ROSE calls as channels for the sessions.
 *
 * Channels over our own AX.25 links and NET/ROM circuits, so node sessions
 * and gateway bridges read and write them the same way as telnet.
 */
import { Channel } from './channel';
import type { Ax25Link } from './ax25/link';
import type { NrCircuit } from './netrom/netrom';
import type { RoseCall } from './rose/rose';
import { PID_NONE } from './ax25/frame';

/**
 * A user's or partner's session on an AX.25 link. Only plain text (PID F0) is for the session; NET/ROM on the same
 * link is not.
 */
export class Ax25Channel extends Channel {
  private onData = (pid: number, d: Buffer) => { if (pid === PID_NONE) this.feed(d); };
  private onClosed = (why: string) => this.ended(why);

  /** Takes over a link that is up. */
  constructor(readonly link: Ax25Link) {
    super(link.remoteCall, link.port.name, 'ax25', '\r', link.outgoing);
    link.on('data', this.onData);
    link.once('closed', this.onClosed);
  }

  /** data that arrived before this channel was made (the first I frame) */
  prime(d: Buffer) { this.feed(d); }

  /** End the session but leave the link up (it is being handed to NET/ROM). */
  detach(reason: string) {
    this.link.off('data', this.onData);
    this.link.off('closed', this.onClosed);
    this.ended(reason);
  }

  /** Straight to the link, which cuts it into frames. */
  protected sendRaw(b: Buffer) { this.link.send(b, PID_NONE); }
  /** Bytes the other station has not acknowledged yet. */
  queued() { return this.link.queued + this.link.outstanding * 64; }
  /** Hang up once everything has been acknowledged. */
  disconnect() { this.link.disconnect(); }
}

/** A session on a ROSE call. */
export class RoseChannel extends Channel {
  /** Takes over a call that is up; the port shown is the caller's ROSE address. */
  constructor(readonly rose: RoseCall) {
    super(rose.remoteCall, `rose:${rose.remoteAddress}`, 'rose', '\r', rose.outgoing);
    rose.on('data', (d: Buffer) => this.feed(d));
    rose.once('closed', (why: string) => this.ended(why));
  }
  /** Straight to the call, which cuts it into packets. */
  protected sendRaw(b: Buffer) { this.rose.send(b); }
  /** Bytes not acknowledged yet. */
  queued() { return this.rose.queued; }
  /** Clear the call once everything has been acknowledged. */
  disconnect() { this.rose.disconnect(); }
}

/** A session on a NET/ROM circuit. */
export class NetromChannel extends Channel {
  /** `call` is the user on the circuit, which is not the node it comes from. */
  constructor(readonly circuit: NrCircuit, call: string) {
    super(call, `netrom:${circuit.remoteNode}`, 'netrom', '\r', circuit.outgoing);
    circuit.on('data', (d: Buffer) => this.feed(d));
    circuit.once('closed', (why: string) => this.ended(why));
  }
  /** Straight to the circuit, which cuts it into packets. */
  protected sendRaw(b: Buffer) { this.circuit.send(b); }
  /** Bytes not acknowledged yet. */
  queued() { return this.circuit.queued; }
  /** End the circuit once everything has been acknowledged. */
  disconnect() { this.circuit.disconnect(); }
}
