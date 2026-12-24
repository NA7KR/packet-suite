/**
 * File Name waterfall.ts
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
 * Purpose : The waterfall, for the FT8 and the keyboard screens.
 *
 * Draws the rows the engines send, with a frequency scale, time marks and the user's controls (the button in its corner). The
 * rows themselves are kept, not only their picture: a change of palette, gain, range or size draws the past again, sharp, at the
 * screen's own resolution. How it is shown is kept on this device, for each screen; imported palettes are in the station's settings.
 * The sums are in shared/waterfall.ts.
 */
import type { PacketApi, Settings } from '../shared/types';
import {
  WF_COLS, WF_MAX_AVG, WF_MAX_HEIGHT, WF_MAX_HZ, WF_MIN_HEIGHT, WF_ROW_S, MAX_OWN_PALETTES, axisTicks, cleanRange, cleanView, flattenBy, hzToX, levelScale,
  noiseSlope, paletteName, paletteOf, parsePal, parseWsjtxIni, pixelColumns, rowToPixels, wfDefaults, wsjtxPaletteNames, xToHz,
  type OwnPalette, type WfKind, type WfView,
} from '../shared/waterfall.js';
import { h, toast } from './ui.js';

/** What a screen gives its waterfall. */
export interface WaterfallOptions {
  kind: WfKind;
  title: string;
  /** what lies over the picture: markers, labels, hints */
  over: HTMLElement[];
  /** FT8 and the like: the period, s; the time marks are then at its starts */
  period?: () => number;
  /** a click at this frequency, Hz */
  onClick(hz: number): void;
}

/** A waterfall, as the screens use it. */
export interface Waterfall {
  el: HTMLElement;
  /** adds a row, as it came from the engine (base64) */
  push(b64: string): void;
  /** Puts something over the picture at a frequency, `width` Hz wide if given, and keeps it there when the range changes. */
  place<T extends HTMLElement>(el: T, hz: number, width?: number): T;
}

/** One row as heard: its levels, the slope of its noise, and when. */
interface Row { levels: Uint8Array; slope: Float32Array; at: number }

/** Enough rows for the highest picture at the slowest speed */
const KEEP_ROWS = WF_MAX_HEIGHT * WF_MAX_AVG;
const MAX_INI_BYTES = 4 * 1024 * 1024;
const clean = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** The imported palettes, the same for both waterfalls; each hears of a change. */
const own: { list: OwnPalette[] | null; heard: Set<() => void> } = { list: null, heard: new Set() };
/** Takes over a new list of imported palettes. */
const setOwn = (list: OwnPalette[]) => { own.list = list; for (const f of own.heard) f(); };

/** Makes a waterfall. */
export function createWaterfall(api: PacketApi, settings: () => Settings, o: WaterfallOptions): Waterfall {
  const key = `digistation-waterfall-${o.kind}`;
  own.list ??= settings().palettes ?? [];
  let view = readView();

  // ---------------- the picture
  const canvas = h('canvas', { width: 640, height: 170, class: 'wf' }) as HTMLCanvasElement;
  const times = h('canvas', { width: 640, height: 170, class: 'wf-time' }) as HTMLCanvasElement;
  const g = canvas.getContext('2d', { alpha: false })!, tg = times.getContext('2d')!;
  const axis = h('div', { class: 'wf-axis' });
  const gear = h('button', { class: 'wf-gear', type: 'button', title: 'Waterfall: colours, gain, speed, range and height', 'aria-label': 'Waterfall settings', 'aria-expanded': 'false' }, '⚙', h('span', {}, ' Waterfall')) as HTMLButtonElement;
  const wrap = h('div', { class: 'wf-wrap', title: o.title }, canvas, times, ...o.over, gear, axis);

  const rows: Row[] = [];
  /** number of the first row kept, counted from the start: lines always hold the same rows, whatever came since */
  let first = 0;
  /** device pixels per CSS pixel, and per line of the picture */
  let dpr = 1, lineH = 1;
  let edges = pixelColumns(view, canvas.width), pixels = new Float32Array(canvas.width);
  let colours = new Uint32Array(256), scale = levelScale(view.gain, view.zero);
  const mean = new Float32Array(WF_COLS), lift = new Float32Array(WF_COLS);
  let queued = false;

  /** The view saved on this device, or the usual one. */
  function readView(): WfView {
    try { return cleanView(JSON.parse(localStorage.getItem(key) ?? 'null'), o.kind); } catch { return wfDefaults(o.kind); }
  }
  /** Works out what depends on the view: colours, brightness and which column each pixel shows. */
  function prepare() {
    const t = paletteOf(view.palette, own.list ?? []);
    colours = Uint32Array.from({ length: 256 }, (_, i) => (255 << 24 | t[i * 3 + 2] << 16 | t[i * 3 + 1] << 8 | t[i * 3]) >>> 0);
    scale = levelScale(view.gain, view.zero);
    edges = pixelColumns(view, canvas.width);
    pixels = new Float32Array(canvas.width);
  }
  /** One line of the picture, line `n` counted from the start, into `out` from `at`. */
  function paintLine(n: number, out: Uint32Array, at: number) {
    const from = n * view.avg - first;
    mean.fill(0);
    const slope = new Float32Array(rows[from].slope.length);
    for (let r = from; r < from + view.avg; r++) {
      const { levels, slope: s } = rows[r];
      for (let c = 0; c < WF_COLS; c++) mean[c] += levels[c];
      for (let p = 0; p < slope.length; p++) slope[p] += s[p] / view.avg;
    }
    if (view.flatten) flattenBy(slope, WF_COLS, lift); else lift.fill(0);
    for (let c = 0; c < WF_COLS; c++) mean[c] = mean[c] / view.avg + lift[c];
    rowToPixels(mean, edges, pixels);
    for (let x = 0; x < pixels.length; x++) out[at + x] = colours[Math.max(0, Math.min(255, Math.round(pixels[x] * scale.mul + scale.add)))];
    for (let y = 1; y < lineH; y++) out.copyWithin(at + y * pixels.length, at, at + pixels.length);
  }
  /** Number of the newest complete line; it and those before it, back to the first row kept, can be drawn. */
  const newest = () => Math.floor((first + rows.length) / view.avg) - 1;
  const oldest = () => Math.ceil(first / view.avg);
  /** Draws everything kept that fits. */
  function redraw() {
    const w = canvas.width, img = g.createImageData(w, canvas.height), px = new Uint32Array(img.data.buffer);
    px.fill(colours[0]);
    const lines = Math.ceil(canvas.height / lineH), last = newest(), old = oldest();
    const line = new Uint32Array(w * lineH);
    for (let i = 0; i < lines && last - i >= old; i++) {
      paintLine(last - i, line, 0);
      const at = i * lineH * w;
      px.set(at + line.length > px.length ? line.subarray(0, px.length - at) : line, at);
    }
    g.putImageData(img, 0, 0);
    drawTimes();
  }
  /** Draws it all again before the next frame, once however much changed. */
  function changed() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; prepare(); redraw(); });
  }
  /** Time marks (UTC) at round times, far enough apart to read. */
  function drawTimes() {
    tg.clearRect(0, 0, times.width, times.height);
    const p = o.period?.(), steps = p ? [1, 2, 4, 8, 20, 40, 80, 240].map(n => n * p) : [5, 10, 15, 30, 60, 120, 300, 600, 1800];
    const step = 1000 * (steps.find(s => (s / (WF_ROW_S * view.avg)) >= 26) ?? steps[steps.length - 1]);
    const last = newest(), old = oldest(), timeOf = (n: number) => rows[(n + 1) * view.avg - 1 - first].at;
    tg.font = `${10 * dpr}px ui-monospace, Consolas, monospace`;
    tg.textBaseline = 'top';
    for (let i = 0; i * lineH < canvas.height && last - i > old; i++) {
      const now = Math.floor(timeOf(last - i) / step);
      if (now === Math.floor(timeOf(last - i - 1) / step)) continue;
      const y = (i + 1) * lineH, text = new Date(now * step).toISOString().slice(11, step % 60000 ? 19 : 16);
      tg.fillStyle = 'rgba(255, 255, 255, .4)';
      tg.fillRect(0, y, times.width, Math.max(1, Math.round(dpr)));
      // the time stands above its line: in the period it belongs to
      const top = y - 12 * dpr;
      if (top < 0 || y > times.height - 6 * dpr) continue;    // cut off, or under the hint in the bottom corner
      tg.fillStyle = 'rgba(8, 12, 28, .7)';
      tg.fillRect(0, top, tg.measureText(text).width + 6 * dpr, 12 * dpr);
      tg.fillStyle = '#dce7ff';
      tg.fillText(text, 3 * dpr, top + dpr);
    }
  }
  /** Fits the picture to its place, in the screen's own pixels. */
  function fit(w: number, ht: number) {
    if (!w || !ht) return;    // the screen is not showing; what comes in is kept
    dpr = window.devicePixelRatio || 1;
    lineH = Math.max(1, Math.round(dpr));
    times.style.height = `${canvas.clientHeight}px`;
    if (canvas.width !== w || canvas.height !== ht) { canvas.width = times.width = w; canvas.height = times.height = ht; }
    prepare(); redraw(); drawAxis();
    if (!strip.hidden) showValues();
  }
  /** Measures its place and fits the picture to it; `b` is the size the browser gives in the screen's own pixels, if it does. */
  function measure(b?: ResizeObserverSize) {
    const r = window.devicePixelRatio || 1;
    // the exact size, unless it is far off: with an emulated screen Chromium gives the real screen's pixels here
    const exact = (box: number | undefined, css: number) => box !== undefined && Math.abs(box - css * r) < 2 ? box : Math.round(css * r);
    fit(exact(b?.inlineSize, canvas.clientWidth), exact(b?.blockSize, canvas.clientHeight));
  }
  const sized = new ResizeObserver(([e]) => measure(e.devicePixelContentBoxSize?.[0]));
  try { sized.observe(canvas, { box: 'device-pixel-content-box' }); } catch { sized.observe(canvas); }    // Safari has no such box

  // ---------------- frequencies
  /** Writes the frequency scale. */
  function drawAxis() {
    const w = canvas.clientWidth;
    axis.replaceChildren(...axisTicks(view, w).map((f, i) => {
      const x = hzToX(f, view);
      return h('span', { style: `left:${x * 100}%`, class: x * w < 16 ? 'left' : (1 - x) * w < 16 ? 'right' : '' }, f ? `${f}` : '0 Hz');
    }));
  }
  /** Puts an element where its frequency is, or takes it out of sight when that is not shown. */
  const position = (el: HTMLElement) => {
    const hz = Number(el.dataset.hz), wide = Number(el.dataset.wide ?? 0);
    el.classList.toggle('wf-off', hz + wide / 2 < view.lo || hz - wide / 2 > view.hi);
    el.style.left = `${hzToX(hz, view) * 100}%`;
    if (el.dataset.wide !== undefined) el.style.width = `${Math.max(0.4, (wide / (view.hi - view.lo)) * 100)}%`;
  };
  canvas.addEventListener('click', e => {
    const r = canvas.getBoundingClientRect();
    o.onClick(Math.round(xToHz((e.clientX - r.left) / r.width, view)));
  });

  // ---------------- the controls
  const pal = h('select', { title: 'Colours of the waterfall' }) as HTMLSelectElement;
  const del = h('button', { class: 'small ghost', type: 'button', title: 'Delete this imported palette' }, 'Delete') as HTMLButtonElement;
  const file = h('input', { type: 'file', accept: '.pal,.ini', hidden: true }) as HTMLInputElement;
  const load = h('button', { class: 'small', type: 'button', title: 'A WSJT-X palette (.pal), or WSJT-X.ini to take over the settings of its Wide Graph' }, 'Load palette…') as HTMLButtonElement;
  /** A slider with its value beside it. */
  const slider = (min: number, max: number) => ({ in: h('input', { type: 'range', min, max }) as HTMLInputElement, out: h('output') });
  const gain = slider(-50, 50), zero = slider(-50, 50), avg = slider(1, WF_MAX_AVG), height = slider(WF_MIN_HEIGHT, WF_MAX_HEIGHT);
  const flat = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const hzBox = (what: string) => h('input', { type: 'number', min: 0, max: WF_MAX_HZ, step: 50, 'aria-label': `${what} frequency shown, Hz` }) as HTMLInputElement;
  const lo = hzBox('Lowest'), hi = hzBox('Highest');
  const all = h('button', { class: 'small ghost', type: 'button', title: `Show everything, 0 to ${WF_MAX_HZ} Hz` }, 'All') as HTMLButtonElement;
  const reset = h('button', { class: 'small ghost', type: 'button', title: 'All of these as they were at first. Imported palettes stay.' }, 'Reset') as HTMLButtonElement;
  const strip = h('div', { class: 'wf-set', hidden: true },
    h('span', { class: 'wf-group' }, h('label', {}, 'Palette', pal), load, del, file),
    h('label', { title: 'Contrast: how much brighter a stronger signal is' }, 'Gain', gain.in, gain.out),
    h('label', { title: 'Brightness: moves everything up or down the palette' }, 'Zero', zero.in, zero.out),
    h('label', { title: 'Rows averaged for each line. More is slower and smoother, and shows a longer time.' }, 'Average', avg.in, avg.out),
    h('label', { title: 'Takes out the slope of the receiver\'s noise. It also thins out very wide signals, such as MT63.' }, flat, 'Flatten'),
    h('span', { class: 'wf-group', title: `The range shown, at least 200 Hz wide` }, 'Show', lo, '–', hi, 'Hz', all),
    h('label', {}, 'Height', height.in),
    reset);

  /** Shows the view in the controls. */
  function showValues() {
    const mine = own.list ?? [], opt = (id: string, name: string) => h('option', { value: id }, name);
    pal.replaceChildren(opt('digistation', 'DigiStation'),
      ...(mine.length ? [h('optgroup', { label: 'Imported' }, ...mine.map(p => opt(`own:${p.name}`, p.name)))] : []),
      h('optgroup', { label: 'WSJT-X' }, ...wsjtxPaletteNames().map(n => opt(`wsjtx:${n}`, n))));
    pal.value = view.palette;
    if (pal.selectedIndex < 0) pal.value = 'digistation';    // deleted, or from another version
    del.hidden = !pal.value.startsWith('own:');
    for (const [s, v] of [[gain, view.gain], [zero, view.zero], [avg, view.avg]] as const) { s.in.value = String(v); s.out.textContent = String(v); }
    height.in.value = String(view.height || canvas.clientHeight || WF_MIN_HEIGHT);
    flat.checked = view.flatten;
    lo.value = String(view.lo); hi.value = String(view.hi);
  }
  /** Changes the view: seen at once, and kept on this device. */
  function set(p: Partial<WfView>) {
    view = cleanView({ ...view, ...p }, o.kind);
    try { localStorage.setItem(key, JSON.stringify(view)); } catch { /* no storage (a private window): until the page closes */ }
    canvas.style.height = view.height ? `${view.height}px` : '';
    drawAxis();
    for (const el of wrap.querySelectorAll<HTMLElement>('[data-hz]')) position(el);
    showValues();
    changed();
  }
  /** Reads a palette or WSJT-X's settings from a file the user chose. */
  async function take(f: File) {
    if (/\.ini$/i.test(f.name)) {
      if (f.size > MAX_INI_BYTES) throw new Error('This file is too large for WSJT-X\'s settings.');
      const got = parseWsjtxIni(await f.text());
      set(got.view);
      toast(`WSJT-X's Wide Graph settings taken over${got.skipped.length ? `, except ${got.skipped.join(', ')}` : ''}.`, 'ok');
      return;
    }
    if (f.size > 65536) throw new Error('This file is too large for a palette.');
    const p: OwnPalette = { name: paletteName(f.name), colours: parsePal(await f.text()) };
    // the list as it is now: another device may have changed it
    const now = (await api.getSettings()).palettes ?? [], others = now.filter(x => x.name !== p.name);
    if (others.length >= MAX_OWN_PALETTES) throw new Error(`There are ${MAX_OWN_PALETTES} imported palettes already. Delete one first.`);
    setOwn(await api.setPalettes([...others, p].sort((a, b) => a.name.localeCompare(b.name))));
    set({ palette: `own:${p.name}` });
    toast(`Palette ${p.name} ${others.length < now.length ? 'replaced' : 'imported'}: ${p.colours.length} colour${p.colours.length === 1 ? '' : 's'}.`, 'ok');
  }

  for (const [s, k] of [[gain, 'gain'], [zero, 'zero'], [avg, 'avg'], [height, 'height']] as const) s.in.oninput = () => set({ [k]: Number(s.in.value) });
  pal.onchange = () => set({ palette: pal.value });
  flat.onchange = () => set({ flatten: flat.checked });
  // an empty box is no frequency: it gets its old value back
  lo.onchange = hi.onchange = () => set(lo.value && hi.value ? cleanRange(Number(lo.value), Number(hi.value)) : {});
  all.onclick = () => set({ lo: 0, hi: WF_MAX_HZ });
  reset.onclick = () => set(wfDefaults(o.kind));
  load.onclick = () => file.click();
  file.onchange = async () => {
    const f = file.files?.[0];
    file.value = '';     // so that the same file can be chosen again
    if (f) try { await take(f); } catch (e) { toast(`${f.name}: ${clean(e)}`, 'err'); }
  };
  del.onclick = async () => {
    const name = pal.value.replace(/^own:/, '');
    if (!confirm(`Delete the palette ${name}?`)) return;
    try {
      const now = (await api.getSettings()).palettes ?? [];
      setOwn(await api.setPalettes(now.filter(p => p.name !== name)));
      set({ palette: 'digistation' });
    } catch (e) { toast(clean(e), 'err'); }
  };
  gear.onclick = () => {
    strip.hidden = !strip.hidden;
    gear.setAttribute('aria-expanded', String(!strip.hidden));
    if (strip.hidden) return;
    showValues();
    void api.getSettings().then(s => setOwn(s.palettes ?? [])).catch(() => undefined);    // imported on another device meanwhile
  };
  own.heard.add(() => { if (!strip.hidden) showValues(); changed(); });

  canvas.style.height = view.height ? `${view.height}px` : '';
  drawAxis();
  prepare();
  redraw();
  return {
    el: h('div', { class: 'wf-box' }, wrap, strip),
    push(b64) {
      const levels = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      if (levels.length !== WF_COLS) return;
      // the noise's slope changes slowly: evened out over about ten rows, the flattened picture does not flicker
      const slope = noiseSlope(levels), was = rows[rows.length - 1]?.slope;
      if (was) for (let p = 0; p < slope.length; p++) slope[p] = was[p] * 0.9 + slope[p] * 0.1;
      const before = newest();
      rows.push({ levels, slope, at: Date.now() });
      if (rows.length > KEEP_ROWS + 500) first += rows.splice(0, 500).length;
      if (dpr !== (window.devicePixelRatio || 1)) { measure(); return; }    // zoomed, or on another screen: that is not a new size everywhere
      const n = newest();
      if (n === before || queued || n < oldest()) return;
      const w = canvas.width, img = g.createImageData(w, lineH);
      g.drawImage(canvas, 0, 0, w, canvas.height - lineH, 0, lineH, w, canvas.height - lineH);
      paintLine(n, new Uint32Array(img.data.buffer), 0);
      g.putImageData(img, 0, 0);
      drawTimes();
    },
    place(el, hz, width) {
      el.dataset.hz = String(hz);
      if (width !== undefined) el.dataset.wide = String(width);
      position(el);
      return el;
    },
  };
}
