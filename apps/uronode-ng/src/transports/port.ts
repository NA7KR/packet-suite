/**
 * File Name port.ts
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
 *
 */
/*
 * A radio / network port that moves raw AX.25 frames (no FCS). AXUDP and
 * KISS-TCP ports both look like this to the AX.25 stack above.
 */
import { EventEmitter } from 'node:events';
import type { PortConfig } from '../config';
import { holdText, type HoldKey } from './hold';

export interface PortStatus {
  name: string; kind: string; description: string; enabled: boolean; up: boolean;
  detail: string; rxFrames: number; txFrames: number; rxErrors: number;
  /** AX.25 ports on a shared radio: why the port may not send now (empty = it may) */
  held?: string;
  /** VARA ports: what VARA reports (channel busy, CQs decoded, calls, link quality) */
  vara?: { busy: boolean; busySince: number; sn: string; bitrate: string; keyed: boolean; heldBy?: string | null; held?: string; radio?: string; activity: { ts: number; what: string }[] };
}

export abstract class Port extends EventEmitter {
  up = false;
  rxFrames = 0;
  txFrames = 0;
  rxErrors = 0;

  /** frames not sent because another modem had the radio */
  heldDrops = 0;
  /** on a shared HF radio (Ports → Radio): why this port may not send now */
  protected holds = new Map<HoldKey, string>();

  constructor(public cfg: PortConfig) { super(); }

  get name() { return this.cfg.name; }

  /** the port that has the radio, or else the schedule's reason; null = this port may send */
  get heldBy(): string | null { return this.holds.get('session') ?? this.holds.get('schedule') ?? null; }
  get holdText(): string { return holdText(this.holds); }

  /** Another port on the radio has a session, or the radio is on a channel that is not this port's: send nothing. */
  hold(by: string, key: HoldKey = 'session') {
    if (this.holds.get(key) === by) return;
    this.holds.set(key, by);
    this.emit('held', this.holdText);
  }

  release(by: string | null, key: HoldKey = 'session') {
    if (!this.holds.has(key) || (by !== null && this.holds.get(key) !== by)) return;
    this.holds.delete(key);
    this.emit('held', this.holdText);
  }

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
      detail: this.detail() + (this.heldBy ? ` · ${this.holdText}: not sending` : ''), rxFrames: this.rxFrames, txFrames: this.txFrames, rxErrors: this.rxErrors,
      held: this.heldBy ? this.holdText : undefined,
    };
  }
}
