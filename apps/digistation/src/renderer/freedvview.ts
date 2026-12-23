/**
 * File Name freedvview.ts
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
 * Purpose : The digital voice screen.
 *
 * The FreeDV screen: the mode, Start (receive), Talk, whether the decoder is locked and the SNR, and
 * where things are: the codec2 and RADE tools, the speaker and the microphone.
 */
import type { FreeDvEvent, FreeDvSettings, FreeDvStatus, PacketApi, Settings } from '../shared/types';
import { FREEDV_MODES } from '../shared/types.js';
import { voiceNow } from '../shared/bandplan.js';
import { createFreqBar } from './freqbar.js';
import { tunePopup } from './tunepopup.js';
import { h, toast } from './ui.js';

/** The digital voice screen, as app.ts uses it. */
export interface FreeDvView { tab: HTMLElement; view: HTMLElement; shown(): void; refresh(): void }

const clean = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** Makes the screen. */
export function createFreeDvView(api: PacketApi, settings: () => Settings, onClose: () => void, onActivate: () => void): FreeDvView {
  let st: FreeDvStatus = { running: false, talking: false, mode: settings().freedv?.mode ?? 'RADE', sync: false };
  const fs = (): FreeDvSettings => settings().freedv ?? {};

  const dot = h('span', { class: 'status-dot' });
  const tab = h('div', { class: 'tab', role: 'tab', onclick: onActivate }, dot, h('span', {}, 'Voice'),
    h('button', { class: 'close', title: 'Close (receiving goes on until Stop)', onclick: (e: Event) => { e.stopPropagation(); onClose(); } }, '×'));

  const modeSel = h('select', { class: 'band', title: 'FreeDV mode: the other station must use the same one' },
    ...FREEDV_MODES.map(m => h('option', { value: m.id, title: m.note }, m.label))) as HTMLSelectElement;
  const startBtn = h('button', { class: 'primary' }, 'Start') as HTMLButtonElement;
  const tuneBtn = h('button', { type: 'button', class: 'ghost', title: 'Open the Tune window: a steady carrier to set drive or an ATU, with live SWR' }, 'Tune') as HTMLButtonElement;
  tuneBtn.onclick = () => tunePopup(api).open();
  const talkBtn = h('button', { class: 'freedv-talk', title: 'Talk: keys the radio and sends your microphone in FreeDV; click again to go back to receiving' }, 'Talk') as HTMLButtonElement;
  const syncBox = h('div', { class: 'freedv-sync' });
  const modeNote = h('div', { class: 'note' });
  const problem = h('div', { class: 'freedv-problem' });

  /** why Talk was refused: stays until it works, as a passing note is easily missed */
  let refused = '';
  /** Saves a setting. */
  const set = async (p: Partial<FreeDvSettings>) => {
    try { st = await api.freedvSet(p); } catch (e) { toast(clean(e), 'err'); }
    render();
  };
  modeSel.onchange = () => void set({ mode: modeSel.value as FreeDvSettings['mode'] });
  startBtn.onclick = async () => {
    startBtn.disabled = true;
    try { st = st.running ? await api.freedvStop() : await api.freedvStart(); render(); } catch (e) { toast(clean(e), 'err'); } finally { startBtn.disabled = false; }
  };
  talkBtn.onclick = async () => {
    talkBtn.disabled = true;
    try { st = await api.freedvTalk(!st.talking); refused = ''; } catch (e) { refused = clean(e); toast(refused, 'err'); } finally { talkBtn.disabled = false; }
    render();
  };

  // ---------------- where things are
  const dirIn = (key: 'codec2Dir' | 'radeDir' | 'm17Dir', ph: string) => {
    const i = h('input', { type: 'text', placeholder: ph, spellcheck: false, value: fs()[key] ?? '' }) as HTMLInputElement;
    i.onchange = () => void set({ [key]: i.value });
    return i;
  };
  const codec2In = dirIn('codec2Dir', 'e.g. C:\\codec2\\build (has freedv_rx, freedv_tx)');
  const radeIn = dirIn('radeDir', 'e.g. C:\\rade_c\\build (has rade_rx_iq, rade_tx_iq, lpcnet_demo)');
  const m17In = dirIn('m17Dir', 'e.g. C:\\m17-tools\\build (has m17-mod, m17-demod)');
  const canIn = h('input', { type: 'number', min: 0, max: 15, step: 1, value: String(fs().m17Can ?? 10), style: 'width: 70px', title: 'Channel access number: like a CTCSS tone, stations on a channel usually agree on one' }) as HTMLInputElement;
  canIn.onchange = () => void set({ m17Can: Number(canIn.value) });
  const invIn = h('input', { type: 'checkbox', checked: !!fs().m17Invert }) as HTMLInputElement;
  invIn.onchange = () => void set({ m17Invert: invIn.checked });
  const speakerSel = h('select', { title: 'Where the voice you receive is heard' }) as HTMLSelectElement;
  const micSel = h('select', { title: 'The microphone you talk into' }) as HTMLSelectElement;
  speakerSel.onchange = () => void set({ speakerLabel: speakerSel.value });
  micSel.onchange = () => void set({ micLabel: micSel.value });
  /** Fills a list of sound devices; one that is gone stays in it, marked. */
  const fill = (sel: HTMLSelectElement, list: { label: string }[], cur: string | undefined, none: string) => {
    sel.replaceChildren(h('option', { value: '' }, none), ...list.map(d => h('option', { value: d.label }, d.label)));
    if (cur && !list.some(d => d.label === cur)) sel.append(h('option', { value: cur }, `${cur} (not found)`));
    sel.value = cur ?? '';
  };
  /** Reads the sound devices. */
  async function loadDevices() {
    try {
      const d = await api.audioDevices();
      const saved = (await api.getSettings()).freedv ?? {};
      fill(speakerSel, d.outputs.filter(x => x.id !== 'default' && x.id !== 'communications'), saved.speakerLabel, 'The computer\'s default');
      fill(micSel, d.inputs.filter(x => x.id !== 'default' && x.id !== 'communications'), saved.micLabel, 'The computer\'s default');
    } catch { /* no audio (web browser without the app's audio) */ }
  }
  const row = (label: string, el: HTMLElement, hint?: string) => h('label', { class: 'freedv-row' }, h('span', {}, label), el, hint ? h('small', { class: 'note' }, hint) : null);
  const toolRows = [
    row('codec2 tools', codec2In, 'For 700D, 700E, 1600, 700C, 2400A/B and 800XA: build codec2 (github.com/drowe67/codec2) and give its build folder.'),
    row('RADE tools', radeIn, 'For RADE V1 and V2: build rade_c (github.com/freedv/rade_c) and give its build folder.'),
    row('M17 tools', m17In, 'For M17: build m17-tools (github.com/M17-Project/m17-tools) and give its build folder.'),
  ];
  const setup = h('div', { class: 'freedv-setup' },
    ...toolRows,
    row('M17 channel', h('span', { class: 'freedv-inline' }, canIn, h('label', { class: 'freedv-check' }, invIn, 'The radio inverts the signal')), 'CAN 0–15 (10 if unsure). Tick "inverts" if you hear stations lock but no voice, or they can\'t decode you.'),
    row('Speaker', speakerSel, 'Received voice. Not the radio\'s sound card, or you will send it back out.'),
    row('Microphone', micSel, 'Your voice for Talk. The radio\'s own audio input and output stay as set in Settings → Digital modes.'),
  );

  const freq = createFreqBar(api, settings, () => ({ mode: voiceNow(st.mode), dialHz: st.dialHz, busy: st.talking, rigMode: sb => sb }), dialHz => { st = { ...st, dialHz }; render(); });

  /** Draws the state. */
  function render() {
    freq.update();
    modeSel.value = st.mode;
    startBtn.textContent = st.running ? 'Stop' : 'Start';
    startBtn.classList.toggle('primary', !st.running);
    talkBtn.textContent = st.talking ? 'Back to receive' : 'Talk';
    talkBtn.classList.toggle('on', st.talking);
    dot.className = `status-dot ${st.talking ? 'tx' : st.running ? (st.sync ? 'connected' : 'connecting') : ''}`;
    syncBox.className = `freedv-sync ${st.talking ? 'tx' : st.sync ? 'sync' : ''}`;
    syncBox.textContent = st.talking ? 'Transmitting' : !st.running ? 'Stopped' : st.sync ? `Locked${st.snr !== undefined ? ` · SNR ${Math.round(st.snr)} dB` : ''}${st.caller ? ` · ${st.caller}` : ''}` : `Listening: no ${st.mode === 'M17' ? 'M17' : 'FreeDV'} signal${st.caller ? ` · last heard ${st.caller}` : ''}`;
    modeNote.textContent = FREEDV_MODES.find(m => m.id === st.mode)?.note ?? '';
    const miss = st.missing?.length ? `${st.mode} needs ${st.missing.join(', ')}: not found in the folders set below.` : '';
    if (st.talking || !st.running) refused = '';
    problem.textContent = [refused, st.error, miss].filter(Boolean).join(' ');
    problem.hidden = !problem.textContent;
    // the tools came along: folders only show when some were set
    const own = [codec2In, radeIn, m17In].some(i => i.value);
    for (const r of toolRows) r.hidden = !!st.included && !own;
  }

  const view = h('section', { class: 'view freedv-view' },
    h('div', { class: 'toolbar' },
      h('div', { class: 'title' }, h('span', {}, 'FreeDV · M17'), h('span', { class: 'sub' }, 'digital voice')),
      modeSel, syncBox, startBtn, talkBtn, tuneBtn),
    freq.el,
    h('div', { class: 'freedv-body' },
      modeNote, problem,
      h('p', { class: 'note' }, 'FreeDV: put the radio on USB with its usual voice filter and turn speech processing off. On HF, RADE V1 is what most FreeDV stations use now. M17: an FM radio\'s 9600 Bd data port (flat audio); the sound card runs at 48 kHz. The transmit level is the digital modes\' one (Settings → Digital modes).'),
      setup));

  api.onFreedv((e: FreeDvEvent) => { if (e.type === 'status') { st = e.status; render(); } });
  render();

  return {
    tab, view,
    /** the app's settings changed (the country, the radio) */
    refresh: () => freq.update(),
    shown: () => {
      void api.freedvStatus().then(s => { st = s; render(); }).catch(() => undefined);
      // the folders as saved now (they may have been set from another window or the web page)
      void api.getSettings().then(s => {
        for (const [i, k] of [[codec2In, 'codec2Dir'], [radeIn, 'radeDir'], [m17In, 'm17Dir']] as const) if (document.activeElement !== i) i.value = s.freedv?.[k] ?? '';
        canIn.value = String(s.freedv?.m17Can ?? 10);
        invIn.checked = !!s.freedv?.m17Invert;
        render();
      }).then(loadDevices).catch(() => undefined);
    },
  };
}
