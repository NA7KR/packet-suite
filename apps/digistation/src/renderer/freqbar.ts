/**
 * File Name freqbar.ts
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
 * The frequency bar on the mode screens: the mode's usual frequencies that the country set allows, a button that
 * puts the radio on the one chosen, and whether the radio's dial now is in range.
 */
import type { PacketApi, RigTune, Settings } from '../shared/types';
import { checkRange, choices, findCountry, sidebandAt, type ModeNow, type Sideband } from '../shared/bandplan.js';
import { h, toast } from './ui.js';

export interface FreqNow {
  mode: ModeNow;
  /** the radio's dial, Hz, when it is known */
  dialHz?: number;
  /** what to call it (default "Radio on") */
  dialName?: string;
  /** the screen's own dial setting: the list follows it when it changes */
  pick?: number;
  /** the radio is transmitting: leave it alone */
  busy?: boolean;
  /** the radio mode to set for a sideband (the screen's own setting; none: leave it) */
  rigMode(sb: Sideband): RigTune['mode'];
}
export interface FreqBar { el: HTMLElement; update(): void }

const mhz = (hz: number) => (hz / 1e6).toFixed(5).replace(/(\.\d{3}\d*?)0+$/, '$1');

/** `after`: the radio was moved (the screen reads its status again) */
export function createFreqBar(api: PacketApi, settings: () => Settings, now: () => FreqNow | null, after: (dialHz: number) => void): FreqBar {
  const sel = h('select', { class: 'band freq-sel', 'aria-label': 'Usual frequencies for this mode' }) as HTMLSelectElement;
  const btn = h('button', {}, 'Tune radio') as HTMLButtonElement;
  const state = h('span', { class: 'freq-state' });
  const hint = h('span', { class: 'note' });
  const el = h('div', { class: 'freq-bar' }, h('span', { class: 'freq-label' }, 'Usual frequencies'), sel, btn, state, hint);
  let drawn = '', tuning = false, picked: number | undefined;
  const hasRig = () => { const k = settings().rig?.kind; return !!k && k !== 'vox'; };

  function update() {
    const n = now();
    if (!n) return;
    const c = findCountry(settings().country);
    const list = choices(n.mode, c);
    // only redrawn when it differs, so a list that is open stays open
    const key = JSON.stringify([n.mode.name, c?.code, list]);
    if (key !== drawn) {
      const was = n.mode.name === JSON.parse(drawn || '[0]')[0] ? sel.value : '';
      drawn = key;
      sel.replaceChildren(...(list.length ? list.map(x => h('option', { value: `${x.dialHz} ${x.sb}` }, `${x.band} · ${mhz(x.dialHz)} MHz ${x.sb}${x.note ? ` · ${x.note}` : ''}`))
        : [h('option', { value: '' }, n.mode.usual.length && c ? `None in range for ${c.name}` : 'None known for this mode')]));
      const keep = [...sel.options].find(o => o.value === was) ?? [...sel.options].find(o => o.text.startsWith('20m')) ?? sel.options[0];
      if (keep) sel.value = keep.value;
      sel.title = n.mode.kind === 'rx' ? 'Stations to listen to: the dial frequency' : `The radio's dial frequency for each band${c ? `, those ${c.name} allows. ${c.note}` : ''}`;
    }
    if (n.pick !== picked) {
      picked = n.pick;
      const o = [...sel.options].find(x => x.value.startsWith(`${n.pick} `));
      if (o) sel.value = o.value;
    }
    sel.disabled = !list.length;
    btn.hidden = !hasRig();
    btn.disabled = !list.length || !!n.busy || tuning;
    btn.title = n.busy ? 'Transmitting: wait until it ends' : 'Put the radio on this frequency';

    const r = c && n.dialHz ? checkRange(c, n.mode.kind, n.dialHz, sidebandAt(n.mode, n.dialHz), n.mode.signal) : undefined;
    state.hidden = !n.dialHz;
    state.className = `freq-state ${r && n.mode.kind !== 'rx' ? (r.ok ? 'ok' : 'bad') : ''}`;
    state.textContent = n.dialHz ? `${n.dialName ?? 'Radio on'} ${mhz(n.dialHz)} MHz${r ? `: ${r.text}` : ''}` : '';
    const hints = [
      !hasRig() && list.length ? 'Set the radio to it by hand (no radio control in Settings → Radio).' : '',
      !c && n.mode.kind !== 'rx' ? 'Set your country in Settings → General to see only what it allows.' : '',
      n.mode.note ?? '',
    ];
    hint.textContent = hints.filter(Boolean).join(' ');
    hint.hidden = !hint.textContent;
  }

  btn.onclick = async () => {
    const n = now();
    const [hz, sb] = sel.value.split(' ');
    if (!n || !hz) return;
    tuning = true; update();
    try {
      const res = await api.rigTune({ dialHz: Number(hz), mode: n.rigMode(sb as Sideband) });
      if (!res.ok) toast(res.error ?? 'The radio was not tuned.', 'err');
      else { toast(`Radio on ${mhz(Number(hz))} MHz`); after(Number(hz)); }
    } catch (e) { toast((e as Error).message, 'err'); } finally { tuning = false; update(); }
  };
  return { el, update };
}
