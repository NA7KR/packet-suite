/**
 * File Name cluster.ts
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
 * Part of : User interface – DX cluster
 * Purpose : The cluster window: spots, watch list and terminal.
 *
 * DigiStation's own DX cluster window (any cluster, over telnet). It looks like DXCluster-NG's web
 * console on purpose (same stylesheet, same pages): Spots, Watch list, Terminal. A spot's frequency
 * tunes the radio. The data comes from the main process (nativecluster.ts) through window.dxc.
 */
import { countryFilterOk, cleanCountryList, countryFilterLabel, searchCountries } from '../shared/countryfilter.js';
import { markBoxes, pasteTo } from './copytext.js';

/** A spot, as main/dxc/index.ts sends it. */
interface Spot {
  time: number; freq: number; call: string; comment: string; spotter: string;
  band: string; mode: string; country: string; cont: string; flag: string; spotterCountry: string; spotterFlag: string; hits: string[];
}
/** An entry of the watch list. No bands or modes means all. */
interface Watch { id: string; kind: 'country' | 'call'; value: string; bands: string[]; modes: string[]; email: boolean; push: boolean; active: boolean }
/** How the last sync with the web server's watch list went. */
interface SyncState { at: number; ok: boolean; error?: string; server?: string; changes?: string }
/** A country of the country file. */
interface Country { prefix: string; name: string; cont: string }
/** What the main process tells this window. */
type Ev =
  | { type: 'state'; state: 'connecting' | 'connected' | 'closed'; detail?: string }
  | { type: 'spot'; spot: Spot; live: boolean }
  | { type: 'text'; text: string }
  | { type: 'watch'; watches: Watch[]; sync?: SyncState }
  | { type: 'respot' };

/** What preload/cluster-preload.ts offers. Keep the two alike. */
interface DxcApi {
  hello(): Promise<{ name: string; host: string; webUrl: string; state: string; detail: string; spots: Spot[]; text: string; watches: Watch[]; sync?: SyncState; countries: Country[]; spotCountries?: Country[] }>;
  send(line: string): Promise<void>;
  reconnect(): Promise<void>;
  tune(s: { freqKHz: number; mode?: string; call?: string }): Promise<{ ok: boolean; error?: string; note?: string }>;
  watchAdd(w: unknown): Promise<Watch>;
  watchUpdate(id: string, f: unknown): Promise<void>;
  watchDelete(id: string): Promise<void>;
  watchImport(items: unknown[]): Promise<{ added: number; updated: number; skipped: { value: string; error: string }[] }>;
  watchExport(): Promise<string>;
  sync(): Promise<SyncState | undefined>;
  onEvent(cb: (e: Ev) => void): void;
}
const dxc = (window as unknown as { dxc: DxcApi }).dxc;

// ---------------------------------------------------------------- helpers (as in the console)

/** What can go into an element. */
type Kid = Node | string | number | null | undefined | false | Kid[];
/** Makes an element. Text goes in as text, never as HTML: spots come from strangers. */
function h(tag: string, attrs: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else if (k === 'checked') (el as HTMLInputElement).checked = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  /** Puts in a child, or a list of them. */
  const add = (k: Kid) => {
    if (k === null || k === undefined || k === false) return;
    if (Array.isArray(k)) k.forEach(add);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  };
  kids.forEach(add);
  return el;
}
const $ = (s: string) => document.querySelector(s) as HTMLElement;
/** A short message at the edge of the window. */
function toast(text: string, err = false) {
  const t = h('div', { class: 'toast' + (err ? ' err' : '') }, text);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), err ? 7000 : 3500);
}
const guard = <A extends unknown[]>(fn: (...a: A) => Promise<unknown> | unknown) => async (...a: A) => {
  try { await fn(...a); } catch (e) { toast(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true); }
};
const utc = (t: number) => { const d = new Date(t); return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`; };
const ago = (t: number) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
function card(title: Kid, body: Kid, extra?: Kid) {
  return h('div', { class: 'card' }, h('div', { class: 'card-head' }, title, h('span', { class: 'spacer' }), extra), body);
}
const flagImg = (code: string, title: string) => code && /^[a-z]{2}(-[a-z]{2,3})?$/.test(code)
  ? h('img', { class: 'flag', src: `flags/${code}.svg`, alt: '', title, loading: 'lazy' }) : null;

const ALL_BANDS = ['160m', '80m', '60m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m', '4m', '2m', '70cm'];
const ALL_MODES = ['CW', 'SSB', 'FT8', 'FT4', 'RTTY', 'DIGI', 'FM', 'AM'];

/** A row of buttons to choose several of; none chosen means all. */
function chips(options: string[], selected: string[], onChange: (v: string[]) => void, allLabel = 'All') {
  const sel = new Set(selected);
  const bar = h('div', { class: 'filters' });
  /** Draws the buttons. */
  const draw = () => bar.replaceChildren(
    h('button', { class: 'btn small' + (sel.size ? '' : ' sel'), type: 'button', onclick: () => { sel.clear(); draw(); onChange([...sel]); } }, allLabel),
    ...options.map(o => h('button', { class: 'btn small' + (sel.has(o) ? ' sel' : ''), type: 'button', onclick: () => {
      if (sel.has(o)) sel.delete(o); else sel.add(o);
      draw(); onChange([...sel]);
    } }, o)));
  draw();
  return bar;
}

/**
 * A searchable one-or-more-select country dropdown (about 340 countries in cty.dat): a button that says
 * what is chosen, and a panel with a search box (name or prefix) and a tick list, chosen ones first,
 * each with how many of the spots now in the list it has. Nothing ticked = every country.
 */
function countryPicker(title: string, what: string, chosen: string[], count: (name: string) => number, onChange: (v: string[]) => void) {
  const sel = new Set(chosen);
  const btn = h('button', { class: 'btn small cpick-btn', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' });
  const search = h('input', { type: 'search', placeholder: 'Type a country or prefix…', 'aria-label': `Search ${title.toLowerCase()}` }) as HTMLInputElement;
  const list = h('div', { class: 'cpick-list', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': title });
  const clear = h('button', { class: 'btn small ghost', type: 'button', title: `Show spots ${what} every country` }, 'All');
  const pop = h('div', { class: 'cpick-pop', hidden: true }, h('div', { class: 'cpick-top' }, search, clear), list);
  const wrap = h('div', { class: 'cpick' }, h('span', { class: 'cpick-title' }, title), btn, pop);
  const changed = () => { drawBtn(); onChange([...sel]); };
  /** Shows on the button what is chosen. */
  const drawBtn = () => {
    btn.textContent = countryFilterLabel([...sel]) + ' ▾';
    btn.classList.toggle('sel', sel.size > 0);
    btn.title = sel.size ? `Only spots ${what}: ${[...sel].join(', ')}` : `Spots ${what} every country`;
  };
  /** Draws the countries that fit the search. */
  const drawList = () => {
    // a chosen name the country file no longer has (renamed in an update) still shows, so it can be unticked
    const known = new Set(S.spotCountries.map(c => c.name));
    const all = [...[...sel].filter(n => !known.has(n)).map(name => ({ name, prefix: '', cont: '' })), ...S.spotCountries];
    const rows = searchCountries(all, search.value, [...sel]);
    list.replaceChildren(...rows.map(c => {
      const n = count(c.name);
      const box = h('input', { type: 'checkbox', checked: sel.has(c.name), tabindex: '-1' }) as HTMLInputElement;
      return h('label', { class: 'cpick-row' + (sel.has(c.name) ? ' on' : ''), role: 'option', 'aria-selected': String(sel.has(c.name)),
        onclick: (e: Event) => {
          e.preventDefault();
          if (sel.has(c.name)) sel.delete(c.name); else sel.add(c.name);
          changed(); drawList();
        } },
        box, h('span', { class: 'cpick-name' }, c.name), c.prefix ? h('span', { class: 'muted mono' }, c.prefix) : null,
        h('span', { class: 'cpick-n muted' }, n ? String(n) : ''));
    }));
    if (!rows.length) list.append(h('div', { class: 'muted cpick-none' }, 'No country matches.'));
  };
  /** Opens or closes the list. */
  const open = (yes: boolean) => {
    pop.hidden = !yes; btn.setAttribute('aria-expanded', String(yes));
    if (yes) { search.value = ''; drawList(); search.focus(); }
  };
  btn.addEventListener('click', () => open(pop.hidden));
  search.addEventListener('input', drawList);
  search.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') { open(false); btn.focus(); }
    if (e.key === 'Enter') { e.preventDefault(); (list.querySelector('.cpick-row') as HTMLElement | null)?.click(); search.select(); }
  });
  clear.addEventListener('click', () => { sel.clear(); changed(); drawList(); search.focus(); });
  document.addEventListener('mousedown', e => { if (!pop.hidden && !wrap.contains(e.target as Node)) open(false); });
  drawBtn();
  return wrap;
}

// ---------------------------------------------------------------- state

const S = {
  name: '', host: '', webUrl: '', state: 'connecting', detail: '',
  spots: [] as Spot[], text: '', watches: [] as Watch[], sync: undefined as SyncState | undefined, countries: [] as Country[], spotCountries: [] as Country[],
  view: 'spots',
  live: {} as { spot?: (s: Spot) => void; text?: (t: string) => void; redraw?: () => void },
};
/** Reads or keeps a setting of this window, for each connection apart. */
const store = (k: string, v?: unknown) => {
  const key = `dxn-${new URLSearchParams(location.search).get('id')}-${k}`;
  if (v === undefined) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
  localStorage.setItem(key, JSON.stringify(v));
  return v;
};

// ---------------------------------------------------------------- tuning

/** Tunes the radio to a spot. */
async function tune(s: Spot) {
  const r = await dxc.tune({ freqKHz: s.freq, mode: s.mode, call: s.call });
  if (r.ok) toast(`Tuned: ${r.note ?? s.freq.toFixed(1) + ' kHz'}`);
  else toast(r.error ?? 'The radio did not answer', true);
}

// ---------------------------------------------------------------- spots

const watchName = (w: Watch) => w.kind === 'country' ? (S.countries.find(c => c.prefix === w.value)?.name ?? w.value) : w.value;

/** A row of the spot table. */
function spotRow(s: Spot, isNew = false) {
  const hit = s.hits.length > 0;
  const tip = hit ? 'On your watch list: ' + s.hits.map(id => S.watches.find(w => w.id === id)).filter(Boolean).map(w => watchName(w!)).join(', ') : '';
  return h('tr', { class: (isNew ? 'new ' : '') + (hit ? 'hit' : '') },
    h('td', { class: 'mono' }, utc(s.time)),
    h('td', { class: 'num mono' }, h('button', { class: 'tune', type: 'button', title: `Tune the radio to ${s.freq.toFixed(1)} kHz${s.mode ? ' ' + s.mode : ''}`, onclick: guard(() => tune(s)) }, s.freq.toFixed(1))),
    h('td', {}, s.band ? h('span', { class: 'band' }, s.band) : ''),
    h('td', {}, s.mode ? h('span', { class: `mode m-${s.mode.toLowerCase()}` }, s.mode) : ''),
    h('td', { class: 'call' }, flagImg(s.flag, s.country), hit ? h('span', { class: 'watched-call', title: tip }, '★ ', s.call) : s.call),
    h('td', {}, s.country ? `${s.country}${s.cont ? ' · ' + s.cont : ''}` : ''),
    h('td', { class: 'cmt' }, s.comment),
    h('td', { class: 'mono' }, flagImg(s.spotterFlag, s.spotterCountry), s.spotter));
}

/** The Spots page. */
function viewSpots(view: HTMLElement) {
  const st = { bands: (store('bands') as string[]) ?? [], modes: (store('modes') as string[]) ?? [], call: '', q: '', hitsOnly: !!store('hits'),
    spotter: cleanCountryList(store('spotter-countries')), dx: cleanCountryList(store('dx-countries')) };
  const ok = (s: Spot) => (!st.bands.length || st.bands.includes(s.band)) && (!st.modes.length || st.modes.includes(s.mode))
    && (!st.call || s.call.startsWith(st.call.toUpperCase().replace(/\*/g, ''))) && (!st.q || `${s.comment} ${s.spotter} ${s.country}`.toLowerCase().includes(st.q.toLowerCase()))
    && (!st.hitsOnly || s.hits.length > 0) && countryFilterOk(st, s);
  const tbody = h('tbody');
  const COLS = ['Time', 'kHz', 'Band', 'Mode', 'DX', 'Country', 'Comment', 'Spotter'];
  const table = h('div', { class: 'table-wrap' }, h('table', { class: 'spots' },
    h('thead', {}, h('tr', {}, COLS.map(c => h('th', { class: c === 'kHz' ? 'num' : '' }, c)))), tbody));
  const empty = h('div', { class: 'empty' });
  /** Draws the table again with the filters. */
  const draw = () => {
    const rows = S.spots.filter(ok).slice(0, 300);
    tbody.replaceChildren(...rows.map(s => spotRow(s)));
    empty.textContent = rows.length ? '' : (S.spots.length ? 'No spots match these filters.' : 'Waiting for spots from the cluster…');
    empty.style.display = rows.length ? 'none' : '';
  };
  S.live.spot = s => {
    if (!ok(s)) return;
    if (S.spots.indexOf(s) > 0 && S.spots[0].time > s.time) { draw(); return; } // an older one (history): redraw in order
    tbody.prepend(spotRow(s, true));
    while (tbody.childNodes.length > 300) tbody.lastChild!.remove();
    empty.style.display = 'none';
  };
  S.live.redraw = draw;
  const bandBar = chips(ALL_BANDS, st.bands, v => { st.bands = store('bands', v) as string[]; draw(); }, 'All bands');
  const modeBar = chips(ALL_MODES, st.modes, v => { st.modes = store('modes', v) as string[]; draw(); }, 'All modes');
  const callIn = h('input', { placeholder: 'Call or prefix (K1*, VP8)', oninput: (e: Event) => { st.call = (e.target as HTMLInputElement).value.trim(); draw(); } });
  const textIn = h('input', { placeholder: 'Comment, spotter or country contains…', oninput: (e: Event) => { st.q = (e.target as HTMLInputElement).value.trim(); draw(); } });
  const hitsBtn = h('button', { class: 'btn small' + (st.hitsOnly ? ' sel' : ''), type: 'button', title: 'Only spots on your watch list', onclick: (e: Event) => {
    st.hitsOnly = !!store('hits', !st.hitsOnly); (e.target as HTMLElement).classList.toggle('sel', st.hitsOnly); draw();
  } }, '★ only');

  const spotterPick = countryPicker('Spotter in', 'posted from', st.spotter, n => S.spots.filter(s => s.spotterCountry === n).length,
    v => { st.spotter = store('spotter-countries', v) as string[]; draw(); });
  const dxPick = countryPicker('DX in', 'of stations in', st.dx, n => S.spots.filter(s => s.country === n).length,
    v => { st.dx = store('dx-countries', v) as string[]; draw(); });

  const f = { freq: '', call: '', comment: '' };
  const form = h('form', { class: 'spot-form', onsubmit: guard(async (e: Event) => {
    e.preventDefault();
    const freq = Number(f.freq.replace(',', '.'));
    if (!(freq > 0) || !f.call.trim()) throw new Error('Type the frequency in kHz and the DX call.');
    await dxc.send(`dx ${freq.toFixed(1)} ${f.call.trim().toUpperCase()} ${f.comment.trim()}`.trim());
    toast(`Spotted ${f.call.toUpperCase()} on ${freq.toFixed(1)}`);
    (e.target as HTMLFormElement).reset(); f.freq = ''; f.call = ''; f.comment = '';
  }) },
    h('input', { placeholder: 'kHz', required: true, inputmode: 'decimal', oninput: (e: Event) => { f.freq = (e.target as HTMLInputElement).value; } }),
    h('input', { placeholder: 'DX call', required: true, oninput: (e: Event) => { f.call = (e.target as HTMLInputElement).value; } }),
    h('input', { placeholder: 'Comment', maxlength: 60, oninput: (e: Event) => { f.comment = (e.target as HTMLInputElement).value; } }),
    h('button', { class: 'btn primary', type: 'submit' }, 'Spot'));

  view.replaceChildren(
    card('Post a spot', form),
    card('Spots', h('div', {}, bandBar, modeBar,
      h('div', { class: 'toolbar', style: { padding: '0 12px 10px', display: 'flex', gap: '8px', alignItems: 'center' } }, callIn, textIn, hitsBtn),
      h('div', { class: 'toolbar cpick-bar' }, spotterPick, dxPick), table, empty),
      h('span', { class: 'muted' }, 'live · click a frequency to tune the radio')));
  draw();
}

// ---------------------------------------------------------------- watch list (the console's page, with a local list)

const CSV_HEAD = ['kind', 'value', 'bands', 'modes', 'email', 'push', 'active'];
const csvCell = (v: string) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
/** The watch list as a CSV file. */
function watchCsv(ws: Watch[]) {
  return [CSV_HEAD.join(','), ...ws.map(w => [w.kind, w.value, w.bands.join(' '), w.modes.join(' '), w.email ? 'yes' : 'no', w.push ? 'yes' : 'no', w.active ? 'yes' : 'no']
    .map(x => csvCell(String(x))).join(','))].join('\r\n') + '\r\n';
}
/** Reads CSV: quotes and line ends inside a cell are allowed. */
function csvRows(text: string) {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}
/** Reads a watch list from CSV or JSON. */
function parseWatchFile(text: string): unknown[] {
  const t = text.replace(/^﻿/, '').trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    const j = JSON.parse(t);
    return Array.isArray(j) ? j : Array.isArray(j.watches) ? j.watches : [];
  }
  const rows = csvRows(t);
  const head = (rows.shift() || []).map(x => x.trim().toLowerCase());
  const col = (k: string) => head.indexOf(k);
  if (col('kind') < 0 || col('value') < 0) throw new Error('The CSV needs a header row with at least kind and value.');
  const cell = (r: string[], k: string) => col(k) >= 0 ? (r[col(k)] ?? '') : '';
  return rows.map(r => ({ kind: cell(r, 'kind').trim().toLowerCase(), value: cell(r, 'value').trim(), bands: cell(r, 'bands'), modes: cell(r, 'modes'),
    email: cell(r, 'email'), push: cell(r, 'push'), active: cell(r, 'active') }));
}
/** Saves text as a file. */
const download = (name: string, type: string, text: string) => {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }) as HTMLAnchorElement;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

/** How the shared watch list is doing, in words. */
function syncLine(): Kid {
  if (!S.webUrl) return h('span', { class: 'muted' }, 'Kept on this computer. Add a DXCluster-NG web address to the connection to share it with your list there.');
  const s = S.sync;
  if (!s) return h('span', { class: 'muted' }, `Shared with ${new URL(S.webUrl).host}: syncing…`);
  if (!s.ok) return h('span', { class: 'error' }, `Shared with ${s.server}: ${s.error}`);
  return h('span', { class: 'muted' }, `Shared with ${s.server} both ways · last sync ${ago(s.at)}${s.changes ? ' (' + s.changes + ')' : ''}`);
}

/** The Watch list page. */
function viewWatch(view: HTMLElement) {
  const synced = !!S.webUrl;
  const nw = { kind: 'country' as 'country' | 'call', value: '', bands: [] as string[], modes: [] as string[], email: true, push: true };
  const valueBox = h('div');
  /** The box for a country or a call. */
  const drawValue = () => valueBox.replaceChildren(nw.kind === 'country'
    ? h('label', {}, 'Country', h('input', { list: 'country-list', placeholder: 'Type a country or prefix, e.g. Bouvet or 3Y/B',
      oninput: (e: Event) => { const v = (e.target as HTMLInputElement).value; const c = S.countries.find(x => `${x.name} (${x.prefix})` === v || x.prefix.toUpperCase() === v.toUpperCase()); nw.value = c ? c.prefix : ''; } }),
      h('datalist', { id: 'country-list' }, S.countries.map(c => h('option', { value: `${c.name} (${c.prefix})` }))))
    : h('label', {}, 'DX call (* for wildcards, commas for several)', h('input', { placeholder: 'e.g. 3Y0K or VP8* or 3B8XX,3B9AB', oninput: (e: Event) => { nw.value = (e.target as HTMLInputElement).value; } })));
  drawValue();
  const add = card('Add a watch', h('div', { class: 'card-body' },
    h('div', { class: 'filters', style: { padding: '0 0 8px' } },
      (['country', 'call'] as const).map(k => h('button', { class: 'btn small' + (nw.kind === k ? ' sel' : ''), type: 'button', onclick: (e: Event) => {
        nw.kind = k; nw.value = '';
        for (const b of Array.from((e.target as HTMLElement).parentNode!.children)) b.classList.remove('sel');
        (e.target as HTMLElement).classList.add('sel'); drawValue();
      } }, k === 'country' ? 'Country' : 'DX call'))),
    valueBox,
    h('div', { class: 'muted', style: { marginTop: '8px' } }, 'Only on these bands (none = any):'), chips(ALL_BANDS, [], v => { nw.bands = v; }, 'Any band'),
    h('div', { class: 'muted' }, 'Only these modes (none = any):'), chips(ALL_MODES, [], v => { nw.modes = v; }, 'Any mode'),
    synced ? h('div', { class: 'row', style: { gap: '16px', margin: '8px 0' } },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e: Event) => { nw.email = (e.target as HTMLInputElement).checked; } }), 'Email (from the cluster)'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e: Event) => { nw.push = (e.target as HTMLInputElement).checked; } }), 'Phone (from the cluster)')) : null,
    h('button', { class: 'btn primary', type: 'button', style: { marginTop: '8px' }, onclick: guard(async () => {
      if (!nw.value) throw new Error(nw.kind === 'country' ? 'Pick a country from the list.' : 'Type a call.');
      await dxc.watchAdd(nw);
      toast('Watch added');
    }) }, 'Add watch')));

  const fileIn = h('input', { type: 'file', accept: '.json,.csv,text/csv,application/json', style: { display: 'none' }, onchange: guard(async (e: Event) => {
    const inp = e.target as HTMLInputElement;
    const f = inp.files?.[0]; inp.value = '';
    if (!f) return;
    const items = parseWatchFile(await f.text());
    if (!items.length) throw new Error('No watches found in that file.');
    const r = await dxc.watchImport(items);
    toast(`Imported: ${r.added} added, ${r.updated} updated` + (r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped.slice(0, 3).map(x => `${x.value}: ${x.error}`).join('; ')})` : ''), r.skipped.length > 0);
  }) }) as HTMLInputElement;
  const io = h('div', { class: 'actions' },
    h('button', { class: 'btn small', type: 'button', title: 'Save the list as a file (the same file DXCluster-NG exports and imports)', onclick: guard(async () => download(`watch-list-${S.name.replace(/[^\w-]+/g, '_')}.json`, 'application/json', await dxc.watchExport())) }, 'Export'),
    h('button', { class: 'btn small', type: 'button', title: 'Save as a CSV file for a spreadsheet', disabled: !S.watches.length, onclick: () => download(`watch-list-${S.name.replace(/[^\w-]+/g, '_')}.csv`, 'text/csv', watchCsv(S.watches)) }, 'CSV'),
    h('button', { class: 'btn small', type: 'button', title: 'Add watches from a DXCluster-NG export, a DigiStation export, or a CSV (kind,value,bands,modes,…). Ones already here are updated.', onclick: () => fileIn.click() }, 'Import…'),
    synced ? h('button', { class: 'btn small', type: 'button', title: 'Sync with the cluster now (it also syncs every minute and after each change)', onclick: guard(async () => { await dxc.sync(); toast('Synced'); }) }, '⇅ Sync now') : null,
    fileIn);

  const ws = S.watches;
  /** A row of the watch list. */
  const watchRow = (w: Watch) => {
    const buttons = h('div', { class: 'actions' },
      h('button', { class: 'btn small', onclick: guard(() => dxc.watchUpdate(w.id, { active: !w.active })) }, w.active ? 'Pause' : 'Resume'),
      h('button', { class: 'btn small danger', onclick: guard(() => dxc.watchDelete(w.id)) }, 'Delete'));
    return h('tr', { class: w.active ? '' : 'muted' },
      h('td', { class: w.kind === 'call' ? 'call' : '' }, w.kind === 'country' ? `${watchName(w)} (${w.value})` : w.value),
      h('td', {}, w.bands.join(', ') || 'any'),
      h('td', {}, w.modes.join(', ') || 'any'),
      synced ? h('td', {}, [w.email ? 'email' : null, w.push ? 'phone' : null].filter(Boolean).join(' + ') || 'window only') : null,
      h('td', { class: 'num' }, String(S.spots.filter(s => s.hits.includes(w.id)).length)),
      h('td', {}, buttons));
  };
  const heads = ['Watching', 'Bands', 'Modes', synced ? 'Alerts' : null, 'Spots now', ''].filter(t => t !== null) as string[];
  const listBox = ws.length
    ? h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map(t => h('th', {}, t)))), h('tbody', {}, ws.map(watchRow))))
    : h('div', { class: 'empty' }, 'Nothing watched yet. Add a country or a call below.');

  view.replaceChildren(
    card(`Your watch list (${ws.length})`, h('div', {}, listBox, h('div', { class: 'card-body' }, syncLine())), io),
    add,
    h('div', { class: 'muted' }, 'Matching spots are marked ★ on the Spots page and pop up as a desktop notification.' + (synced ? ' Email and phone alerts come from the cluster, as set on its Watch list page.' : '')));
}

// ---------------------------------------------------------------- terminal

/** The Terminal page: the cluster's own text, and a line for commands. */
function viewTerminal(view: HTMLElement) {
  const term = h('pre', { class: 'term', tabindex: 0, style: { minHeight: '50vh', maxHeight: '68vh', overflow: 'auto', margin: '0', whiteSpace: 'pre-wrap' } }, S.text);
  const input = h('input', { placeholder: 'Cluster command, e.g. sh/dx 20, sh/wwv, set/name …', autocomplete: 'off', spellcheck: false }) as HTMLInputElement;
  const send = guard(async () => { const v = input.value.trim(); if (!v) return; input.value = ''; await dxc.send(v); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); void send(); } });
  pasteTo(term, input);
  S.live.text = t => {
    const stick = term.scrollTop + term.clientHeight >= term.scrollHeight - 30;
    term.append(t);
    if (term.textContent!.length > 220_000) term.textContent = term.textContent!.slice(-180_000);
    if (stick) term.scrollTop = term.scrollHeight;
  };
  view.replaceChildren(card('Terminal', h('div', {}, term,
    h('div', { class: 'term-input', style: { display: 'flex', gap: '8px', padding: '10px' } }, input, h('button', { class: 'btn primary', type: 'button', onclick: send }, 'Send')))));
  term.scrollTop = term.scrollHeight;
  input.focus();
}

// ---------------------------------------------------------------- frame

const VIEWS: Record<string, [string, (v: HTMLElement) => void]> = {
  spots: ['Spots', viewSpots], watch: ['Watch list', viewWatch], terminal: ['Terminal', viewTerminal],
};
/** Shows a page. */
function go(view: string) {
  S.view = VIEWS[view] ? view : 'spots';
  location.hash = S.view;
  S.live = {};
  for (const a of Array.from(document.querySelectorAll('#nav a'))) a.classList.toggle('active', (a as HTMLElement).dataset.view === S.view);
  $('#view-title').textContent = VIEWS[S.view][0];
  VIEWS[S.view][1]($('#view'));
}
function render() { go(S.view); }

/** Shows the state of the connection and the sync. */
function drawConn() {
  const c = $('#conn-state');
  c.className = 'conn' + (S.state === 'connected' ? ' up' : '');
  c.title = S.detail;
  c.lastElementChild!.textContent = S.state === 'connected' ? `live · ${S.host}` : S.state === 'connecting' ? `connecting to ${S.host}` : `offline · ${S.detail || S.host}`;
  const sy = $('#sync-state');
  sy.textContent = !S.webUrl ? '' : S.sync?.ok ? `⇅ watch list shared · ${new URL(S.webUrl).host}` : S.sync ? `⇅ not shared: ${S.sync.error}` : '⇅ syncing…';
  $('#nav-watch').textContent = String(S.watches.length);
}

/** Dark or light. */
function applyTheme(t: string) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('dxc-theme', t); } catch { /* */ }
}

/** Starts the window. */
async function boot() {
  markBoxes();
  try { applyTheme(localStorage.getItem('dxc-theme') || 'dark'); } catch { applyTheme('dark'); }
  $('#theme-btn').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));
  $('#reconnect-btn').addEventListener('click', guard(() => dxc.reconnect()));
  for (const a of Array.from(document.querySelectorAll('#nav a'))) a.addEventListener('click', () => go((a as HTMLElement).dataset.view!));

  const st = await dxc.hello();
  Object.assign(S, { name: st.name, host: st.host, webUrl: st.webUrl, state: st.state, detail: st.detail, spots: st.spots, text: st.text, watches: st.watches, sync: st.sync, countries: st.countries, spotCountries: st.spotCountries ?? st.countries });
  document.title = `${st.name} · DX cluster`;
  $('#node-id').textContent = st.name;
  dxc.onEvent(e => {
    switch (e.type) {
      case 'state': S.state = e.state; S.detail = e.detail ?? ''; drawConn(); break;
      case 'spot': {
        const i = S.spots.findIndex(x => x.time < e.spot.time);
        if (i < 0) S.spots.push(e.spot); else S.spots.splice(i, 0, e.spot);
        if (S.spots.length > 1000) S.spots.length = 1000;
        S.live.spot?.(e.spot);
        if (e.live && e.spot.hits.length) toast(`★ ${e.spot.call} ${e.spot.freq.toFixed(1)} ${e.spot.mode || e.spot.band}${e.spot.country ? ' · ' + e.spot.country : ''}`);
        break;
      }
      case 'text': S.text = (S.text + e.text).slice(-200_000); S.live.text?.(e.text); break;
      case 'watch': S.watches = e.watches; S.sync = e.sync; drawConn(); if (S.view === 'watch') render(); break;
      case 'respot': void dxc.hello().then(x => { S.spots = x.spots; S.spotCountries = x.spotCountries ?? S.spotCountries; if (S.view === 'spots') S.live.redraw?.(); }); break;
    }
  });
  drawConn();
  go(location.hash.slice(1) || 'spots');
}

void boot();
