/**
 * File Name rttyview.ts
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
 * Purpose : The keyboard screen, for all keyboard modes.
 *
 * The keyboard screen (RTTY, PSK31 … PSK1000, QPSK31 … QPSK500, PSK125R … PSK1000R, PSK63RC4 … PSK1000RC2, PSK63F, PSK125C12 … PSK1000C2, 8PSK125 … 8PSK1000, 8PSK125F … 8PSK1200F, OFDM500F … OFDM3500, Olivia, Contestia, JTTY, CW, THOR, DominoEX, MT63, Throb, FSQ, IFKP, NAVTEX, WEFAX, SSTV, MFSK, Hell): waterfall (click to put the tones on a signal), received text with what we sent
 * in between, the QSO line (call, reports, name, QTH, notes → Log), the typing box (live while
 * transmitting) and the macro keys F1–F8.
 */
import type { Detection, KeyboardMode, PacketApi, RttyEvent, RttyMacro, RttySettings, RttyStatus, ScanClip, Settings, SstvPic } from '../shared/types';
import { FSQ_BW_HZ, FSQ_KEYBOARD_SPEEDS, IFKP_BW_HZ, IFKP_KEYBOARD_SPEEDS, NAVTEX_KEYBOARD_MODES, WEFAX_KEYBOARD_LPMS, WEFAX_KEYBOARD_MODES, RTTY_BAUDS, RTTY_SHIFTS, HELL_KEYBOARD_MODES, HELL_WIDTH_HZ, DOMINO_BW_HZ, DOMINO_KEYBOARD_SPEEDS, MT63_KEYBOARD_SPEEDS, THROB_BW_HZ, THROB_KEYBOARD_SPEEDS, MFSK_BW_HZ, MFSK_KEYBOARD_SPEEDS, PSK_KEYBOARD_MODES, THOR_BW_HZ, THOR_KEYBOARD_SPEEDS } from '../shared/types.js';
import { keyboardNow } from '../shared/bandplan.js';
import { createFreqBar } from './freqbar.js';
import { tunePopup } from './tunepopup.js';
import { h, toast } from './ui.js';
import { MODE_FAMILIES, SSTV_KEYBOARD_MODES, modeFamily, modeHzKey, orderedModes } from '../shared/types.js';
import { SCAN_KINDS, scanAction, scanPlan, tunedOf, type ScanAction } from '../shared/scanactions.js';
import { PALETTE } from './ft8view.js';

const WF_MAX_HZ = 3200;

/** The keyboard screen, as app.ts uses it. */
export interface RttyView { tab: HTMLElement; view: HTMLElement; shown(): void; setMode(m: KeyboardMode): Promise<void>; refresh(): void }

const CALL_RE = /^(?=.*\d)(?=.*[A-Z])[A-Z0-9]{1,3}[0-9][A-Z0-9]{0,4}(\/[A-Z0-9]{1,4})?$/;
const clean = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** the framing, shown only when it is not the usual 5 bits, no parity, 1.5 stop bits */
function framingText(s: RttySettings): string {
  const bits = s.rttyBits ?? 5, parity = bits === 5 ? 'none' : s.rttyParity ?? 'none', stop = s.rttyStop ?? 1.5;
  if (bits === 5 && stop === 1.5) return '';
  return `${bits} bits${parity === 'none' ? '' : `, ${parity} parity`}, ${stop} stop, `;
}

/** Makes the screen, for every keyboard mode. A new mode needs its settings row here. */
export function createRttyView(api: PacketApi, settings: () => Settings, onClose: () => void, onActivate: () => void): RttyView {
  let st: RttyStatus | null = null;
  let loaded = false;
  let timeOn = 0;
  const rs = (): RttySettings => st?.settings ?? (settings().rtty as RttySettings);

  // ---------------- toolbar
  const dot = h('span', { class: 'status-dot' });
  const tabLabel = h('span', {}, 'RTTY');
  const titleText = h('b', {}, 'RTTY');
  const tab = h('div', { class: 'tab', role: 'tab', onclick: onActivate }, dot, tabLabel,
    h('button', { class: 'close', title: 'Close (receiving keeps going until Stop)', onclick: (e: Event) => { e.stopPropagation(); onClose(); } }, '×'));
  const startBtn = h('button', { class: 'primary' }, 'Start') as HTMLButtonElement;
  const modeName = (m: string) => (m === 'OLIVIA' ? 'Olivia' : m === 'CONTESTIA' ? 'Contestia' : m === 'HELL' ? 'Hell' : m === 'DOMINO' ? 'DominoEX' : m === 'THROB' ? 'Throb' : m === 'FSQ' ? 'FSQ' : m === 'IFKP' ? 'IFKP' : m === 'NAVTEX' ? 'NAVTEX' : m === 'WEFAX' ? 'WEFAX' : m);
  /** fldigi's MT63 names: MT63-1KL is MT63 1000 Hz wide, long interleave */
  const mt63Name = (p: string) => p.replace('-1K', '-1000').replace('-2K', '-2000').replace(/S$/, ' short').replace(/L$/, ' long');
  const mt63Bw = (p: string) => (p.startsWith('MT63-500') ? 500 : p.startsWith('MT63-2K') ? 2000 : 1000);
  const modeSel = h('select', { class: 'band', title: 'Mode' }, ...MODE_FAMILIES.flatMap(f => f.modes).map(m => h('option', { value: m }, modeName(m)))) as HTMLSelectElement;
  const wpmSel = h('select', { class: 'band', title: 'CW sending speed, words per minute. The receiver follows the other station\'s speed on its own.' },
    ...[5, 8, 10, 12, 13, 15, 18, 20, 22, 25, 28, 30, 35, 40].map(w => h('option', { value: w }, `${w} WPM`))) as HTMLSelectElement;
  wpmSel.onchange = () => set({ cwWpm: Number(wpmSel.value) });
  const oliviaSel = h('select', { class: 'band', title: 'Olivia speed: tones / bandwidth in Hz. Both stations must use the same. More tones and a wider band are faster; fewer and narrower are better in noise.' },
    ...['8/250', '8/500', '16/500', '16/1000', '32/1000'].map(p => h('option', { value: p }, `Olivia ${p}`))) as HTMLSelectElement;
  const contestiaSel = h('select', { class: 'band', title: 'Contestia speed: tones / bandwidth in Hz. Both stations must use the same. Capitals, figures and a few signs only.' },
    ...['4/125', '4/250', '8/250', '8/500', '16/500', '16/1000', '32/1000'].map(p => h('option', { value: p }, `Contestia ${p}`))) as HTMLSelectElement;
  const thorName = (p: string) => (p === 'THOR-M' ? 'THOR Micro' : p.includes('X') ? `THOR ${p.slice(4).replace('X', 'x')}` : p);
  const thorSel = h('select', { class: 'band', title: 'THOR speed. Both stations must use the same. THOR16 is the usual one; slower speeds are narrower and copy weaker signals (Micro: 2 baud, 36 Hz wide, for the low bands). THOR 25x4, 50x1, 50x2 and 100 are fast modes with a stronger code, 0.9 to 1.8 kHz wide.' },
    ...THOR_KEYBOARD_SPEEDS.map(p => h('option', { value: p }, thorName(p)))) as HTMLSelectElement;
  const domName = (p: string) => (p === 'DOM-M' ? 'DominoEX Micro' : `DominoEX ${p.slice(3)}`);
  const dominoSel = h('select', { class: 'band', title: 'DominoEX speed. Both stations must use the same. DominoEX 11 and 16 are the usual ones; slower speeds are narrower and copy weaker signals; Micro (2 baud, 36 Hz wide) is for very weak signals on the low bands.' },
    ...DOMINO_KEYBOARD_SPEEDS.map(p => h('option', { value: p }, domName(p)))) as HTMLSelectElement;
  const mt63Sel = h('select', { class: 'band', title: 'MT63 width and interleave. Both stations must use the same. MT63-1000 long is the usual one (EmComm nets); long interleave copies through deeper fades but takes longer to start printing (about 6 s at 1000 Hz). Changing the width puts the signal back at fldigi\'s place: the lowest carrier at 500 Hz.' },
    ...MT63_KEYBOARD_SPEEDS.map(p => h('option', { value: p }, mt63Name(p)))) as HTMLSelectElement;
  /** "Throb 2", "ThrobX 1" */
  const throbName = (p: string) => (p.startsWith('THROBX') ? `ThrobX ${p.slice(6)}` : `Throb ${p.slice(5)}`);
  const throbSel = h('select', { class: 'band', title: 'Throb speed. Both stations must use the same. Throb 1, 2 and 4 send about 1, 2 or 4 characters a second; Both send capitals only; ThrobX has more signs (# " + ; : ! and others). Throb 4 and ThrobX 4 are twice as wide. Slower copies weaker signals.' },
    ...THROB_KEYBOARD_SPEEDS.map(p => h('option', { value: p }, throbName(p)))) as HTMLSelectElement;
  const hellName = (m: string) => ({ FELDHELL: 'Feld Hell', SLOWHELL: 'Slow Hell', HELLX5: 'Feld Hell X5', HELLX9: 'Feld Hell X9', FSKH245: 'FSK Hell-245', FSKH105: 'FSK Hell-105', HELL80: 'Hell 80' } as Record<string, string>)[m] ?? 'Feld Hell';
  const hellSel = h('select', { class: 'band', title: 'Hell mode. Both stations must use the same. Feld Hell keys the carrier on and off; Slow Hell is 8 times slower, X5 and X9 5 and 9 times faster (X9 is 2.6 kHz wide); FSK Hell-245 and -105 and Hell 80 send two tones' },
    ...HELL_KEYBOARD_MODES.map(m => h('option', { value: m }, hellName(m)))) as HTMLSelectElement;
  const mfskSel = h('select', { class: 'band', title: 'MFSK speed. Both stations must use the same. MFSK16 is the usual one; the slower speeds copy weaker signals, the faster ones send more (MFSK64 is 1 kHz wide, MFSK128 2 kHz). MFSK64L and MFSK128L are the same with a long interleave: they ride out fades of a couple of seconds, and the text shows about 20 s after it is sent. MFSK4 and MFSK8 use 32 tones, MFSK31 8.' },
    ...MFSK_KEYBOARD_SPEEDS.map(p => h('option', { value: p }, p))) as HTMLSelectElement;
  /** "FSQ 4.5" */
  const fsqName = (p: string) => p.replace('FSQ-', 'FSQ ');
  const fsqSel = h('select', { class: 'band', title: 'FSQ speed (baud). The other station must use the same. 4.5 is fldigi\'s usual one; 1.5 and 2 copy weaker signals, 6 is quicker. Every transmission starts with your call and its checksum (FSQCALL directed form). Type a call first to direct a message (allcall for everyone)' },
    ...FSQ_KEYBOARD_SPEEDS.map(p => h('option', { value: p }, fsqName(p)))) as HTMLSelectElement;
  /** "IFKP 1.0" */
  const ifkpName = (p: string) => p.replace('IFKP-', 'IFKP ');
  const ifkpSel = h('select', { class: 'band', title: 'IFKP speed. The other station must use the same. 1.0 (3.9 baud) is fldigi\'s usual one; 0.5 copies weaker signals, 2.0 is quicker' },
    ...IFKP_KEYBOARD_SPEEDS.map(p => h('option', { value: p }, ifkpName(p)))) as HTMLSelectElement;
  /** "SITOR-B" */
  const navtexName = (m: string) => (m === 'SITORB' ? 'SITOR-B' : 'NAVTEX');
  const navtexSel = h('select', { class: 'band', title: 'NAVTEX: messages between ZCZC and NNNN, their header shown above. SITOR-B: the same signal, the text as it comes. Receive only: on 518 kHz or 490 kHz put the dial 1 kHz lower, USB, and the signal at 1000 Hz' },
    ...NAVTEX_KEYBOARD_MODES.map(m => h('option', { value: m }, navtexName(m)))) as HTMLSelectElement;
  /** "WEFAX IOC 576" */
  const wefaxName = (m: string) => (m === 'WEFAX288' ? 'WEFAX IOC 288' : 'WEFAX IOC 576');
  const wefaxSel = h('select', { class: 'band', title: 'WEFAX index of cooperation: 576 (1809 pixels a line) is what almost every station sends; 288 (904) is rare. Receive only: put the dial 1.9 kHz below the station\'s frequency, USB' },
    ...WEFAX_KEYBOARD_MODES.map(m => h('option', { value: m }, m === 'WEFAX288' ? 'IOC 288' : 'IOC 576'))) as HTMLSelectElement;
  const sstvSel = h('select', { class: 'band', title: 'SSTV: the mode a picture is sent in, and the one a picture started with Start picture is read in. A picture heard with a VIS code (most are) picks its own mode.' },
    ...SSTV_KEYBOARD_MODES.map(([id, name]) => h('option', { value: id }, name))) as HTMLSelectElement;
  const sstvName = (id: string | undefined) => SSTV_KEYBOARD_MODES.find(m => m[0] === id)?.[1] ?? 'Martin 1';
  const picBtn = h('button', { title: 'SSTV: read a picture now in the mode chosen (for one whose VIS code was missed), or end the one coming in (it is saved)' }, 'Start picture') as HTMLButtonElement;
  const lpmSel = h('select', { class: 'band', title: 'WEFAX lines a minute: 120 for almost every chart' },
    ...WEFAX_KEYBOARD_LPMS.map(n => h('option', { value: String(n) }, `${n} lpm`))) as HTMLSelectElement;
  const pskSideSel = h('select', { class: 'band', title: 'Radio mode set when PSK, Olivia, Contestia, THOR, DominoEX, MT63, Throb, FSQ, IFKP, MFSK, Hell, JTTY or CW starts (they are sent on USB: CW is a keyed audio tone)' },
    h('option', { value: 'USB' }, 'USB'), h('option', { value: 'DATA' }, 'Data (USB-D)'), h('option', { value: 'leave' }, 'Leave the radio')) as HTMLSelectElement;
  /** PSK and Olivia: one signal at one audio frequency, no mark/space */
  const isPsk = () => (rs().mode ?? 'RTTY') !== 'RTTY';
  const isOlivia = () => rs().mode === 'OLIVIA';
  const isContestia = () => rs().mode === 'CONTESTIA';
  const isJtty = () => rs().mode === 'JTTY';
  const isCw = () => rs().mode === 'CW';
  const isThor = () => rs().mode === 'THOR';
  const isDomino = () => rs().mode === 'DOMINO';
  const isMt63 = () => rs().mode === 'MT63';
  const isThrob = () => rs().mode === 'THROB';
  const isFsq = () => rs().mode === 'FSQ';
  const isIfkp = () => rs().mode === 'IFKP';
  const isNavtex = () => rs().mode === 'NAVTEX';
  const isWefax = () => rs().mode === 'WEFAX';
  const isSstv = () => rs().mode === 'SSTV';
  const isHell = () => rs().mode === 'HELL';
  const isMfsk = () => rs().mode === 'MFSK';
  const jttyProfSel = h('select', { class: 'band', title: 'JTTY contest exchange packing: both stations should use the same. Plain text works for everything; Field Day and RTTY Roundup send their exchanges in fewer frames.' },
    h('option', { value: 'unknown' }, 'JTTY: plain'), h('option', { value: 'field-day' }, 'JTTY: Field Day'), h('option', { value: 'rtty-roundup' }, 'JTTY: RTTY Roundup')) as HTMLSelectElement;
  jttyProfSel.onchange = () => set({ jttyProfile: jttyProfSel.value as RttySettings['jttyProfile'] });
  const baudSel = h('select', { class: 'band', title: 'Speed, baud (45.45 is the usual amateur speed)' }, ...RTTY_BAUDS.map(b => h('option', { value: b }, `${b} Bd`))) as HTMLSelectElement;
  const shiftSel = h('select', { class: 'band', title: 'Shift, Hz (170 is the usual amateur shift; Custom for any other)' },
    ...RTTY_SHIFTS.map(s => h('option', { value: s }, `${s} Hz`)), h('option', { value: 'custom' }, 'Custom…')) as HTMLSelectElement;
  const customShift = h('input', { type: 'number', min: 20, max: 1000, step: 1, class: 'custom-shift', title: 'Custom shift, Hz (20 to 1000)' }) as HTMLInputElement;
  let customOpen = false;
  // fldigi's framing options; both stations must use the same (5 bits, no parity, 1.5 stop bits is the usual amateur RTTY)
  const bitsSel = h('select', { class: 'band', title: 'Data bits: 5 is Baudot, the usual amateur RTTY; 7 and 8 send plain ASCII (lower case too, no letters/figures shifts). Both stations must use the same.' },
    h('option', { value: 5 }, '5 bits'), h('option', { value: 7 }, '7 bits'), h('option', { value: 8 }, '8 bits')) as HTMLSelectElement;
  const paritySel = h('select', { class: 'band', title: "Parity bit after the data (7 and 8 bits only), with fldigi's names; a character whose parity bit is wrong is not printed. Both stations must use the same." },
    h('option', { value: 'none' }, 'No parity'), h('option', { value: 'even' }, 'Even parity'), h('option', { value: 'odd' }, 'Odd parity'), h('option', { value: 'zero' }, 'Parity 0'), h('option', { value: 'one' }, 'Parity 1')) as HTMLSelectElement;
  const stopSel = h('select', { class: 'band', title: 'Stop bits (1.5 is the usual; the receiver reads any of them, this sets what is sent)' },
    h('option', { value: 1 }, '1 stop'), h('option', { value: 1.5 }, '1.5 stop'), h('option', { value: 2 }, '2 stop')) as HTMLSelectElement;
  const sideSel = h('select', { class: 'band', title: 'Radio mode set when RTTY starts (and for tuning from the DX cluster)' },
    h('option', { value: 'LSB' }, 'LSB (normal)'), h('option', { value: 'USB' }, 'USB'), h('option', { value: 'DATA' }, 'Data (USB-D)'), h('option', { value: 'leave' }, 'Leave the radio')) as HTMLSelectElement;
  const revBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const pilotBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  // RSID, fldigi's mode ID: listen for it (show what it is, or switch to it), and send it
  const rxidSel = h('select', { class: 'band', title: "Mode IDs heard (fldigi's RSID, SSTV's VIS code): show which mode it is and where, or switch to it" },
    h('option', { value: 'off' }, 'RxID off'), h('option', { value: 'show' }, 'RxID'), h('option', { value: 'switch' }, 'RxID + switch')) as HTMLSelectElement;
  const txidBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const scanBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const detectText = h('span');
  const detectGo = h('button', { class: 'small' }, 'Switch') as HTMLButtonElement;
  const detectBar = h('div', { class: 'ft8-status note rsid-bar', hidden: true }, detectText, ' ', detectGo,
    h('button', { class: 'small', title: 'Close', onclick: () => { detectBar.hidden = true; } }, '×'));
  const squelch = h('input', { type: 'range', min: 0, max: 0.9, step: 0.05, title: 'Squelch: hide noise' }) as HTMLInputElement;
  const meterBar = h('i');
  const meter = h('div', { class: 'level', title: 'How clear the signal is: tune for the longest bar' }, h('div', { class: 'lvl-bar' }, meterBar), h('span', { class: 'lvl-text' }, 'signal'));
  const freqText = h('span', { class: 'clock', title: 'Tones (mark / space), Hz' }, '');
  const statusLine = h('div', { class: 'ft8-status note' });

  /** when the user last changed the receiver (the scanner's Decode leaves it alone for a while after) */
  let userAt = 0;
  const set = async (p: Partial<RttySettings>, auto = false) => { if (!auto) userAt = Date.now(); try { st = await api.rttySet(p); } catch (e) { toast(clean(e), 'err'); } render(); };
  baudSel.onchange = () => set({ baud: Number(baudSel.value) });
  bitsSel.onchange = () => set({ rttyBits: Number(bitsSel.value) as RttySettings['rttyBits'] });
  paritySel.onchange = () => set({ rttyParity: paritySel.value as RttySettings['rttyParity'] });
  stopSel.onchange = () => set({ rttyStop: Number(stopSel.value) as RttySettings['rttyStop'] });
  shiftSel.onchange = () => {
    customOpen = shiftSel.value === 'custom';
    if (customOpen) { render(); customShift.focus(); customShift.select(); } else void set({ shift: Number(shiftSel.value) });
  };
  customShift.onchange = () => { const v = Number(customShift.value); if (v >= 20 && v <= 1000) void set({ shift: Math.round(v) }); else render(); };
  sideSel.onchange = () => set({ sideband: sideSel.value as RttySettings['sideband'], reverse: sideSel.value === 'USB' || sideSel.value === 'DATA' });
  revBox.onchange = () => set({ reverse: revBox.checked });
  pilotBox.onchange = () => set({ pskPilot: pilotBox.checked });
  rxidSel.onchange = () => set({ rsidRx: rxidSel.value as RttySettings['rsidRx'] });
  txidBox.onchange = () => set({ rsidTx: txidBox.checked });
  scanBox.onchange = () => set({ scanRx: scanBox.checked });
  /** go to what a detector found: its mode, speed and frequency (a hidden mode too) */
  const goTo = (d: Detection, auto = false) => {
    if (!d.mode) return;
    const key = modeHzKey(d.mode);
    void set({ mode: d.mode, ...(d.settings ?? {}), ...(key ? { [key]: Math.round(d.hz) } : {}) }, auto);
  };
  /** Shows a mode that RSID or a VIS code named, or goes to it. */
  const detected = (d: Detection) => {
    if (d.eot) return;
    const t = new Date(d.at), when = `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}:${String(t.getUTCSeconds()).padStart(2, '0')}Z`;
    const what = `${d.source === 'vis' ? 'VIS' : 'RSID'} ${when}: ${d.label} at ${Math.round(d.hz)} Hz`;
    const auto = (rs().rsidRx ?? 'show') === 'switch' && !!d.mode && !st?.transmitting;
    detectText.textContent = !d.mode ? `${what} (not a mode DigiStation has)` : auto ? `${what}: switched to it` : what;
    detectGo.hidden = !d.mode || auto;
    detectGo.onclick = () => { goTo(d); detectBar.hidden = true; };
    detectBar.hidden = false;
    if (auto) goTo(d);
  };
  modeSel.onchange = () => set({ mode: modeSel.value as KeyboardMode });
  pskSideSel.onchange = () => set({ pskSideband: pskSideSel.value as RttySettings['pskSideband'] });
  oliviaSel.onchange = () => set({ oliviaPreset: oliviaSel.value });
  contestiaSel.onchange = () => set({ contestiaPreset: contestiaSel.value });
  thorSel.onchange = () => set({ thorSpeed: thorSel.value });
  dominoSel.onchange = () => set({ dominoSpeed: dominoSel.value });
  mt63Sel.onchange = () => set({ mt63Speed: mt63Sel.value });
  throbSel.onchange = () => set({ throbSpeed: throbSel.value });
  fsqSel.onchange = () => set({ fsqSpeed: fsqSel.value });
  ifkpSel.onchange = () => set({ ifkpSpeed: ifkpSel.value });
  navtexSel.onchange = () => set({ navtexMode: navtexSel.value });
  wefaxSel.onchange = () => set({ wefaxMode: wefaxSel.value });
  sstvSel.onchange = async () => { await set({ sstvMode: sstvSel.value }); sstvPrepare(); };
  picBtn.onclick = async () => { try { st = await api.rttyPicture(st?.sstvReceiving ? 'end' : 'start'); render(); } catch (e) { toast(clean(e), 'err'); } };
  lpmSel.onchange = () => set({ wefaxLpm: Number(lpmSel.value) });
  // SSTV send: a picture chosen, fitted to the mode's size (filling it, the middle kept), the text on it top left
  const sstvFile = h('input', { type: 'file', accept: 'image/*', hidden: true }) as HTMLInputElement;
  const sstvPickBtn = h('button', { title: 'SSTV: choose a picture to send (it is fitted to the mode chosen, filling it)' }, 'Picture…') as HTMLButtonElement;
  const sstvTextIn = h('input', { class: 'band', size: 10, maxlength: 40, placeholder: 'Text on it', style: 'width: 9em; flex: none', title: 'SSTV: text written on the picture sent, top left (your call, by default); empty for none' }) as HTMLInputElement;
  const sstvGalleryBtn = h('button', { class: 'ghost', title: 'SSTV: the pictures received, newest first, with when, the mode and the frequency', onclick: () => void showGallery() }, 'Gallery…') as HTMLButtonElement;
  const sstvSendBtn = h('button', { title: 'SSTV: send the picture in the mode chosen (its VIS code first), or stop sending' }, 'Send picture') as HTMLButtonElement;
  let sstvImg: ImageBitmap | null = null;
  const sstvTextNow = () => rs().sstvText ?? settings().mycall ?? '';
  /** the picture to send at the mode's size, as RGB; also shown on the SSTV screen */
  const sstvPrepare = (): { rgb: Uint8Array; id: string } | null => {
    if (!sstvImg) return null;
    const id = sstvSel.value, mode = SSTV_KEYBOARD_MODES.find(m => m[0] === id);
    if (!mode) return null;
    const [, , w, ht] = mode;
    const c = document.createElement('canvas'); c.width = w; c.height = ht;
    const g = c.getContext('2d')!;
    g.fillStyle = '#000'; g.fillRect(0, 0, w, ht);
    const k = Math.max(w / sstvImg.width, ht / sstvImg.height);
    g.drawImage(sstvImg, (w - sstvImg.width * k) / 2, (ht - sstvImg.height * k) / 2, sstvImg.width * k, sstvImg.height * k);
    const text = sstvTextNow().trim();
    if (text) {
      g.font = `bold ${Math.round(ht / 8)}px sans-serif`; g.textBaseline = 'top';
      g.lineWidth = Math.max(2, ht / 60); g.strokeStyle = '#000'; g.fillStyle = '#fff'; g.lineJoin = 'round';
      g.strokeText(text, w * 0.03, ht * 0.03, w * 0.94); g.fillText(text, w * 0.03, ht * 0.03, w * 0.94);
    }
    const px = g.getImageData(0, 0, w, ht).data, rgb = new Uint8Array(w * ht * 3);
    for (let i = 0, j = 0; i < w * ht; i++, j += 4) { rgb[3 * i] = px[j]; rgb[3 * i + 1] = px[j + 1]; rgb[3 * i + 2] = px[j + 2]; }
    // the black and white modes send its brightness: shown so
    if (['BW8', 'BW12', 'FAX480'].includes(id)) {
      for (let j = 0; j < px.length; j += 4) px[j] = px[j + 1] = px[j + 2] = Math.round(0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2]);
    }
    if (sstvCanvas.width !== w || sstvCanvas.height !== ht) { sstvCanvas.width = w; sstvCanvas.height = ht; }
    sg.putImageData(new ImageData(px, w, ht), 0, 0);
    return { rgb, id };
  };
  sstvPickBtn.onclick = () => sstvFile.click();
  sstvFile.onchange = async () => {
    const file = sstvFile.files?.[0];
    if (!file) return;
    try { sstvImg = await createImageBitmap(file); sstvPrepare(); render(); } catch { toast('That file is not a picture', 'err'); }
    sstvFile.value = '';
  };
  sstvTextIn.onchange = async () => { await set({ sstvText: sstvTextIn.value }); sstvPrepare(); };
  sstvSendBtn.onclick = async () => {
    try {
      if (st?.sstvSending) { await api.rttyAbort(); return; }
      const p = sstvPrepare();
      if (!p) { toast('Choose a picture first', 'err'); return; }
      let bin = '';
      for (let i = 0; i < p.rgb.length; i += 0x8000) bin += String.fromCharCode(...p.rgb.subarray(i, i + 0x8000));
      st = await api.rttySendPicture(btoa(bin), p.id); render();
    } catch (e) { toast(clean(e), 'err'); }
  };
  hellSel.onchange = () => set({ hellMode: hellSel.value, ...(hellSel.value === 'HELLX9' ? { hellHz: 1700 } : {}) });
  mfskSel.onchange = () => set({ mfskSpeed: mfskSel.value });
  squelch.onchange = () => set({ squelch: Number(squelch.value) });
  startBtn.onclick = async () => {
    try { st = st?.running ? await api.rttyStop() : await api.rttyStart(); render(); } catch (e) { toast(clean(e), 'err'); }
  };

  // ---------------- waterfall
  const canvas = h('canvas', { width: 640, height: 150, class: 'wf' }) as HTMLCanvasElement;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#080c1c';
  g.fillRect(0, 0, canvas.width, canvas.height);
  const markLine = h('div', { class: 'wf-tone mark', title: 'Mark' });
  const spaceLine = h('div', { class: 'wf-tone space', title: 'Space' });
  const axis = h('div', { class: 'wf-axis' }, ...[0, 500, 1000, 1500, 2000, 2500, 3000].map(f =>
    h('span', { style: `left:${(f / WF_MAX_HZ) * 100}%` }, f ? `${f}` : '0 Hz')));
  // the mode scanner: what each signal is, over it on the waterfall and in a list under it (click one to go to it)
  const scanMarks = h('div', { class: 'wf-scan' });
  const scanList = h('div', { class: 'scan-list', hidden: true });
  /** Shows what the scanner found, or goes to it. */
  const showScan = (signals: Detection[]) => {
    // Decode: go to a sure signal of a kind set to decode, when the receiver is free; Ignore: leave it out
    const plan = st ? scanPlan(signals, rs().scanActions, tunedOf(st.settings), { now: Date.now(), userAt, transmitting: st.transmitting }) : { shown: signals };
    if (plan.go) {
      const d = plan.go, t = new Date(), z = (n: number) => String(n).padStart(2, '0');
      detectText.textContent = `Scan ${z(t.getUTCHours())}:${z(t.getUTCMinutes())}:${z(t.getUTCSeconds())}Z: ${d.label} at ${Math.round(d.hz)} Hz: switched to it (Decode)`;
      detectGo.hidden = true;
      detectBar.hidden = false;
      goTo(d, true);
    }
    const list = [...plan.shown].sort((a, b) => a.hz - b.hz);
    scanMarks.replaceChildren(...list.map(d => h('span', {
      class: `wf-scan-mark${d.sure ? ' sure' : ''}`, title: `${d.label} at ${Math.round(d.hz)} Hz${d.measured ? `: ${d.measured}` : ''}`,
      style: `left:${(d.hz / WF_MAX_HZ) * 100}%;width:${Math.max(0.4, ((d.width ?? 0) / WF_MAX_HZ) * 100)}%`,
    }, h('b', {}, d.label.replace(/ \(.*\)$/, '').split(' or ')[0] + (d.label.includes(' or ') ? ' …' : '')))));
    scanList.replaceChildren(...list.map(d => {
      const row = h('button', {
        class: `small scan-item${d.sure ? ' sure' : ''}`, disabled: !d.mode,
        title: d.mode ? `Go to ${d.label.split(' or ')[0]} at ${Math.round(d.hz)} Hz${d.measured ? `\n${d.measured}` : ''}` : (d.measured ?? 'Not a mode DigiStation has'),
      }, `${Math.round(d.hz)} Hz · ${d.label}${scanAction(rs().scanActions, d) === 'decode' ? ' · Decode' : ''}`) as HTMLButtonElement;
      row.onclick = () => goTo(d);
      // a clip of it (WAV, picture, what was measured), to look at later or ask an AI about
      const clip = h('button', { class: 'small ghost scan-clip', title: `Save a 6 s clip of the signal at ${Math.round(d.hz)} Hz (WAV, a picture of it and what the scanner measured), to look at later or ask an AI what it is` }, 'Clip') as HTMLButtonElement;
      clip.onclick = async () => {
        clip.disabled = true;
        try { const c = await api.scanClip(d); toast(`Clip saved: ${c.id}`, 'ok'); } catch (e) { toast(clean(e), 'err'); }
        clip.disabled = false;
      };
      return h('span', { class: 'scan-row' }, row, clip);
    }));
    scanList.hidden = !list.length;
  };
  const wf = h('div', { class: 'wf-wrap', title: 'Click the middle of a signal (RTTY: between its two tones; Olivia, THOR and DominoEX: the middle of the signal, within a few Hz; MT63: the middle of the block, within about 10 Hz; Throb: the middle, within a few Hz; CW: on the tone, within about 20 Hz)' }, canvas, scanMarks, markLine, spaceLine, axis);
  canvas.addEventListener('click', e => {
    if (isSstv()) return;    // SSTV is read wherever it is: 1200 … 2300 Hz
    const r = canvas.getBoundingClientRect();
    const hz = Math.round(((e.clientX - r.left) / r.width) * WF_MAX_HZ);
    void set(isMfsk() ? { mfskHz: hz } : isHell() ? { hellHz: hz } : isThor() ? { thorHz: hz } : isDomino() ? { dominoHz: hz } : isMt63() ? { mt63Hz: hz } : isThrob() ? { throbHz: hz } : isFsq() ? { fsqHz: hz } : isIfkp() ? { ifkpHz: hz } : isNavtex() ? { navtexHz: hz } : isWefax() ? { wefaxHz: hz } : isCw() ? { cwHz: hz } : isJtty() ? { jttyHz: hz } : isContestia() ? { contestiaHz: hz } : isOlivia() ? { oliviaHz: hz } : isPsk() ? { pskHz: hz } : { centerHz: hz });
  });
  /** Adds a line to the waterfall. */
  const drawRow = (b64: string) => {
    const bin = atob(b64);
    const w = canvas.width;
    g.drawImage(canvas, 0, 0, w, canvas.height - 1, 0, 1, w, canvas.height - 1);
    const img = g.createImageData(w, 1);
    for (let x = 0; x < w; x++) {
      const v = bin.charCodeAt(Math.floor((x * bin.length) / w));
      img.data[x * 4] = PALETTE[v * 3]; img.data[x * 4 + 1] = PALETTE[v * 3 + 1]; img.data[x * 4 + 2] = PALETTE[v * 3 + 2]; img.data[x * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  };

  // ---------------- Feld Hell: the received picture, each column painted twice one above the other
  // (a station whose clock runs a little off prints sloping; one of the two copies stays readable)
  const HELL_DOT = 3;
  const hellCanvas = h('canvas', { width: 960, height: 2 * 14 * HELL_DOT, class: 'hell-strip', title: 'Feld Hell: read the text in the picture. Each column is painted twice, one above the other.' }) as HTMLCanvasElement;
  const hg = hellCanvas.getContext('2d')!;
  hg.fillStyle = '#05070f';
  hg.fillRect(0, 0, hellCanvas.width, hellCanvas.height);
  /** Adds columns to the Hell picture. */
  const drawHell = (b64: string) => {
    const bin = atob(b64);
    const n = Math.floor(bin.length / 14);
    if (!n) return;
    const w = n * HELL_DOT;
    hg.drawImage(hellCanvas, w, 0, hellCanvas.width - w, hellCanvas.height, 0, 0, hellCanvas.width - w, hellCanvas.height);
    for (let c = 0; c < n; c++) {
      const x = hellCanvas.width - w + c * HELL_DOT;
      for (let r = 0; r < 14; r++) {
        const v = bin.charCodeAt(c * 14 + r);
        hg.fillStyle = `rgb(${Math.round(v * 0.25)},${Math.round(v * 0.95)},${Math.round(v * 0.6)})`;
        // the bottom dot first: row 0 at the bottom of each copy
        for (const copy of [0, 1]) hg.fillRect(x, (copy * 14 + 13 - r) * HELL_DOT, HELL_DOT, HELL_DOT);
      }
    }
  };

  // ---------------- WEFAX: the picture, line by line, scaled to the canvas; a new picture clears it
  const WEFAX_W = 904, WEFAX_H = 600;
  const wefaxCanvas = h('canvas', { width: WEFAX_W, height: WEFAX_H, class: 'wefax-pic', title: 'WEFAX: the picture being received. Each one is saved as a PNG in the data folder\'s WEFAX folder when it ends.' }) as HTMLCanvasElement;
  const fg = wefaxCanvas.getContext('2d')!;
  fg.fillStyle = '#05070f';
  fg.fillRect(0, 0, WEFAX_W, WEFAX_H);
  let wefaxY = 0;
  /** Adds lines to the WEFAX chart. */
  const drawWefax = (width: number, first: number, b64: string) => {
    const bin = atob(b64), n = Math.floor(bin.length / width);
    if (first === 0) { fg.fillStyle = '#05070f'; fg.fillRect(0, 0, WEFAX_W, WEFAX_H); wefaxY = 0; }
    for (let r = 0; r < n; r++) {
      // full: move the picture up a line
      if (wefaxY >= WEFAX_H) { fg.drawImage(wefaxCanvas, 0, 1, WEFAX_W, WEFAX_H - 1, 0, 0, WEFAX_W, WEFAX_H - 1); wefaxY = WEFAX_H - 1; }
      const line = fg.createImageData(WEFAX_W, 1);
      for (let x = 0; x < WEFAX_W; x++) {
        const v = bin.charCodeAt(r * width + Math.min(width - 1, Math.floor((x * width) / WEFAX_W)));
        line.data[4 * x] = line.data[4 * x + 1] = line.data[4 * x + 2] = v; line.data[4 * x + 3] = 255;
      }
      fg.putImageData(line, 0, wefaxY++);
    }
  };

  // ---------------- SSTV: the picture in colour, at its own size (scaled to fit); a new picture clears it
  const sstvCanvas = h('canvas', { width: 320, height: 256, class: 'sstv-pic', title: "SSTV: the picture coming in. Each one is saved as a PNG in the data folder's SSTV folder when it ends." }) as HTMLCanvasElement;
  const sg = sstvCanvas.getContext('2d')!;
  sg.fillStyle = '#05070f'; sg.fillRect(0, 0, 320, 256);
  /** Draws lines of an SSTV picture. */
  const drawSstv = (e: Extract<RttyEvent, { type: 'sstv' }>) => {
    if (e.first === 0) {
      if (sstvCanvas.width !== e.width || sstvCanvas.height !== e.height) { sstvCanvas.width = e.width; sstvCanvas.height = e.height; }
      if (!e.final) { sg.fillStyle = '#05070f'; sg.fillRect(0, 0, e.width, e.height); }
    }
    const bin = atob(e.rows), n = Math.floor(bin.length / (3 * e.width));
    if (!n) return;
    const img = sg.createImageData(e.width, n);
    for (let i = 0, j = 0; i < n * e.width; i++, j += 3) {
      img.data[4 * i] = bin.charCodeAt(j); img.data[4 * i + 1] = bin.charCodeAt(j + 1); img.data[4 * i + 2] = bin.charCodeAt(j + 2); img.data[4 * i + 3] = 255;
    }
    sg.putImageData(img, 0, e.first);
  };

  // ---------------- received text (and what we sent)
  const rx = h('div', { class: 'rtty-rx', title: 'Double-click a call to put it in the QSO line' });
  let rxSpan: HTMLElement | null = null, rxKind = '';
  const stickToEnd = () => rx.scrollTop + rx.clientHeight >= rx.scrollHeight - 40;
  /** Adds received or sent text. */
  const addText = (t: string, kind: 'rx' | 'tx') => {
    const stick = stickToEnd();
    if (!rxSpan || rxKind !== kind) {
      // each side starts on a line of its own
      if (rxSpan && !/\n$/.test(rx.textContent ?? '') && !t.startsWith('\n')) rxSpan.append('\n');
      rxSpan = h('span', { class: kind }); rxKind = kind; rx.append(rxSpan);
    }
    rxSpan.append(t);
    if (rx.textContent!.length > 60_000) { while (rx.firstChild && rx.textContent!.length > 45_000) rx.firstChild.remove(); }
    if (stick) rx.scrollTop = rx.scrollHeight;
  };
  rx.addEventListener('dblclick', () => {
    const w = (window.getSelection()?.toString() ?? '').trim().toUpperCase().replace(/[^A-Z0-9/]/g, '');
    if (CALL_RE.test(w)) { callIn.value = w; timeOn = Date.now(); callIn.dispatchEvent(new Event('input')); }
    else if (/^[A-Z]{2,12}$/.test(w)) { nameIn.value = w; }
  });

  // ---------------- QSO line
  const inp = (ph: string, w = '', attrs: Record<string, string> = {}) => h('input', { placeholder: ph, style: `text-transform:uppercase;${w}`, spellcheck: 'false', ...attrs }) as HTMLInputElement;
  const callIn = inp('Call', 'width:110px');
  const rstS = inp('Sent', 'width:56px', { title: 'Report you send' });
  const rstR = inp('Rcvd', 'width:56px', { title: 'Report you received' });
  const nameIn = inp('Name', 'width:110px');
  const qthIn = inp('QTH', 'width:130px');
  const notesIn = inp('Notes / exchange', 'flex:1;min-width:120px');
  rstS.value = '599'; rstR.value = '599';
  callIn.addEventListener('input', () => { if (callIn.value && !timeOn) timeOn = Date.now(); });
  const clearQso = () => { for (const i of [callIn, nameIn, qthIn, notesIn]) i.value = ''; rstS.value = '599'; rstR.value = '599'; timeOn = 0; };
  const logBtn = h('button', { class: 'primary', title: 'Log the QSO (ADIF file, and HRD / World Radio League if set in Settings → Logging)', onclick: async () => {
    try {
      const where = await api.rttyLog({ call: callIn.value, rstSent: rstS.value, rstRcvd: rstR.value, name: nameIn.value, qth: qthIn.value, notes: notesIn.value, timeOn: timeOn || Date.now() });
      toast(`Logged ${callIn.value.toUpperCase()} → ${where}`, 'ok');
      clearQso();
    } catch (e) { toast(clean(e), 'err'); }
  } }, 'Log QSO');
  const qsoBar = h('div', { class: 'rtty-qso' }, callIn, rstS, rstR, nameIn, qthIn, notesIn, logBtn,
    h('button', { class: 'ghost', onclick: clearQso, title: 'Clear the QSO line' }, 'Clear'));

  // ---------------- macros, typing, TX / RX
  const fields = (): Record<string, string> => {
    const s = settings();
    return {
      MYCALL: s.mycall, CALL: callIn.value.toUpperCase(), RST: rstS.value, NAME: nameIn.value.toUpperCase(),
      MYNAME: (rs().myName ?? '').toUpperCase(), MYQTH: (rs().myQth ?? '').toUpperCase(), MYGRID: (s.ft8?.myGrid ?? '').toUpperCase(),
      EXCH: (rs().exch ?? '').toUpperCase(),
    };
  };
  /** Fills in a macro's fields, such as MYCALL. */
  const fill = (text: string) => text.replace(/<([A-Z]+)>/gi, (all, k: string) => {
    const key = k.toUpperCase();
    if (key === 'TX' || key === 'RX') return `<${key}>`;
    if (key === 'DATE') return new Date().toISOString().slice(0, 10);
    if (key === 'TIME') return new Date().toISOString().slice(11, 16).replace(':', '') + 'Z';
    return fields()[key] ?? all;
  });
  /** Sends text; starts the receiver first if needed. */
  const send = async (text: string) => {
    try {
      if (!st?.running) st = await api.rttyStart();
      await api.rttySend(text);
    } catch (e) { toast(clean(e), 'err'); }
  };
  const macroBar = h('div', { class: 'rtty-macros' });
  /** Draws the macro buttons. */
  const drawMacros = () => macroBar.replaceChildren(
    ...rs().macros.slice(0, 8).map((m, i) => h('button', { title: m.text.replace(/\n/g, ' ⏎ '), onclick: () => void send(fill(m.text)) },
      h('b', {}, `F${i + 1}`), ` ${m.label}`)),
    h('button', { class: 'ghost', title: 'Edit the macros, your name, QTH and contest exchange', onclick: () => editMacros() }, '✎ Macros'));

  const sqlLabel = h('label', { class: 'check', title: 'Squelch' }, 'SQL', squelch);
  const TX_HINT = 'Type here. TX sends it and keeps sending what you type; RX ends after it. F1–F8 macros, Esc stops at once.';
  const TX_HINT_JTTY = 'Type a line and press Enter (or TX): JTTY sends whole lines, about 1.9 s for every 5 characters, 80 at most. RX ends after the last line. F1–F8 macros, Esc stops at once.';
  const txBox = h('textarea', { class: 'rtty-tx', placeholder: TX_HINT, spellcheck: 'false' }) as HTMLTextAreaElement;
  txBox.addEventListener('input', () => {
    // while transmitting, everything typed goes straight out
    if (st?.transmitting && txBox.value) { const t = txBox.value; txBox.value = ''; void api.rttySend(t); }
  });
  // JTTY sends whole lines: Enter sends the line now (while transmitting, the newline is typed through as usual)
  txBox.addEventListener('keydown', e => {
    if (!isJtty() || e.key !== 'Enter' || e.shiftKey || st?.transmitting) return;
    e.preventDefault();
    const t = txBox.value; txBox.value = '';
    if (t.trim()) void send(t + '\n');
  });
  const txBtn = h('button', { class: 'tx-enable', title: 'Transmit the box, then whatever you type' }, 'TX') as HTMLButtonElement;
  const rxBtn = h('button', { title: 'Back to receive after what is already typed' }, 'RX') as HTMLButtonElement;
  const abortBtn = h('button', { class: 'danger', title: 'Stop transmitting now (Esc)' }, 'Stop TX') as HTMLButtonElement;
  const tuneBtn = h('button', { type: 'button', class: 'ghost', title: 'Open the Tune window: a steady carrier to set drive or an ATU, with live SWR' }, 'Tune') as HTMLButtonElement;
  tuneBtn.onclick = () => tunePopup(api).open();
  txBtn.onclick = () => {
    let t = txBox.value; txBox.value = '';
    // JTTY waits for the end of a line: TX ends the one in the box
    if (isJtty() && t.trim() && !t.endsWith('\n')) t += '\n';
    void send(t); txBox.focus();
  };
  rxBtn.onclick = () => { const t = txBox.value; txBox.value = ''; void (t ? send(t + '<RX>') : api.rttyRx()); };
  abortBtn.onclick = () => void api.rttyAbort();

  const revLabel = h('label', { class: 'check', title: 'Swap mark and space' }, revBox, 'Reverse');
  const scanLabel = h('label', { class: 'check', title: 'Mode scanner: name every signal heard (its mode, from its shape) over it on the waterfall and in a list; click one in the list to go to it. A guess, not a decode: "or" names modes that sound the same. Off by default (it takes some CPU)' }, scanBox, 'Scan');
  const scanSetBtn = h('button', { class: 'ghost small', title: 'What the scanner does with each mode: Decode (go to it when the receiver is free), Show or Ignore', onclick: () => editScan() }, 'Scan modes…') as HTMLButtonElement;
  const clipsBtn = h('button', { class: 'ghost small', title: 'The clips saved from the scanner: ask an AI what one is (only when you click Ask), open the folder', onclick: () => showClips() }, 'Clips…') as HTMLButtonElement;
  const txidLabel = h('label', { class: 'check', title: "Send RSID (fldigi's mode ID) at the start of each transmission, so fldigi users see the mode. Off by default, as in fldigi; some speeds have none" }, txidBox, 'TxID');
  const pilotLabel = h('label', { class: 'check', title: "8PSK: send fldigi's pilot tone (a weak carrier one baud below the signal, 30 dB down) and tune on it. fldigi's 8PSK tunes itself only on a pilot, with its pilot option on; off by default, as in fldigi" }, pilotBox, 'Pilot');
  const freq = createFreqBar(api, settings, () => {
    if (!st?.signal) return null;
    const s = st.settings, mode = s.mode ?? 'RTTY';
    const want = mode === 'RTTY' ? s.sideband : s.pskSideband ?? 'USB';
    return {
      mode: keyboardNow(mode, s, st.signal), dialHz: st.dialHz, busy: st.transmitting,
      rigMode: sb => (want === 'leave' ? undefined : sb === 'LSB' ? 'LSB' : want === 'DATA' ? 'DATA' : 'USB'),
    };
  }, dialHz => { if (st) { st = { ...st, dialHz }; render(); } });
  const view = h('section', { class: 'view ft8-view rtty-view' },
    h('div', { class: 'toolbar ft8-bar' },
      titleText, modeSel, oliviaSel, contestiaSel, thorSel, dominoSel, mt63Sel, throbSel, fsqSel, ifkpSel, navtexSel, wefaxSel, lpmSel, sstvSel, sstvPickBtn, sstvTextIn, sstvSendBtn, sstvGalleryBtn, sstvFile, hellSel, mfskSel, jttyProfSel, wpmSel, startBtn, picBtn, baudSel, shiftSel, customShift, bitsSel, paritySel, stopSel, sideSel, pskSideSel,
      revLabel, pilotLabel, rxidSel, txidLabel, scanLabel, scanSetBtn, clipsBtn,
      sqlLabel, meter, freqText),
    freq.el, statusLine, detectBar, wf, scanList, hellCanvas, wefaxCanvas, sstvCanvas, rx, qsoBar, macroBar,
    h('div', { class: 'rtty-txrow' }, txBox, h('div', { class: 'rtty-txbtns' }, txBtn, rxBtn, abortBtn, tuneBtn)));

  view.addEventListener('keydown', e => {
    const k = (e as KeyboardEvent).key;
    if (k === 'Escape') { e.preventDefault(); void api.rttyAbort(); return; }
    const m = /^F([1-8])$/.exec(k);
    if (m) { e.preventDefault(); const mac = rs().macros[Number(m[1]) - 1]; if (mac) void send(fill(mac.text)); }
  });

  /** The dialog for the macros. */
  function editMacros() {
    const dlg = h('dialog', { class: 'modal' }) as HTMLDialogElement;
    const s = rs();
    const rows = s.macros.slice(0, 8).map(m => ({ label: h('input', { value: m.label, style: 'width:110px' }) as HTMLInputElement, text: h('textarea', { rows: 2, style: 'flex:1' }, m.text) as HTMLTextAreaElement }));
    while (rows.length < 8) rows.push({ label: h('input', { value: '', style: 'width:110px' }) as HTMLInputElement, text: h('textarea', { rows: 2, style: 'flex:1' }) as HTMLTextAreaElement });
    const myName = h('input', { value: s.myName ?? '', placeholder: 'e.g. KEVIN' }) as HTMLInputElement;
    const myQth = h('input', { value: s.myQth ?? '', placeholder: 'e.g. SALEM OR' }) as HTMLInputElement;
    const exch = h('input', { value: s.exch ?? '', placeholder: 'e.g. OR or 5NN 03' }) as HTMLInputElement;
    const form = h('form', { method: 'dialog' },
      h('h2', {}, 'Macros (RTTY and PSK)'),
      h('div', { class: 'body' },
        h('div', { class: 'full note' }, 'Fields: <MYCALL> <CALL> <RST> <NAME> <MYNAME> <MYQTH> <MYGRID> <EXCH> <DATE> <TIME>. <TX> at the start transmits; <RX> at the end goes back to receive.'),
        h('label', { class: 'field' }, h('span', {}, 'My name'), myName), h('label', { class: 'field' }, h('span', {}, 'My QTH'), myQth),
        h('label', { class: 'field full' }, h('span', {}, 'Contest exchange <EXCH>'), exch),
        ...rows.map((r, i) => h('div', { class: 'full row', style: 'gap:8px;align-items:flex-start' }, h('b', { style: 'width:28px;padding-top:6px' }, `F${i + 1}`), r.label, r.text))),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { type: 'submit', class: 'primary' }, 'Save')));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const macros: RttyMacro[] = rows.filter(r => r.label.value.trim() && r.text.value.trim()).map(r => ({ label: r.label.value.trim(), text: r.text.value }));
      await set({ macros, myName: myName.value.trim(), myQth: myQth.value.trim(), exch: exch.value.trim() });
      dlg.close();
    });
    dlg.append(form);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  /** the scanner's per-mode actions: Decode, Show or Ignore */
  function editScan() {
    const dlg = h('dialog', { class: 'modal' }) as HTMLDialogElement;
    const cur = rs().scanActions ?? {};
    const sels = SCAN_KINDS.map(k => {
      const sel = h('select', { class: 'band' },
        ...(k.decode ? [h('option', { value: 'decode' }, 'Decode')] : []),
        h('option', { value: 'show' }, 'Show'), h('option', { value: 'ignore' }, 'Ignore')) as HTMLSelectElement;
      sel.value = cur[k.id] ?? 'show';
      return { k, sel };
    });
    const form = h('form', { method: 'dialog' },
      h('h2', {}, 'Scan: what to do with each mode'),
      h('div', { class: 'body' },
        h('div', { class: 'full note' }, 'Decode: when the scanner is sure of a signal of this mode, the receiver goes to it (its mode, speed and frequency), but only when it is free: not on a signal that is still heard, not sending, and not changed by you in the last 20 seconds. The strongest wins. Show: name it on the waterfall and in the list (the usual). Ignore: leave it out. Packet, FT8/FT4 and unknown signals can only be shown or ignored here.'),
        ...sels.map(({ k, sel }) => h('label', { class: 'field' }, h('span', {}, k.name), sel))),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { type: 'submit', class: 'primary' }, 'Save')));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const scanActions: Record<string, ScanAction> = {};
      for (const { k, sel } of sels) if (sel.value !== 'show') scanActions[k.id] = sel.value as ScanAction;
      await set({ scanActions });
      dlg.close();
    });
    dlg.append(form);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  /** the scanner's clips: what each was, what an AI said, Ask (sends that clip to the AI set in Settings) */
  async function showClips() {
    const dlg = h('dialog', { class: 'modal' }) as HTMLDialogElement;
    const list = h('div', { class: 'body clip-list' }, h('div', { class: 'full note' }, 'Loading…'));
    const when = (t: number) => { const d = new Date(t), z = (n: number) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${z(d.getUTCMonth() + 1)}-${z(d.getUTCDate())} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}:${z(d.getUTCSeconds())}Z`; };
    const row = (c: ScanClip): HTMLElement => {
      const answer = h('div', { class: 'clip-answer' }, c.answer ? `${c.answer.by}: ${c.answer.text}` : '');
      answer.hidden = !c.answer;
      const ask = h('button', { class: 'small', title: 'Send this clip\'s picture and what the scanner measured to the AI set in Settings → Mode scanner AI, and show its answer. Nothing is sent until you click.' }, c.answer ? 'Ask again' : 'Ask AI') as HTMLButtonElement;
      ask.onclick = async () => {
        ask.disabled = true; ask.textContent = 'Asking…';
        try { const d = await api.scanAsk(c.id); el.replaceWith(row(d)); } catch (e) { toast(clean(e), 'err'); ask.disabled = false; ask.textContent = c.answer ? 'Ask again' : 'Ask AI'; }
      };
      const el = h('div', { class: 'full clip-row' },
        h('div', { class: 'clip-head' }, h('b', {}, `${c.hz} Hz`), ` · ${c.label} · ${when(c.at)}`, ask),
        c.measured ? h('div', { class: 'note' }, c.measured) : '', answer);
      return el;
    };
    const form = h('form', { method: 'dialog' },
      h('h2', {}, 'Scan clips'),
      list,
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'ghost', onclick: () => void api.openFolder('clips') }, 'Open folder'),
        h('button', { type: 'submit', class: 'primary' }, 'Close')));
    dlg.append(form);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    try {
      const clips = await api.scanClips();
      list.replaceChildren(...(clips.length ? clips.map(row) : [h('div', { class: 'full note' }, 'No clips yet. With Scan on, click Clip next to a signal in the list under the waterfall.')]));
    } catch (e) { list.replaceChildren(h('div', { class: 'full note' }, clean(e))); }
  }

  /** the SSTV pictures received: a grid of small ones, click for the big one; Delete asks first */
  async function showGallery() {
    const dlg = h('dialog', { class: 'modal wide' }) as HTMLDialogElement;
    const grid = h('div', { class: 'body sstv-gallery' }, h('div', { class: 'note' }, 'Loading…'));
    const big = h('div', { class: 'sstv-big' }) as HTMLElement;
    big.hidden = true;
    const when = (t: number) => { const d = new Date(t), z = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };
    const caption = (p: SstvPic) => [when(p.at), p.mode, p.dialHz ? `${(p.dialHz / 1e6).toFixed(p.dialHz % 1000 ? 4 : 3)} MHz` : ''].filter(Boolean).join(' · ');
    const open = (p: SstvPic, url: string, tile: HTMLElement) => {
      const del = h('button', { type: 'button', class: 'ghost small danger' }, 'Delete') as HTMLButtonElement;
      del.onclick = async () => {
        if (!confirm(`Delete ${p.name}? It can't be undone.`)) return;
        try { await api.sstvDelete(p.name); tile.remove(); big.hidden = true; grid.hidden = false; } catch (e) { toast(clean(e), 'err'); }
      };
      big.replaceChildren(h('img', { src: url, alt: caption(p) }),
        h('div', { class: 'sstv-big-bar' }, h('span', {}, `${caption(p)} · ${p.name}`),
          del, h('button', { type: 'button', class: 'small', onclick: () => { big.hidden = true; grid.hidden = false; } }, 'Back')));
      grid.hidden = true; big.hidden = false;
    };
    const form = h('form', { method: 'dialog' },
      h('h2', {}, 'SSTV pictures'), grid, big,
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'ghost', onclick: () => void api.openFolder('sstv') }, 'Open folder'),
        h('button', { type: 'submit', class: 'primary' }, 'Close')));
    dlg.append(form);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    try {
      const pics = await api.sstvPictures();
      if (!pics.length) { grid.replaceChildren(h('div', { class: 'note' }, 'No pictures yet. With SSTV on and Start pressed, each picture heard is saved here when it ends.')); return; }
      const tiles = pics.map(p => {
        const img = h('img', { alt: caption(p), loading: 'lazy' }) as HTMLImageElement;
        const tile = h('button', { type: 'button', class: 'sstv-tile', title: p.name }, img, h('span', {}, caption(p))) as HTMLButtonElement;
        tile.onclick = () => { if (img.src) open(p, img.src, tile); };
        return { p, img, tile };
      });
      grid.replaceChildren(...tiles.map(t => t.tile));
      for (const t of tiles) {   // one at a time, so a big folder doesn't hold everything up
        if (!dlg.open) break;
        try { t.img.src = await api.sstvPicture(t.p.name); } catch { t.tile.classList.add('bad'); }
      }
    } catch (e) { grid.replaceChildren(h('div', { class: 'note' }, clean(e))); }
  }

  // ---------------- status
  function render() {
    if (!st) return;
    const s = st.settings;
    startBtn.textContent = st.running ? 'Stop' : 'Start';
    startBtn.className = st.running ? '' : 'primary';
    baudSel.value = String(s.baud);
    bitsSel.value = String(s.rttyBits ?? 5); paritySel.value = s.rttyParity ?? 'none'; stopSel.value = String(s.rttyStop ?? 1.5);
    const custom = customOpen || !(RTTY_SHIFTS as readonly number[]).includes(s.shift);
    shiftSel.value = custom ? 'custom' : String(s.shift);
    if (document.activeElement !== customShift) customShift.value = String(s.shift); sideSel.value = s.sideband; revBox.checked = s.reverse;
    squelch.value = String(s.squelch);
    const mode = s.mode ?? 'RTTY';
    const contestia = mode === 'CONTESTIA';
    const olivia = mode === 'OLIVIA' || contestia;
    const jtty = mode === 'JTTY';
    const cw = mode === 'CW';
    const thor = mode === 'THOR';
    const domino = mode === 'DOMINO';
    const mt63 = mode === 'MT63';
    const throb = mode === 'THROB';
    const fsq = mode === 'FSQ';
    const ifkp = mode === 'IFKP';
    const navtex = mode === 'NAVTEX';
    const sstv = mode === 'SSTV';
    const wefax = mode === 'WEFAX';
    const hell = mode === 'HELL';
    const mfsk = mode === 'MFSK';
    const psk = mode !== 'RTTY';           // PSK, QPSK, Olivia, JTTY, CW and THOR: a signal at one audio frequency
    // Settings → Modes: those kept at the top first, A to Z, then the rest; hidden ones left out (the one in use stays)
    const hiddenFam = new Set(settings().hiddenModes ?? []);
    const byValue = new Map([...modeSel.options].map(o => [o.value, o]));
    for (const f of orderedModes(settings().topModes)) for (const m of f.modes) { const o = byValue.get(m); if (o) modeSel.appendChild(o); }
    for (const o of modeSel.options) o.hidden = o.value !== mode && hiddenFam.has(modeFamily(o.value) ?? '');
    modeSel.value = mode;
    pskSideSel.value = s.pskSideband ?? 'USB';
    oliviaSel.value = s.oliviaPreset ?? '16/500';
    contestiaSel.value = s.contestiaPreset ?? '8/250';
    thorSel.value = s.thorSpeed ?? 'THOR16';
    dominoSel.value = s.dominoSpeed ?? 'DOM11';
    mt63Sel.value = s.mt63Speed ?? 'MT63-1KL';
    throbSel.value = s.throbSpeed ?? 'THROB2';
    fsqSel.value = s.fsqSpeed ?? 'FSQ-4.5';
    ifkpSel.value = s.ifkpSpeed ?? 'IFKP-1.0';
    navtexSel.value = s.navtexMode ?? 'NAVTEX';
    wefaxSel.value = s.wefaxMode ?? 'WEFAX576';
    lpmSel.value = String(s.wefaxLpm ?? 120);
    sstvSel.value = s.sstvMode ?? 'M1';
    sstvSel.hidden = !sstv;
    sstvCanvas.hidden = !sstv;
    picBtn.hidden = !sstv || !st.running;
    picBtn.textContent = st.sstvReceiving ? 'End picture' : 'Start picture';
    picBtn.disabled = !!st.sstvSending;
    sstvPickBtn.hidden = sstvTextIn.hidden = sstvGalleryBtn.hidden = !sstv;
    sstvSendBtn.hidden = !sstv || !st.running;
    sstvSendBtn.textContent = st.sstvSending ? 'Stop sending' : 'Send picture';
    sstvSendBtn.classList.toggle('danger', !!st.sstvSending);
    sstvSendBtn.disabled = !st.sstvSending && (!sstvImg || st.transmitting);
    if (document.activeElement !== sstvTextIn) sstvTextIn.value = sstvTextNow();
    hellSel.value = s.hellMode ?? 'FELDHELL';
    mfskSel.value = s.mfskSpeed ?? 'MFSK16';
    hellCanvas.hidden = !hell;
    const shown = mfsk ? (s.mfskSpeed ?? 'MFSK16') : hell ? hellName(s.hellMode ?? 'FELDHELL') : contestia ? `Contestia ${s.contestiaPreset ?? '8/250'}` : olivia ? `Olivia ${s.oliviaPreset ?? '16/500'}` : thor ? thorName(s.thorSpeed ?? 'THOR16') : domino ? domName(s.dominoSpeed ?? 'DOM11') : mt63 ? mt63Name(s.mt63Speed ?? 'MT63-1KL') : throb ? throbName(s.throbSpeed ?? 'THROB2') : fsq ? fsqName(s.fsqSpeed ?? 'FSQ-4.5') : ifkp ? ifkpName(s.ifkpSpeed ?? 'IFKP-1.0') : navtex ? navtexName(s.navtexMode ?? 'NAVTEX') : wefax ? `${wefaxName(s.wefaxMode ?? 'WEFAX576')} · ${s.wefaxLpm ?? 120} lpm` : sstv ? 'SSTV' : mode;
    titleText.textContent = shown; tabLabel.textContent = shown;
    for (const el of [baudSel, shiftSel, sideSel, revLabel]) el.hidden = psk;
    customShift.hidden = psk || !custom;
    bitsSel.hidden = psk; stopSel.hidden = psk; paritySel.hidden = psk || (s.rttyBits ?? 5) === 5;
    pskSideSel.hidden = !psk;
    pilotLabel.hidden = !mode.startsWith('8PSK');
    pilotBox.checked = !!s.pskPilot;
    rxidSel.value = s.rsidRx ?? 'show';
    txidBox.checked = !!s.rsidTx;
    scanBox.checked = !!s.scanRx;
    scanSetBtn.hidden = !s.scanRx; clipsBtn.hidden = !s.scanRx;
    if (!s.scanRx) showScan([]);
    // modes that cannot send, or have no RSID
    txidLabel.hidden = ['NAVTEX', 'WEFAX', 'SSTV', 'JTTY', 'FSQ'].includes(mode);
    oliviaSel.hidden = !olivia || contestia;
    contestiaSel.hidden = !contestia;
    thorSel.hidden = !thor;
    dominoSel.hidden = !domino;
    mt63Sel.hidden = !mt63;
    throbSel.hidden = !throb;
    fsqSel.hidden = !fsq;
    ifkpSel.hidden = !ifkp;
    navtexSel.hidden = !navtex;
    wefaxSel.hidden = !wefax;
    lpmSel.hidden = !wefax;
    wefaxCanvas.hidden = !wefax;
    hellSel.hidden = !hell;
    mfskSel.hidden = !mfsk;
    jttyProfSel.hidden = !jtty;
    wpmSel.hidden = !cw;
    wpmSel.value = String(s.cwWpm ?? 20);
    sqlLabel.hidden = jtty;     // JTTY prints only frames that pass their checks: no squelch
    txBox.placeholder = jtty ? TX_HINT_JTTY : TX_HINT;
    jttyProfSel.value = s.jttyProfile ?? 'unknown';
    view.classList.toggle('jtty', jtty);
    view.classList.toggle('psk', psk);
    view.classList.toggle('ascii', !psk && (s.rttyBits ?? 5) !== 5);   // 7 and 8 bits send lower case as typed
    view.classList.toggle('olivia', olivia && !contestia);
    view.classList.toggle('contestia', contestia);
    view.classList.toggle('cw', cw);
    view.classList.toggle('thor', thor);
    view.classList.toggle('domino', domino);
    view.classList.toggle('mt63', mt63);
    view.classList.toggle('throb', throb);
    view.classList.toggle('fsq', fsq);
    view.classList.toggle('ifkp', ifkp);
    view.classList.toggle('navtex', navtex);
    // receive only: no typing, macros or TX
    view.classList.toggle('wefax', wefax);
    view.classList.toggle('sstv', sstv);
    view.classList.toggle('rxonly', navtex || wefax || sstv);
    view.classList.toggle('hell', hell);
    view.classList.toggle('mfsk', mfsk);
    if (cw) {
      const hz = s.cwHz ?? 700;
      markLine.style.left = `${(hz / WF_MAX_HZ) * 100}%`;
      markLine.title = 'CW tone';
      spaceLine.hidden = true;
      freqText.textContent = `${Math.round(hz)} Hz${st.cwWpm ? ` · hearing ~${st.cwWpm} WPM` : ''}`;
      freqText.title = 'CW: the tone, Hz (click the waterfall on the signal), and the speed the receiver measures';
    } else if (jtty) {
      // the four tones: 46.875 Hz below the middle up to 78.125 Hz above it, a 31.25 Hz tone wide
      const mid = s.jttyHz ?? 1500;
      markLine.style.left = `${((mid - 62.5) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Lower edge of the JTTY signal';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + 62.5) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Upper edge of the JTTY signal';
      freqText.textContent = `${Math.round(mid)} Hz${st.jttySnr !== undefined ? ` · last ${st.jttySnr > 0 ? '+' : ''}${st.jttySnr} dB at ${st.jttyHz} Hz` : ''}`;
      freqText.title = 'JTTY: middle of the signal, and the strength and frequency of the last frame decoded';
    } else if (mfsk) {
      // the 16 tones: the band edges, half a tone outside the lowest and the highest
      const bw = MFSK_BW_HZ[s.mfskSpeed ?? 'MFSK16'] ?? 250;
      const mid = s.mfskHz ?? 1500;
      markLine.style.left = `${((mid - bw / 2) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Lower edge of the MFSK signal';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + bw / 2) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Upper edge of the MFSK signal';
      freqText.textContent = `${Math.round(mid - bw / 2)}–${Math.round(mid + bw / 2)} Hz`;
      freqText.title = 'The MFSK signal, Hz (click the waterfall on its middle; the receiver finds the tones within a few tones)';
    } else if (hell) {
      // the carrier (FSK: between the two tones), and the edges of the signal
      const hm = s.hellMode ?? 'FELDHELL', mid = s.hellHz ?? 1000, half = (HELL_WIDTH_HZ[hm] ?? 295) / 2, name = hellName(hm);
      markLine.style.left = `${((mid - half) / WF_MAX_HZ) * 100}%`;
      markLine.title = `Lower edge of the ${name} signal`;
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + half) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = `Upper edge of the ${name} signal`;
      freqText.textContent = `${Math.round(mid)} Hz`;
      freqText.title = `${name}: the ${/^(FSK|HELL80)/.test(hm) ? 'middle between the two tones' : 'carrier'}, Hz (click the waterfall on the middle of the signal)`;
    } else if (thor) {
      // the 18 tones: the band edges, half a tone spacing outside the lowest and the highest
      const bw = THOR_BW_HZ[s.thorSpeed ?? 'THOR16'] ?? 281.3;
      const mid = s.thorHz ?? 1500;
      markLine.style.left = `${((mid - bw / 2) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Lower edge of the THOR signal';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + bw / 2) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Upper edge of the THOR signal';
      freqText.textContent = `${Math.round(mid - bw / 2)}–${Math.round(mid + bw / 2)} Hz`;
      freqText.title = 'The THOR signal, Hz (click the waterfall on its middle)';
    } else if (domino) {
      // the 18 tones: the band edges, half a tone spacing outside the lowest and the highest
      const bw = DOMINO_BW_HZ[s.dominoSpeed ?? 'DOM11'] ?? 193.8;
      const mid = s.dominoHz ?? 1500;
      markLine.style.left = `${((mid - bw / 2) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Lower edge of the DominoEX signal';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + bw / 2) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Upper edge of the DominoEX signal';
      freqText.textContent = `${Math.round(mid - bw / 2)}–${Math.round(mid + bw / 2)} Hz`;
      freqText.title = 'The DominoEX signal, Hz (click the waterfall on its middle)';
    } else if (sstv) {
      // black 1500 Hz, white 2300 Hz (sync 1200 Hz)
      markLine.style.left = `${(2300 / WF_MAX_HZ) * 100}%`;
      markLine.title = 'White (2300 Hz)';
      spaceLine.hidden = false;
      spaceLine.style.left = `${(1500 / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Black (1500 Hz)';
      const what = st.sstvSending ? `sending ${st.sstvSending}, ${st.sstvSent ?? 0} %` : st.sstvReceiving ? `${st.sstvReceiving}, line ${st.sstvLines ?? 0}` : st.running ? 'waiting for a picture (its VIS code)' : '';
      const saved = st.sstvSaved ? ` · ${st.sstvPictures ?? 0} saved, last ${st.sstvSaved.split(/[\\/]/).pop()}` : '';
      freqText.textContent = `${what}${saved}`;
      freqText.title = st.sstvSaved ? `The last picture: ${st.sstvSaved}` : 'SSTV: a picture starts on its VIS code (the mode is in it), or with Start picture. The slant from a sound card a little fast or slow is put right as it comes in.';
    } else if (wefax) {
      // black and white, 400 Hz either side of the carrier
      const mid = s.wefaxHz ?? 1900;
      markLine.style.left = `${((mid + 400) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'White';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid - 400) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Black';
      const what = st.wefaxState === 'IMAGE' ? ` · picture, line ${st.wefaxLines ?? 0}` : st.wefaxState === 'PHASING' ? ' · phasing' : st.wefaxState === 'APT' ? ' · waiting for APT start' : '';
      const saved = st.wefaxSaved ? ` · ${st.wefaxPictures ?? 0} saved, last ${st.wefaxSaved.split(/[\\/]/).pop()}` : '';
      freqText.textContent = `${Math.round(mid - 400)}–${Math.round(mid + 400)} Hz${what}${saved}`;
      freqText.title = st.wefaxSaved ? `The last picture: ${st.wefaxSaved}` : 'Black and white, Hz (click the waterfall on the middle of the signal). A picture starts after APT start, is lined up on the phasing lines, and ends at APT stop.';
    } else if (navtex) {
      // the two tones, 170 Hz apart: the upper one is 1
      const mid = s.navtexHz ?? 1000;
      markLine.style.left = `${((mid + 85) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Upper tone (B, 1)';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid - 85) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Lower tone (Y, 0)';
      const info = (st.navtexSnr !== undefined ? ` · s/n ${st.navtexSnr} dB` : '') + (st.navtexLocked !== undefined ? (st.navtexLocked ? ' · reading' : ' · looking for a signal') : '') + (st.navtexHeader ? ` · ${st.navtexInMessage ? 'message' : 'last message'} ${st.navtexHeader}` : '');
      freqText.textContent = `${Math.round(mid - 85)} / ${Math.round(mid + 85)} Hz${info}`;
      freqText.title = 'The NAVTEX tones, Hz (click the waterfall between them). The signal-to-noise in 3 kHz, whether the receiver has locked on to the characters, and the message header: station, subject, number.';
    } else if (ifkp) {
      // the band edges: 33 tones 11.7 Hz apart
      const mid = s.ifkpHz ?? 1500, bw = IFKP_BW_HZ;
      markLine.style.left = `${((mid - bw / 2) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Lower edge of the IFKP signal';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + bw / 2) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Upper edge of the IFKP signal';
      const heard = (st.ifkpSnr !== undefined ? ` · s/n ${st.ifkpSnr} dB` : '') + (st.ifkpHeard ? ` · heard ${st.ifkpHeard}` : '');
      freqText.textContent = `${Math.round(mid - bw / 2)}–${Math.round(mid + bw / 2)} Hz${heard}`;
      freqText.title = 'The IFKP signal, Hz (click the waterfall on its middle, within about 4 Hz: IFKP has no AFC). The signal-to-noise as fldigi shows it, and the last station heard after "de ".';
    } else if (fsq) {
      // the band edges: 33 tones 8.79 Hz apart
      const mid = s.fsqHz ?? 1500, bw = FSQ_BW_HZ;
      markLine.style.left = `${((mid - bw / 2) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Lower edge of the FSQ signal';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + bw / 2) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Upper edge of the FSQ signal';
      const heard = (st.fsqSnr !== undefined ? ` · s/n ${st.fsqSnr} dB` : '') + (st.fsqHeard ? ` · heard ${st.fsqHeard}` : '');
      freqText.textContent = `${Math.round(mid - bw / 2)}–${Math.round(mid + bw / 2)} Hz${heard}`;
      freqText.title = 'The FSQ signal, Hz (click the waterfall on its middle, within about 4 Hz: FSQ has no AFC). The signal-to-noise as fldigi shows it, and the last station heard with a right checksum.';
    } else if (throb) {
      // the band edges: the lowest and the highest tone, half a tone spacing outside
      const sp = s.throbSpeed ?? 'THROB2', bw = THROB_BW_HZ[sp] ?? 72, mid = s.throbHz ?? 1500;
      markLine.style.left = `${((mid - bw / 2) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Lower edge of the Throb signal';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + bw / 2) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Upper edge of the Throb signal';
      const heard = st.throbSnr !== undefined ? ` · s/n ${st.throbSnr} dB · AFC ${st.throbOffsetHz !== undefined && st.throbOffsetHz > 0 ? '+' : ''}${st.throbOffsetHz ?? 0} Hz` : '';
      freqText.textContent = `${Math.round(mid - bw / 2)}–${Math.round(mid + bw / 2)} Hz${heard}`;
      freqText.title = 'The Throb signal, Hz (click the waterfall on its middle, within a few Hz). Once something is heard: the signal-to-noise as fldigi shows it, and how far the AFC has moved.';
    } else if (mt63) {
      // the 64 carriers: the band edges
      const sp = s.mt63Speed ?? 'MT63-1KL', bw = mt63Bw(sp);
      const mid = s.mt63Hz ?? 500 + bw / 2;
      markLine.style.left = `${((mid - bw / 2) / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Lower edge of the MT63 signal';
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + bw / 2) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = 'Upper edge of the MT63 signal';
      const heard = st.mt63Snr !== undefined ? ` · s/n ${st.mt63Snr} dB · off ${st.mt63OffsetHz !== undefined && st.mt63OffsetHz > 0 ? '+' : ''}${st.mt63OffsetHz ?? 0} Hz` : '';
      freqText.textContent = `${Math.round(mid - bw / 2)}–${Math.round(mid + bw / 2)} Hz${heard}`;
      freqText.title = 'The MT63 signal, Hz (click the waterfall on its middle). Once something is heard: the signal-to-noise and how far the signal is from where we listen, as fldigi shows them.';
    } else if (olivia) {
      // the band edges: the lowest and the highest tone, half a tone spacing outside
      const name = contestia ? 'Contestia' : 'Olivia';
      const bw = Number((contestia ? s.contestiaPreset ?? '8/250' : s.oliviaPreset ?? '16/500').split('/')[1]);
      const mid = contestia ? s.contestiaHz ?? 1500 : s.oliviaHz ?? 1500;
      markLine.style.left = `${((mid - bw / 2) / WF_MAX_HZ) * 100}%`;
      markLine.title = `Lower edge of the ${name} band`;
      spaceLine.hidden = false;
      spaceLine.style.left = `${((mid + bw / 2) / WF_MAX_HZ) * 100}%`;
      spaceLine.title = `Upper edge of the ${name} band`;
      freqText.textContent = `${Math.round(mid - bw / 2)}–${Math.round(mid + bw / 2)} Hz`;
      freqText.title = `The ${name} band, Hz (click the waterfall on the middle of the signal)`;
    } else if (psk) {
      const hz = (s.pskHz ?? 1500) + (st.afcHz ?? 0);
      markLine.style.left = `${(hz / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Carrier';
      spaceLine.hidden = true;
      spaceLine.title = 'Space';
      freqText.textContent = `${Math.round(hz)} Hz${st.afcHz ? ` (AFC ${st.afcHz > 0 ? '+' : ''}${st.afcHz.toFixed(1)})` : ''}`;
      freqText.title = 'Carrier, Hz (the AFC keeps it on the signal)';
    } else {
      const lo = s.centerHz - s.shift / 2, hi = s.centerHz + s.shift / 2;
      const mark = s.reverse ? hi : lo, space = s.reverse ? lo : hi;
      markLine.style.left = `${(mark / WF_MAX_HZ) * 100}%`;
      markLine.title = 'Mark';
      spaceLine.hidden = false;
      spaceLine.title = 'Space';
      spaceLine.style.left = `${(space / WF_MAX_HZ) * 100}%`;
      freqText.textContent = `M ${Math.round(mark)} / S ${Math.round(space)}`;
      freqText.title = 'Tones (mark / space), Hz';
    }
    dot.className = `status-dot ${st.transmitting ? 'tx' : st.running ? 'connected' : ''}`;
    view.classList.toggle('transmitting', st.transmitting);
    txBtn.disabled = false;
    rxBtn.disabled = !st.transmitting;
    abortBtn.disabled = !st.transmitting;
    statusLine.textContent = st.error ? st.error
      : !st.running && sstv ? 'Press Start to listen. A picture starts by itself on its VIS code; for one whose VIS code was missed, choose its mode and press Start picture. To send one: Picture…, then Send picture (in the mode chosen).'
      : !st.running ? `Press Start to listen. Click the middle of ${cw ? 'a CW' : jtty ? 'a JTTY' : mfsk ? 'an MFSK' : hell ? `a ${hellName(s.hellMode ?? 'FELDHELL')}` : thor ? 'a THOR' : domino ? 'a DominoEX' : mt63 ? 'an MT63' : throb ? 'a Throb' : fsq ? 'an FSQ' : ifkp ? 'an IFKP' : navtex ? 'a NAVTEX' : wefax ? 'a WEFAX' : contestia ? 'a Contestia' : olivia ? 'an Olivia' : psk ? 'a PSK' : 'an RTTY'} signal on the waterfall.`
        : st.transmitting && jtty ? `Transmitting · JTTY sends each line when it is ended (Enter)${st.queued ? ` · ${st.queued} characters waiting` : ''}`
        : st.transmitting && st.sstvSending ? `Sending an SSTV picture, ${st.sstvSending} · Stop sending (or Esc) to stop`
        : st.transmitting ? `Transmitting${st.queued ? ` · ${st.queued} characters to go` : ' · type, or RX to finish'}`
          : psk ? `Listening · ${shown} · ${(s.pskSideband ?? 'USB') === 'leave' ? 'radio mode left as it is' : s.pskSideband ?? 'USB'}${st.dialHz ? ` · dial ${(st.dialHz / 1e6).toFixed(4)} MHz` : ''}`
            : `Listening · ${s.baud} Bd, ${s.shift} Hz shift, ${framingText(s)}${s.reverse ? 'reverse' : 'normal'} · ${s.sideband === 'leave' ? 'radio mode left as it is' : s.sideband}${st.dialHz ? ` · dial ${(st.dialHz / 1e6).toFixed(4)} MHz` : ''}`;
    statusLine.classList.toggle('error', !!st.error);
    drawMacros();
    freq.update();
  }
  const setMeter = (q: number) => { meterBar.style.width = `${Math.round(Math.max(0, Math.min(1, (q - 0.3) / 0.6)) * 100)}%`; };

  api.onRtty((e: RttyEvent) => {
    switch (e.type) {
      case 'status': st = e.status; render(); setMeter(e.status.quality); break;
      case 'rx': addText(e.text, 'rx'); break;
      case 'sent': addText(e.text, 'tx'); break;
      case 'tx-end': addText('\n', 'tx'); break;
      case 'spectrum': drawRow(e.row); break;
      case 'hell': drawHell(e.cols); break;
      case 'wefax': drawWefax(e.width, e.first, e.rows); break;
      case 'sstv': drawSstv(e); break;
      case 'notice': toast(e.text, e.level === 'error' ? 'err' : ''); break;
      case 'detect': detected(e.detection); break;
      case 'scan': showScan(e.signals); break;
    }
  });
  setInterval(async () => {
    if (st?.running && !document.hidden && view.isConnected) {
      try {
        const s = await api.rttyStatus();
        setMeter(s.quality);
        // PSK: the AFC moves the carrier; follow it on the waterfall (and JTTY's last frame, CW's measured speed)
        if ((s.settings.mode ?? 'RTTY') !== 'RTTY' && (s.dialHz !== st.dialHz || s.afcHz !== st.afcHz || s.jttySnr !== st.jttySnr || s.jttyHz !== st.jttyHz || s.cwWpm !== st.cwWpm || s.mt63Snr !== st.mt63Snr || s.mt63OffsetHz !== st.mt63OffsetHz || s.throbSnr !== st.throbSnr || s.fsqSnr !== st.fsqSnr || s.fsqHeard !== st.fsqHeard || s.ifkpSnr !== st.ifkpSnr || s.ifkpHeard !== st.ifkpHeard || s.navtexSnr !== st.navtexSnr || s.navtexLocked !== st.navtexLocked || s.navtexHeader !== st.navtexHeader || s.navtexInMessage !== st.navtexInMessage || s.wefaxState !== st.wefaxState || s.wefaxLines !== st.wefaxLines || s.wefaxSaved !== st.wefaxSaved || s.sstvReceiving !== st.sstvReceiving || s.sstvLines !== st.sstvLines || s.sstvSaved !== st.sstvSaved || s.sstvPictures !== st.sstvPictures || s.throbOffsetHz !== st.throbOffsetHz)) { st = s; render(); }
      } catch { /* */ }
    }
  }, 700);

  return {
    tab, view,
    /** the app's settings changed (Settings → Modes): draw again */
    refresh() { render(); },
    async shown() {
      if (!loaded) { loaded = true; st = await api.rttyStatus(); render(); }
      txBox.focus();
    },
    async setMode(m: KeyboardMode) {
      if (!st) st = await api.rttyStatus();
      if ((st.settings.mode ?? 'RTTY') !== m) await set({ mode: m });
    },
  };
}
