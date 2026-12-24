/**
 * File Name autoalc.ts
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
 * Part of : Main process – Radio
 * Purpose : Auto ALC: sets the transmit audio level by itself, so that the radio's ALC barely lifts.
 *
 * It never keys the radio and only works while DigiStation itself transmits. Too much ALC lowers the level at the first
 * reading; none at all raises it a little, after some seconds of readings. Between the two it leaves the level alone.
 *
 * A meter that reads 0 may also be a meter that does not work. So without having seen the ALC lift, the level goes up
 * by 3 dB at most from where the user left it, and back again when that showed nothing.
 */

/** ALC in percent of the meter: from here on it lifts … */
export const ALC_LIFT = 1;
/** … and over this it is too much */
export const ALC_MAX = 15;
/** Auto never raises the level over this (the user may), nor lowers it under MIN_LEVEL */
export const MAX_LEVEL = 0.8;
export const MIN_LEVEL = 0.002;
/** one step up, 0.5 dB, and how far up without ALC, 3 dB */
const UP = 1.06;
export const CLIMB = 1.41;
/** after a change, or when sound begins: readings count again after this long (sound card, radio and meter are slow), ms */
export const SETTLE_MS = 1000;
/** up only after this many readings of 0 in a row, over this long: CW and Hell have pauses in the signal */
const ZEROS = 8, ZEROS_MS = 2000;
/** no reading for this long while transmitting: there is none */
const STALE_MS = 3000;
/** readings further apart than this do not belong together */
const GAP_MS = 1500;
/** a pause in the sound longer than this is a new beginning */
const PAUSE_MS = 500;

/** What Auto ALC is doing, for the screens. */
export type AutoAlcState = 'off' | 'idle' | 'working' | 'good' | 'user' | 'noreading' | 'noalc' | 'bottom';

/** What it needs from core.ts. */
export interface AutoAlcDeps {
  /** switched on in the settings */
  on(): boolean;
  /** DigiStation itself transmits */
  sending(): boolean;
  /** the transmit level now, 0 to 1 */
  level(): number;
  /** use and keep this level */
  set(level: number): void;
  /** the band: what was learned on another one does not count */
  band(): string;
  /** the SWR is high: the radio may have reduced its power, so no ALC means nothing */
  swrHigh(): boolean;
  /** state or level changed */
  show(state: AutoAlcState, text: string): void;
  notice(text: string, level: 'info' | 'error'): void;
  now?(): number;
}

const pct = (g: number) => `${Math.round(g * 1000) / 10} %`;

/** The control itself. core.ts tells it about sound, readings and the slider, and calls tick() now and then. */
export class AutoAlc {
  private was = false;
  private active = false;
  /** the user moved the slider: hands off until this transmission ends */
  private held = false;
  private band = '';
  /** the last level at which the ALC lifted, or else the user's: up from here by CLIMB at most */
  private base = 0;
  /** a level that was too much: stay under it */
  private ceiling = Infinity;
  /** raised as far as allowed and still no ALC */
  private unproven = false;
  private loudFrom = 0;
  private loudTo = 0;
  private queuedTo = 0;
  private live = true;
  private waitUntil = 0;
  /** since when readings count; 0: they do not */
  private steadySince = 0;
  private lastAt = 0;
  private zeros: number[] = [];
  private staleSaid = false;
  private bottomSaid = false;
  private shown = '';
  private state: AutoAlcState = 'off';
  private text = '';

  constructor(private d: AutoAlcDeps) {}

  /** The time now. */
  private now() { return this.d.now?.() ?? Date.now(); }

  /**
   * Sound for the radio, from and to these times. `live`: its level can be changed while it plays; if not, a new level is
   * heard only after what is queued. `loud`: false for a pause (CW key up).
   */
  sound(from: number, to: number, live: boolean, loud = true) {
    this.live = live;
    this.queuedTo = to;
    if (!loud) return;
    if (from > this.loudTo + PAUSE_MS) this.loudFrom = from;
    this.loudTo = to;
  }

  /** The sound was cut off. */
  silence() { this.loudTo = this.queuedTo = Math.min(this.loudTo, this.now()); }

  /** The user set the level: that counts, and Auto starts from it at the next transmission. */
  manual(level: number) {
    this.tick();
    if (!this.was) return;
    this.learn(level);
    if (!this.active) return;
    this.held = true;
    this.show('user', 'You set the level: Auto goes on with the next transmission');
  }

  /** Forgets what was found out, and starts from this level. */
  private learn(level: number) {
    this.base = level;
    this.ceiling = Infinity;
    this.unproven = this.bottomSaid = false;
    this.zeros = [];
  }

  /** Follows the switch, the transmissions and the time. Call it a few times a second. */
  tick() {
    const on = this.d.on(), t = this.now();
    if (on !== this.was) {
      this.was = on;
      this.active = this.held = this.staleSaid = false;
      this.learn(this.d.level());
      this.show(on ? 'idle' : 'off', '');
    }
    if (!on) return;
    const sending = this.d.sending();
    if (sending !== this.active) {
      this.active = sending;
      this.held = false;
      this.zeros = [];
      this.steadySince = 0;
      this.waitUntil = t + SETTLE_MS;
      const band = this.d.band();
      if (sending && band !== this.band) { this.band = band; this.learn(this.d.level()); }
      // what went wrong stays on the screen between transmissions
      if (sending ? !this.unproven : this.state === 'working' || this.state === 'user') this.show(sending ? 'working' : 'idle', '');
    }
    if (!sending || this.held) return;
    if (t < this.loudFrom + SETTLE_MS || t >= this.loudTo || t < this.waitUntil) {
      this.steadySince = 0;
      this.zeros = [];
      return;
    }
    if (!this.steadySince) this.steadySince = t;
    if (t - Math.max(this.steadySince, this.lastAt) <= STALE_MS) return;
    this.zeros = [];
    this.show('noreading', 'No ALC reading: the level is left alone');
    if (this.staleSaid) return;
    this.staleSaid = true;
    this.d.notice('Auto ALC: the radio gives no ALC reading, so the TX level is left alone. The reading comes from the source of the SWR meter (Settings → Radio).', 'error');
  }

  /** A fresh ALC reading, 0 to 100. Every one must come in here, also when it is the same as the last. */
  reading(alc: number | null) {
    this.tick();
    if (alc === null || !this.active || this.held || !this.steadySince) return;
    const t = this.now();
    if (t - this.lastAt > GAP_MS) this.zeros = [];
    this.lastAt = t;
    this.staleSaid = false;
    if (alc > ALC_MAX) { this.lower(alc); return; }
    if (alc >= ALC_LIFT) {
      this.zeros = [];
      this.base = this.d.level();
      this.unproven = this.bottomSaid = false;
      this.show('good', 'ALC just lifts');
      return;
    }
    this.zeros.push(t);
    if (this.zeros.length >= ZEROS && t - this.zeros[0] >= ZEROS_MS) this.raise();
    else if (this.state === 'noreading') this.show('working', '');
  }

  /** Too much ALC: down, by more the higher it is. */
  private lower(alc: number) {
    const level = this.d.level();
    this.unproven = false;
    this.zeros = [];
    if (level <= MIN_LEVEL) {
      this.show('bottom', 'ALC still too high: turn down the audio input of the radio');
      if (!this.bottomSaid) this.d.notice(`Auto ALC: the ALC is too high even at a TX level of ${pct(level)}. Turn down the audio input of the radio, or the sound card's output.`, 'error');
      this.bottomSaid = true;
      return;
    }
    this.base = this.ceiling = level;
    this.change(Math.max(MIN_LEVEL, level * (alc > 70 ? 0.6 : alc > 40 ? 0.7 : 0.85)));
  }

  /** No ALC for a while: a small step up, unless there is a reason not to. */
  private raise() {
    this.zeros = [];
    if (this.d.swrHigh()) { this.show('working', 'SWR is high: the level is not raised'); return; }
    if (this.unproven) return;
    const level = this.d.level(), next = level * UP;
    if (next >= this.ceiling * 0.99) { this.show('good', 'Just under where the ALC lifts'); return; }
    if (next <= Math.min(MAX_LEVEL, this.base * CLIMB)) { this.change(next); return; }
    this.unproven = true;
    if (level > this.base) this.change(this.base);
    const back = this.d.level();
    this.show('noalc', `No ALC seen: the level stays at ${pct(back)}`);
    this.d.notice(`Auto ALC: the radio shows no ALC, also at a TX level of ${pct(level)}. The level stays at ${pct(back)}. If the power is too low, raise it by hand until the ALC lifts; Auto keeps it there.`, 'info');
  }

  /** Sets a new level and waits until it is heard and measured. */
  private change(level: number) {
    const g = Math.round(level * 10000) / 10000, t = this.now();
    this.d.set(g);
    this.waitUntil = (this.live ? t : Math.max(t, this.queuedTo)) + SETTLE_MS;
    this.steadySince = 0;
    this.show('working', 'Setting the level');
  }

  /** Tells the screens, only when something is new. */
  private show(state: AutoAlcState, text: string) {
    const s = `${state}|${text}|${this.d.level()}`;
    if (s === this.shown) return;
    this.shown = s;
    this.state = state;
    this.text = text;
    this.d.show(state, text);
  }
  /** Tells the screens again: the level was changed by somebody else. */
  refresh() { this.show(this.state, this.text); }
}
