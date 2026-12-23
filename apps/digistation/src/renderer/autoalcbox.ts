/**
 * File Name autoalcbox.ts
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
 * Purpose : The Auto ALC switch and what it says, beside the TX level on the FT8 screen and in the Tune window.
 *
 * The work is done in main/autoalc.ts; this only switches it, shows its state and moves the slider along.
 */
import type { PacketApi } from '../shared/types';
import { h, toast } from './ui.js';

const TITLE = 'Lets DigiStation set the TX level while it transmits, so that the ALC barely lifts. Move the slider and you take over until the transmission ends.';

/**
 * Makes the switch. `level` is called when Auto moved the level (0 to 1). Call `touched` when the user moves the slider,
 * so that it is not pulled from under their hand, and `load` to read the setting again.
 */
export function autoAlcBox(api: PacketApi, level: (g: number) => void): { el: HTMLElement; touched(): void; load(): void } {
  const box = h('input', { type: 'checkbox', title: TITLE }) as HTMLInputElement;
  const note = h('span', { class: 'auto-alc-note' });
  const el = h('div', { class: 'auto-alc' }, h('label', { class: 'check', title: TITLE }, box, 'Auto ALC'), note);
  let hand = 0;
  const load = () => void api.getSettings().then(s => { box.checked = !!s.ft8?.autoAlc; }).catch(() => undefined);
  box.addEventListener('change', async () => {
    try {
      const cur = await api.getSettings();
      cur.ft8 = { ...(cur.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false }), autoAlc: box.checked };
      await api.saveSettings(cur);
    } catch (e) { toast((e as Error).message, 'err'); load(); }
  });
  api.onRadio(e => {
    if (e.type !== 'autoalc') return;
    box.checked = e.on;
    note.textContent = note.title = e.on ? e.text : '';
    note.classList.toggle('bad', e.state === 'noreading' || e.state === 'noalc' || e.state === 'bottom');
    if (Date.now() - hand > 1000) level(e.level);
  });
  load();
  return { el, load, touched: () => { hand = Date.now(); } };
}
