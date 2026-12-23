/**
 * File Name ft8view.ts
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
 * Purpose : The FT8 screen, for all WSJT-X modes.
 *
 * FT8 / FT4 screen: band and mode, start/stop, audio level, slot clock,
 * waterfall, and band activity. Works the same in the desktop app and in a
 * browser (all data comes through window.packet).
 */
import type { CallerOrder, DigiMode, Ft8Decode, Ft8Event, Ft8Role, Ft8Status, Ft8TxState, PacketApi, Settings } from '../shared/types';
import { MODES, modeDef, DEFAULT_AUTO, DEFAULT_FOX } from '../shared/modes.js';
import { wsjtNow } from '../shared/bandplan.js';
import { bandOf } from '../shared/bands.js';
import { createFreqBar } from './freqbar.js';
import { autoAlcBox } from './autoalcbox.js';
import { tunePopup } from './tunepopup.js';
import { h, toast } from './ui.js';

const WF_MAX_HZ = 3200;
/** the clear spot just found is shown this long on the waterfall */
const CLEAR_MS = 20_000;
/** what the decode list's colours mean (from the log), shown on hover */
/** ALC above this share of the meter, for a few readings in a row, is too much drive for a digital mode */
const ALC_HIGH = 30;
const DX_TIP: Record<string, string> = { new: 'Something new on this band and mode', done: 'Nothing new on this band and mode' };
/** the worked-before columns: B this call, S its US state, C its county, Cty its DXCC country, P its WPX prefix */
const B4_COLS = [['b', 'B', 'This call'], ['s', 'S', 'US state'], ['c', 'C', 'US county'], ['cty', 'Cty', 'DXCC country'], ['p', 'P', 'WPX prefix']] as const;
/** A cell that says whether something was worked before. */
const b4Cell = (d: Ft8Decode, k: typeof B4_COLS[number][0], name: string) => {
  const v = d.b4?.[k];
  const what = k === 's' ? d.state : k === 'c' ? d.county : k === 'cty' ? d.country : k === 'p' ? d.b4?.pfx : undefined;
  const tip = `${name}${what ? ' ' + what : ''}: ${v === undefined ? 'not known' : v === 0 ? 'new on this band and mode' : v === 2 ? 'worked and confirmed' : 'worked, not confirmed'}`;
  return h('span', { class: `b4 col-${k} ${v === undefined ? 'na' : v === 0 ? 'no' : v === 2 ? 'conf' : 'yes'}`, title: tip }, v === undefined ? '–' : v === 0 ? '✗' : '✓');
};
const fmtPeriod = (s: number) => (s >= 60 ? `${s / 60} min` : `${s} s`);

/** dark blue → cyan → yellow → red */
export const PALETTE = (() => {
  const stops: [number, number, number, number][] = [[0, 8, 12, 28], [70, 20, 50, 130], [140, 6, 182, 212], [200, 253, 224, 71], [255, 239, 68, 68]];
  const out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const k = stops.findIndex(s => s[0] >= i);
    const [p0, r0, g0, b0] = stops[Math.max(0, k - 1)], [p1, r1, g1, b1] = stops[k];
    const t = p1 === p0 ? 0 : (i - p0) / (p1 - p0);
    out[i * 3] = r0 + (r1 - r0) * t; out[i * 3 + 1] = g0 + (g1 - g0) * t; out[i * 3 + 2] = b0 + (b1 - b0) * t;
  }
  return out;
})();

const fmtMHz = (hz: number) => (hz / 1e6).toFixed(hz % 1000 ? 4 : 3);
const pad = (n: number) => String(n).padStart(2, '0');

/** a short name for an FT8/FT4 message: what step of the QSO it is */
const describeMsg = (m?: string): string => {
  if (!m) return '';
  const u = m.toUpperCase();
  if (/\bCQ\b/.test(u)) return 'CQ';
  if (/\bRR73\b/.test(u)) return 'RR73';
  if (/\bRRR\b/.test(u)) return 'RRR';
  if (/\b73\b/.test(u)) return '73';
  if (/\bR[+-]\d\d/.test(u)) return 'R + report';
  if (/[+-]\d\d/.test(u)) return 'report';
  if (/\b[A-R]{2}\d\d\b/.test(u)) return 'grid';
  return '';
};

/** "Working W1AW · sending report · next 73" — where we are in the current QSO (empty when there is nothing to show) */
const ft8Step = (t: Ft8TxState): string => {
  if (t.role === 'fox' || t.role === 'hound') return ''; // the Working / callers panels show these
  const who = (t.dxCall || '').trim().toUpperCase();
  const sent = describeMsg(t.lastSent);
  const next = t.freeText ? 'free text' : describeMsg(t.msgs?.[t.next] ?? '');
  if (who) {
    const parts = [`Working ${who}`];
    if (sent) parts.push(`${t.transmitting ? 'sending' : 'sent'} ${sent}`);
    if (next) parts.push(`next ${next}`);
    return parts.join(' · ');
  }
  if (sent === 'CQ') return t.transmitting ? 'Calling CQ' : 'CQ ready';
  if (sent) return `${t.transmitting ? 'sending' : 'sent'} ${sent}`;
  return '';
};

/** The FT8 screen, as app.ts uses it. */
export interface Ft8View {
  tab: HTMLElement;
  view: HTMLElement;
  shown(): void;
  /** the app's settings changed (the country, the radio) */
  refresh(): void;
}

/** Makes the screen. The QSO itself is run by main/ft8tx.ts; this only shows it and sends commands. */
export function createFt8View(api: PacketApi, settings: () => Settings, onClose: () => void, onActivate: () => void): Ft8View {
  let status: Ft8Status = { running: false, mode: 'FT8', period: 15, dialHz: 14_074_000, jt9: null };
  let loaded = false;
  let cqOnly = false;
  let lastSlot = 0;
  let stick = true;

  /** the app's copy of the settings follows what is saved here, or its next save would undo it */
  const keepFt8 = (saved: Settings) => { settings().ft8 = saved.ft8; };

  // ---------------- toolbar
  const dot = h('span', { class: 'status-dot' });
  const tabLabel = h('span', {}, 'Digital');
  const tab = h('div', { class: 'tab', role: 'tab', onclick: onActivate }, dot, tabLabel,
    h('button', { class: 'close', title: 'Close', onclick: (e: Event) => { e.stopPropagation(); onClose(); } }, '×'));
  const modeSel = h('select', { class: 'band', title: 'Mode' },
    ...MODES.map(m => h('option', { value: m.id, title: m.blurb }, m.label))) as HTMLSelectElement;
  const periodSel = h('select', { class: 'band', title: 'T/R period' }) as HTMLSelectElement;
  const subSel = h('select', { class: 'band', title: 'Submode (tone spacing)' }) as HTMLSelectElement;
  const modeBox = h('div', { class: 'row' }, modeSel, periodSel, subSel);
  // refused (a phone that may only look): say why, and show again what is set
  const setMode = async (p: Parameters<PacketApi['ft8Set']>[0]) => { try { status = await api.ft8Set(p); } catch (e) { toast((e as Error).message, 'err'); } renderStatus(); };
  modeSel.onchange = async () => {
    // keep the band when switching mode; the radio stays where it is when the mode is not used on HF
    const name = modeDef(status.mode).bands.find(b => b[1] === status.dialHz)?.[0] ?? bandOf(status.dialHz);
    const def = modeDef(modeSel.value as DigiMode);
    const hz = def.bands.find(b => b[0] === name)?.[1] ?? def.bands.find(b => b[0] === '20m')?.[1] ?? status.dialHz;
    await setMode({ mode: def.id, dialHz: hz });
  };
  periodSel.onchange = () => setMode({ period: Number(periodSel.value) });
  subSel.onchange = () => setMode({ submode: subSel.value });
  const startBtn = h('button', { class: 'primary' }, 'Start') as HTMLButtonElement;
  const levelBar = h('i');
  const levelText = h('span', { class: 'lvl-text' }, '—');
  const level = h('div', { class: 'level', title: 'Audio input level (aim for about -30 to -20 dBFS on a quiet band)' }, h('div', { class: 'lvl-bar' }, levelBar), levelText);
  const clock = h('span', { class: 'clock' }, '--:--:--');
  const slotBar = h('i');
  /** the US county list on its way, the first time: why column C is still empty */
  const listText = h('span', {});
  const listAgain = h('button', { type: 'button', class: 'ghost', onclick: () => { void api.updateDataFile('county').catch(() => {}); watchLists(); } }, 'Try again') as HTMLButtonElement;
  const listLine = h('div', { class: 'ft8-status note ft8-lists', hidden: true }, listText, listAgain);
  let listTimer = 0;
  const listsOn = () => settings().ft8?.dataAuto !== false;
  /** Shows how the county list's download is doing. */
  const checkLists = async () => {
    const st = listsOn() ? await api.dataFiles().catch(() => null) : null;
    const c = st?.county;
    const failed = !!c && !c.calls && !c.busy && !!c.result;
    listLine.hidden = !c || !!c.calls;
    listAgain.hidden = !failed;
    listText.textContent = failed ? `${c.result} Column C stays empty without it.`
      : `Downloading the US county list for column C${c?.busy ? `: ${c.pct}%` : '…'} (about 140 MB, the first time only)`;
    if (!c || c.calls || failed) { window.clearInterval(listTimer); listTimer = 0; }
  };
  /** Shows or hides the worked-before columns. */
  const watchLists = () => {
    view.classList.toggle('no-lists', !listsOn());
    if (!listTimer) listTimer = window.setInterval(() => { void checkLists(); }, 1500);
    void checkLists();
  };
  const statusLine = h('div', { class: 'ft8-status note' });

  // ---------------- waterfall
  const canvas = h('canvas', { width: 640, height: 200, class: 'wf' }) as HTMLCanvasElement;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#080c1c';
  g.fillRect(0, 0, canvas.width, canvas.height);
  const marks = h('div', { class: 'wf-marks' });
  const txMark = h('div', { class: 'wf-tx', title: 'Your transmit frequency' });
  const axis = h('div', { class: 'wf-axis' }, ...[0, 500, 1000, 1500, 2000, 2500, 3000].map(f =>
    h('span', { style: `left:${(f / WF_MAX_HZ) * 100}%` }, f ? `${f}` : '0 Hz')));
  // where you are in the QSO, in the waterfall's bottom corner (FT8 and FT4)
  const wfProgress = h('div', { class: 'wf-progress', hidden: true });
  const wfHint = h('div', { class: 'wf-hint' }, 'Click to set your transmit frequency');
  // the clear spot just found, for a short time
  const clearMark = h('div', { class: 'wf-clear', hidden: true });
  let clearAt = 0, clearSeen = 0;
  const wf = h('div', { class: 'wf-wrap', title: 'Click to set your transmit frequency' }, canvas, marks, clearMark, txMark, axis, wfHint, wfProgress);
  canvas.addEventListener('click', e => {
    const r = canvas.getBoundingClientRect();
    const hz = Math.round(((e.clientX - r.left) / r.width) * WF_MAX_HZ);
    api.ft8Tx({ a: 'set', p: { txFreq: hz } });
  });

  // ---------------- transmit panel
  let tx: Ft8TxState | null = null;
  const rigLine = h('div', { class: 'tx-rig note' });
  const hrdLine = h('div', { class: 'tx-hrd note', hidden: true });
  // what the note says depends on who works the radio: through HRD nothing reaches it until HRD connects
  const hrdText = (kind?: string) => {
    const self = kind !== 'hrd'; // only Ham Radio Deluxe control depends on HRD; share/hamlib/vox work the radio themselves
    hrdLine.classList.toggle('down', !self);
    hrdLine.textContent = self
      ? '⚠ HRD is not connected to radio sharing (port 2001). DigiStation still works the radio; HRD follows once it connects.'
      : '⚠ Radio not working: HRD is not connected to radio sharing (port 2001). Start HRD and connect it to port 2001 before transmitting.';
  };
  hrdText();
  void api.getSettings().then(s => hrdText(s.rig?.kind as string | undefined)).catch(() => undefined);
  // transmit level, live; the slider is logarithmic (1%–100%) so the low drive end — where data modes run — gets a wide, fine sweep
  const txLevel = h('input', { type: 'range', min: 0, max: 100, step: 0.1, title: 'Transmit audio level — set it so the ALC bar barely lifts' }) as HTMLInputElement;
  const txLevelNum = h('span', { class: 'tx-level-num' });                            // read-only % of the current level
  let alcHigh = 0;
  const MIN_GAIN = 0.001;                                                             // slider bottom = 0.1%, so a hot setup can still reach near-zero ALC
  const DECADES = -Math.log10(MIN_GAIN);                                              // decades of range (3)
  const posToGain = (p: number) => Math.pow(10, (Math.max(0, Math.min(100, p)) / 100 - 1) * DECADES);   // 0→0.1%, 100→100%
  const gainToPos = (g: number) => Math.max(0, Math.min(100, Math.round((Math.log10(Math.max(MIN_GAIN, Math.min(1, g))) / DECADES + 1) * 1000) / 10));
  const pctOf = (g: number) => Math.round(g * 1000) / 10;                             // gain -> % with one decimal
  let txGain = 0.3;
  const showPct = (g: number) => { txLevelNum.textContent = pctOf(g) + '%'; };
  const sendGain = (g: number) => void api.ft8Tx({ a: 'level', level: g });          // heard at once, also during Tune
  /** Keeps the transmit level. */
  const saveGain = async (g: number) => {
    const cur = await api.getSettings();
    cur.ft8 = { ...(cur.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false }), txLevel: g };
    await api.saveSettings(cur).then(keepFt8).catch(e => toast((e as Error).message, 'err'));
  };
  /** Puts the slider on a level that was set elsewhere. */
  const showGain = (g: number) => { txGain = g; txLevel.value = String(gainToPos(g)); showPct(g); };
  void api.getSettings().then(s => showGain(s.ft8?.txLevel ?? 0.3));
  const autoAlc = autoAlcBox(api, showGain);
  txLevel.addEventListener('input', () => { autoAlc.touched(); txGain = posToGain(Number(txLevel.value)); showPct(txGain); sendGain(txGain); });
  txLevel.addEventListener('change', () => void saveGain(txGain));
  // SWR and ALC meters — always on, in a fixed spot, so the panel never jumps (set the TX level so the ALC bar barely lifts)
  const swrFill = h('div', { class: 'meter-fill' });
  const alcFill = h('div', { class: 'meter-fill' });
  const swrVal = h('span', { class: 'meter-val' }, '—');
  const alcVal = h('span', { class: 'meter-val' }, '—');
  const meters = h('div', { class: 'tx-meters' },
    h('div', { class: 'meter' }, h('span', { class: 'meter-label' }, 'SWR'), h('div', { class: 'meter-track' }, swrFill), swrVal),
    h('div', { class: 'meter', title: 'Drive: set the TX level so this barely lifts' }, h('span', { class: 'meter-label' }, 'ALC'), h('div', { class: 'meter-track' }, alcFill), alcVal));
  /** Draws the SWR meter. */
  const showSwr = (st?: { tx?: boolean; swr?: number | null; high?: boolean } | null) => {
    const v = st?.swr ?? null;
    if (v === null) { swrFill.style.width = '0%'; swrFill.className = 'meter-fill'; swrVal.textContent = st?.tx ? '…' : '—'; return; }
    swrFill.style.width = Math.max(0, Math.min(100, (v - 1) / 2 * 100)) + '%';        // 1.0 → empty, 3.0 → full
    swrFill.className = 'meter-fill' + (st?.high || v > 2 ? ' high' : v > 1.5 ? ' warn' : '');
    swrVal.textContent = v.toFixed(1);
  };
  /** Draws the ALC meter. */
  const showAlc = (tx: boolean, alc: number | null) => {
    if (!tx || alc === null) { alcFill.style.width = '0%'; alcFill.className = 'meter-fill'; alcVal.textContent = tx ? '…' : '—'; alcHigh = 0; return; }
    alcHigh = alc > ALC_HIGH ? alcHigh + 1 : 0;
    const high = alcHigh >= 3;                                                        // a moment of ALC at the start is normal
    alcFill.style.width = Math.max(0, Math.min(100, alc)) + '%';
    alcFill.className = 'meter-fill' + (high ? ' high' : alc > ALC_HIGH ? ' warn' : '');
    alcVal.textContent = alc + '%';
  };
  let hrdOptional = false;
  let lastShare: { on?: boolean; hrd?: boolean } | undefined;
  const applyShare = () => { hrdLine.hidden = hrdOptional || !lastShare?.on || !!lastShare.hrd; };
  const shareState = (st?: { on?: boolean; hrd?: boolean }) => { lastShare = st; applyShare(); };
  // "I don't always run HRD" in Settings → Radio silences the HRD note entirely; re-read it on each share change so it never goes stale
  const loadHrdOpt = () => void api.getSettings().then(s => { hrdOptional = !!s.catShare?.hrdOptional; applyShare(); }).catch(() => undefined);
  loadHrdOpt();
  void api.catShareStatus?.().then(shareState).catch(() => undefined);
  api.onRadio(e => {
    if (e.type === 'share') { shareState(e.status); loadHrdOpt(); }
    else if (e.type === 'swr') showSwr(e.swr);
    else if (e.type === 'alc') showAlc(e.tx, e.alc);
  });
  const txBanner = h('div', { class: 'tx-banner' });
  const dxCall = h('input', { placeholder: 'DX call', style: 'text-transform:uppercase' }) as HTMLInputElement;
  const dxGrid = h('input', { placeholder: 'Grid', style: 'text-transform:uppercase' }) as HTMLInputElement;
  const report = h('input', { type: 'number', min: -30, max: 49, title: 'Report you send' }) as HTMLInputElement;
  const msgList = h('div', { class: 'tx-msgs' });
  const freeText = h('input', { placeholder: 'Free text (sent instead, max 13 chars)', maxlength: 13, style: 'text-transform:uppercase' }) as HTMLInputElement;
  const txFreq = h('input', { type: 'number', min: 200, max: 3000, title: 'Transmit audio frequency, Hz (or click the waterfall)' }) as HTMLInputElement;
  const clearBtn = h('button', { type: 'button', class: 'tx-clear' }, 'Find clear') as HTMLButtonElement;
  const CLEAR_TIP = 'Find a clear spot: looks at what was received in the last periods, most of all in the slot you transmit in, and moves your transmit frequency to the widest gap. It stays where it is when that is clear';
  const parity = h('select', { title: 'Which 15-second slots you transmit in' },
    h('option', { value: 0 }, 'Even (1st)'), h('option', { value: 1 }, 'Odd (2nd)')) as HTMLSelectElement;
  const enableBtn = h('button', { class: 'tx-enable' }, 'Enable TX') as HTMLButtonElement;
  const haltBtn = h('button', { class: 'danger' }, 'Halt TX') as HTMLButtonElement;
  const tuneBtn = h('button', { title: 'Open the Tune window: a steady carrier to set drive or an ATU, with live SWR' }, 'Tune') as HTMLButtonElement;
  const cqBtn = h('button', {}, 'Call CQ') as HTMLButtonElement;
  // a finished QSO pops up over the screen; not modal, so Halt TX and the rest stay usable
  const logCard = h('dialog', { class: 'tx-log', 'aria-label': 'Log QSO' }) as HTMLDialogElement;
  logCard.addEventListener('cancel', e => e.preventDefault()); // Esc: it stays until Log QSO or Discard
  let logShown = '';
  const autoCq = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const autoCall = h('input', { type: 'checkbox' }) as HTMLInputElement;
  autoCq.onchange = () => set({ a: 'auto', cq: autoCq.checked });
  autoCall.onchange = () => set({ a: 'auto', call: autoCall.checked });
  const autoInfo = h('div', { class: 'tx-auto-info note' });
  // FT8 DXpedition mode: the Fox works many Hounds at once; a Hound calls a Fox
  const role = h('select', { title: 'Fox and Hound (FT8 DXpedition mode): the Fox is the DXpedition, the Hounds call it' },
    h('option', { value: 'normal' }, 'Normal'), h('option', { value: 'hound' }, 'Hound'), h('option', { value: 'fox' }, 'Fox')) as HTMLSelectElement;
  role.onchange = () => { void set({ a: 'role', role: role.value as Ft8Role }); };
  const roleRow = h('label', { class: 'tx-role' }, 'Operating as', role);
  const roleNote = h('div', { class: 'note tx-role-note', hidden: true });
  const order = (v?: string) => h('select', {}, ...[['distance', 'Farthest first'], ['snr', 'Strongest first'], ['first', 'Longest waiting first']]
    .map(([k, l]) => h('option', { value: k, selected: (v ?? 'distance') === k }, l))) as HTMLSelectElement;
  const foxSlots = h('select', { title: 'Hounds worked at once. The power is shared between the signals' }, ...[1, 2, 3, 4, 5].map(n => h('option', { value: n }, String(n)))) as HTMLSelectElement;
  const foxOrder = order();
  const foxCq = h('input', { type: 'checkbox', title: 'Also call CQ now and then while Hounds are waiting' }) as HTMLInputElement;
  void api.getSettings().then(s => {
    const f = { ...DEFAULT_FOX, ...s.ft8?.fox };
    foxSlots.value = String(f.slots); foxOrder.value = f.order; foxCq.checked = f.moreCq;
  }).catch(() => undefined);
  /** Keeps the Fox settings. */
  const saveFox = async () => {
    const cur = await api.getSettings();
    cur.ft8 = { ...(cur.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false }),
      fox: { slots: Number(foxSlots.value), order: foxOrder.value as CallerOrder, moreCq: foxCq.checked } };
    await api.saveSettings(cur).then(keepFt8).catch(e => toast((e as Error).message, 'err'));
  };
  for (const el of [foxSlots, foxOrder, foxCq]) el.addEventListener('change', () => { void saveFox(); });
  const foxRow = h('div', { class: 'tx-fox', hidden: true },
    h('label', {}, 'Signals', foxSlots), h('label', {}, 'Order', foxOrder), h('label', { class: 'cq' }, foxCq, 'More CQs'));
  const foxWork = h('div', { class: 'tx-working', hidden: true });
  const callersBox = h('div', { class: 'tx-callers', hidden: true });
  const autoRow = h('div', { class: 'tx-auto' },
    h('label', { title: 'Keep calling CQ, and go back to CQ after each QSO' }, autoCq, 'Auto CQ'),
    h('label', { title: 'When not in a QSO, call the best qualifying station' }, autoCall, 'Auto Call'),
    h('button', { class: 'ghost', title: 'Auto CQ / Auto Call options', onclick: () => autoSettings() }, '⚙ Auto…'),
    autoInfo);

  /** Options for the automation, saved with the settings. */
  const autoSettings = async () => {
    const s = await api.getSettings();
    const a = { ...DEFAULT_AUTO, ...s.ft8?.auto };
    const dlg = (document.querySelector('#auto-dialog') as HTMLDialogElement | null)
      ?? document.body.appendChild(h('dialog', { id: 'auto-dialog', class: 'modal' }) as HTMLDialogElement);
    const opt = (v: string, l: string, cur?: string) => h('option', { value: v, selected: cur === v }, l);
    const cqWord = h('select', {}, ...[['', 'CQ (plain)'], ['DX', 'CQ DX'], ['POTA', 'CQ POTA'], ['SOTA', 'CQ SOTA'],
      ['AF', 'CQ AF'], ['AN', 'CQ AN'], ['AS', 'CQ AS'], ['EU', 'CQ EU'], ['NA', 'CQ NA'], ['OC', 'CQ OC'], ['SA', 'CQ SA'],
      ...[...'0123456789'].map(d => [d, `CQ ${d} (call area)`]), ['TEST', 'CQ TEST (contest)']]
      .map(([v, l]) => opt(v, l, a.cqWord))) as HTMLSelectElement;
    const num = (v: number | undefined, min: number, max: number) => h('input', { type: 'number', min, max, value: v ?? 0 }) as HTMLInputElement;
    const chk = (v: boolean | undefined) => h('input', { type: 'checkbox', checked: !!v }) as HTMLInputElement;
    const minSnr = num(a.callMinSnr, -30, 20);
    const maxCalls = num(a.maxCalls, 1, 20);
    const stopAfter = num(a.stopAfter, 0, 999);
    const priority = h('select', {}, opt('last', 'Last decoded', a.priority), opt('snr', 'Signal strength', a.priority), opt('distance', 'Distance', a.priority)) as HTMLSelectElement;
    const callBand = chk(a.skipWorked), callAny = chk(a.skipCallAny), gridBand = chk(a.skipGridBand), gridAny = chk(a.skipGridAny);
    const treat73 = chk(a.treat73AsCq), pounce = chk(a.pounce), autoIgn = chk(a.autoIgnore), always = chk(a.alwaysAnswer);
    const clearFirst = chk(a.clearSpot);
    const ignReset = num(a.ignoreResetMin, 0, 1440);
    const callOrder = order(a.callerOrder);
    const ignore = h('textarea', { placeholder: 'Calls never to call, e.g. K1ABC W9XYZ', rows: 2 }, a.ignore) as HTMLTextAreaElement;
    const tgtMode = h('select', {}, opt('off', 'Off', a.cqTargetMode), opt('include', 'Include', a.cqTargetMode), opt('exclude', 'Exclude', a.cqTargetMode), opt('prefer', 'Prefer', a.cqTargetMode)) as HTMLSelectElement;
    const tgts = h('input', { value: a.cqTargets ?? '', placeholder: 'e.g. DX EU POTA', style: 'text-transform:uppercase' }) as HTMLInputElement;
    const pfxMode = h('select', {}, opt('off', 'Off', a.prefixMode), opt('include', 'Include', a.prefixMode), opt('exclude', 'Exclude', a.prefixMode)) as HTMLSelectElement;
    const pfxs = h('input', { value: a.prefixes ?? '', placeholder: 'e.g. JA VK ZL', style: 'text-transform:uppercase' }) as HTMLInputElement;
    const lab = (t: string, el: HTMLElement, cls = '', note?: string) => h('label', { class: cls }, t, el, note ? h('span', { class: 'note' }, note) : null);
    const box = (el: HTMLInputElement, t: string, cls = 'check') => h('label', { class: cls }, el, t);
    const form = h('form', { method: 'dialog' },
      h('h2', {}, 'Auto CQ and Auto Call'),
      h('div', { class: 'body' },
        h('div', { class: 'full section-title' }, 'Auto CQ'),
        lab('CQ as', cqWord, '', 'Tx6, e.g. "CQ DX NA7KR CN84"'),
        lab('Stop after (QSOs, 0 = no limit)', stopAfter, '', 'Also applies to Auto Call'),
        box(clearFirst, 'Find a clear TX spot before calling CQ, with Call CQ too (never during a QSO)', 'check full'),
        h('div', { class: 'full section-title' }, 'Auto Call — which station'),
        lab('Priority', priority, '', 'Distance uses the grid in their CQ'),
        lab('Only stations at least (dB)', minSnr),
        box(treat73, 'Treat 73s as CQ (call stations just finishing a QSO)', 'check full'),
        box(pounce, 'Pounce: call the station in the DX box as soon as it calls CQ or 73', 'check full'),
        h('div', { class: 'full section-title' }, 'Skip when worked before'),
        h('div', { class: 'full b4-grid' }, h('span', {}), h('b', {}, 'on this band'), h('b', {}, 'on any band'),
          h('span', {}, 'Call'), callBand, callAny, h('span', {}, 'Grid'), gridBand, gridAny),
        h('div', { class: 'full section-title' }, 'Filters'),
        lab('CQ target', tgtMode), lab('Targets', tgts, '', 'the word after CQ'),
        lab('Prefixes', pfxMode), lab('List', pfxs, '', 'start of the callsign'),
        lab('Never call', ignore, 'full'),
        h('div', { class: 'full section-title' }, 'Giving up'),
        lab('Give up on a station after (tries)', maxCalls),
        lab('Forget auto-ignored after (min, 0 = never)', ignReset),
        box(autoIgn, 'Auto ignore: when a limit stops us calling a station, don\'t call it again', 'check full'),
        h('div', { class: 'full section-title' }, 'Both'),
        box(always, 'Always answer stations calling me, even when TX is off', 'check full'),
        lab('Several stations calling me', callOrder, 'full', 'Auto works them all, one after the other, then goes back to CQ. After RR73 it listens for one period: if they repeat their report they get RR73 again'),
        h('div', { class: 'full note' }, 'Auto also switches itself off after a time without an answer: 60 minutes, unless you change it in Settings → FT8 and WSPR.')),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { type: 'submit', class: 'primary' }, 'Save')));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const cur = await api.getSettings();
      cur.ft8 = {
        ...(cur.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false }),
        auto: {
          cqWord: cqWord.value, callMinSnr: Number(minSnr.value), maxCalls: Math.max(1, Number(maxCalls.value) || 3),
          skipWorked: callBand.checked, skipCallAny: callAny.checked, skipGridBand: gridBand.checked, skipGridAny: gridAny.checked,
          alwaysAnswer: always.checked, ignore: ignore.value.trim().toUpperCase(),
          priority: priority.value as 'last' | 'snr' | 'distance', treat73AsCq: treat73.checked, pounce: pounce.checked,
          autoIgnore: autoIgn.checked, ignoreResetMin: Math.max(0, Number(ignReset.value) || 0),
          cqTargetMode: tgtMode.value as 'off' | 'include' | 'exclude' | 'prefer', cqTargets: tgts.value.trim().toUpperCase(),
          prefixMode: pfxMode.value as 'off' | 'include' | 'exclude', prefixes: pfxs.value.trim().toUpperCase(),
          stopAfter: Math.max(0, Number(stopAfter.value) || 0),
          callerOrder: callOrder.value as CallerOrder, clearSpot: clearFirst.checked,
        },
      };
      keepFt8(await api.saveSettings(cur));
      dlg.close();
      toast('Auto options saved', 'ok');
    });
    dlg.replaceChildren(form);
    dlg.showModal();
  };
  const set = (p: Parameters<PacketApi['ft8Tx']>[0]) => api.ft8Tx(p).catch(e => toast((e as Error).message, 'err'));
  const onChange = (el: HTMLInputElement | HTMLSelectElement, f: () => void) => el.addEventListener('change', f);
  let called = 0, tapped: { d?: Ft8Decode; at: number } = { at: 0 };
  const callNow = (d: Ft8Decode) => { if (Date.now() - called < 800) return; called = Date.now(); void set({ a: 'call', decode: d }); };
  onChange(dxCall, () => set({ a: 'set', p: { dxCall: dxCall.value.trim() } }));
  onChange(dxGrid, () => set({ a: 'set', p: { dxGrid: dxGrid.value.trim() } }));
  onChange(report, () => set({ a: 'set', p: { report: Number(report.value) } }));
  onChange(freeText, () => set({ a: 'set', p: { freeText: freeText.value.trim().toUpperCase() } }));
  onChange(txFreq, () => set({ a: 'set', p: { txFreq: Number(txFreq.value) } }));
  clearBtn.onclick = () => set({ a: 'clearSpot' });
  onChange(parity, () => set({ a: 'set', p: { parity: Number(parity.value) as 0 | 1 } }));
  enableBtn.onclick = () => set({ a: 'enable', on: !tx?.enabled });
  haltBtn.onclick = () => set({ a: 'halt' });
  tuneBtn.onclick = () => tunePopup(api).open();
  cqBtn.onclick = () => set({ a: 'cq' });
  const txPanel = h('aside', { class: 'ft8-tx' },
    h('div', { class: 'tx-head' }, h('span', {}, 'Transmit'), rigLine),
    hrdLine,
    txBanner,
    // what is needed while on the air comes first, in sight without scrolling
    h('label', { class: 'tx-level' }, 'TX level', txLevel, txLevelNum),
    autoAlc.el,
    meters,
    h('div', { class: 'tx-buttons' }, enableBtn, haltBtn, tuneBtn, cqBtn),
    h('div', { class: 'wspr-note note' }, 'WSPR beacon: Enable TX sends your call, grid and power in a random share of 2-minute periods (Settings → FT8 and WSPR).'),
    roleRow,
    roleNote,
    foxRow,
    autoRow,
    foxWork,
    callersBox,
    h('div', { class: 'tx-dx' }, dxCall, dxGrid, report),
    msgList,
    freeText,
    h('div', { class: 'tx-row' }, h('label', {}, 'TX Hz', txFreq), clearBtn, h('label', {}, 'Slots', parity)),
    h('div', { class: 'note tx-hint' }, 'Double-click a decode to call that station. Click the waterfall to move your transmit frequency.'));

  /** Draws the transmit panel, but not a box that is being typed in. */
  const renderTx = () => {
    const t = tx;
    if (!t) return;
    const focus = document.activeElement;
    if (focus !== dxCall) dxCall.value = t.dxCall;
    if (focus !== dxGrid) dxGrid.value = t.dxGrid;
    if (focus !== report) report.value = String(t.report);
    if (focus !== freeText) freeText.value = t.freeText;
    if (focus !== txFreq) txFreq.value = String(t.txFreq);
    parity.value = String(t.parity);
    msgList.replaceChildren(...t.msgs.map((m, i) => h('button', {
      type: 'button', class: `tx-msg${i === t.next && !t.freeText ? ' next' : ''}`,
      title: i === t.next ? 'Sent next' : 'Click to send this next',
      onclick: () => set({ a: 'set', p: { next: i, freeText: '' } }),
    }, h('b', {}, `Tx${i + 1}`), m)));
    autoCq.checked = t.autoCq;
    autoCall.checked = t.autoCall;
    role.value = t.role;
    for (const r of ['fox', 'hound'] as const) txPanel.classList.toggle(r, t.role === r);
    foxRow.hidden = t.role !== 'fox';
    roleNote.hidden = t.role === 'normal';
    roleNote.textContent = t.role === 'fox'
      ? 'You are the Fox: Enable TX calls CQ and works the Hounds that call you, above 1000 Hz. QSOs are logged without asking.'
      : 'Double-click the Fox to call it. When it answers, your report goes out on its own frequency; its RR73 ends the QSO.';
    const w = t.working ?? [];
    foxWork.hidden = !w.length;
    foxWork.replaceChildren(h('b', {}, 'Working'), ...w.map(q => h('div', {}, h('span', {}, q.call),
      h('span', {}, `${q.sent} / ${q.rcvd ?? '…'}`), h('span', { class: q.done ? 'ok' : '' }, q.done ? 'RR73 sent' : q.rcvd ? 'RR73 next' : `try ${q.tries}`))));
    const cs = t.callers ?? [];
    callersBox.hidden = !cs.length;
    callersBox.replaceChildren(h('b', {}, `Waiting (${cs.length})`), ...cs.slice(0, 12).map(c => h('span', { class: 'caller' },
      h('button', { type: 'button', class: 'ghost', title: `${c.grid ? c.grid + ' · ' : ''}${c.snr} dB${c.km >= 0 ? ` · ${c.km} km` : ''} — click to work it next`,
        onclick: () => set({ a: 'caller', call: c.call }) }, c.call),
      h('button', { type: 'button', class: 'ghost drop', title: `Drop ${c.call}`, 'aria-label': `Drop ${c.call}`, onclick: () => set({ a: 'caller', call: c.call, drop: true }) }, '✕'))),
      ...(cs.length > 12 ? [h('span', { class: 'note' }, `+${cs.length - 12}`)] : []));
    const ign = t.autoIgnored ?? [];
    autoInfo.replaceChildren(
      ...(t.autoLeft !== undefined ? [h('span', {}, `QSOs left: ${t.autoLeft}`)] : []),
      ...(ign.length ? [h('span', { title: ign.join(' ') }, `Ignored: ${ign.slice(0, 4).join(' ')}${ign.length > 4 ? ' …' : ''}`),
        h('button', { class: 'ghost', type: 'button', onclick: () => set({ a: 'unignore' }) }, 'Clear')] : []));
    enableBtn.textContent = t.enabled ? 'TX enabled' : 'Enable TX';
    enableBtn.classList.toggle('armed', t.enabled);
    txBanner.textContent = t.transmitting ? `TX  ${t.lastSent ?? ''}` : t.tuning ? `TUNE  ${t.txFreq} Hz` : '';
    txBanner.classList.toggle('on', t.transmitting || t.tuning);
    const step = ft8Step(t);
    wfProgress.hidden = !step;
    wfProgress.textContent = step;
    wfHint.hidden = !!step; // the hint gives way to the live QSO step
    view.classList.toggle('transmitting', t.transmitting || t.tuning);
    rigLine.textContent = t.rigError ? `⚠ ${t.rigError}` : `${t.rig}${t.dialFromRig ? ' · ' + fmtMHz(t.dialFromRig) + ' MHz' : ''}`;
    rigLine.classList.toggle('err-note', !!t.rigError);
    if (t.rigError) rigLine.append(' ', h('button', { class: 'ghost', onclick: () => set({ a: 'reconnectRig' }) }, 'Retry'));
    hrdText(t.rigKind); // keep the sharing note in step with the radio-control mode, so it never goes stale
    txMark.style.left = `${(t.txFreq / WF_MAX_HZ) * 100}%`;
    // a Hound moves by itself, and MSK144 fills the passband: nothing to look for
    clearBtn.hidden = t.role === 'hound' || status.mode === 'MSK144';
    const inQso = (t.enabled && !!t.dxCall && t.next !== 5) || !!t.working?.length;
    clearBtn.disabled = t.transmitting || t.tuning || inQso;
    clearBtn.title = inQso ? 'Not in the middle of a QSO' : clearBtn.disabled ? 'Not while transmitting' : CLEAR_TIP;
    const c = t.clearSpot;
    // timed from when it got here: this may be another computer, with another clock
    if (c && c.at !== clearAt) { clearAt = c.at; clearSeen = Date.now(); }
    clearMark.hidden = !c || c.freq !== t.txFreq || Date.now() - clearSeen > CLEAR_MS;
    if (c) { clearMark.style.left = `${(c.from / WF_MAX_HZ) * 100}%`; clearMark.style.width = `${((c.to - c.from) / WF_MAX_HZ) * 100}%`; }
    const q = t.pendingLog;
    const shown = q ? JSON.stringify(q) : '';
    if (shown !== logShown) {
      logShown = shown;
      logCard.replaceChildren(...(q ? [
        h('b', {}, 'Log QSO'),
        h('div', {}, `QSO with ${q.call}${q.grid ? ' (' + q.grid + ')' : ''} complete · sent ${q.rstSent ?? '?'} · rcvd ${q.rstRcvd ?? '?'}`),
        h('div', { class: 'row' },
          h('button', { class: 'primary', onclick: () => set({ a: 'log' }) }, 'Log QSO'),
          h('button', { class: 'ghost', onclick: () => set({ a: 'dismissLog' }) }, 'Discard')),
      ] : []));
    }
    if (q && !logCard.open) logCard.show();
    if (!q && logCard.open) logCard.close();
  };

  // ---------------- band activity
  const list = h('div', { class: 'ft8-list' });
  const selected = h('div', { class: 'ft8-selected note' }, 'Click a decode to select the station.');
  const cqBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  cqBox.onchange = () => { cqOnly = cqBox.checked; list.classList.toggle('cq-only', cqOnly); };
  list.addEventListener('scroll', () => { stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 30; });

  const freq = createFreqBar(api, settings, () => ({
    mode: wsjtNow(status.mode, tx?.txFreq), dialHz: tx?.dialFromRig ?? status.dialHz, dialName: tx?.dialFromRig ? 'Radio on' : 'Dial',
    mine: settings().ft8?.myFreqs?.[status.mode], pick: status.dialHz, busy: tx?.transmitting, rigMode: () => 'DATA',
  }), async dialHz => { if (tx) tx = { ...tx, dialFromRig: dialHz }; status = await api.ft8Set({ dialHz }); renderStatus(); },
  async dialHz => { status = await api.ft8Set({ dialHz }); renderStatus(); },
  async list => {
    const cur = await api.getSettings();
    const ft8 = cur.ft8 ?? { depth: 3, dialHz: 14_074_000, mode: 'FT8', saveWav: false };
    cur.ft8 = { ...ft8, myFreqs: { ...ft8.myFreqs, [status.mode]: list } };
    keepFt8(await api.saveSettings(cur));
  });
  const view = h('section', { class: 'view ft8-view' },
    h('div', { class: 'toolbar ft8-bar' },
      h('div', { class: 'title' }, h('span', {}, 'FT8'), h('span', { class: 'sub dial' })),
      modeBox, level,
      h('div', { class: 'slot', title: 'UTC time and position in the current slot' }, clock, h('div', { class: 'slot-bar' }, slotBar)),
      startBtn),
    freq.el,
    statusLine,
    listLine,
    wf,
    logCard,   // a pop-up: placed over the screen, whatever the window's size
    h('div', { class: 'ft8-main' },
      h('div', { class: 'ft8-rx' },
        h('div', { class: 'ft8-head' },
          h('span', {}, 'UTC'), h('span', {}, 'dB'), h('span', {}, 'DT'), h('span', {}, 'Freq'), h('span', {}, 'Message'),
          ...B4_COLS.map(([, l, name]) => h('span', { class: `b4 col-${l.toLowerCase()}`, title: `${name}: ✓ worked on this band and mode (green: confirmed), ✗ new` }, l)),
          h('span', { class: 'ctry' }, 'Country')),
        list,
        h('div', { class: 'ft8-foot' },
          selected,
          h('label', { class: 'check' }, cqBox, 'CQ only'),
          h('button', { class: 'ghost', onclick: () => { list.replaceChildren(); lastSlot = 0; } }, 'Clear'))),
      txPanel),
  );

  // ---------------- rendering
  const renderStatus = () => {
    const s = status;
    const def = modeDef(s.mode);
    modeSel.value = s.mode;
    modeSel.title = def.blurb;
    periodSel.replaceChildren(...def.periods.map(p => h('option', { value: p, selected: p === s.period }, fmtPeriod(p))));
    periodSel.style.display = def.periods.length > 1 ? '' : 'none';
    subSel.replaceChildren(...(def.submodes ?? []).map(x => h('option', { value: x, selected: x === s.submode }, `Sub ${x}`)));
    subSel.style.display = def.submodes ? '' : 'none';
    tabLabel.textContent = s.mode;
    (view.querySelector('.ft8-bar .title > span') as HTMLElement).textContent = s.mode;
    txPanel.classList.toggle('no-tx', !def.tx);
    txPanel.classList.toggle('wspr', s.mode === 'WSPR');
    roleRow.hidden = s.mode !== 'FT8';
    clearBtn.hidden = tx?.role === 'hound' || s.mode === 'MSK144';
    (view.querySelector('.dial') as HTMLElement).textContent = `${fmtMHz(s.dialHz)} MHz USB`;
    freq.update();
    startBtn.textContent = s.running ? 'Stop' : 'Start';
    startBtn.classList.toggle('primary', !s.running);
    dot.className = `status-dot ${s.running ? (s.error ? 'connecting' : 'connected') : ''}`;
    const bits: string[] = [];
    if (s.device) bits.push(`Input: ${s.device}`);
    if (!s.jt9) bits.push('WSJT-X decoder (jt9) not found — install WSJT-X or set its path in Settings');
    statusLine.textContent = bits.join(' · ');
    statusLine.classList.toggle('err-note', !!s.error || !s.jt9);
    if (s.error) statusLine.textContent = s.error + (bits.length ? ' · ' + bits.join(' · ') : '');
  };

  startBtn.onclick = async () => {
    try { status = status.running ? await api.ft8Stop() : await api.ft8Start(); renderStatus(); }
    catch (e) { toast((e as Error).message, 'err'); }
  };

  /** The call of the station that sent this message. */
  const callOf = (msg: string, mode?: DigiMode) => {
    if (mode === 'WSPR' || mode === 'FST4W') return msg.split(/\s+/)[0].replace(/[<>]/g, '');
    // the station sending: "CQ [DX] CALL GRID" → CALL; "TO FROM ..." → FROM
    const w = msg.split(/\s+/);
    if (w[1] === 'RR73;' && w[3]) return w[3].replace(/[<>]/g, ''); // a Fox to two Hounds
    if (w[0] === 'CQ') return (w.length > 3 && !/\d/.test(w[1]) && w[1].length <= 4 ? w[2] : w[1]) ?? '';
    return w[1] ?? '';
  };

  /** Adds decodes to the list. */
  const addDecodes = (decodes: Ft8Decode[], live: boolean) => {
    const me = settings().mycall.toUpperCase();
    for (const d of decodes) {
      if (d.slot !== lastSlot) {
        lastSlot = d.slot;
        list.append(h('div', { class: 'slot-sep' }, `${d.utc.slice(0, 2)}:${d.utc.slice(2, 4)}:${d.utc.slice(4, 6)} · ${d.mode}`));
      }
      const words = d.msg.split(/\s+/);
      const toMe = !!me && (words.includes(me) || (words[1] === 'RR73;' && words[2] === me));
      // the station we are working, whoever it is sending to
      const inQso = !toMe && !!tx?.dxCall && words.includes(tx.dxCall.toUpperCase());
      const cls = ['ft8-row',
        words[0] === 'CQ' ? 'cq' : '',
        toMe ? 'me' : '',
        inQso ? 'me qso' : '',
        live && (toMe || inQso) ? 'flash' : '',
        live && d.dx === 'wanted' ? 'want-flash' : '',
        d.doubtful ? 'doubtful' : '',
        d.dx ? `dx-${d.dx}` : '',
        d.b4 ? `b4b${d.b4.b}` : ''].join(' ');
      const row = h('div', {
        class: cls, title: d.doubtful ? 'Low confidence decode' : 'Double-click to call',
        ondblclick: () => callNow(d),
        onclick: () => {
          // two taps: not every phone makes a double-click of them
          if (tapped.d === d && Date.now() - tapped.at < 500) callNow(d);
          tapped = { d, at: Date.now() };
          list.querySelectorAll('.ft8-row.sel').forEach(r => r.classList.remove('sel'));
          row.classList.add('sel');
          const call = callOf(d.msg, d.mode);
          const grid = words.find((w, i) => i >= 2 && /^[A-R]{2}\d{2}$/.test(w));
          selected.textContent = `${call}${grid ? ' · ' + grid : ''} · ${d.freq} Hz · ${d.snr} dB`;
        },
      },
      h('span', {}, `${d.utc.slice(0, 2)}${d.utc.slice(2, 4)}${d.utc.slice(4, 6)}`),
      h('span', {}, String(d.snr)), h('span', {}, d.dt.toFixed(1)), h('span', {}, String(d.freq)),
      h('span', { class: 'msg' }, d.msg),
      ...B4_COLS.map(([k, , name]) => b4Cell(d, k, name)),
      h('span', { class: 'ctry', title: [d.country, d.county ?? d.state, d.dist, d.lotw ? 'LoTW user' : '', d.dxWhy ?? DX_TIP[d.dx ?? '']].filter(Boolean).join(' · ') },
        d.flag && /^[a-z]{2}(-[a-z]{2,3})?$/.test(d.flag) ? h('img', { class: 'flag', src: `flags/${d.flag}.svg`, alt: '', loading: 'lazy' }) : null,
        d.lotw ? h('span', { class: 'lotw' }, 'LoTW') : null,
        h('span', { class: 'name' }, d.country ?? ''),
        d.state ? h('span', { class: 'state' }, ` [${d.state}]`) : null,
        d.dist ? h('span', { class: 'dist' }, ` [${d.dist.replace(' ', '')}]`) : null));
      list.append(row);
    }
    while (list.childElementCount > 2500) list.firstElementChild?.remove();
    if (stick) list.scrollTop = list.scrollHeight;
    if (live) {
      // label the stations on the waterfall
      marks.replaceChildren(...decodes.slice(0, 40).map(d => h('span', {
        class: `wf-mark${d.msg.startsWith('CQ ') ? ' cq' : ''}`, style: `left:${(d.freq / WF_MAX_HZ) * 100}%`,
      }, callOf(d.msg, d.mode))));
    }
  };

  /** Adds a line to the waterfall. */
  const drawRow = (b64: string) => {
    const bin = atob(b64);
    const w = canvas.width;
    g.drawImage(canvas, 0, 0, w, canvas.height - 1, 0, 1, w, canvas.height - 1);
    const img = g.createImageData(w, 1);
    const n = bin.length;
    for (let x = 0; x < w; x++) {
      const v = bin.charCodeAt(Math.floor((x * n) / w));
      img.data[x * 4] = PALETTE[v * 3]; img.data[x * 4 + 1] = PALETTE[v * 3 + 1]; img.data[x * 4 + 2] = PALETTE[v * 3 + 2]; img.data[x * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  };

  api.onFt8((e: Ft8Event) => {
    if (e.type === 'decodes') addDecodes(e.decodes, true);
    else if (e.type === 'spectrum') drawRow(e.row);
    else if (e.type === 'status') { status = { ...e.status, recent: undefined }; renderStatus(); }
    else if (e.type === 'tx') { tx = e.tx; renderTx(); freq.update(); }
    else if (e.type === 'notice') toast(e.text, e.level === 'error' ? 'err' : '');
    else if (e.type === 'logged') toast(`Logged ${e.qso.call} → ${e.where}`, 'ok');
    else if (e.type === 'level') {
      const pct = Math.max(0, Math.min(100, ((e.db + 70) / 70) * 100));
      levelBar.style.width = `${pct}%`;
      levelBar.className = e.db > -6 ? 'hot' : e.db < -55 ? 'low' : '';
      levelText.textContent = `${Math.round(e.db)} dB`;
    }
  });

  setInterval(() => {
    const now = Date.now();
    const d = new Date(now);
    clock.textContent = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    const slotMs = (status.period || 15) * 1000;
    slotBar.style.width = `${((now % slotMs) / slotMs) * 100}%`;
    if (now - clearSeen > CLEAR_MS) clearMark.hidden = true;
  }, 200);

  renderStatus();
  return {
    tab, view,
    refresh: () => { freq.update(); if (loaded) watchLists(); },
    async shown() {
      if (loaded) return;
      loaded = true;
      status = await api.ft8Status();
      addDecodes(status.recent ?? [], false);
      status.recent = undefined;
      renderStatus();
      watchLists();
      tx = await api.ft8TxState();
      freq.update();
      renderTx();
    },
  };
}
