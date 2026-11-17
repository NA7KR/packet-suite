/*
 * FT8 / FT4 screen: band and mode, start/stop, audio level, slot clock,
 * waterfall, and band activity. Works the same in the desktop app and in a
 * browser (all data comes through window.packet).
 */
import type { DigiMode, Ft8Decode, Ft8Event, Ft8Status, Ft8TxState, PacketApi } from '../shared/types';
import { h, toast } from './ui.js';

const WF_MAX_HZ = 3200;

/** Standard dial frequencies. */
const BANDS: Record<DigiMode, [string, number][]> = {
  FT8: [['160m', 1_840_000], ['80m', 3_573_000], ['60m', 5_357_000], ['40m', 7_074_000], ['30m', 10_136_000], ['20m', 14_074_000],
    ['17m', 18_100_000], ['15m', 21_074_000], ['12m', 24_915_000], ['10m', 28_074_000], ['6m', 50_313_000], ['2m', 144_174_000]],
  FT4: [['80m', 3_575_000], ['40m', 7_047_500], ['30m', 10_140_000], ['20m', 14_080_000], ['17m', 18_104_000], ['15m', 21_140_000],
    ['12m', 24_919_000], ['10m', 28_180_000], ['6m', 50_318_000], ['2m', 144_170_000]],
};
const SLOT_MS: Record<DigiMode, number> = { FT8: 15000, FT4: 7500 };

/** dark blue → cyan → yellow → red */
const PALETTE = (() => {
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

export interface Ft8View {
  tab: HTMLElement;
  view: HTMLElement;
  shown(): void;
}

export function createFt8View(api: PacketApi, mycall: () => string, onClose: () => void, onActivate: () => void): Ft8View {
  let status: Ft8Status = { running: false, mode: 'FT8', dialHz: 14_074_000, jt9: null };
  let loaded = false;
  let cqOnly = false;
  let lastSlot = 0;
  let stick = true;

  // ---------------- toolbar
  const dot = h('span', { class: 'status-dot' });
  const tab = h('div', { class: 'tab', role: 'tab', onclick: onActivate }, dot, h('span', {}, 'FT8 / FT4'),
    h('button', { class: 'close', title: 'Close', onclick: (e: Event) => { e.stopPropagation(); onClose(); } }, '×'));
  const modeBox = h('div', { class: 'seg' });
  const band = h('select', { class: 'band', title: 'Dial frequency (USB)' }) as HTMLSelectElement;
  const startBtn = h('button', { class: 'primary' }, 'Start') as HTMLButtonElement;
  const levelBar = h('i');
  const levelText = h('span', { class: 'lvl-text' }, '—');
  const level = h('div', { class: 'level', title: 'Audio input level (aim for about -30 to -20 dBFS on a quiet band)' }, h('div', { class: 'lvl-bar' }, levelBar), levelText);
  const clock = h('span', { class: 'clock' }, '--:--:--');
  const slotBar = h('i');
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
  const wf = h('div', { class: 'wf-wrap', title: 'Click to set your transmit frequency' }, canvas, marks, txMark, axis);
  canvas.addEventListener('click', e => {
    const r = canvas.getBoundingClientRect();
    const hz = Math.round(((e.clientX - r.left) / r.width) * WF_MAX_HZ);
    api.ft8Tx({ a: 'set', p: { txFreq: hz } });
  });

  // ---------------- transmit panel
  let tx: Ft8TxState | null = null;
  const rigLine = h('div', { class: 'tx-rig note' });
  const txBanner = h('div', { class: 'tx-banner' });
  const dxCall = h('input', { placeholder: 'DX call', style: 'text-transform:uppercase' }) as HTMLInputElement;
  const dxGrid = h('input', { placeholder: 'Grid', style: 'text-transform:uppercase' }) as HTMLInputElement;
  const report = h('input', { type: 'number', min: -30, max: 49, title: 'Report you send' }) as HTMLInputElement;
  const msgList = h('div', { class: 'tx-msgs' });
  const freeText = h('input', { placeholder: 'Free text (sent instead, max 13 chars)', maxlength: 13, style: 'text-transform:uppercase' }) as HTMLInputElement;
  const txFreq = h('input', { type: 'number', min: 200, max: 3000, title: 'Transmit audio frequency, Hz (or click the waterfall)' }) as HTMLInputElement;
  const parity = h('select', { title: 'Which 15-second slots you transmit in' },
    h('option', { value: 0 }, 'Even (1st)'), h('option', { value: 1 }, 'Odd (2nd)')) as HTMLSelectElement;
  const enableBtn = h('button', { class: 'tx-enable' }, 'Enable TX') as HTMLButtonElement;
  const haltBtn = h('button', { class: 'danger' }, 'Halt TX') as HTMLButtonElement;
  const tuneBtn = h('button', { title: 'Send a steady tone to adjust drive level' }, 'Tune') as HTMLButtonElement;
  const cqBtn = h('button', {}, 'Call CQ') as HTMLButtonElement;
  const logCard = h('div', { class: 'tx-log' });
  const set = (p: Parameters<PacketApi['ft8Tx']>[0]) => api.ft8Tx(p).catch(e => toast((e as Error).message, 'err'));
  const onChange = (el: HTMLInputElement | HTMLSelectElement, f: () => void) => el.addEventListener('change', f);
  onChange(dxCall, () => set({ a: 'set', p: { dxCall: dxCall.value.trim() } }));
  onChange(dxGrid, () => set({ a: 'set', p: { dxGrid: dxGrid.value.trim() } }));
  onChange(report, () => set({ a: 'set', p: { report: Number(report.value) } }));
  onChange(freeText, () => set({ a: 'set', p: { freeText: freeText.value.trim().toUpperCase() } }));
  onChange(txFreq, () => set({ a: 'set', p: { txFreq: Number(txFreq.value) } }));
  onChange(parity, () => set({ a: 'set', p: { parity: Number(parity.value) as 0 | 1 } }));
  enableBtn.onclick = () => set({ a: 'enable', on: !tx?.enabled });
  haltBtn.onclick = () => set({ a: 'halt' });
  tuneBtn.onclick = () => set({ a: 'tune', on: !tx?.tuning });
  cqBtn.onclick = () => set({ a: 'cq' });
  const txPanel = h('aside', { class: 'ft8-tx' },
    h('div', { class: 'tx-head' }, h('span', {}, 'Transmit'), rigLine),
    txBanner,
    h('div', { class: 'tx-dx' }, dxCall, dxGrid, report),
    msgList,
    freeText,
    h('div', { class: 'tx-row' }, h('label', {}, 'TX Hz', txFreq), h('label', {}, 'Slots', parity)),
    h('div', { class: 'tx-buttons' }, enableBtn, haltBtn, tuneBtn, cqBtn),
    logCard,
    h('div', { class: 'note tx-hint' }, 'Double-click a decode to call that station. Click the waterfall to move your transmit frequency.'));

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
    enableBtn.textContent = t.enabled ? 'TX enabled' : 'Enable TX';
    enableBtn.classList.toggle('armed', t.enabled);
    tuneBtn.classList.toggle('armed', t.tuning);
    tuneBtn.textContent = t.tuning ? 'Tuning…' : 'Tune';
    txBanner.textContent = t.transmitting ? `TX  ${t.lastSent ?? ''}` : t.tuning ? `TUNE  ${t.txFreq} Hz` : '';
    txBanner.classList.toggle('on', t.transmitting || t.tuning);
    view.classList.toggle('transmitting', t.transmitting || t.tuning);
    rigLine.textContent = t.rigError ? `⚠ ${t.rigError}` : `${t.rig}${t.dialFromRig ? ' · ' + fmtMHz(t.dialFromRig) + ' MHz' : ''}`;
    rigLine.classList.toggle('err-note', !!t.rigError);
    if (t.rigError) rigLine.append(' ', h('button', { class: 'ghost', onclick: () => set({ a: 'reconnectRig' }) }, 'Retry'));
    txMark.style.left = `${(t.txFreq / WF_MAX_HZ) * 100}%`;
    const q = t.pendingLog;
    logCard.replaceChildren(...(q ? [
      h('div', {}, `QSO with ${q.call}${q.grid ? ' (' + q.grid + ')' : ''} complete · sent ${q.rstSent ?? '?'} · rcvd ${q.rstRcvd ?? '?'}`),
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: () => set({ a: 'log' }) }, 'Log QSO'),
        h('button', { class: 'ghost', onclick: () => set({ a: 'dismissLog' }) }, 'Discard')),
    ] : []));
    logCard.classList.toggle('show', !!q);
  };

  // ---------------- band activity
  const list = h('div', { class: 'ft8-list' });
  const selected = h('div', { class: 'ft8-selected note' }, 'Click a decode to select the station.');
  const cqBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
  cqBox.onchange = () => { cqOnly = cqBox.checked; list.classList.toggle('cq-only', cqOnly); };
  list.addEventListener('scroll', () => { stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 30; });

  const view = h('section', { class: 'view ft8-view' },
    h('div', { class: 'toolbar ft8-bar' },
      h('div', { class: 'title' }, h('span', {}, 'FT8 / FT4'), h('span', { class: 'sub dial' })),
      modeBox, band, level,
      h('div', { class: 'slot', title: 'UTC time and position in the current slot' }, clock, h('div', { class: 'slot-bar' }, slotBar)),
      startBtn),
    statusLine,
    wf,
    h('div', { class: 'ft8-main' },
      h('div', { class: 'ft8-rx' },
        h('div', { class: 'ft8-head' },
          h('span', {}, 'UTC'), h('span', {}, 'dB'), h('span', {}, 'DT'), h('span', {}, 'Freq'), h('span', {}, 'Message')),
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
    modeBox.replaceChildren(...(['FT8', 'FT4'] as DigiMode[]).map(m => h('button', {
      type: 'button', class: s.mode === m ? 'sel' : '',
      onclick: async () => {
        if (m === status.mode) return;
        // keep the band when switching mode
        const name = BANDS[status.mode].find(b => b[1] === status.dialHz)?.[0];
        const hz = BANDS[m].find(b => b[0] === name)?.[1] ?? BANDS[m][5]?.[1] ?? BANDS[m][0][1];
        status = await api.ft8Set({ mode: m, dialHz: hz });
        renderStatus();
      },
    }, m)));
    const bands = BANDS[s.mode];
    band.replaceChildren(...bands.map(([name, hz]) => h('option', { value: hz, selected: hz === s.dialHz }, `${name}  ${fmtMHz(hz)}`)),
      ...(bands.some(b => b[1] === s.dialHz) ? [] : [h('option', { value: s.dialHz, selected: true }, fmtMHz(s.dialHz))]));
    (view.querySelector('.dial') as HTMLElement).textContent = `${fmtMHz(s.dialHz)} MHz USB`;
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

  band.onchange = async () => { status = await api.ft8Set({ dialHz: Number(band.value) }); renderStatus(); };
  startBtn.onclick = async () => {
    try { status = status.running ? await api.ft8Stop() : await api.ft8Start(); renderStatus(); }
    catch (e) { toast((e as Error).message, 'err'); }
  };

  const callOf = (msg: string) => {
    // the station sending: "CQ [DX] CALL GRID" → CALL; "TO FROM ..." → FROM
    const w = msg.split(/\s+/);
    if (w[0] === 'CQ') return (w.length > 3 && !/\d/.test(w[1]) && w[1].length <= 4 ? w[2] : w[1]) ?? '';
    return w[1] ?? '';
  };

  const addDecodes = (decodes: Ft8Decode[], live: boolean) => {
    const me = mycall().toUpperCase();
    for (const d of decodes) {
      if (d.slot !== lastSlot) {
        lastSlot = d.slot;
        list.append(h('div', { class: 'slot-sep' }, `${d.utc.slice(0, 2)}:${d.utc.slice(2, 4)}:${d.utc.slice(4, 6)} · ${d.mode}`));
      }
      const words = d.msg.split(/\s+/);
      const cls = ['ft8-row',
        words[0] === 'CQ' ? 'cq' : '',
        me && words.includes(me) ? 'me' : '',
        d.doubtful ? 'doubtful' : ''].join(' ');
      const row = h('div', {
        class: cls, title: d.doubtful ? 'Low confidence decode' : 'Double-click to call',
        ondblclick: () => { set({ a: 'call', decode: d }); },
        onclick: () => {
          list.querySelectorAll('.ft8-row.sel').forEach(r => r.classList.remove('sel'));
          row.classList.add('sel');
          const call = callOf(d.msg);
          const grid = words.find((w, i) => i >= 2 && /^[A-R]{2}\d{2}$/.test(w));
          selected.textContent = `${call}${grid ? ' · ' + grid : ''} · ${d.freq} Hz · ${d.snr} dB`;
        },
      },
      h('span', {}, `${d.utc.slice(0, 2)}${d.utc.slice(2, 4)}${d.utc.slice(4, 6)}`),
      h('span', {}, String(d.snr)), h('span', {}, d.dt.toFixed(1)), h('span', {}, String(d.freq)),
      h('span', { class: 'msg' }, d.msg));
      list.append(row);
    }
    while (list.childElementCount > 2500) list.firstElementChild?.remove();
    if (stick) list.scrollTop = list.scrollHeight;
    if (live) {
      // label the stations on the waterfall
      marks.replaceChildren(...decodes.slice(0, 40).map(d => h('span', {
        class: `wf-mark${d.msg.startsWith('CQ ') ? ' cq' : ''}`, style: `left:${(d.freq / WF_MAX_HZ) * 100}%`,
      }, callOf(d.msg))));
    }
  };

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
    else if (e.type === 'tx') { tx = e.tx; renderTx(); }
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
    const slotMs = SLOT_MS[status.mode];
    slotBar.style.width = `${((now % slotMs) / slotMs) * 100}%`;
  }, 200);

  renderStatus();
  return {
    tab, view,
    async shown() {
      if (loaded) return;
      loaded = true;
      status = await api.ft8Status();
      addDecodes(status.recent ?? [], false);
      status.recent = undefined;
      renderStatus();
      tx = await api.ft8TxState();
      renderTx();
    },
  };
}
