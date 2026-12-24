/**
 * File Name txbar.ts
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
 * Part of : User interface – Mode screens
 * Purpose : The TX level, Auto ALC, the SWR and ALC meters and the Tune button, the same on every mode screen.
 *
 * Tune keys a steady carrier, to set drive or an ATU, and ends by itself after 30 s. High SWR is warned but still
 * transmits then, so that an ATU can be adjusted; so the carrier must end when its screen is left (leaveTune), and main
 * ends it when anything else starts to transmit or is halted. All screens share the one level and the one carrier.
 */
import type { PacketApi, RadioEvent, Settings } from '../shared/types';
import { autoAlcBox } from './autoalcbox.js';
import { h, toast } from './ui.js';

/** ALC above this share of the meter, for a few readings in a row, is too much drive for a digital mode */
const ALC_HIGH = 30;
const MIN_GAIN = 0.001;                      // the slider's bottom, 0.1 %: a hot set-up can still reach near-zero ALC
const DECADES = -Math.log10(MIN_GAIN);
/** The slider is logarithmic, so that the low end, where data modes run, gets a wide and fine sweep. */
const posToGain = (p: number) => Math.pow(10, (Math.max(0, Math.min(100, p)) / 100 - 1) * DECADES);
const gainToPos = (g: number) => Math.max(0, Math.min(100, Math.round((Math.log10(Math.max(MIN_GAIN, Math.min(1, g))) / DECADES + 1) * 1000) / 10));

// ---------------- the carrier, one for all screens

const TUNE_TIP = 'Sends a steady carrier, to set the TX level or an ATU. Click again to stop; it stops by itself after 30 seconds';
/** `asked`: started from here and not heard to be over */
const carrier = { on: false, asked: false, api: null as PacketApi | null, buttons: new Set<HTMLButtonElement>() };

/** Shows on every Tune button what a click does. */
function paintTune() {
  for (const b of carrier.buttons) {
    b.textContent = carrier.on ? 'Stop tune' : 'Tune';
    b.classList.toggle('tuning', carrier.on);
  }
}

/** A Tune button. Each screen has its own, all for the same carrier. */
export function tuneButton(api: PacketApi): HTMLButtonElement {
  if (!carrier.api) {
    carrier.api = api;
    api.onRadio((e: RadioEvent) => {
      if (e.type !== 'tune') return;
      carrier.on = e.on;
      if (!e.on) carrier.asked = false;
      paintTune();
    });
  }
  const b = h('button', { type: 'button', class: 'tune-btn', title: TUNE_TIP }) as HTMLButtonElement;
  b.onclick = () => { carrier.asked = !carrier.on; void api.tune(!carrier.on); };
  carrier.buttons.add(b);
  paintTune();
  return b;
}

/** The screen is left: a carrier started here ends, also when the news that it is on has not come yet. */
export function leaveTune() {
  if (!carrier.asked) return;
  carrier.asked = false;
  void carrier.api?.tune(false);
}

// ---------------- level and meters

/** The parts, for a screen to place; `load` reads the level again. */
export interface TxControls { level: HTMLElement; autoAlc: HTMLElement; meters: HTMLElement; warn: HTMLElement; tuneBtn: HTMLButtonElement; load(): void }

/** every level slider, so that all stand on the one level */
const sliders = new Set<(g: number) => void>();

/** Makes the parts. `saved` hears of the settings when the level was kept. */
export function txControls(api: PacketApi, saved: (s: Settings) => void = () => undefined): TxControls {
  const range = h('input', { type: 'range', min: 0, max: 100, step: 0.1, title: 'Transmit audio level: set it so that the ALC bar barely lifts' }) as HTMLInputElement;
  const num = h('span', { class: 'tx-level-num' });
  let gain = 0.3;
  const showPct = () => { num.textContent = Math.round(gain * 1000) / 10 + '%'; };
  /** Puts the slider on a level that was set elsewhere. */
  const show = (g: number) => { gain = g; range.value = String(gainToPos(g)); showPct(); };
  sliders.add(show);
  const auto = autoAlcBox(api, show);
  range.addEventListener('input', () => {
    auto.touched();
    gain = posToGain(Number(range.value));
    showPct();
    for (const f of sliders) if (f !== show) f(gain);
    void api.setTxGain(gain);                 // heard at once, also during Tune
  });
  range.addEventListener('change', async () => {
    try {
      const cur = await api.getSettings();
      cur.ft8 = { ...(cur.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false }), txLevel: gain };
      saved(await api.saveSettings(cur));
    } catch (e) { toast((e as Error).message, 'err'); }
  });

  // the meters are always there, in a fixed spot, so that nothing jumps
  const meter = (name: string, title?: string) => {
    const fill = h('div', { class: 'meter-fill' }), val = h('span', { class: 'meter-val' }, '—');
    return { fill, val, el: h('div', { class: 'meter', title }, h('span', { class: 'meter-label' }, name), h('div', { class: 'meter-track' }, fill), val) };
  };
  const swr = meter('SWR'), alc = meter('ALC', 'Drive: set the TX level so that this barely lifts');
  const warn = h('div', { class: 'tune-warn err-note', hidden: true }, '⚠ High SWR. Still transmitting, so that you can adjust the ATU: lower the power, or stop if it stays high.');
  let high = false, alcHigh = 0;
  const showWarn = () => { warn.hidden = !(carrier.on && high); };
  /** Draws one meter: `part` of its length, or nothing without a reading. */
  const draw = (m: typeof swr, part: number | null, look: string, text: string) => {
    m.fill.style.width = part === null ? '0%' : Math.max(0, Math.min(100, part)) + '%';
    m.fill.className = 'meter-fill' + look;
    m.val.textContent = text;
  };
  api.onRadio((e: RadioEvent) => {
    if (e.type === 'swr') {
      const v = e.swr.swr;
      high = !!e.swr.high;
      if (v === null) draw(swr, null, '', e.swr.tx ? '…' : '—');
      else draw(swr, (v - 1) / 2 * 100, high || v > 2 ? ' high' : v > 1.5 ? ' warn' : '', v.toFixed(1));  // 1.0 empty, 3.0 full
      showWarn();
    } else if (e.type === 'alc') {
      if (!e.tx || e.alc === null) { alcHigh = 0; draw(alc, null, '', e.tx ? '…' : '—'); return; }
      alcHigh = e.alc > ALC_HIGH ? alcHigh + 1 : 0;                            // a moment of ALC at the start is normal
      draw(alc, e.alc, alcHigh >= 3 ? ' high' : e.alc > ALC_HIGH ? ' warn' : '', e.alc + '%');
    } else if (e.type === 'tune') { carrier.on = e.on; showWarn(); }
  });

  const load = () => { void api.getSettings().then(s => show(s.ft8?.txLevel ?? 0.3)).catch(() => undefined); auto.load(); };
  load();
  return {
    level: h('label', { class: 'tx-level' }, 'TX level', range, num),
    autoAlc: auto.el,
    meters: h('div', { class: 'tx-meters' }, swr.el, alc.el),
    warn, tuneBtn: tuneButton(api), load,
  };
}

/** All of it in one row, for the keyboard and voice screens. */
export function txBar(api: PacketApi): { el: HTMLElement; load(): void } {
  const t = txControls(api);
  return { el: h('div', { class: 'tx-bar' }, t.tuneBtn, t.level, t.autoAlc, t.meters, t.warn), load: t.load };
}
