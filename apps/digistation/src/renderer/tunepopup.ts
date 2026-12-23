/**
 * File Name tunepopup.ts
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
 * Purpose : The Tune window.
 *
 * One Tune window for every digital mode: it keys a steady carrier (to set drive or an ATU), shows the SWR and ALC
 * live, and stops on its own after 30 s. High SWR is warned but still transmits, so an ATU can be adjusted; the radio's
 * own high-SWR stop still unkeys normal transmit. One shared instance, so there is one radio listener.
 */
import type { PacketApi, RadioEvent } from '../shared/types';
import { autoAlcBox } from './autoalcbox.js';
import { h } from './ui.js';

let shared: { open(): void } | null = null;

/** The shared Tune window. Open it from any mode screen's Tune button. */
export function tunePopup(api: PacketApi): { open(): void } {
  return shared ??= build(api);
}

/** Makes the Tune window. */
function build(api: PacketApi): { open(): void } {
  let dlg: HTMLDialogElement | null = null;
  let tuning = false, swr: number | null = null, high = false, alc: number | null = null;

  const goBtn = h('button', { type: 'button', class: 'primary tune-go' }, 'Start tune') as HTMLButtonElement;
  const swrEl = h('span', { class: 'tune-val tune-swr' }, '—');
  const alcEl = h('span', { class: 'tune-val tune-alc' }, '—');
  const warn = h('div', { class: 'tune-warn err-note', hidden: true });
  // transmit level, set it here while the carrier is keyed and ALC/SWR show above
  const lvl = h('input', { type: 'range', min: 1, max: 100, class: 'tune-level-range', title: 'Transmit audio level: set it so ALC barely moves' }) as HTMLInputElement;
  const lvlNum = h('span', { class: 'tune-level-num' }, '—');
  /** Puts the slider on a level that was set elsewhere; it may be under the slider's 1 %. */
  const showLevel = (g: number) => { lvl.value = String(Math.round(g * 100)); lvlNum.textContent = Math.round(g * 1000) / 10 + '%'; };
  const autoAlc = autoAlcBox(api, showLevel);
  lvl.addEventListener('input', () => { autoAlc.touched(); lvlNum.textContent = lvl.value + '%'; void api.setTxGain(Number(lvl.value) / 100); });
  lvl.addEventListener('change', async () => {
    try {
      const cur = await api.getSettings();
      cur.ft8 = { ...(cur.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false }), txLevel: Number(lvl.value) / 100 };
      await api.saveSettings(cur);
    } catch { /* the live level still applies even if saving fails */ }
  });

  /** Draws the state. */
  const paint = () => {
    goBtn.textContent = tuning ? 'Stop tune' : 'Start tune';
    goBtn.classList.toggle('danger', tuning);
    goBtn.classList.toggle('primary', !tuning);
    swrEl.textContent = swr === null ? (tuning ? '…' : '—') : swr.toFixed(2);
    swrEl.classList.toggle('bad', high);
    alcEl.textContent = alc === null ? '—' : `${Math.round(alc)} %`;
    const hot = tuning && high;
    warn.hidden = !hot;
    warn.textContent = hot ? '⚠ High SWR — still transmitting so you can adjust the ATU. Lower power or stop if it stays high.' : '';
  };

  // one listener for the shared window. Whether the carrier is on counts while it is closed too: its end comes after
  // closing, and missing it would leave the button on Stop
  api.onRadio((e: RadioEvent) => {
    if (e.type !== 'tune' && !dlg?.open) return;
    if (e.type === 'tune') { tuning = e.on; if (!e.on) { swr = null; alc = null; high = false; } paint(); }
    else if (e.type === 'swr') { swr = e.swr.swr; high = e.swr.high; paint(); }
    else if (e.type === 'alc') { alc = e.alc; paint(); }
  });

  goBtn.onclick = () => { void api.tune(!tuning); };

  /** Opens it. */
  const open = () => {
    if (!dlg) {
      dlg = document.body.appendChild(h('dialog', { class: 'modal tune-modal' }) as HTMLDialogElement);
      const form = h('form', { method: 'dialog' },
        h('h2', {}, 'Tune'),
        h('div', { class: 'body' },
          h('div', { class: 'tune-readout' },
            h('span', { class: 'note' }, 'SWR'), swrEl,
            h('span', { class: 'note' }, 'ALC'), alcEl),
          goBtn,
          warn,
          h('label', { class: 'tune-level full' }, h('span', { class: 'note' }, 'TX level'), lvl, lvlNum),
          h('div', { class: 'full' }, autoAlc.el),
          h('div', { class: 'full note' }, 'Keys a steady carrier to set drive or tune an ATU. It stops on its own after 30 seconds. High SWR warns but keeps transmitting so you can adjust; the radio still unkeys normal transmit on dangerous SWR.')),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'ghost', onclick: () => dlg!.close() }, 'Close')));
      // closing the window always stops the carrier, also when the news that it is on has not come yet
      dlg.addEventListener('close', () => { void api.tune(false); });
      dlg.replaceChildren(form);
    }
    swr = null; alc = null; high = false; paint();
    void api.getSettings().then(s => showLevel(s.ft8?.txLevel ?? 0.3));
    autoAlc.load();
    dlg.showModal();
  };
  return { open };
}
