/**
 * File Name radio.ts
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
 * Part of : Radio sharing
 * Purpose : Lets several ports take turns on one radio, and tunes it on a schedule.
 *
 * One HF radio shared by several ports (Ports → Radio): VARA HF, ARDOP, FreeDATA, Pactor and
 * packet through Direwolf / SoundModem (KISS) or a 6PACK TNC. All of them listen at once on the
 * same audio; the first one a station connects to gets the radio, and the others stop listening,
 * calling and sending until that session is over. So the modem is picked by the station that
 * calls, the way a multi-mode Winlink gateway does it.
 *
 * A radio can also have a channel schedule (Radios page): dial frequencies, the ports that listen
 * on each and the UTC hours it is used. When more than one channel is on at the same time the
 * radio scans them, `dwellSec` on each. It never moves while a port has a session or a station is
 * calling, and a user calling out on a port first tunes the radio to that port's channel;
 * the call is refused if the radio can't be put there.
 * Tuning is through HRD Rig Control or Hamlib rigctld; without either the schedule still decides
 * which ports listen (for a radio set by hand).
 */
import { bus } from './bus';
import type { RadioChannel, RadioConfig } from './config';
import { makePtt, type Ptt } from './transports/ptt';
import type { HoldKey } from './transports/hold';

/** A port on the radio, as the radio sees it. */
export interface RadioMember {
  readonly name: string;
  /** has a session, or is setting one up */
  readonly active: boolean;
  /** a station is calling it (connect request heard): don't retune under it */
  readonly pending?: boolean;
  hold(by: string, key?: HoldKey): void;
  release(by: string | null, key?: HoldKey): void;
}

/** A radio for the Radios page. */
export interface RadioStatus {
  name: string;
  /** how it is tuned, and whether that is connected */
  rig: string;
  ports: string[];
  /** the port that has the radio now */
  owner: string | null;
  channel: { label: string; freqKhz: number; ports: string[] } | null;
  /** the frequency the node last set (null = not set yet, or no rig control) */
  tunedKhz: number | null;
  /** channels on the schedule now */
  onNow: number;
  /** seconds until it moves to the next channel (scanning), else null */
  nextSec: number | null;
  error: string;
}

/** "HH:MM" as minutes since midnight; null when it is not a time. */
const minutes = (hhmm: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? '').trim());
  return m ? Math.min(24 * 60, Number(m[1]) * 60 + Number(m[2])) : null;
};

/** Is the channel on the schedule at this moment (UTC)? */
export function channelOn(ch: RadioChannel, d: Date): boolean {
  if (!ch.enabled || !(ch.freqKhz > 0)) return false;
  const day = d.getUTCDay(), t = d.getUTCHours() * 60 + d.getUTCMinutes();
  const dayOk = (x: number) => !ch.days?.length || ch.days.includes(x);
  const f = minutes(ch.from), to = minutes(ch.to);
  if (f === null || to === null || f === to) return dayOk(day);
  if (f < to) return dayOk(day) && t >= f && t < to;
  // over midnight: the hours after midnight belong to the day it started
  return t >= f ? dayOk(day) : t < to && dayOk((day + 6) % 7);
}

/** 10147.3 → "10.1473 MHz" */
export const fmtKhz = (khz: number) => `${(khz / 1000).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')} MHz`;
export const channelName = (ch: RadioChannel) => `${fmtKhz(ch.freqKhz)}${ch.label ? ` (${ch.label})` : ''}`;

/** One radio and the ports on it. tick() decides everything; `now` can be replaced by the tests. */
export class RadioGroup {
  readonly rig: Ptt | null;
  channel: RadioChannel | null = null;
  owner: string | null = null;
  tunedKhz: number | null = null;
  lastError = '';
  private since = 0;
  private tuning: Promise<void> | null = null;
  /** the frequency `tuning` is setting */
  private tuningKhz = 0;
  /** a call out on this port is being set up: the radio stays on its channel until the call starts or is refused */
  private calling: { port: string; ready: Promise<void> } | null = null;
  private lastTry = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(readonly name: string, readonly cfg: RadioConfig | undefined, readonly members: RadioMember[], private now = () => Date.now()) {
    this.rig = cfg ? makePtt(`radio ${name}`, cfg.rigKind, cfg.rigHost, cfg.rigPort, 'tuning') : null;
  }

  /** The schedule; empty when the radio has no settings of its own. */
  get channels(): RadioChannel[] { return this.cfg?.channels ?? []; }
  /** Time on each channel while scanning, at least 10 s. */
  private get dwellMs() { return Math.max(10, Number(this.cfg?.dwellSec) || 60) * 1000; }
  /** a channel with no ports listed is for every port on the radio */
  private portOn(ch: RadioChannel, port: string) { return !ch.ports?.length || ch.ports.includes(port); }

  /** Connect to the rig control and look every second. */
  start() {
    this.rig?.start();
    this.timer = setInterval(() => this.tick(), 1000);
    this.tick();
  }

  /** Let go of the radio; it stays on the frequency it has. */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.rig?.stop();
  }

  /** Who has the radio, and which channel it should be on. Runs every second and when a port's session starts or ends. */
  tick() {
    const owner = this.members.find(m => m.active)?.name ?? null;
    if (owner !== this.owner) {
      this.owner = owner;
      for (const m of this.members) {
        if (owner && m.name !== owner) m.hold(owner, 'session');
        else m.release(null, 'session');
      }
      bus.emit('ports:changed');
    }
    const now = this.now();
    // never move while a port has a session, is about to call out, or a station is calling; a full dwell after it ends
    if (owner || this.calling || this.members.some(m => m.pending)) { this.since = now; return; }
    const on = this.channels.filter(c => channelOn(c, new Date(now)));
    if (!on.length) { if (this.channel) this.setChannel(null); return; }
    const cur = this.channel && on.includes(this.channel) ? this.channel : null;
    if (cur && (on.length === 1 || now - this.since < this.dwellMs)) { void this.retune(); return; }
    const all = this.channels;
    const at = this.channel ? all.indexOf(this.channel) : -1;
    this.setChannel(on.find(c => all.indexOf(c) > at) ?? on[0]);
  }

  /** Go to a channel (null = none on the schedule): hold the ports that are not on it, free the others, and tune. */
  private setChannel(ch: RadioChannel | null) {
    const was = this.channel;
    this.channel = ch;
    this.since = this.now();
    this.tunedKhz = null;
    this.lastTry = 0;
    for (const m of this.members) {
      if (!ch || this.portOn(ch, m.name)) m.release(null, 'schedule');
      else m.hold(`radio on ${channelName(ch)}, not a channel for this port`, 'schedule');
    }
    if (ch && ch !== was) {
      const ports = this.members.filter(m => this.portOn(ch, m.name)).map(m => m.name);
      bus.info('radio', `${this.name}: ${channelName(ch)}: listening on ${ports.join(', ') || 'no port'}`);
    } else if (!ch && was) bus.info('radio', `${this.name}: no channel on the schedule now; every port listens where the radio is`);
    bus.emit('ports:changed');
    void this.retune();
  }

  /** Put the radio on the current channel's frequency (again after rigctld / HRD comes back). */
  private retune(): Promise<void> {
    if (this.tuning) return this.tuning;
    const ch = this.channel;
    if (!ch || !this.rig) return Promise.resolve();
    if (!this.rig.up) { this.tunedKhz = null; return Promise.resolve(); }
    if (this.tunedKhz === ch.freqKhz) return Promise.resolve();
    // after a failure, try again every 15 s, not every tick
    if (this.lastError && this.now() - this.lastTry < 15_000) return Promise.resolve();
    return this.startTune(ch.freqKhz);
  }

  /** Start one tuning. Nothing else may tune until it is done. */
  private startTune(khz: number): Promise<void> {
    this.lastTry = this.now();
    this.tuningKhz = khz;
    this.tuning = this.tune(khz).finally(() => { this.tuning = null; });
    return this.tuning;
  }

  /** Before a call out: the radio is on the channel's frequency when this resolves; rejects when it can't be put there. */
  private async tuneForCall(ch: RadioChannel) {
    if (!this.rig) return; // set by hand
    let tried = false;
    // tuning already under way may be for the channel the radio was on before: let it finish, then set ours
    while (this.tuning) { tried = this.tuningKhz === ch.freqKhz; await this.tuning; }
    if (!this.rig.up) throw new Error(`could not tune the radio to ${fmtKhz(ch.freqKhz)}: ${this.rig.detail()}`);
    if (this.tunedKhz !== ch.freqKhz && !tried) await this.startTune(ch.freqKhz);
    if (this.tunedKhz !== ch.freqKhz) throw new Error(this.lastError);
  }

  /** Set frequency and mode. A failure stays in `lastError` and does not throw; tuneForCall() checks the result. */
  private async tune(khz: number) {
    const rig = this.rig!;
    try {
      await rig.setFreq(khz * 1000);
      if (this.cfg?.rigMode && this.cfg.rigKind === 'rigctld') await rig.setMode(this.cfg.rigMode);
      this.tunedKhz = khz;
      if (this.lastError) bus.info('radio', `${this.name}: tuning works again`);
      this.lastError = '';
    } catch (e) {
      const msg = `could not tune to ${fmtKhz(khz)}: ${(e as Error).message}`;
      if (msg !== this.lastError) bus.warn('radio', `${this.name}: ${msg}`);
      this.lastError = msg;
    }
    bus.emit('ports:changed');
  }

  /**
   * A user calls out on a port of this radio: move the radio to that port's channel first (the
   * one on the schedule now, else its first channel). Nothing to do without a schedule, or while
   * another port has the radio (the call is refused as before). Rejects when the radio can't be
   * tuned there: the call must not go out on another frequency.
   */
  async prepareCall(port: string): Promise<void> {
    if (!this.channels.length || this.owner) return;
    if (this.calling) {
      if (this.calling.port !== port) throw new Error(`the radio is being tuned for a call on port ${this.calling.port}; try again when it is free`);
      return this.calling.ready;
    }
    const ch = this.callChannel(port);
    if (!ch) return;
    const calling = { port, ready: Promise.resolve() };
    this.calling = calling;
    if (ch !== this.channel) this.setChannel(ch);
    calling.ready = this.tuneForCall(ch).finally(() => { this.calling = null; });
    return calling.ready;
  }

  /**
   * The channel for a call out on this port: the one the radio is on, else one that is on the schedule now, else the
   * first.
   */
  private callChannel(port: string): RadioChannel | undefined {
    if (this.channel && this.portOn(this.channel, port)) return this.channel;
    const now = new Date(this.now());
    const mine = this.channels.filter(c => c.enabled && c.freqKhz > 0 && this.portOn(c, port));
    return mine.find(c => channelOn(c, now)) ?? mine[0];
  }

  /** Everything for the Radios page. */
  status(): RadioStatus {
    const now = this.now();
    const onNow = this.channels.filter(c => channelOn(c, new Date(now))).length;
    const ch = this.channel;
    return {
      name: this.name,
      rig: this.rig ? this.rig.detail() : 'set by hand (no rig control)',
      ports: this.members.map(m => m.name),
      owner: this.owner,
      channel: ch ? { label: ch.label, freqKhz: ch.freqKhz, ports: ch.ports?.length ? ch.ports : this.members.map(m => m.name) } : null,
      tunedKhz: this.tunedKhz,
      onNow,
      nextSec: !this.owner && onNow > 1 && ch ? Math.max(0, Math.round((this.since + this.dwellMs - now) / 1000)) : null,
      error: this.lastError,
    };
  }
}
