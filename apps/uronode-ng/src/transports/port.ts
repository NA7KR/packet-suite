/*
 * A radio / network port that moves raw AX.25 frames (no FCS). AXUDP and
 * KISS-TCP ports both look like this to the AX.25 stack above.
 */
import { EventEmitter } from 'node:events';
import type { PortConfig } from '../config';

export interface PortStatus {
  name: string; kind: string; description: string; enabled: boolean; up: boolean;
  detail: string; rxFrames: number; txFrames: number; rxErrors: number;
}

export abstract class Port extends EventEmitter {
  up = false;
  rxFrames = 0;
  txFrames = 0;
  rxErrors = 0;

  constructor(public cfg: PortConfig) { super(); }

  get name() { return this.cfg.name; }

  /** Send one frame. `nextHop` is the call the frame goes to first (first unrepeated digi, else the destination). */
  abstract send(frame: Buffer, nextHop: string, broadcast: boolean): void;
  abstract start(): void;
  abstract stop(): void;
  abstract detail(): string;

  /** port → stack */
  protected received(frame: Buffer, meta?: unknown) {
    this.rxFrames++;
    this.emit('frame', frame, meta);
  }

  status(): PortStatus {
    return {
      name: this.cfg.name, kind: this.cfg.kind, description: this.cfg.description, enabled: this.cfg.enabled, up: this.up,
      detail: this.detail(), rxFrames: this.rxFrames, txFrames: this.txFrames, rxErrors: this.rxErrors,
    };
  }
}
