/**
 * File Name app.js
 * NA7KR Packet Suite - DXCluster-NG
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
 *
 */
'use strict';
/* DXCluster-NG sysop console. Plain JS, no build step. All text goes in
   through textContent (h() below), never innerHTML: spots are untrusted. */

const $ = (s, r = document) => r.querySelector(s);

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = k => {
    if (k === null || k === undefined || k === false) return;
    if (Array.isArray(k)) k.forEach(add);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  };
  kids.forEach(add);
  return el;
}

// ------------------------------------------------------------------ api

async function api(method, url, body, raw) {
  const r = await fetch(url, {
    method,
    headers: { 'x-dxc': '1', ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}) },
    body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('not signed in'); }
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(data?.error || `HTTP ${r.status}`);
  return data;
}
const get = u => api('GET', u);

function toast(text, err = false) {
  const t = h('div', { class: 'toast' + (err ? ' err' : '') }, text);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), err ? 7000 : 3500);
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

// ------------------------------------------------------------------ format

const pad = n => String(n).padStart(2, '0');
const utc = t => { const d = new Date(t); return `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`; };
const utcDate = t => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${utc(t)}`; };
function ago(t) {
  if (!t) return 'never';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function dur(t) {
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h${pad(Math.floor((s % 3600) / 60))}`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}
const yes = v => (v ? h('span', { class: 'pill ok' }, 'yes') : h('span', { class: 'muted' }, '—'));

// ------------------------------------------------------------------ state

const S = { me: null, status: null, view: 'dashboard', live: {}, logs: [], pc: [], ws: null, consoleBuf: '', consoleOpen: false, hits: new Set() };

function showLogin() {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  if (S.ws) { S.ws.onclose = null; S.ws.close(); S.ws = null; }
}

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#login-error').textContent = '';
  try {
    S.me = await api('POST', '/api/login', { call: f.get('call'), password: f.get('password') });
    e.target.reset();
    start();
  } catch (err) { $('#login-error').textContent = err.message; }
});
$('#logout-btn').addEventListener('click', guard(async () => { await api('POST', '/api/logout', {}); showLogin(); }));

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('dxc-theme', t); } catch { /* private mode */ }
}
try { applyTheme(localStorage.getItem('dxc-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')); } catch { applyTheme('dark'); }
$('#theme-btn').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));
$('#menu-btn').addEventListener('click', () => $('.side').classList.toggle('open'));

// ------------------------------------------------------------------ websocket

// A one-line input turns pasted newlines into spaces, so pasted text (a message body, a list of commands) arrived as one long line.
// Paste with line breaks: send each full line on its own, as Enter would, in order; blank lines are kept
// (paragraph breaks). Whatever follows the last line break stays in the box to finish and send with Enter.
function pasteLines(e, input, sendLine, { skipBlank = false } = {}) {
  const t = e.clipboardData?.getData('text') ?? '';
  if (!/[\r\n]/.test(t)) return;
  e.preventDefault();
  const a = input.selectionStart ?? input.value.length, b = input.selectionEnd ?? a;
  const parts = (input.value.slice(0, a) + t + input.value.slice(b)).split(/\r\n|\r|\n/);
  const rest = parts.pop();
  const lines = skipBlank ? parts.filter(l => l.trim()) : parts;
  if (lines.length > 200 && !confirm(`Send ${lines.length} lines now?`)) return;
  for (const l of lines) sendLine(l);
  input.value = rest; input.setSelectionRange(rest.length, rest.length);
}

function wsSend(o) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(o)); }

function connectWs() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  S.ws = ws;
  ws.onopen = () => { $('#conn-state').classList.add('up'); if (S.consoleOpen) { S.consoleOpen = false; S.live.reopenConsole?.(); } };
  ws.onclose = () => {
    $('#conn-state').classList.remove('up');
    S.consoleOpen = false;
    setTimeout(async () => { try { await get('/api/me'); connectWs(); } catch { /* login shown */ } }, 3000);
  };
  ws.onmessage = ev => {
    const { type, data } = JSON.parse(ev.data);
    switch (type) {
      case 'hello':
        // the node was updated and restarted since this page loaded: load the new page
        if (S.build && data.build && S.build !== data.build) { location.reload(); return; }
        S.build = data.build;
        setStatus(data.status); break;
      case 'status': setStatus(data); break;
      case 'log': S.logs.push(data); if (S.logs.length > 1000) S.logs.shift(); break;
      case 'pc': S.pc.push(data); if (S.pc.length > 500) S.pc.shift(); break;
      case 'talk': toast(`Talk ${data.from} → ${data.to}: ${data.text}`); break;
      case 'console': S.consoleBuf = (S.consoleBuf + data).slice(-200000); break;
      case 'console-closed': S.consoleOpen = false; break;
      case 'watchhit': S.hits.add(data.spot.call + '|' + data.spot.freq); toast('★ ' + data.spot.call + ' ' + data.spot.freq.toFixed(1) + ' ' + (data.mode || data.band) + (data.country ? ' · ' + data.country : '')); break;
    }
    S.live[type]?.(data);
  };
}

function setStatus(s) {
  S.status = s;
  $('#node-id').textContent = `${s.call} · ${s.qth}`;
  $('#nav-links').textContent = s.links.length;
  $('#nav-users').textContent = s.localUsers;
  document.title = `${s.call} · DXCluster-NG`;
}

// ------------------------------------------------------------------ router

const VIEWS = {};
const TITLES = { dashboard: 'Dashboard', spots: 'Spots', map: 'World map', terminal: 'Terminal', network: 'Network', users: 'Users',
  propagation: 'WWV, WCY & announcements', monitor: 'PC protocol monitor', log: 'Log', settings: 'Settings', account: 'My account', watch: 'Watch list', stats: 'Stats' };
/** what a signed-in user who is not the sysop sees */
const USER_VIEWS = new Set(['spots', 'map', 'watch', 'stats', 'terminal', 'propagation', 'account']);
const isSysop = () => (S.me?.priv ?? 0) >= 5;

function go(v) { if (location.hash !== '#/' + v) location.hash = '#/' + v; else render(); }

/** Show only the pages this user may use. */
function applyRole() {
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('hidden', !isSysop() && !USER_VIEWS.has(a.dataset.view));
}

async function render() {
  const home = isSysop() ? 'dashboard' : 'spots';
  let v = (location.hash.replace(/^#\/?/, '') || home).split('?')[0];
  if (v === 'console') v = 'terminal'; // the page used to be called Console; old bookmarks still work
  S.view = VIEWS[v] && (isSysop() || USER_VIEWS.has(v)) ? v : home;
  S.live = {};
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('active', a.dataset.view === S.view);
  $('#view-title').textContent = TITLES[S.view];
  $('#top-actions').replaceChildren();
  $('.side').classList.remove('open');
  const view = $('#view');
  view.replaceChildren(h('div', { class: 'muted' }, 'Loading…'));
  try { await VIEWS[S.view](view); } catch (e) { view.replaceChildren(h('div', { class: 'card card-body error' }, e.message)); }
}
window.addEventListener('hashchange', render);
for (const a of document.querySelectorAll('#nav a')) a.addEventListener('click', () => go(a.dataset.view));

function actions(...btns) { $('#top-actions').replaceChildren(...btns); }
function card(title, body, extra) {
  return h('div', { class: 'card' }, h('div', { class: 'card-head' }, title, h('span', { class: 'spacer' }), extra), body);
}
function table(cols, rows, onclick, rowClass) {
  if (!rows.length) return h('div', { class: 'empty' }, 'Nothing here yet.');
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map(c => h('th', { class: c.num ? 'num' : '' }, c.t)))),
    h('tbody', {}, rows.map(r => row(cols, r, onclick, rowClass)))));
}
function row(cols, r, onclick, rowClass) {
  return h('tr', { class: (onclick ? 'click ' : '') + (rowClass ? rowClass(r) : ''), onclick: onclick && (() => onclick(r)) },
    cols.map(c => h('td', { class: [c.num && 'num', c.cls].filter(Boolean).join(' ') }, c.f(r))));
}

function openDrawer(...content) { $('#drawer-panel').replaceChildren(...content); $('#drawer').classList.remove('hidden'); }
function closeDrawer() { $('#drawer').classList.add('hidden'); $('#drawer-panel').replaceChildren(); }
$('#drawer').addEventListener('click', e => { if (e.target.id === 'drawer') closeDrawer(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
const drawerHead = (title, ...extra) => h('div', { class: 'drawer-head' }, h('h2', {}, title), ...extra, h('button', { class: 'btn ghost x', onclick: closeDrawer }, '✕'));

function logRow(e) {
  const d = new Date(e.ts);
  return h('div', { class: 'row' }, h('span', { class: 'muted' }, `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`),
    h('span', { class: `lv lv-${e.level}` }, e.level), h('span', { class: 'cat' }, e.cat), h('span', {}, e.text));
}

// ------------------------------------------------------------------ spots table

/** Small flag for a flag-icons code (from the server's cty.dat lookup), or nothing. */
const flagImg = (code, title) => code && /^[a-z]{2}(-[a-z]{2,3})?$/.test(code)
  ? h('img', { class: 'flag', src: `flags/${code}.svg`, alt: '', title: title || '', loading: 'lazy' }) : null;

/**
 * Running inside DigiStation (its DX cluster window gives the page window.digistation): a spot's frequency is a
 * button that tunes the user's radio through DigiStation's rig control. A plain browser shows plain text.
 */
const DS = window.digistation && typeof window.digistation.tune === 'function' ? window.digistation : null;
async function tune(s) {
  try {
    const r = await DS.tune({ freqKHz: s.freq, mode: s.mode || '', call: s.call });
    if (r && r.ok === false) toast(r.error || 'The radio did not answer', true);
    else toast(`Tuned to ${s.freq.toFixed(1)} kHz${s.mode ? ' ' + s.mode : ''} · ${s.call}`);
  } catch (e) { toast(String(e.message || e), true); }
}
const freqCell = s => DS
  ? h('button', { class: 'tune', type: 'button', title: `Tune the radio to ${s.freq.toFixed(1)} kHz (DigiStation)`, onclick: e => { e.stopPropagation(); tune(s); } }, s.freq.toFixed(1))
  : s.freq.toFixed(1);

const SPOT_COLS = [
  { t: 'Time', f: s => utc(s.time), cls: 'mono' },
  { t: 'kHz', num: true, f: freqCell, cls: 'mono' },
  { t: 'Band', f: s => s.band ? h('span', { class: 'band' }, s.band) : '' },
  { t: 'Mode', f: s => s.mode ? h('span', { class: `mode m-${s.mode.toLowerCase()}` }, s.mode) : '' },
  { t: 'DX', cls: 'call', f: s => [flagImg(s.flag, s.country),
    S.hits.has(`${s.call}|${s.freq}`) ? h('span', { class: 'watched-call', title: 'On your watch list' }, '★ ', s.call) : s.call] },
  { t: 'Country', f: s => s.country ? `${s.country}${s.cont ? ' · ' + s.cont : ''}` : '' },
  { t: 'Comment', cls: 'cmt', f: s => s.comment },
  { t: 'Spotter', f: s => [flagImg(s.spotterFlag, s.spotterCountry), s.spotter], cls: 'mono' },
  { t: 'Origin', f: s => s.origin, cls: 'muted' },
];

function spotsTable(rows) {
  const tbody = h('tbody', {}, rows.map(r => row(SPOT_COLS, r, s => lookupDrawer(s.call))));
  const el = h('div', { class: 'table-wrap' }, h('table', { class: 'spots' },
    h('thead', {}, h('tr', {}, SPOT_COLS.map(c => h('th', { class: c.num ? 'num' : '' }, c.t)))), tbody));
  el.prepend1 = (s, max = 300) => {
    const tr = row(SPOT_COLS, s, x => lookupDrawer(x.call), () => 'new');
    tbody.prepend(tr);
    while (tbody.childNodes.length > max) tbody.lastChild.remove();
  };
  return el;
}

async function lookupDrawer(call) {
  const r = await get(`/api/lookup?call=${encodeURIComponent(call)}`);
  const recent = await get(`/api/spots?call=${encodeURIComponent(call)}&limit=30`);
  const e = r.entity;
  openDrawer(drawerHead(call),
    h('div', { class: 'card card-body kv' },
      e ? [h('b', {}, 'Country'), h('span', {}, flagImg(e.flag, e.name), `${e.name} (${e.prefix})`), h('b', {}, 'Continent'), h('span', {}, e.cont),
        h('b', {}, 'CQ / ITU zone'), h('span', {}, `${e.cq} / ${e.itu}`), h('b', {}, 'UTC offset'), h('span', {}, String(e.utc))] : h('span', {}, 'Not in the country file'),
      r.locator ? [h('b', {}, 'Locator'), h('span', {}, `${r.locator.loc} (${r.locator.from})`)] : null),
    card(`Recent spots of ${call}`, spotsTable(recent)));
}

// ------------------------------------------------------------------ dashboard

VIEWS.dashboard = async view => {
  const s = await get('/api/status');
  setStatus(s);
  const stat = (k, v, sub, accent) => h('div', { class: 'card stat' + (accent ? ' accent' : '') }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), h('div', { class: 's' }, sub));
  const spots = spotsTable(await get('/api/spots?limit=25'));
  S.live.spot = sp => spots.prepend1(sp, 25);

  const links = h('div');
  const drawLinks = st => links.replaceChildren(st.partners.length || st.links.length ? table([
    { t: 'Node', cls: 'call', f: l => l.call },
    { t: 'State', f: l => l.up || l.state === 'normal' ? h('span', { class: 'pill ok' }, 'linked') : h('span', { class: `pill ${l.enabled === false ? '' : 'warn'}` }, l.enabled === false ? 'disabled' : 'down') },
    { t: 'Protocol', f: l => { const x = st.links.find(k => k.call === l.call); return x ? (x.pc9x ? 'PC92' : 'PC16/19') : '—'; } },
    { t: 'Ping', num: true, f: l => { const x = st.links.find(k => k.call === l.call); return x?.rtt != null ? `${(x.rtt / 1000).toFixed(2)} s` : '—'; } },
    { t: 'Up', f: l => { const x = st.links.find(k => k.call === l.call); return x ? dur(x.started) : '—'; } },
  ], [...st.partners, ...st.links.filter(l => !st.partners.some(p => p.call === l.call))], () => go('network'))
    : h('div', { class: 'empty' }, 'No partner nodes yet. Add the nodes you link with under Network.'));
  drawLinks(s);

  const users = h('div');
  const drawUsers = st => users.replaceChildren(table([
    { t: 'Call', cls: 'call', f: u => u.call }, { t: 'Name', f: u => u.name }, { t: 'Via', f: u => u.kind }, { t: 'On for', f: u => dur(u.since) },
  ], st.users));
  drawUsers(s);
  S.live.status = st => { drawLinks(st); drawUsers(st); };

  const log = h('div', { class: 'log compact' });
  const addLog = e => { log.prepend(logRow(e)); while (log.childNodes.length > 60) log.lastChild.remove(); };
  (await get('/api/logs')).slice(-40).forEach(addLog);
  S.live.log = addLog;

  view.replaceChildren(
    h('div', { class: 'stats' },
      stat('Spots today', s.spotsToday, `${s.spotsTotal} kept`, true),
      stat('Users here', s.localUsers, `${s.totalUsers} on the network`),
      stat('Nodes', s.nodes, `${s.links.length} linked directly`),
      stat('Registered', s.registeredUsers, 'user records'),
      stat('Skimmer', s.rbn.enabled ? s.rbn.count : 'off', s.rbn.enabled ? 'RBN spots received' : 'RBN feed off'),
      stat('Up', dur(s.started), s.software)),
    card('Latest spots', spots, h('a', { onclick: () => go('spots') }, 'all spots')),
    h('div', { class: 'grid g2' }, card('Links', links, h('a', { onclick: () => go('network') }, 'manage')), card('Connected users', users)),
    card('Activity', log, h('a', { onclick: () => go('log') }, 'full log')));
};

// ------------------------------------------------------------------ spots

const ALL_BANDS = ['160m', '80m', '60m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m', '4m', '2m', '70cm'];
const ALL_MODES = ['CW', 'SSB', 'FT8', 'FT4', 'RTTY', 'DIGI', 'FM', 'AM'];

/** A row of on/off chips. Nothing selected = everything. */
function chips(options, selected, onChange, allLabel = 'All') {
  const sel = new Set(selected);
  const bar = h('div', { class: 'filters' });
  const draw = () => bar.replaceChildren(
    h('button', { class: 'btn small' + (sel.size ? '' : ' sel'), type: 'button', onclick: () => { sel.clear(); draw(); onChange([...sel]); } }, allLabel),
    ...options.map(o => h('button', { class: 'btn small' + (sel.has(o) ? ' sel' : ''), type: 'button', onclick: () => {
      if (sel.has(o)) sel.delete(o); else sel.add(o);
      draw(); onChange([...sel]);
    } }, o)));
  draw();
  return bar;
}

/** Every cty.dat entity (WAE-only ones too) for the country filters; fetched once per page load. */
let CTY_ALL = null;
const countriesAll = async () => CTY_ALL || (CTY_ALL = await get('/api/countries?all=1'));

/**
 * A searchable multi-select of countries (~340, so a search box, not chips). `selected` and what onChange gets are
 * cty.dat primary prefixes; nothing chosen = every country. The chosen ones also show as chips with a × each.
 */
function countryPicker(label, list, selected, onChange) {
  const sel = new Set(selected.map(p => p.toUpperCase()));
  const byP = new Map(list.map(c => [c.prefix.toUpperCase(), c]));
  const name = p => byP.get(p)?.name ?? p;
  const wrap = h('div', { class: 'cpick' });
  const changed = () => { paintBtn(); paintList(); onChange([...sel]); };
  const btn = h('button', { class: 'btn small cpick-btn', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
    onclick: () => (pop.classList.contains('hidden') ? open() : close()) });
  const chipsEl = h('span', { class: 'cpick-chips' });
  const search = h('input', { type: 'search', placeholder: 'Search country or prefix…', 'aria-label': `${label}: search`,
    oninput: () => paintList(),
    onkeydown: e => {
      if (e.key === 'Escape') { close(); btn.focus(); }
      // Enter takes the first match, so typing "fiji⏎" is enough
      if (e.key === 'Enter') { e.preventDefault(); const first = listEl.querySelector('input'); if (first) first.click(); }
    } });
  const listEl = h('div', { class: 'cpick-list', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': label });
  const pop = h('div', { class: 'cpick-pop hidden' },
    h('div', { class: 'cpick-head' }, search,
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => { sel.clear(); changed(); search.focus(); } }, 'Clear')),
    listEl);
  const outside = e => { if (!wrap.contains(e.target)) close(); };
  function open() {
    pop.classList.remove('hidden'); btn.setAttribute('aria-expanded', 'true');
    search.value = ''; paintList(); search.focus();
    setTimeout(() => document.addEventListener('mousedown', outside), 0);
  }
  function close() {
    pop.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', outside);
  }
  function paintBtn() {
    const n = sel.size, first = [...sel][0];
    const what = n === 0 ? ['All'] : n === 1 ? [flagImg(byP.get(first)?.flag, name(first)), name(first)] : [`${n} countries`];
    btn.replaceChildren(h('span', { class: 'muted' }, label + ': '), ...what.filter(Boolean), ' ▾');
    chipsEl.replaceChildren(...[...sel].map(p => h('span', { class: 'cpick-chip', title: `${name(p)} (${p})` },
      flagImg(byP.get(p)?.flag, ''), name(p),
      h('button', { type: 'button', 'aria-label': `Remove ${name(p)}`, onclick: () => { sel.delete(p); changed(); } }, '×'))));
  }
  function paintList() {
    const q = search.value.trim().toLowerCase();
    const hit = c => !q || c.name.toLowerCase().includes(q) || c.prefix.toLowerCase().startsWith(q);
    // chosen ones first, then the rest by name
    const rows = [...list.filter(c => sel.has(c.prefix.toUpperCase()) && hit(c)), ...list.filter(c => !sel.has(c.prefix.toUpperCase()) && hit(c))];
    listEl.replaceChildren(...(rows.length ? rows.map(c => {
      const p = c.prefix.toUpperCase();
      return h('label', { class: 'cpick-row' + (sel.has(p) ? ' on' : ''), role: 'option', 'aria-selected': String(sel.has(p)) },
        h('input', { type: 'checkbox', checked: sel.has(p), onchange: e => { if (e.target.checked) sel.add(p); else sel.delete(p); changed(); } }),
        flagImg(c.flag, '') || h('span', { class: 'flag' }), h('span', { class: 'cpick-name' }, c.name),
        c.wae ? h('span', { class: 'pill', title: 'In cty.dat for WAE only: not a DXCC entity of its own' }, 'WAE') : null,
        h('span', { class: 'muted mono' }, c.prefix));
    }) : [h('div', { class: 'empty' }, 'No country matches.')]));
  }
  paintBtn();
  wrap.append(btn, pop, chipsEl);
  return wrap;
}

/** Spotter and DX country filters for a spot view; both empty = no filter. Same fields as the API (pfx, spotterPfx). */
const countryPass = (st, sp) => (!st.dxcc.length || st.dxcc.includes((sp.pfx || '').toUpperCase()))
  && (!st.spotterDxcc.length || st.spotterDxcc.includes((sp.spotterPfx || '').toUpperCase()));
const countryQs = (st, qs) => {
  if (st.dxcc.length) qs.set('dxcc', st.dxcc.join(','));
  if (st.spotterDxcc.length) qs.set('spotterDxcc', st.spotterDxcc.join(','));
};
function countryBar(list, st, save, load) {
  return h('div', { class: 'filters cpick-bar' },
    countryPicker('Spotter country', list, st.spotterDxcc, v => { st.spotterDxcc = v; save(); load(); }),
    countryPicker('DX country', list, st.dxcc, v => { st.dxcc = v; save(); load(); }));
}

VIEWS.spots = async view => {
  const [prefs, ctyList] = await Promise.all([get('/api/prefs'), countriesAll()]);
  const st = { bands: prefs.bands || [], modes: prefs.modes || [], dxcc: prefs.dxcc || [], spotterDxcc: prefs.spotterDxcc || [], call: '', q: '' };
  const box = h('div');
  const save = () => api('POST', '/api/prefs', { bands: st.bands, modes: st.modes, dxcc: st.dxcc, spotterDxcc: st.spotterDxcc }).catch(() => {});
  let seq = 0;
  const load = async () => {
    const my = ++seq;
    const qs = new URLSearchParams({ limit: '300' });
    if (st.bands.length) qs.set('bands', st.bands.join(','));
    if (st.modes.length) qs.set('modes', st.modes.join(','));
    countryQs(st, qs);
    if (st.call) qs.set('call', st.call);
    if (st.q) qs.set('q', st.q);
    const rows = await get('/api/spots?' + qs);
    if (my !== seq) return;   // a newer choice was made while this one loaded
    const t = spotsTable(rows);
    box.replaceChildren(rows.length ? t : h('div', { class: 'empty' }, 'No spots match these filters yet. New ones appear here as they come in.'));
    S.live.spot = sp => {
      if (st.bands.length && !st.bands.includes(sp.band)) return;
      if (st.modes.length && !st.modes.includes(sp.mode)) return;
      if (!countryPass(st, sp)) return;
      if (!box.contains(t)) box.replaceChildren(t);
      if (st.call && !sp.call.startsWith(st.call.toUpperCase().replace(/\*/g, ''))) return;
      if (st.q && !(`${sp.comment} ${sp.spotter}`.toLowerCase().includes(st.q.toLowerCase()))) return;
      t.prepend1(sp);
    };
  };
  const bandBar = chips(ALL_BANDS, st.bands, v => { st.bands = v; save(); load(); }, 'All bands');
  const modeBar = chips(ALL_MODES, st.modes, v => { st.modes = v; save(); load(); }, 'All modes');
  const callIn = h('input', { placeholder: 'Call or prefix (K1*, VP8)', oninput: e => { st.call = e.target.value.trim(); clearTimeout(callIn.t); callIn.t = setTimeout(load, 300); } });
  const textIn = h('input', { placeholder: 'Comment or spotter contains…', oninput: e => { st.q = e.target.value.trim(); clearTimeout(textIn.t); textIn.t = setTimeout(load, 300); } });

  const f = { freq: '', call: '', comment: '' };
  const form = h('form', { class: 'spot-form', onsubmit: guard(async e => {
    e.preventDefault();
    await api('POST', '/api/spot', { freq: Number(f.freq), call: f.call, comment: f.comment });
    toast(`Spotted ${f.call.toUpperCase()} on ${f.freq}`);
    e.target.reset(); f.call = ''; f.comment = '';
  }) },
    h('input', { placeholder: 'kHz', required: true, inputmode: 'decimal', oninput: e => { f.freq = e.target.value; } }),
    h('input', { placeholder: 'DX call', required: true, oninput: e => { f.call = e.target.value; } }),
    h('input', { placeholder: 'Comment', maxlength: 60, oninput: e => { f.comment = e.target.value; } }),
    h('button', { class: 'btn primary', type: 'submit' }, 'Spot'));

  view.replaceChildren(
    card('Post a spot', form),
    card('Spots', h('div', {}, bandBar, modeBar, countryBar(ctyList, st, save, load), h('div', { class: 'toolbar', style: { padding: '0 12px 10px', display: 'flex', gap: '8px' } }, callIn, textIn), box),
      h('span', { class: 'muted' }, 'live · your band, mode and country choice is remembered')));
  await load();
};

// ------------------------------------------------------------------ watch list

const CSV_HEAD = ['kind', 'value', 'bands', 'modes', 'email', 'push', 'active'];
const csvCell = v => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
/** The list as CSV: band and mode lists are space-separated inside their cell. */
function watchCsv(ws) {
  return [CSV_HEAD.join(','), ...ws.map(w => [w.kind, w.value, (w.bands || '').split(',').join(' '), (w.modes || '').split(',').join(' '),
    w.email ? 'yes' : 'no', w.push ? 'yes' : 'no', w.active ? 'yes' : 'no'].map(x => csvCell(String(x))).join(','))].join('\r\n') + '\r\n';
}
function csvRows(text) {
  const rows = []; let row = [], cell = '', q = false;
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
/** An exported .json (this cluster's or DigiStation's), a plain array, or a CSV with a header row. */
function parseWatchFile(text) {
  const t = text.replace(/^﻿/, '').trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    const j = JSON.parse(t);
    return Array.isArray(j) ? j : Array.isArray(j.watches) ? j.watches : [];
  }
  const rows = csvRows(t);
  const head = (rows.shift() || []).map(x => x.trim().toLowerCase());
  const col = k => head.indexOf(k);
  if (col('kind') < 0 || col('value') < 0) throw new Error('The CSV needs a header row with at least kind and value.');
  const list = v => String(v || '').split(/[\s,;]+/).filter(Boolean);
  const yes = (v, d) => v === undefined || v === '' ? d : !/^(no|false|0|off)$/i.test(v.trim());
  return rows.map(r => ({ kind: (r[col('kind')] || '').trim().toLowerCase(), value: (r[col('value')] || '').trim(),
    bands: list(r[col('bands')]), modes: list(r[col('modes')]),
    email: yes(r[col('email')], true), push: yes(r[col('push')], true), active: yes(r[col('active')], true) }));
}

VIEWS.watch = async view => {
  const [prefs, countries] = await Promise.all([get('/api/prefs'), S.countries ? Promise.resolve(S.countries) : get('/api/countries')]);
  S.countries = countries;
  const byPrefix = Object.fromEntries(countries.map(c => [c.prefix.toUpperCase(), c]));
  const listBox = h('div');

  // ---- where alerts go: email, plus the phone/app method this user picks
  const push = { ...prefs.push };
  const METHODS = [
    ['none', 'No phone alerts (email only)'], ['ntfy', 'ntfy (free app)'], ['pushover', 'Pushover'], ['telegram', 'Telegram'],
    ['discord', 'Discord'], ...(prefs.webhooksAllowed ? [['webhook', 'Home Assistant / webhook']] : [])];
  const inp = (k, label, ph, secret) => h('label', { class: 'full' }, label, h('input', {
    value: push[k] || '', placeholder: ph, type: secret && push[k] ? 'text' : 'text', autocomplete: 'off', spellcheck: false,
    onfocus: e => { if (String(e.target.value).includes('••')) e.target.value = ''; }, oninput: e => { push[k] = e.target.value.trim(); },
  }));
  const help = (...t) => h('div', { class: 'full muted' }, ...t);
  const fieldsBox = h('div', { class: 'form-grid' });
  const drawFields = () => fieldsBox.replaceChildren(...({
    none: [help('Matches are emailed (if you tick Email on a watch) and marked ★ on the Spots page.')],
    ntfy: [
      h('label', { class: 'full' }, 'ntfy topic', h('div', { class: 'row' }, h('input', { value: push.ntfyTopic || '', placeholder: 'e.g. na7kr-dx-k3f9q2', oninput: e => { push.ntfyTopic = e.target.value.trim(); } }),
        h('button', { class: 'btn small', type: 'button', onclick: e => { push.ntfyTopic = `${S.me.call.toLowerCase().replace(/[^a-z0-9]/g, '')}-dx-${Math.random().toString(36).slice(2, 9)}`; e.target.previousSibling.value = push.ntfyTopic; } }, 'Make one'))),
      help('Install the free ntfy app (Android or iPhone), tap +, and subscribe to this topic on ', h('b', {}, prefs.ntfyServer),
        '. Anyone who knows the topic name can read it, so use a hard-to-guess one ("Make one").')],
    pushover: [inp('pushoverUser', 'Your Pushover user key', '30-character key from the top of pushover.net', true),
      inp('pushoverToken', 'App token', 'Create an application on pushover.net (free) and paste its API token', true),
      help('Pushover is a reliable push app ($5 one-time per phone platform). Log in at pushover.net: your user key is on the front page; under "Create an Application" make one called DX Cluster and copy its token.')],
    telegram: [inp('telegramToken', 'Bot token', 'from @BotFather, e.g. 123456789:AA…', true), inp('telegramChat', 'Your chat ID', 'a number, e.g. 123456789'),
      help('In Telegram: talk to @BotFather, send /newbot, and copy the token. Then send any message to your new bot, and get your chat ID from @userinfobot. Alerts come as messages from your bot.')],
    discord: [inp('discordUrl', 'Channel webhook URL', 'https://discord.com/api/webhooks/…', true),
      help('In a Discord server you manage: channel settings → Integrations → Webhooks → New Webhook → Copy URL.')],
    webhook: [inp('webhookUrl', 'Webhook URL', 'e.g. http://homeassistant.local:8123/api/webhook/dx-alert', true),
      help('The node POSTs JSON {title, message, call, freq, band, mode, country, comment, spotter, time}. In Home Assistant make an automation with a Webhook trigger and a notify.mobile_app_… action using {{ trigger.json.title }} and {{ trigger.json.message }}.')],
  }[push.type || 'none'] || []));
  const methodSel = h('select', { onchange: e => { push.type = e.target.value; drawFields(); } }, METHODS.map(([k, t]) => h('option', { value: k, selected: (push.type || 'none') === k }, t)));
  drawFields();
  const savePush = () => api('POST', '/api/prefs', { push });
  const where = card('Where alerts go', h('div', { class: 'card-body form-grid' },
    h('label', {}, 'Email', h('div', { class: 'row' }, h('input', { value: prefs.email || '(none — set it in My account)', readonly: true }),
      h('button', { class: 'btn small', type: 'button', onclick: () => go('account') }, 'Change'))),
    h('label', {}, 'Phone / app alerts', methodSel),
    h('div', { class: 'full' }, fieldsBox),
    h('div', { class: 'full actions' },
      h('button', { class: 'btn primary', type: 'button', onclick: guard(async () => { await savePush(); toast('Saved'); render(); }) }, 'Save'),
      h('button', { class: 'btn', type: 'button', onclick: guard(async () => {
        await savePush();
        const r = await api('POST', '/api/watch/test', {});
        toast(`Email: ${r.email} · App: ${r.push}`, /failed|only/.test(r.email + r.push));
      }) }, 'Send test')),
    prefs.alertsOn ? null : h('div', { class: 'full error' }, 'Alerts are switched off on this node (Settings → Alerts).')));

  // ---- add a watch
  const nw = { kind: 'country', value: '', bands: [], modes: [], email: true, push: true };
  const valueBox = h('div');
  const drawValue = () => valueBox.replaceChildren(nw.kind === 'country'
    ? h('label', {}, 'Country', h('input', { list: 'country-list', placeholder: 'Type a country or prefix, e.g. Bouvet or 3Y/B',
      oninput: e => { const v = e.target.value; const c = countries.find(x => `${x.name} (${x.prefix})` === v || x.prefix.toUpperCase() === v.toUpperCase()); nw.value = c ? c.prefix : ''; } }),
      h('datalist', { id: 'country-list' }, countries.map(c => h('option', { value: `${c.name} (${c.prefix})` }))))
    : h('label', {}, 'DX call (* for wildcards, commas for several)', h('input', { placeholder: 'e.g. 3Y0K or VP8* or 3B8XX,3B9AB', oninput: e => { nw.value = e.target.value; } })));
  drawValue();
  const add = card('Add a watch', h('div', { class: 'card-body' },
    h('div', { class: 'filters', style: { padding: '0 0 8px' } },
      ['country', 'call'].map(k => h('button', { class: 'btn small' + (nw.kind === k ? ' sel' : ''), type: 'button', onclick: e => {
        nw.kind = k; nw.value = ''; for (const b of e.target.parentNode.children) b.classList.remove('sel'); e.target.classList.add('sel'); drawValue();
      } }, k === 'country' ? 'Country' : 'DX call'))),
    valueBox,
    h('div', { class: 'muted', style: { marginTop: '8px' } }, 'Only on these bands (none = any):'), chips(ALL_BANDS, [], v => { nw.bands = v; }, 'Any band'),
    h('div', { class: 'muted' }, 'Only these modes (none = any):'), chips(ALL_MODES, [], v => { nw.modes = v; }, 'Any mode'),
    h('div', { class: 'row', style: { gap: '16px', margin: '8px 0' } },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: e => { nw.email = e.target.checked; } }), 'Email'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: e => { nw.push = e.target.checked; } }), 'Phone')),
    h('button', { class: 'btn primary', type: 'button', onclick: guard(async () => {
      if (!nw.value) throw new Error(nw.kind === 'country' ? 'Pick a country from the list.' : 'Type a call.');
      await api('POST', '/api/watch', nw);
      toast('Watch added'); render();
    }) }, 'Add watch')));

  // ---- the list
  const ws = await get('/api/watch');
  listBox.replaceChildren(ws.length ? table([
    { t: 'Watching', f: w => w.kind === 'country' ? `${byPrefix[w.value]?.name ?? w.value} (${w.value})` : h('span', { class: 'call' }, w.value) },
    { t: 'Bands', f: w => w.bands || 'any' }, { t: 'Modes', f: w => w.modes || 'any' },
    { t: 'Alerts', f: w => [w.email ? 'email' : null, w.push ? 'phone' : null].filter(Boolean).join(' + ') || 'page only' },
    { t: 'Hits', num: true, f: w => w.hits },
    { t: 'Last', f: w => w.last_hit ? ago(w.last_hit) : '—' },
    { t: '', f: w => h('div', { class: 'actions' },
      h('button', { class: 'btn small', onclick: guard(async ev => { ev.stopPropagation(); await api('PATCH', `/api/watch/${w.id}`, { active: !w.active }); render(); }) }, w.active ? 'Pause' : 'Resume'),
      h('button', { class: 'btn small danger', onclick: guard(async ev => { ev.stopPropagation(); await api('DELETE', `/api/watch/${w.id}`); render(); }) }, 'Delete')) },
  ], ws, null, w => (w.active ? '' : 'muted')) : h('div', { class: 'empty' }, 'Nothing watched yet. Add a country or a call above.'));

  // ---- export / import (another cluster, a spreadsheet, or DigiStation)
  const download = (name, type, text) => {
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const fileIn = h('input', { type: 'file', accept: '.json,.csv,text/csv,application/json', style: { display: 'none' }, onchange: guard(async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const watches = parseWatchFile(await f.text());
    if (!watches.length) throw new Error('No watches found in that file.');
    const r = await api('POST', '/api/watch/import', { watches });
    toast(`Imported: ${r.added} added, ${r.updated} updated` + (r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped.slice(0, 3).map(x => `${x.value}: ${x.error}`).join('; ')})` : ''), r.skipped.length > 0);
    render();
  }) });
  const io = h('div', { class: 'actions' },
    h('button', { class: 'btn small', type: 'button', title: 'Save your watch list as a file, to import on another DXCluster-NG or in DigiStation', onclick: () => { location.href = '/api/watch/export'; } }, 'Export'),
    h('button', { class: 'btn small', type: 'button', title: 'Save as a CSV file for a spreadsheet', disabled: !ws.length, onclick: () => download(`watch-list-${S.me.call}.csv`, 'text/csv', watchCsv(ws)) }, 'CSV'),
    h('button', { class: 'btn small', type: 'button', title: 'Add watches from a file exported here, from DigiStation, or a CSV (kind,value,bands,modes,email,push,active). Ones you already have are updated, not doubled.', onclick: () => fileIn.click() }, 'Import…'),
    fileIn);

  view.replaceChildren(card(`Your watch list (${ws.length})`, listBox, io), add, where,
    h('div', { class: 'muted' }, 'A station alerts again on the same band and mode only after a pause, so a busy DXpedition does not flood you. Matching spots are also marked ★ on the Spots page while it is open.'));
};

// ------------------------------------------------------------------ console

VIEWS.terminal = async view => {
  const term = h('pre', { class: 'term' });
  term.textContent = S.consoleBuf;
  const history = [];
  let hi = 0;
  const input = h('input', { class: 'term-input', placeholder: 'Type a cluster command (SH/DX, WHO, SET/…) and press Enter', autocomplete: 'off', spellcheck: false,
    onkeydown: e => {
      if (e.key === 'Enter') { sendLine(input.value); input.value = ''; }
      else if (e.key === 'ArrowUp' && hi > 0) { input.value = history[--hi]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { input.value = hi < history.length - 1 ? history[++hi] : ''; if (hi >= history.length - 1) hi = history.length; e.preventDefault(); }
    } });
  const sendLine = v => {
    wsSend({ type: 'console', text: v });
    S.consoleBuf += v + '\n'; // the cluster does not echo; show what was typed, like the other Terminals
    show();
    if (v.trim()) { history.push(v); hi = history.length; }
  };
  input.addEventListener('paste', e => pasteLines(e, input, sendLine));
  const show = () => { term.textContent = S.consoleBuf; term.scrollTop = term.scrollHeight; };
  S.live.console = show;
  const open = () => { if (!S.consoleOpen) { S.consoleOpen = true; wsSend({ type: 'console-open' }); } };
  S.live.reopenConsole = open;
  S.live['console-closed'] = () => { S.consoleBuf += '\n*** session closed — press Reconnect\n'; show(); };
  actions(
    h('button', { class: 'btn', onclick: () => { S.consoleBuf = ''; show(); } }, 'Clear'),
    h('button', { class: 'btn', onclick: () => { wsSend({ type: 'console-close' }); S.consoleOpen = false; setTimeout(open, 300); } }, 'Reconnect'));
  view.replaceChildren(h('div', { class: 'card console' }, term, input),
    h('div', { class: 'muted', style: { marginTop: '8px' } }, isSysop()
      ? `This is a cluster session as ${(S.me?.call || '').replace(/-\d+$/, '')}-15 with your privilege. Every telnet command works here; HELP lists them.`
      : `This is your own cluster session as ${S.me?.call}, the same as connecting by telnet. Type HELP for the commands, SH/DX for spots.`));
  open();
  show();
  input.focus();
};

// ------------------------------------------------------------------ network

VIEWS.network = async view => {
  const [st, route, cfg] = await Promise.all([get('/api/status'), get('/api/route'), get('/api/config')]);
  actions(h('button', { class: 'btn primary', onclick: () => editPartner(cfg, null) }, '＋ Add partner node'));
  const live = Object.fromEntries(st.links.map(l => [l.call, l]));
  const cards = cfg.partners.map((p, i) => {
    const l = live[p.call];
    const c = p.connect;
    return h('div', { class: 'card card-body partner' },
      h('div', { class: 'row1' }, h('span', { class: 'call' }, p.call),
        h('span', { class: `pill ${l ? 'ok' : p.enabled ? 'warn' : ''}` }, l ? 'linked' : p.enabled ? 'not linked' : 'disabled'),
        h('span', { class: 'pill' }, p.kind), p.isolate ? h('span', { class: 'pill warn' }, 'isolated') : null,
        h('span', { style: { marginLeft: 'auto' }, class: 'actions' },
          l ? h('button', { class: 'btn small', onclick: guard(async () => { await api('POST', `/api/links/${p.call}/disconnect`, {}); toast(`${p.call} disconnected`); setTimeout(render, 500); }) }, 'Disconnect')
            : h('button', { class: 'btn small', disabled: !p.outbound || !p.enabled, title: p.outbound ? '' : 'They call us', onclick: guard(async () => { const r = await api('POST', `/api/links/${p.call}/connect`, {}); toast(r.result); setTimeout(render, 3000); }) }, 'Connect now'),
          h('button', { class: 'btn small', onclick: () => editPartner(cfg, i) }, 'Edit'))),
      h('div', { class: 'meta' }, p.outbound ? (c.via === 'telnet' ? `we call telnet ${c.host}:${c.port}` : `we call over AX.25: ${c.agw || ''} port ${c.radioPort ?? 0} → ${c.target || p.call}`) : 'they call us',
        l ? `  ·  up ${dur(l.started)}  ·  ${l.pc9x ? 'PC92 routing' : 'PC16/PC19 routing'}  ·  ping ${l.rtt != null ? (l.rtt / 1000).toFixed(2) + ' s' : '—'}  ·  ${l.linesIn} in / ${l.linesOut} out` : ''),
      l?.software ? h('div', { class: 'meta muted' }, l.software) : null);
  });
  const rt = h('div', {}, route.map(n => h('div', { class: 'route-node' },
    h('b', { class: 'mono' }, n.call), ' ', h('span', { class: 'muted' }, `${n.version || ''} ${n.direct ? '· direct' : '· via ' + n.via}`),
    n.users.length ? h('div', { class: 'users' }, n.users.join('  ')) : null)));
  view.replaceChildren(
    ...(cards.length ? cards : [h('div', { class: 'card empty' }, 'No partner nodes yet. Add the cluster nodes you link with; set "we call them" for the ones this node connects to.')]),
    card(`Network: ${route.length} nodes, ${route.reduce((a, n) => a + n.users.length, 0)} users`, rt));
  S.live.status = () => render();
};

function editPartner(cfg, idx) {
  const isNew = idx === null;
  const p = isNew ? { call: '', enabled: true, kind: 'spider', outbound: true, isolate: false,
    connect: { via: 'telnet', host: '', port: 7300, agw: cfg.agw[0]?.name || '', radioPort: 0, target: '', digis: [], script: [] } }
    : JSON.parse(JSON.stringify(cfg.partners[idx]));
  p.connect.script ??= [];
  const box = h('div');
  const draw = () => box.replaceChildren(
    h('div', { class: 'form-grid' },
      field(p, 'call', 'Node callsign'),
      field(p, 'kind', 'Software', 'select', [['spider', 'DXSpider'], ['arcluster', 'AR-Cluster'], ['ccluster', 'CC Cluster'], ['clx', 'CLX'], ['other', 'Other / AK1A']]),
      field(p, 'enabled', 'Enabled', 'check'),
      field(p, 'outbound', 'We call them (and reconnect when the link drops)', 'check'),
      field(p, 'isolate', 'Isolate: don\'t pass other nodes\' routing to or from it', 'check'),
      field(p, 'connect.via', 'Connect over', 'select', [['telnet', 'Internet (telnet)'], ['agw', 'Radio (AGWPE / Direwolf)']])),
    h('div', { class: 'form-grid' }, p.connect.via === 'telnet'
      ? [field(p, 'connect.host', 'Host'), field(p, 'connect.port', 'Port', 'number')]
      : [field(p, 'connect.agw', 'AGW engine', 'select', cfg.agw.map(a => [a.name, a.name])), field(p, 'connect.radioPort', 'Radio port', 'number'),
        field(p, 'connect.target', 'Connect to (call-ssid)'), field(p, 'connect.digis', 'Digipeaters', 'list')]),
    h('div', { class: 'muted', style: { margin: '8px 0' } }, 'Login: by default we wait for "login" and send our node call. For anything else (a node or BBS in between), give the steps as JSON, e.g. [{"expect":"login"},{"send":"$C"}].'),
    h('textarea', { rows: 4, value: JSON.stringify(p.connect.script), oninput: e => { try { p.connect.script = JSON.parse(e.target.value || '[]'); } catch { /* typing */ } } }),
    h('div', { class: 'muted', style: { margin: '8px 0' } }, 'The partner must have this node set up as a node too (on DXSpider: set/spider <our call>, and a connect script if they call us).'));
  p.connect.via = p.connect.via || 'telnet';
  const sel = () => { draw(); for (const s of box.querySelectorAll('select')) s.addEventListener('change', () => setTimeout(draw, 0)); };
  sel();
  openDrawer(drawerHead(isNew ? 'Add partner node' : `Partner ${p.call}`), box,
    h('div', { class: 'actions' },
      !isNew ? h('button', { class: 'btn danger', onclick: guard(async () => {
        if (!confirm(`Remove partner ${p.call}?`)) return;
        cfg.partners.splice(idx, 1); await api('PUT', '/api/config', cfg); closeDrawer(); render();
      }) }, 'Remove') : null,
      h('button', { class: 'btn primary', onclick: guard(async () => {
        p.call = p.call.trim().toUpperCase();
        if (!p.call) throw new Error('Callsign needed');
        if (isNew) cfg.partners.push(p); else cfg.partners[idx] = p;
        await api('PUT', '/api/config', cfg);
        toast('Saved'); closeDrawer(); render();
      }) }, 'Save')));
}

// ------------------------------------------------------------------ users

VIEWS.users = async view => {
  let q = '';
  const box = h('div');
  const load = async () => {
    const list = await get('/api/users?q=' + encodeURIComponent(q));
    box.replaceChildren(table([
      { t: 'Call', cls: 'call', f: u => u.call },
      { t: 'Type', f: u => u.node ? h('span', { class: 'pill' }, { S: 'DXSpider', R: 'AR-Cluster', C: 'CLX', L: 'CC Cluster', A: 'node' }[u.sort] || 'node') : 'user' },
      { t: 'Name', f: u => u.name }, { t: 'QTH', f: u => u.qth }, { t: 'Loc', f: u => u.qra, cls: 'mono' },
      { t: 'Priv', num: true, f: u => u.priv || '' },
      { t: 'Online', f: u => u.online ? h('span', { class: 'pill ok' }, 'now') : ago(u.last_in) },
      { t: 'Flags', f: u => [u.lockout ? h('span', { class: 'pill err' }, 'locked out') : null, u.registered ? h('span', { class: 'pill' }, 'reg') : null, u.has_password ? h('span', { class: 'pill' }, 'pw') : null] },
    ], list, u => editUser(u.call)));
  };
  actions(h('input', { placeholder: 'Search call or name', oninput: e => { q = e.target.value; clearTimeout(box.t); box.t = setTimeout(load, 250); } }),
    h('button', { class: 'btn primary', onclick: () => { const c = prompt('Callsign'); if (c) editUser(c.trim().toUpperCase(), true); } }, '＋ Add'));
  const acc = await sharedAccountsCard(load).catch(() => null);
  view.replaceChildren(...(acc ? [acc] : []), card('Users and nodes', box));
  await load();
};

async function editUser(call, isNew = false) {
  let u;
  try { u = await get(`/api/users/${encodeURIComponent(call)}`); } catch { if (!isNew) throw new Error('not found'); }
  u = u || { call, sort: 'U', name: '', qth: '', qra: '', homenode: '', email: '', priv: 0, lockout: 0, registered: 0, flagValues: {}, connects: [] };
  const edit = { ...u, password: '', must_change: 1 }; // a password the sysop types is temporary unless unticked
  openDrawer(drawerHead(call, u.online ? h('button', { class: 'btn small', onclick: guard(async () => { await api('POST', `/api/users/${call}/disconnect`, {}); toast('Disconnected'); }) }, 'Disconnect') : null),
    h('div', { class: 'form-grid' },
      field(edit, 'name', 'Name'), field(edit, 'qth', 'QTH'), field(edit, 'qra', 'Locator'), field(edit, 'homenode', 'Home node'),
      field(edit, 'email', 'Email'), field(edit, 'priv', 'Privilege (0 user … 9 sysop)', 'number'),
      field(edit, 'sort', 'Type', 'select', [['U', 'User'], ['S', 'DXSpider node'], ['R', 'AR-Cluster node'], ['L', 'CC Cluster node'], ['C', 'CLX node'], ['A', 'Other node']]),
      field(edit, 'password', u.has_password ? 'New password (empty = keep)' : 'Password (lets them sign in on the web)', 'password'),
      field(edit, 'must_change', 'Temporary: they must choose their own at next sign-in', 'check'),
      field(edit, 'lockout', 'Locked out', 'check'), field(edit, 'registered', 'Registered', 'check')),
    h('div', { class: 'section-title' }, 'Switches (SET/ and UNSET/)'),
    h('div', { class: 'chips' }, Object.keys(edit.flagValues || {}).map(k => field(edit, `flagValues.${k}`, k, 'check'))),
    u.connects?.length ? card('Recent connections', table([
      { t: 'In', f: c => utcDate(c.t_in) }, { t: 'Out', f: c => c.t_out ? utcDate(c.t_out) : 'now' }, { t: 'Via', f: c => c.kind }, { t: 'From', f: c => c.addr, cls: 'mono' },
    ], u.connects)) : null,
    h('div', { class: 'actions' },
      !isNew ? h('button', { class: 'btn danger', onclick: guard(async () => { if (!confirm(`Delete ${call}?`)) return; await api('DELETE', `/api/users/${call}`); closeDrawer(); render(); }) }, 'Delete') : null,
      u.has_password ? h('button', { class: 'btn', onclick: guard(async () => { await api('PATCH', `/api/users/${call}`, { clear_password: true }); toast('Password removed'); closeDrawer(); render(); }) }, 'Remove password') : null,
      h('button', { class: 'btn primary', onclick: guard(async () => {
        const body = { ...edit, must_change: !!edit.must_change };
        if (!body.password) delete body.password;
        await api('PATCH', `/api/users/${call}`, body);
        toast('Saved'); closeDrawer(); render();
      }) }, 'Save')));
}

// ------------------------------------------------------------------ WWV / announcements

VIEWS.propagation = async view => {
  const [w, anns] = await Promise.all([get('/api/wwv'), get('/api/announcements')]);
  const annBox = h('div', { class: 'log' }, anns.map(a => h('div', { class: 'row' }, h('span', { class: 'muted' }, utcDate(a.time)), h('b', {}, a.from_call), h('span', { class: 'cat' }, a.to === '*' ? 'ALL' : a.to), h('span', {}, a.text))));
  S.live.announce = a => annBox.prepend(h('div', { class: 'row' }, h('span', { class: 'muted' }, utcDate(a.time)), h('b', {}, a.from), h('span', { class: 'cat' }, a.to === '*' ? 'ALL' : a.to), h('span', {}, a.text)));
  const ann = { text: '', full: false };
  view.replaceChildren(
    card('Announce', h('form', { class: 'spot-form', style: { gridTemplateColumns: '1fr auto auto' }, onsubmit: guard(async e => {
      e.preventDefault(); await api('POST', '/api/announce', ann); toast('Announced'); e.target.reset(); ann.text = '';
    }) }, h('input', { placeholder: 'Announcement text', required: true, oninput: e => { ann.text = e.target.value; } }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: e => { ann.full = e.target.checked; } }), 'whole network'),
      h('button', { class: 'btn primary', type: 'submit' }, 'Send'))),
    card('Announcements', annBox),
    h('div', { class: 'grid g2' },
      card('WWV', table([{ t: 'Time', f: x => utcDate(x.time) }, { t: 'SFI', num: true, f: x => x.sfi }, { t: 'A', num: true, f: x => x.a }, { t: 'K', num: true, f: x => x.k }, { t: 'Forecast', f: x => x.forecast }, { t: 'By', f: x => x.logger }], w.wwv)),
      card('WCY', table([{ t: 'Time', f: x => utcDate(x.time) }, { t: 'SFI', num: true, f: x => x.sfi }, { t: 'A', num: true, f: x => x.a }, { t: 'K', num: true, f: x => x.k }, { t: 'expK', num: true, f: x => x.expk }, { t: 'R', num: true, f: x => x.r }, { t: 'SA', f: x => x.sa }, { t: 'GMF', f: x => x.gmf }], w.wcy))));
};

// ------------------------------------------------------------------ PC monitor

VIEWS.monitor = async view => {
  const log = h('div', { class: 'log mono' });
  const add = e => { log.prepend(h('div', { class: 'row' }, h('span', { class: 'muted' }, new Date(e.ts).toLocaleTimeString()), h('span', { class: `lv ${e.dir === 'rx' ? 'lv-info' : 'lv-warn'}` }, e.dir === 'rx' ? '←' : '→'), h('b', {}, e.link), h('span', {}, e.line))); while (log.childNodes.length > 500) log.lastChild.remove(); };
  (await get('/api/pc')).forEach(add);
  S.live.pc = add;
  view.replaceChildren(card('PC sentences on the node links (newest first)', log));
};

// ------------------------------------------------------------------ log

VIEWS.log = async view => {
  const log = h('div', { class: 'log' });
  let filter = '';
  const draw = () => log.replaceChildren(...S.logs.filter(e => !filter || `${e.cat} ${e.text}`.toLowerCase().includes(filter)).slice().reverse().slice(0, 1000).map(logRow));
  S.logs = await get('/api/logs');
  draw();
  S.live.log = () => draw();
  actions(h('input', { placeholder: 'Filter', oninput: e => { filter = e.target.value.toLowerCase(); draw(); } }));
  view.replaceChildren(card('Log', log));
};

// ------------------------------------------------------------------ map

const BAND_COLORS = { '160m': '#94a3b8', '80m': '#a78bfa', '60m': '#c084fc', '40m': '#60a5fa', '30m': '#22d3ee', '20m': '#34d399', '17m': '#a3e635',
  '15m': '#facc15', '12m': '#fb923c', '10m': '#f87171', '6m': '#f472b6', '4m': '#e879f9', '2m': '#fda4af', '70cm': '#fde68a' };
const bandColor = b => BAND_COLORS[b] || '#cbd5e1';
let WORLD = null;
const toRad = d => d * Math.PI / 180, toDeg = r => r * 180 / Math.PI;

/** Great-circle distance (km) and short-path bearing from a to b. */
function gcPath(a, b) {
  const p1 = toRad(a.lat), p2 = toRad(b.lat), dl = toRad(b.lon - a.lon);
  const y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  const hv = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return { km: 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(hv))), bearing: (toDeg(Math.atan2(y, x)) + 360) % 360 };
}
/** Point at a fraction of the great circle from a to b (for drawing the path). */
function gcPoint(a, b, f) {
  const p1 = toRad(a.lat), l1 = toRad(a.lon), p2 = toRad(b.lat), l2 = toRad(b.lon);
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
  if (d < 1e-9) return { lat: a.lat, lon: a.lon };
  const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2), y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2), z = A * Math.sin(p1) + B * Math.sin(p2);
  return { lat: toDeg(Math.atan2(z, Math.hypot(x, y))), lon: toDeg(Math.atan2(y, x)) };
}
const unitOf = () => { try { return localStorage.getItem('dxc.units') === 'mi' ? 'mi' : 'km'; } catch { return 'km'; } };
const fmtDist = (km, u) => `${nf(Math.round(u === 'mi' ? km * 0.621371 : km))} ${u}`;

/** Projections: flat world (equirectangular) or centred on home (azimuthal equidistant: distance = radius, bearing = angle). */
function projection(kind, home) {
  if (kind === 'flat') {
    const W = 1000, H = 500;
    return { W, H, kind, xy: p => [(p.lon + 180) / 360 * W, (90 - p.lat) / 180 * H], jump: 500 };
  }
  const W = 820, H = 820, R = 400, cx = W / 2, cy = H / 2;
  return { W, H, R, cx, cy, kind, jump: 120, xy: p => {
    const g = gcPath(home, p), r = g.km / 20015 * R, t = toRad(g.bearing);
    return [cx + r * Math.sin(t), cy - r * Math.cos(t)];
  } };
}

function drawWorld(pr, home) {
  const g = svg('g', {});
  if (pr.kind === 'flat') {
    g.append(svg('rect', { x: 0, y: 0, width: pr.W, height: pr.H, class: 'map-ocean' }));
    for (let lon = -150; lon <= 150; lon += 30) { const [x] = pr.xy({ lat: 0, lon }); g.append(svg('line', { x1: x, x2: x, y1: 0, y2: pr.H, class: 'map-grid' })); }
    for (let lat = -60; lat <= 60; lat += 30) { const [, y] = pr.xy({ lat, lon: 0 }); g.append(svg('line', { x1: 0, x2: pr.W, y1: y, y2: y, class: 'map-grid' })); }
  } else {
    g.append(svg('circle', { cx: pr.cx, cy: pr.cy, r: pr.R, class: 'map-ocean' }));
  }
  // land: a ring that jumps across the map (antimeridian, or near the far side of the globe) is drawn as outline only
  let filled = '', lines = '';
  for (const ring of WORLD.rings) {
    let d = '', broke = false, px = null, py = null;
    for (let i = 0; i < ring.length; i += 2) {
      const [x, y] = pr.xy({ lon: ring[i], lat: ring[i + 1] });
      const jump = px !== null && Math.hypot(x - px, y - py) > pr.jump;
      if (jump) broke = true;
      d += `${px === null || jump ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
      px = x; py = y;
    }
    if (broke) lines += d; else filled += d + 'Z';
  }
  g.append(svg('path', { d: filled, class: 'map-land' }), svg('path', { d: lines, class: 'map-land-line' }));
  if (pr.kind !== 'flat') {
    for (const km of [5000, 10000, 15000]) {
      const r = km / 20015 * pr.R;
      g.append(svg('circle', { cx: pr.cx, cy: pr.cy, r, class: 'map-grid' }),
        svg('text', { x: pr.cx + 4, y: pr.cy - r - 3, class: 'map-label' }, fmtDist(km, unitOf())));
    }
    for (let b = 0; b < 360; b += 30) {
      const t = toRad(b);
      g.append(svg('line', { x1: pr.cx, y1: pr.cy, x2: pr.cx + pr.R * Math.sin(t), y2: pr.cy - pr.R * Math.cos(t), class: 'map-grid' }));
      g.append(svg('text', { x: pr.cx + (pr.R + 12) * Math.sin(t), y: pr.cy - (pr.R + 12) * Math.cos(t) + 4, 'text-anchor': 'middle', class: 'map-label' }, `${b}°`));
    }
  }
  return g;
}

VIEWS.map = async view => {
  const [prefs, home, ctyList] = await Promise.all([get('/api/prefs'), get('/api/home'), countriesAll()]);
  if (!WORLD) WORLD = await get('/world.json');
  const keep = k => { try { return localStorage.getItem('dxc.map.' + k); } catch { return null; } };
  const remember = (k, v) => { try { localStorage.setItem('dxc.map.' + k, v); } catch { /* private window */ } };
  const st = { bands: prefs.bands || [], modes: prefs.modes || [], dxcc: prefs.dxcc || [], spotterDxcc: prefs.spotterDxcc || [], minutes: Number(keep('minutes')) || 60, proj: keep('proj') || 'home', sort: keep('sort') || 'new', sel: null };
  let spots = [];
  const mapBox = h('div', { class: 'map-wrap' }), info = h('div'), listBox = h('div'), legend = h('div', { class: 'map-legend' });
  const pass = sp => (!st.bands.length || st.bands.includes(sp.band)) && (!st.modes.length || st.modes.includes(sp.mode)) && countryPass(st, sp);

  /** latest spot per call and band inside the window, with distance from home */
  const current = () => {
    const cut = Date.now() - st.minutes * 60_000, seen = new Map();
    for (const sp of spots) {
      if (sp.time < cut || sp.lat == null || !pass(sp)) continue;
      const k = sp.call + '|' + sp.band;
      if (!seen.has(k) || seen.get(k).time < sp.time) seen.set(k, sp);
    }
    return [...seen.values()].map(sp => ({ ...sp, ...gcPath(home, sp) }));
  };

  const draw = () => {
    const u = unitOf(), rows = current(), pr = projection(st.proj === 'flat' ? 'flat' : 'home', home);
    const root = svg('svg', { viewBox: `-30 -20 ${pr.W + 60} ${pr.H + 40}`, class: 'map', role: 'img' });
    root.append(drawWorld(pr, home));
    // one dot per place (spots get their country's position), sized by how many stations are there
    const places = new Map();
    for (const r of rows) {
      const k = `${r.lat},${r.lon}`;
      if (!places.has(k)) places.set(k, { lat: r.lat, lon: r.lon, km: r.km, bearing: r.bearing, country: r.country, list: [] });
      places.get(k).list.push(r);
    }
    const sel = st.sel && places.get(st.sel);
    if (sel) {
      let d = '', px = null;
      for (let i = 0; i <= 64; i++) {
        const [x, y] = pr.xy(gcPoint(home, sel, i / 64));
        d += `${px === null || Math.abs(x - px) > pr.W / 2 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`; px = x;
      }
      root.append(svg('path', { d, class: 'map-path' }));
    }
    const dots = [...places.entries()].sort((a, b) => b[1].list.length - a[1].list.length);
    for (const [k, p] of dots) {
      const [x, y] = pr.xy(p), newest = p.list.reduce((a, b) => (b.time > a.time ? b : a));
      const r = Math.min(14, 3.5 + Math.sqrt(p.list.length) * 1.6);
      const calls = p.list.sort((a, b) => b.time - a.time).slice(0, 12).map(s => `${s.call} ${s.freq.toFixed(1)} ${s.mode}`).join('\n');
      const c = svg('circle', { cx: x, cy: y, r, fill: bandColor(newest.band), class: 'map-dot' + (k === st.sel ? ' sel' : ''),
        tabindex: 0, role: 'button' },
        svg('title', {}, `${p.country}: ${fmtDist(p.km, u)}, ${Math.round(p.bearing)}°\n${p.list.length} station${p.list.length === 1 ? '' : 's'}\n${calls}${p.list.length > 12 ? '\n…' : ''}`));
      c.addEventListener('click', () => { st.sel = st.sel === k ? null : k; draw(); });
      root.append(c);
    }
    const [hx, hy] = pr.xy(home);
    root.append(svg('circle', { cx: hx, cy: hy, r: 6, class: 'map-home' }, svg('title', {}, `${home.call} ${home.loc}`)),
      svg('text', { x: hx + 9, y: hy - 7, class: 'map-home-label' }, home.call));
    mapBox.replaceChildren(root);

    const bands = [...new Set(rows.map(r => r.band))].sort((a, b) => ALL_BANDS.indexOf(a) - ALL_BANDS.indexOf(b));
    legend.replaceChildren(...bands.map(b => h('span', { class: 'map-key' }, h('i', { style: { background: bandColor(b) } }), b)));

    if (sel) {
      info.replaceChildren(card(`${sel.country}: ${fmtDist(sel.km, u)}, bearing ${Math.round(sel.bearing)}° (long path ${Math.round((sel.bearing + 180) % 360)}°)`,
        listTable(sel.list.sort((a, b) => b.time - a.time), u)));
    } else info.replaceChildren();

    const sorted = rows.slice().sort(st.sort === 'far' ? (a, b) => b.km - a.km : st.sort === 'near' ? (a, b) => a.km - b.km : (a, b) => b.time - a.time);
    const far = rows.reduce((a, b) => (!a || b.km > a.km ? b : a), null);
    listBox.replaceChildren(card(`${nf(rows.length)} station${rows.length === 1 ? '' : 's'} in ${nf(places.size)} place${places.size === 1 ? '' : 's'}` +
      (far ? ` · farthest ${far.call} (${far.country}) ${fmtDist(far.km, u)}` : ''), listTable(sorted.slice(0, 300), u)));
  };

  const listTable = (rows, u) => {
    if (!rows.length) return h('div', { class: 'empty' }, 'No spots in this window.');
    const cols = [
      { t: 'Time', v: r => utc(r.time), cls: 'mono' },
      { t: 'Call', v: r => [flagImg(r.flag, r.country), h('b', { class: 'mono' }, r.call)] },
      { t: 'Freq', v: r => r.freq.toFixed(1), num: true, cls: 'mono' },
      { t: 'Band', v: r => h('span', { class: 'map-key' }, h('i', { style: { background: bandColor(r.band) } }), r.band) },
      { t: 'Mode', v: r => r.mode },
      { t: 'Country', v: r => r.country },
      { t: 'Distance', v: r => fmtDist(r.km, u), num: true },
      { t: 'Bearing', v: r => `${Math.round(r.bearing)}°`, num: true },
      { t: 'Spotter', v: r => [flagImg(r.spotterFlag, r.spotterCountry), r.spotter], cls: 'mono' },
    ];
    return h('div', { class: 'table-wrap' }, h('table', { class: 'spots' },
      h('thead', {}, h('tr', {}, cols.map(c => h('th', { class: c.num ? 'num' : '' }, c.t)))),
      h('tbody', {}, rows.map(r => h('tr', { onclick: () => lookupDrawer(r.call), style: { cursor: 'pointer' } },
        cols.map(c => h('td', { class: [c.num ? 'num' : '', c.cls || ''].join(' ') }, c.v(r))))))));
  };

  const load = guard(async () => {
    const qs = new URLSearchParams({ minutes: String(st.minutes), limit: '1000' });
    if (st.bands.length) qs.set('bands', st.bands.join(','));
    if (st.modes.length) qs.set('modes', st.modes.join(','));
    countryQs(st, qs);
    spots = await get('/api/spots?' + qs);
    draw();
  });
  let pending = null;
  S.live.spot = sp => {
    spots.unshift(sp);
    if (spots.length > 5000) spots.length = 5000;
    if (pass(sp) && !pending) pending = setTimeout(() => { pending = null; if (S.view === 'map') draw(); }, 2000);
  };

  const pick = (opts, cur, set) => {
    const bar = h('div', { class: 'filters' });
    const paint = () => bar.replaceChildren(...opts.map(([k, t]) => h('button', { class: 'btn small' + (String(k) === String(cur()) ? ' sel' : ''), type: 'button',
      onclick: () => { set(k); paint(); } }, t)));
    paint();
    return bar;
  };
  const save = () => api('POST', '/api/prefs', { bands: st.bands, modes: st.modes, dxcc: st.dxcc, spotterDxcc: st.spotterDxcc }).catch(() => {});
  const controls = h('div', { class: 'map-controls' },
    pick([['home', 'Centred on me'], ['flat', 'Flat world']], () => st.proj, v => { st.proj = v; remember('proj', v); draw(); }),
    pick([[15, '15 min'], [30, '30 min'], [60, '1 hour'], [180, '3 hours'], [720, '12 hours']], () => st.minutes, v => { st.minutes = v; remember('minutes', v); load(); }),
    pick([['km', 'km'], ['mi', 'miles']], unitOf, v => { try { localStorage.setItem('dxc.units', v); } catch { /* ignore */ } draw(); }),
    pick([['new', 'Newest'], ['far', 'Farthest'], ['near', 'Nearest']], () => st.sort, v => { st.sort = v; remember('sort', v); draw(); }));
  const note = h('div', { class: 'muted map-note' }, home.own
    ? `Distances and bearings are from your locator ${home.loc}. Each spot is placed at its country's centre (from cty.dat), so they are approximate. Click a dot for the path and its stations.`
    : `You have no locator set, so distances are from the node (${home.loc}). Set your locator in My account (or SET/QRA on telnet) to measure from your own station.`);
  view.replaceChildren(
    card('World map', h('div', { class: 'card-body' }, controls,
      chips(ALL_BANDS, st.bands, v => { st.bands = v; save(); load(); }, 'All bands'),
      chips(ALL_MODES, st.modes, v => { st.modes = v; save(); load(); }, 'All modes'),
      countryBar(ctyList, st, save, load),
      mapBox, legend, note)),
    info, listBox);
  await load();
};

// ------------------------------------------------------------------ stats

const RANGE_NAMES = { day: 'Day', week: 'Week', month: 'Month', year: 'Year', years: 'All years' };
const SVGNS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  for (const k of kids) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
const nf = n => Number(n || 0).toLocaleString();

/** Bar chart of one value per time bucket, with a hover title per bar. */
function barChart(buckets, keyOf, valueOf, tipOf, color = 'var(--accent)') {
  const W = 900, H = 220, L = 48, B = 24, T = 10;
  const max = Math.max(1, ...buckets.map(valueOf));
  const nice = (() => { const p = 10 ** Math.floor(Math.log10(max)); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= max) return m * p; return max; })();
  const n = buckets.length, slot = (W - L) / n, bw = Math.max(2, slot * 0.72);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
  for (let i = 0; i <= 4; i++) {
    const y = T + (H - T - B) * (1 - i / 4);
    g.append(svg('line', { x1: L, x2: W, y1: y, y2: y, class: 'grid-line' }),
      svg('text', { x: L - 6, y: y + 4, 'text-anchor': 'end', class: 'axis' }, nf(Math.round(nice * i / 4))));
  }
  const every = Math.ceil(n / 12);
  buckets.forEach((b, i) => {
    const v = valueOf(b), hgt = (H - T - B) * v / nice, x = L + i * slot + (slot - bw) / 2;
    const r = svg('rect', { x, y: H - B - hgt, width: bw, height: Math.max(hgt, v ? 1 : 0), rx: 2, fill: color }, svg('title', {}, tipOf(b)));
    g.append(r);
    if (i % every === 0) g.append(svg('text', { x: x + bw / 2, y: H - 6, 'text-anchor': 'middle', class: 'axis' }, keyOf(b)));
  });
  return h('div', { class: 'chart-wrap' }, g);
}

/** Ranked list with a proportional bar behind each row. */
function rankList(rows, name = r => r.k, extra = null) {
  if (!rows.length) return h('div', { class: 'empty' }, 'Nothing in this period.');
  const max = Math.max(...rows.map(r => r.n));
  return h('div', { class: 'rank' }, rows.map(r => h('div', { class: 'rank-row' },
    h('span', { class: 'rank-bar', style: { width: `${(100 * r.n / max).toFixed(1)}%` } }),
    h('span', { class: 'rank-k' }, name(r)), extra ? h('span', { class: 'muted rank-x' }, extra(r)) : null, h('span', { class: 'rank-n' }, nf(r.n)))));
}

VIEWS.stats = async view => {
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('r');
  let range = RANGE_NAMES[want] ? want : (S.statsRange || 'day');
  const tabs = h('div', { class: 'filters' });
  const body = h('div', { class: 'grid' });
  const short = (k, r) => r === 'day' ? k.slice(11) + 'Z' : r === 'year' ? k.slice(0, 7) : r === 'years' ? k : k.slice(5);
  const drawTabs = () => tabs.replaceChildren(...Object.entries(RANGE_NAMES).map(([k, t]) =>
    h('button', { class: 'btn small' + (k === range ? ' sel' : ''), type: 'button', onclick: () => { range = k; S.statsRange = k; drawTabs(); load(); } }, t)));
  const load = guard(async () => {
    body.replaceChildren(h('div', { class: 'muted' }, 'Counting…'));
    const s = await get('/api/stats?range=' + range);
    const t = s.totals;
    const stat = (k, v, sub, accent) => h('div', { class: 'card stat' + (accent ? ' accent' : '') }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, nf(v)), h('div', { class: 's' }, sub));
    const per = { day: 'hour', week: 'day', month: 'day', year: 'month', years: 'year' }[range];
    const src = s.source === 'mysql'
      ? `From the MySQL archive (spots since ${utcDate(s.since).slice(0, 10)}). Times are UTC.`
      : `From this node's own database, which keeps spots for ${s.keepDays} days${s.since < Date.now() ? ` (oldest ${utcDate(s.since).slice(0, 10)})` : ''}. Times are UTC.` +
        (range === 'year' || range === 'years' ? ' Longer periods need the MySQL archive (Settings).' : '');
    const kinds = s.loginsByKind.map(k => `${nf(k.n)} ${k.k}`).join(', ') || 'none';
    body.replaceChildren(
      h('div', { class: 'stats' },
        stat('Spots', t.spots, `${nf(Math.round(t.spots / s.buckets.length))} per ${per} on average`, true),
        stat('DX stations', t.dx, 'different calls spotted'),
        stat('Countries', t.countries, 'DXCC entities spotted'),
        stat('Spotters', t.spotters, 'different calls spotting'),
        stat('Logins', t.logins, kinds),
        stat('Users', t.users, 'different calls logged in')),
      card(`Spots per ${per}`, barChart(s.buckets, b => short(b.key, range), b => b.spots,
        b => `${b.key}${range === 'day' ? 'Z' : ''}: ${nf(b.spots)} spots, ${nf(b.dx)} DX calls, ${nf(b.spotters)} spotters`)),
      card(`Logins per ${per}`, barChart(s.buckets, b => short(b.key, range), b => b.logins,
        b => `${b.key}${range === 'day' ? 'Z' : ''}: ${nf(b.logins)} logins by ${nf(b.users)} users`, 'var(--bull)')),
      h('div', { class: 'grid g2' },
        card('Bands', rankList(s.bands)),
        card('Modes', rankList(s.modes))),
      h('div', { class: 'grid g2' },
        card('Top countries', rankList(s.countries, r => `${r.name} (${r.k})`, r => `${nf(r.calls)} call${r.calls === 1 ? '' : 's'}`)),
        card('Most spotted', rankList(s.dxCalls, r => h('a', { onclick: () => lookupDrawer(r.k) }, r.k)))),
      h('div', { class: 'grid g2' },
        card('Top spotters', rankList(s.spotters)),
        s.users ? card('Logins by user', rankList(s.users, r => r.k, r => r.secs >= 1 ? dur(Date.now() - r.secs * 1000) + ' on' : '—')) : null),
      h('div', { class: 'muted' }, src));
  });
  actions(h('button', { class: 'btn', onclick: () => load() }, 'Refresh'));
  view.replaceChildren(tabs, body);
  drawTabs();
  await load();
};

// ------------------------------------------------------------------ settings

const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
function setPath(o, p, v) { const ks = p.split('.'); const last = ks.pop(); const t = ks.reduce((a, k) => (a[k] ??= {}), o); t[last] = v; }

function field(obj, path, label, kind = 'text', options = null, cls = '') {
  const v = getPath(obj, path);
  let input;
  if (kind === 'check') {
    input = h('input', { type: 'checkbox', checked: !!v, onchange: e => setPath(obj, path, typeof v === 'number' ? (e.target.checked ? 1 : 0) : e.target.checked) });
    return h('label', { class: 'check ' + cls }, input, label);
  }
  if (kind === 'select') input = h('select', { onchange: e => setPath(obj, path, e.target.value) }, options.map(([k, t]) => h('option', { value: k, selected: String(v) === String(k) }, t)));
  else if (kind === 'textarea') input = h('textarea', { rows: 5, value: v ?? '', oninput: e => setPath(obj, path, e.target.value) });
  else if (kind === 'list') input = h('input', { value: (v || []).join(' '), oninput: e => setPath(obj, path, e.target.value.split(/[\s,]+/).filter(Boolean)) });
  else input = h('input', { type: kind, value: v ?? '', oninput: e => setPath(obj, path, kind === 'number' ? Number(e.target.value) : e.target.value) });
  return h('label', { class: cls }, label, input);
}

VIEWS.settings = async view => {
  const cfg = await get('/api/config');
  const sec = (title, ...kids) => card(title, h('div', { class: 'card-body form-grid' }, ...kids));
  const save = guard(async () => {
    const r = await api('PUT', '/api/config', cfg);
    toast(r.restartNeeded ? 'Saved. Restart the node for port, AGW, RBN or callsign changes.' : 'Saved.');
  });
  const restart = guard(async () => {
    if (!confirm('Restart the node now? Users and links reconnect after it comes back (it needs to run as a service or scheduled task to come back by itself).')) return;
    await api('POST', '/api/restart', {});
    toast('Restarting…');
  });
  const ctyIn = h('input', { type: 'file', accept: '.dat', onchange: guard(async e => {
    const f = e.target.files[0]; if (!f) return;
    const r = await api('POST', '/api/cty', await f.text(), true);
    toast(r.result);
  }) });
  actions(h('button', { class: 'btn', onclick: restart }, 'Restart node'), h('button', { class: 'btn', onclick: () => rawConfig(cfg) }, 'Raw JSON'), h('button', { class: 'btn primary', onclick: save }, 'Save'));
  const agw = cfg.agw[0] || (cfg.agw[0] = { name: 'radio', enabled: false, host: '127.0.0.1', port: 8000, calls: [cfg.node.call], monitor: false });
  view.replaceChildren(
    sec('Node', field(cfg, 'node.call', 'Node callsign (e.g. NA7KR-2)'), field(cfg, 'node.sysopCall', 'Sysop callsign'), field(cfg, 'node.sysopName', 'Sysop name'),
      field(cfg, 'node.qth', 'QTH'), field(cfg, 'node.locator', 'Locator'), field(cfg, 'node.email', 'Sysop email'),
      field(cfg, 'node.motd', 'Message of the day ($C node, $N name, $U call)', 'textarea', null, 'full')),
    sec('Telnet (users and nodes)', field(cfg, 'telnet.enabled', 'Enabled', 'check'), field(cfg, 'telnet.bind', 'Listen on (0.0.0.0 = everywhere)'), field(cfg, 'telnet.port', 'Port', 'number'),
      field(cfg, 'telnet.allowNewUsers', 'Let new users log in', 'check'), field(cfg, 'telnet.requirePassword', 'Users must have a password', 'check')),
    sec('Web console', field(cfg, 'web.bind', 'Listen on (127.0.0.1 = this computer only)'), field(cfg, 'web.port', 'Port', 'number'),
      field(cfg, 'web.trustProxy', 'Reverse proxies in front (their IPs; visitor addresses then come from X-Forwarded-For)', 'list', null, 'full'),
      field(cfg, 'accounts.file', 'Shared accounts file (one password for BBS, cluster and node on this computer; empty = this app’s own; restart after changing)', 'text', null, 'full')),
    sec('Radio (AGWPE: Direwolf, SoundModem)', field(agw, 'enabled', 'Enabled', 'check'), field(agw, 'host', 'Host'), field(agw, 'port', 'Port', 'number'),
      field(agw, 'calls', 'Callsigns to answer on', 'list')),
    sec('Spots', field(cfg, 'spots.keepDays', 'Keep spots for (days)', 'number'), field(cfg, 'spots.dupeMinutes', 'Same spot again refused for (minutes)', 'number'),
      field(cfg, 'spots.showLines', 'SH/DX default lines', 'number')),
    sec('Reverse Beacon Network', field(cfg, 'rbn.enabled', 'Get skimmer spots (users SET/SKIMMER to see them)', 'check'), field(cfg, 'rbn.host', 'Host'),
      field(cfg, 'rbn.port', 'CW/RTTY port', 'number'), field(cfg, 'rbn.ft8Port', 'FT8/FT4 port (0 = off)', 'number'), field(cfg, 'rbn.call', 'Log in as (empty = node call)')),
    sec('Links', field(cfg, 'links.pingIntervalSec', 'Ping interval (s)', 'number'), field(cfg, 'links.pingObscount', 'Unanswered pings before dropping', 'number'),
      field(cfg, 'links.retrySec', 'Reconnect after (s)', 'number')),
    sec('Alerts (watch list)', field(cfg, 'alerts.enabled', 'Send watch-list alerts', 'check'), field(cfg, 'alerts.smtpHost', 'Mail server (SMTP)'), field(cfg, 'alerts.smtpPort', 'SMTP port', 'number'),
      field(cfg, 'alerts.from', 'From address (empty = dxcluster@this host)'), field(cfg, 'alerts.ntfyServer', 'ntfy server'), field(cfg, 'alerts.repeatMinutes', 'Same station alerts again after (min)', 'number'),
      field(cfg, 'alerts.userWebhooks', 'Users may use webhooks (the node then calls any address they type; the sysop always may)', 'check', null, 'full')),
    mysqlSection(cfg, sec),
    sec('Limits', field(cfg, 'limits.maxUsers', 'Most users at once', 'number'), field(cfg, 'limits.idleTimeoutMin', 'Disconnect idle users after (min, 0 = never)', 'number')),
    ctySection(cfg, ctyIn));
};

/** Settings → Country file: automatic updates from country-files.com, Check now, or upload by hand. */
function ctySection(cfg, ctyIn) {
  const line = h('div', { class: 'muted' });
  const show = c => {
    const parts = [`${c?.entities ?? '?'} countries, ${c?.version ? 'released ' + c.version : 'release date unknown'}.`];
    if (c?.lastCheck) parts.push(`Last checked ${utcDate(c.lastCheck)} (${ago(c.lastCheck)}): ${c.lastResult}`);
    if (c?.auto !== 'off' && c?.nextCheck) parts.push(`Next check about ${utcDate(c.nextCheck)}.`);
    line.textContent = parts.join(' ');
  };
  show(S.status?.cty);
  const check = guard(async () => {
    const r = await api('POST', '/api/cty/update', {});
    toast(r.result);
    if (S.status) S.status.cty = r.cty;
    show(r.cty);
  });
  return card('Country file (cty.dat)', h('div', { class: 'card-body form-grid' },
    field(cfg, 'cty.auto', 'Update automatically (Save to apply)', 'select', [['weekly', 'Every week'], ['monthly', 'Every month'], ['off', 'Off (load it by hand)']]),
    field(cfg, 'cty.url', 'Download from'),
    h('div', { class: 'full' }, line),
    h('div', { class: 'full', style: { display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' } },
      h('button', { class: 'btn', onclick: check }, 'Check now'), h('span', { class: 'muted' }, 'or load a cty.dat file:'), ctyIn)));
}

/** Settings → MySQL archive: the switch, the connection, Test, and how far along the copy is. */
function mysqlSection(cfg, sec) {
  const state = h('div', { class: 'muted full' }, 'Checking…');
  const result = h('div', { class: 'full' });
  const fmtN = n => Number(n || 0).toLocaleString();
  get('/api/mysql/status').then(a => {
    state.textContent = !a.enabled ? 'Off: spots and logins stay in this node\'s own database only (spots for the days set under Spots).'
      : a.connected ? `On and connected. ${fmtN(a.spots)} spots in MySQL${a.since ? ' since ' + utcDate(a.since).slice(0, 10) : ''}${a.behind ? `, ${fmtN(a.behind)} still to copy` : ', all copied'}.`
      : `On, but not connected${a.error ? ': ' + a.error : ''}. ${fmtN(a.behind)} spots waiting; they are sent when it connects.`;
  }).catch(() => { state.textContent = ''; });
  const test = h('button', { class: 'btn', type: 'button', onclick: guard(async () => {
    result.textContent = 'Testing…';
    result.textContent = (await api('POST', '/api/mysql/test', cfg.mysql)).result;
  }) }, 'Test connection');
  return sec('MySQL archive (spots and logins, kept for years)',
    field(cfg, 'mysql.enabled', 'Copy every spot and login to MySQL / MariaDB (the Stats page then reads from it)', 'check', null, 'full'),
    field(cfg, 'mysql.host', 'Server'), field(cfg, 'mysql.port', 'Port', 'number'), field(cfg, 'mysql.database', 'Database'),
    field(cfg, 'mysql.user', 'User'), field(cfg, 'mysql.password', 'Password', 'password'),
    h('div', { class: 'full', style: { display: 'flex', gap: '10px', alignItems: 'center' } }, test, h('span', { class: 'muted' }, 'creates the tables if they are missing; Save to switch it on')),
    result, state);
}

function rawConfig(cfg) {
  const ta = h('textarea', { rows: 30, value: JSON.stringify(cfg, null, 2) });
  openDrawer(drawerHead('Raw configuration (dxcluster.json)'), ta, h('div', { class: 'actions' },
    h('button', { class: 'btn primary', onclick: guard(async () => {
      const r = await api('PUT', '/api/config', JSON.parse(ta.value));
      toast(r.restartNeeded ? 'Saved. Restart for port changes.' : 'Saved.');
      closeDrawer(); render();
    }) }, 'Save')));
}

// ------------------------------------------------------------------ boot

// ------------------------------------------------------------------ my account

function passwordForm(onDone, forced) {
  const f = { old: '', new: '', again: '' };
  const err = h('div', { class: 'error' });
  return h('form', { class: 'card-body form-grid', onsubmit: guard(async e => {
    e.preventDefault();
    err.textContent = '';
    if (f.new !== f.again) { err.textContent = 'The two new passwords are not the same.'; return; }
    await api('POST', '/api/password', { old: f.old, new: f.new });
    toast('Password changed');
    e.target.reset();
    onDone?.();
  }) },
    h('label', {}, forced ? 'Temporary password (from the sysop)' : 'Current password', h('input', { type: 'password', autocomplete: 'current-password', required: true, oninput: e => { f.old = e.target.value; } })),
    h('label', {}, 'New password (6 or more characters)', h('input', { type: 'password', autocomplete: 'new-password', minlength: 6, required: true, oninput: e => { f.new = e.target.value; } })),
    h('label', {}, 'New password again', h('input', { type: 'password', autocomplete: 'new-password', minlength: 6, required: true, oninput: e => { f.again = e.target.value; } })),
    err, h('div', {}, h('button', { class: 'btn primary', type: 'submit' }, 'Change password')));
}

VIEWS.account = async view => {
  const a = await get('/api/account');
  const edit = { name: a.name, qth: a.qth, qra: a.qra, email: a.email };
  view.replaceChildren(
    card(`${a.call}${a.priv >= 5 ? ' · sysop' : ''}`, h('div', { class: 'card-body form-grid' },
      field(edit, 'name', 'Name'), field(edit, 'qth', 'QTH'), field(edit, 'qra', 'Locator (e.g. CN84lv)'), field(edit, 'email', 'Email'),
      h('div', {}, h('button', { class: 'btn primary', onclick: guard(async () => { await api('POST', '/api/account', edit); toast('Saved'); }) }, 'Save')),
      h('div', { class: 'muted full' }, `Signed in ${a.logins} time${a.logins === 1 ? '' : 's'}${a.last_in ? ', last ' + utcDate(a.last_in) : ''}. The same details are used on telnet (SET/NAME, SET/QTH, SET/QRA).`))),
    card('Change password', passwordForm()),
    card('Forgot your password?', h('div', { class: 'card-body muted' }, 'Ask the sysop. They set a temporary password, and you choose your own the next time you sign in.')));
};

/** Signed in with a temporary password: nothing else until a new one is chosen. */
function forcedChange() {
  $('#login').classList.add('hidden');
  $('#app').classList.add('hidden');
  const box = h('div', { class: 'login' }, h('div', { class: 'login-card' },
    h('div', { class: 'brand big' }, h('span', { class: 'logo' }, '◉'), ' DXCluster', h('span', { class: 'ng' }, '-NG')),
    h('p', {}, `Welcome ${S.me.call}. You signed in with a temporary password; please choose your own now.`),
    passwordForm(() => { box.remove(); S.me.mustChange = false; start(); }, true)));
  document.body.append(box);
}

async function start() {
  if (S.me?.mustChange) { forcedChange(); return; }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  applyRole();
  try { setStatus(await get('/api/status')); } catch { /* shown by view */ }
  connectWs();
  render();
}

get('/api/me').then(me => { S.me = me; start(); }).catch(() => showLogin());
