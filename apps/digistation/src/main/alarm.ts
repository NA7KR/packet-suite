/**
 * File Name alarm.ts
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
 * Purpose : The SWR alarm: sound and light.
 *
 * SWR alarm: a sound on a sound card and/or an Embrava Blynclight, while the SWR is over the limit.
 *
 * It only alarms: it never stops a transmission. It starts with the high-SWR warning and stops when the SWR drops
 * below the limit, the radio goes back to receive, or Silence is pressed (until the next transmission).
 */
import type { AlarmCmd, SwrAlarmSettings, SwrState } from '../shared/types';
export { blynclightReport } from '../shared/blynclight';

export const ALARM_DEFAULT = { tone: 'beep', volume: 60, color: '#ff0000', flash: 'fast', tune: 0, lightVolume: 8 } as const;

/**
 * The command for the audio window: the user's settings with every value checked and missing ones set to
 * ALARM_DEFAULT.
 */
export function alarmCmd(on: boolean, a: SwrAlarmSettings | undefined): AlarmCmd {
  const color = /^#[0-9a-f]{6}$/i.test(a?.color ?? '') ? a!.color! : ALARM_DEFAULT.color;
  const clamp = (v: number | undefined, lo: number, hi: number, d: number) => Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v!))) : d;
  return {
    on, sound: !!a?.sound, device: a?.device ?? '', tone: a?.tone ?? ALARM_DEFAULT.tone, volume: clamp(a?.volume, 1, 100, ALARM_DEFAULT.volume),
    light: !!a?.light, color, flash: a?.flash ?? ALARM_DEFAULT.flash, tune: clamp(a?.tune, 0, 10, ALARM_DEFAULT.tune),
    lightVolume: clamp(a?.lightVolume, 1, 15, ALARM_DEFAULT.lightVolume),
  };
}

/** when to sound: follows the SWR meter's state; one silence lasts to the end of the transmission */
export class SwrAlarm {
  private sounding = false;
  private silenced = false;
  private testTimer: NodeJS.Timeout | null = null;
  private last: SwrState = { tx: false, swr: null, high: false };

  constructor(private readonly o: { settings: () => SwrAlarmSettings | undefined; send: (c: AlarmCmd) => unknown; changed?: (on: boolean) => void }) {}

  /** Whether the alarm sounds now for a real high SWR (a test does not count). */
  get on() { return this.sounding; }

  /** the SWR meter's state */
  update(st: SwrState) {
    this.last = st;
    if (!st.tx) this.silenced = false;
    const a = this.o.settings();
    this.set(st.tx && st.high && !this.silenced && !!(a?.sound || a?.light));
  }

  /** Silence button: ends a test, otherwise quiet until this transmission is over. */
  silence() {
    if (this.testTimer) { this.endTest(); return; }
    if (this.last.tx) this.silenced = true;
    this.set(false);
  }

  /** settings changed: sound with the new ones, or stop */
  refresh() {
    if (this.testTimer) return;
    if (this.sounding) this.o.send(alarmCmd(true, this.o.settings()));
    this.update(this.last);
  }

  /** a few seconds with these settings, for Settings' Test button */
  test(a: SwrAlarmSettings, ms = 4000): unknown {
    if (this.testTimer) clearTimeout(this.testTimer);
    const r = this.o.send(alarmCmd(true, a));
    this.testTimer = setTimeout(() => this.endTest(), ms);
    return r;
  }

  /** Ends a test and goes back to what the real SWR asks for. */
  private endTest() {
    if (this.testTimer) clearTimeout(this.testTimer);
    this.testTimer = null;
    this.o.send(alarmCmd(this.sounding, this.o.settings()));
  }

  /** closing: everything off */
  stop() {
    if (this.testTimer) clearTimeout(this.testTimer);
    this.testTimer = null;
    this.sounding = false;
    this.o.send(alarmCmd(false, this.o.settings()));
  }

  /** Starts or stops the alarm, only when that changes. During a test the command waits for endTest. */
  private set(on: boolean) {
    if (on === this.sounding) return;
    this.sounding = on;
    if (!this.testTimer) this.o.send(alarmCmd(on, this.o.settings()));
    this.o.changed?.(on);
  }
}
