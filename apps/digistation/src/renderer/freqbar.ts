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
 * Part of : User interface – Mode screens
 * Purpose : The frequency bar on every mode screen.
 *
 * The frequency bar on the mode screens: the mode's usual frequencies that the country set allows, a box to type any
 * dial frequency and a knob to nudge it, and whether the radio's dial now is in range. The same on every mode screen.
 */
import type { MyFreq, PacketApi, RigTune, Settings } from '../shared/types';
import { checkRange, choices, findCountry, sidebandAt, type ModeNow, type Sideband } from '../shared/bandplan.js';
import { bandOf, readDial } from '../shared/bands.js';
import { h, toast } from './ui.js';

/** What the screen tells the frequency bar. */
export interface FreqNow {
  mode: ModeNow;
  /** the radio's dial, Hz, when it is known */
  dialHz?: number;
  /** what to call it (default "Radio on") */
  dialName?: string;
  /** the screen's own dial setting: the list follows it when it changes */
  pick?: number;
  /** my own frequencies for this mode, listed after the usual ones (whatever the country: the bar says when one is out of range) */
  mine?: MyFreq[];
  /** the radio is transmitting: leave it alone */
  busy?: boolean;
  /** the radio mode to set for a sideband (the screen's own setting; none: leave it) */
  rigMode(sb: Sideband): RigTune['mode'];
}
/** The bar; call update when something changed. */
export interface FreqBar { el: HTMLElement; update(): void }

const mhz = (hz: number) => (hz / 1e6).toFixed(5).replace(/(\.\d{3}\d*?)0+$/, '$1');

/**
 * `after`: the radio was moved (the screen reads its status again).
 * `choose`: the screen has a dial setting of its own (`pick`): choosing in the list sets it at once, also without radio
 * control, and the list shows it when it is not one of the usual frequencies.
 * `saveMine`: keeps my own frequencies for the mode; the bar then has a button to add and remove them.
 */
export function createFreqBar(api: PacketApi, settings: () => Settings, now: () => FreqNow | null, after?: (dialHz: number) => void,
  choose?: (dialHz: number) => Promise<void>, saveMine?: (list: MyFreq[]) => Promise<void>): FreqBar {
  // Same behaviour on every mode screen: choosing a frequency in the list puts the radio on it straight away (no separate
  // "Tune radio" button to press). Without radio control, choosing just records it so the list and screen follow, and the
  // bar says to set the radio by hand.
  const sel = h('select', { class: 'band freq-sel', 'aria-label': 'Frequencies for this mode: choose one to put the radio on it' }) as HTMLSelectElement;
  const state = h('span', { class: 'freq-state' });
  const hint = h('span', { class: 'note' });
  const mineBtn = h('button', { type: 'button', class: 'ghost', hidden: !saveMine, title: 'Add a frequency of your own for this mode, such as a DXpedition\'s, or remove one' }, 'My frequencies…') as HTMLButtonElement;
  // type any dial frequency, and a knob to nudge it — the same on every mode screen
  const freqIn = h('input', { class: 'freq-type', inputmode: 'decimal', 'aria-label': 'Dial frequency in MHz', title: 'Type a dial frequency in MHz, then Enter' }) as HTMLInputElement;
  const knob = h('div', { class: 'freq-knob', tabindex: '0', role: 'slider', title: 'Scroll or drag to tune by the step beside it (arrow keys too)', 'aria-label': 'Tuning knob' }, h('span', { class: 'freq-knob-dot' }));
  const stepBtn = h('button', { type: 'button', class: 'ghost freq-step', title: 'Tuning step: click to change' }, '100 Hz') as HTMLButtonElement;
  const tuner = h('span', { class: 'freq-tuner' }, freqIn, h('span', { class: 'freq-unit note' }, 'MHz'), knob, stepBtn);
  const el = h('div', { class: 'freq-bar' }, h('span', { class: 'freq-label' }, 'Usual frequencies'), sel, mineBtn, tuner, state, hint);
  let drawn = '', tuning = false, picked: number | undefined;
  const STEPS = [10, 100, 1000]; // Hz
  let stepIx = 1, pending: number | null = null, qsyTimer = 0, spin = 0;
  const stepHz = () => STEPS[stepIx];
  const hasRig = () => { const k = settings().rig?.kind; return !!k && k !== 'vox'; };

  /** Draws the bar again: dial, list of frequencies, and whether the signal is inside the band. */
  function update() {
    const n = now();
    if (!n) return;
    const c = findCountry(settings().country);
    // where I can add my own, each one is named: STD, or the name I gave it
    const usual = choices(n.mode, c).map(x => (saveMine ? { ...x, note: x.note ? `STD · ${x.note}` : 'STD' } : x));
    const mine = (n.mine ?? []).filter(x => !usual.some(u => u.dialHz === x.hz))
      .map(x => ({ band: bandOf(x.hz) || 'SHF', dialHz: x.hz, sb: sidebandAt(n.mode, x.hz), note: x.name || 'DX' }));
    const list = [...usual, ...mine];
    // only redrawn when it differs, so a list that is open stays open
    const own = choose && n.pick && !list.some(x => x.dialHz === n.pick) ? n.pick : 0;
    const key = JSON.stringify([n.mode.name, c?.code, list, own]);
    if (key !== drawn) {
      const was = n.mode.name === JSON.parse(drawn || '[0]')[0] ? sel.value : '';
      drawn = key;
      sel.replaceChildren(...(list.length ? list.map(x => h('option', { value: `${x.dialHz} ${x.sb}` }, `${x.band} · ${mhz(x.dialHz)} MHz ${x.sb}${x.note ? ` · ${x.note}` : ''}`))
        : [h('option', { value: '' }, n.mode.usual.length && c ? `None in range for ${c.name}` : 'None known for this mode')]),
        ...(own ? [h('option', { value: `${own} ${sidebandAt(n.mode, own)}` }, `${mhz(own)} MHz · set now`)] : []));
      if (choose) picked = undefined; // the list shows the dial setting
      const keep = [...sel.options].find(o => o.value === was) ?? [...sel.options].find(o => o.text.startsWith('20m')) ?? sel.options[0];
      if (keep) sel.value = keep.value;
      sel.title = n.mode.kind === 'rx' ? 'Stations to listen to: the dial frequency' : `The radio's dial frequency for each band${c ? `, those ${c.name} allows. ${c.note}` : ''}`;
    }
    if (n.pick !== picked) {
      picked = n.pick;
      const o = [...sel.options].find(x => x.value.startsWith(`${n.pick} `));
      if (o) sel.value = o.value;
    }
    sel.disabled = (!list.length && !own) || !!n.busy || tuning;

    // keep the type-in box showing the current dial, unless the user is editing or mid-nudge
    if (document.activeElement !== freqIn && pending === null) {
      const d = n.dialHz ?? n.pick;
      freqIn.value = d ? mhz(d) : '';
    }
    freqIn.disabled = !!n.busy || tuning;
    knob.classList.toggle('disabled', !!n.busy || tuning);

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

  // Put the radio on a dial frequency. With radio control it QSYs at once; without, it records the choice so the screen
  // and list follow (the hint says to set the radio by hand). `quiet` skips the toast — used for the knob, which fires often.
  async function tuneTo(hz: number, sb?: Sideband, quiet = false) {
    const n = now();
    if (!n || !hz || n.busy) { update(); return; }
    const band = sb ?? sidebandAt(n.mode, hz);
    if (hasRig()) {
      tuning = true; update();
      try {
        const res = await api.rigTune({ dialHz: hz, mode: n.rigMode(band) });
        if (!res.ok) { toast(res.error ?? 'The radio was not tuned.', 'err'); picked = undefined; }
        else if (!quiet) { toast(`Radio on ${mhz(hz)} MHz`); after?.(hz); }
        else after?.(hz);
      } catch (e) { toast((e as Error).message, 'err'); picked = undefined; }
      finally { tuning = false; update(); }
    } else {
      try { if (choose) await choose(hz); else after?.(hz); } catch (e) { toast((e as Error).message, 'err'); picked = undefined; }
      update();
    }
  }

  sel.onchange = () => { const [hzStr, sb] = sel.value.split(' '); void tuneTo(Number(hzStr), sb as Sideband); };

  // type-in box: Enter applies, blur reverts to the real dial
  const typeIn = () => {
    const hz = readDial(freqIn.value);
    if (!hz) { toast('Give a dial frequency on an amateur band, in MHz: 14.090', 'err'); return; }
    pending = null; void tuneTo(hz);
  };
  freqIn.addEventListener('keydown', e => { if ((e as KeyboardEvent).key === 'Enter') { e.preventDefault(); typeIn(); } });
  freqIn.addEventListener('blur', () => { pending = null; update(); });

  // step chip cycles 10 Hz / 100 Hz / 1 kHz
  stepBtn.onclick = () => { stepIx = (stepIx + 1) % STEPS.length; stepBtn.textContent = stepHz() < 1000 ? `${stepHz()} Hz` : `${stepHz() / 1000} kHz`; };

  // the knob: nudge the dial by one step, show it live, and QSY the radio once movement settles (CAT cannot keep up tick-by-tick)
  const baseDial = () => {
    const n = now(); if (!n) return 0;
    if (n.dialHz) return n.dialHz;
    if (n.pick) return n.pick;
    const first = [...sel.options].find(o => /^\d/.test(o.value));
    return first ? Number(first.value.split(' ')[0]) : 0;
  };
  /** A turn of the knob. The radio is tuned when the knob rests, not at every step. */
  function nudge(dir: number) {
    const n = now(); if (!n || n.busy) return;
    const base = pending ?? baseDial();
    if (!base) return;
    pending = Math.max(0, base + dir * stepHz());
    freqIn.value = mhz(pending);
    spin = (spin + dir * 20) % 360; knob.style.setProperty('--spin', `${spin}deg`);
    clearTimeout(qsyTimer);
    qsyTimer = window.setTimeout(() => { const t = pending; pending = null; if (t) void tuneTo(t, undefined, true); }, 250);
  }
  const wheelTune = (e: WheelEvent) => { e.preventDefault(); nudge(e.deltaY < 0 ? 1 : -1); };
  knob.addEventListener('wheel', wheelTune, { passive: false });
  freqIn.addEventListener('wheel', wheelTune, { passive: false });
  knob.addEventListener('keydown', e => {
    const k = (e as KeyboardEvent).key;
    if (k === 'ArrowUp' || k === 'ArrowRight') { e.preventDefault(); nudge(1); }
    else if (k === 'ArrowDown' || k === 'ArrowLeft') { e.preventDefault(); nudge(-1); }
  });
  let dragY = 0, dragging = false, acc = 0;
  knob.addEventListener('pointerdown', e => { const p = e as PointerEvent; dragging = true; dragY = p.clientY; acc = 0; knob.setPointerCapture(p.pointerId); });
  knob.addEventListener('pointermove', e => {
    if (!dragging) return;
    const y = (e as PointerEvent).clientY; acc += dragY - y; dragY = y;
    while (acc >= 8) { acc -= 8; nudge(1); }
    while (acc <= -8) { acc += 8; nudge(-1); }
  });
  const endDrag = (e: Event) => { if (!dragging) return; dragging = false; try { knob.releasePointerCapture((e as PointerEvent).pointerId); } catch { /* not captured */ } };
  knob.addEventListener('pointerup', endDrag);
  knob.addEventListener('pointercancel', endDrag);
  mineBtn.onclick = () => {
    const n = now();
    if (n && saveMine) editMine(n, saveMine, update);
  };
  return { el, update };
}

/** the window to add and remove my own frequencies for the mode */
function editMine(n: FreqNow, save: (list: MyFreq[]) => Promise<void>, changed: () => void) {
  const dlg = (document.querySelector('#freq-dialog') as HTMLDialogElement | null)
    ?? document.body.appendChild(h('dialog', { id: 'freq-dialog', class: 'modal' }) as HTMLDialogElement);
  let list = [...(n.mine ?? [])];
  const freq = h('input', { placeholder: 'e.g. 14.090', inputmode: 'decimal' }) as HTMLInputElement;
  const name = h('input', { placeholder: 'DX', maxlength: 24 }) as HTMLInputElement;
  const rows = h('div', { class: 'full my-freqs' });
  /** Saves the list of my own frequencies. */
  const keep = async (next: MyFreq[]) => {
    try { await save(next); } catch (e) { toast((e as Error).message, 'err'); return false; }
    list = next; draw(); changed();
    return true;
  };
  /** Draws that list. */
  const draw = () => rows.replaceChildren(...(list.length ? list.map(x => h('div', { class: 'my-freq' },
    h('span', {}, `${bandOf(x.hz) || 'SHF'} · ${mhz(x.hz)} MHz · ${x.name || 'DX'}`),
    h('button', { type: 'button', class: 'ghost', onclick: () => { void keep(list.filter(y => y !== x)); } }, 'Remove')))
    : [h('span', { class: 'note' }, 'None yet.')]));
  const form = h('form', { method: 'dialog' },
    h('h2', {}, `My ${n.mode.name} frequencies`),
    h('div', { class: 'body' },
      h('label', {}, 'Dial frequency (MHz)', freq), h('label', {}, 'Name', name),
      h('div', { class: 'full note' }, 'They are listed after the standard ones (STD), under the name you give: a call, a place, or DX when left empty. Choose one there to go to it.'),
      rows),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'Close'),
      h('button', { type: 'submit', class: 'primary' }, 'Add')));
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const hz = readDial(freq.value);
    if (!hz) { toast('Give a dial frequency on an amateur band, in MHz: 14.090', 'err'); freq.focus(); return; }
    const next = [...list.filter(x => x.hz !== hz), { hz, name: name.value.trim() || undefined }].sort((a, b) => a.hz - b.hz);
    if (await keep(next)) { freq.value = name.value = ''; freq.focus(); }
  });
  draw();
  dlg.replaceChildren(form);
  dlg.showModal();
}
