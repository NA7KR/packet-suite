/**
 * File Name app.js
 * NA7KR Packet Suite - URONode-NG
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
 * Part of : Web console
 * Purpose : The node's web pages, one function in VIEWS for each.
 */
'use strict';
/* URONode-NG sysop console. Plain JS, no build step. All text goes in
   through textContent (h() below), never innerHTML: frames and calls are untrusted. */

const $ = (s, r = document) => r.querySelector(s);

/**
 * Make an element: attributes, "on..." handlers, then its children. Text is always put in as text, so nothing heard
 * on the air can become HTML.
 */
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
  /** A child: an element, a text, a list of them, or nothing. */
  const add = k => {
    if (k === null || k === undefined || k === false) return;
    if (Array.isArray(k)) k.forEach(add);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  };
  kids.forEach(add);
  return el;
}

// ------------------------------------------------------------------ api

/** One request to the server. A 401 brings back the sign-in; any other error is thrown with the server's own words. */
async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: { 'x-uro': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('not signed in'); }
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(data?.error || `HTTP ${r.status}`);
  return data;
}
const get = u => api('GET', u);

/** A short message in the corner; an error stays longer. */
function toast(text, err = false) {
  const t = h('div', { class: 'toast' + (err ? ' err' : '') }, text);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), err ? 7000 : 3500);
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

// ------------------------------------------------------------------ format

const pad = n => String(n).padStart(2, '0');
const utc = t => { const d = new Date(t); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z`; };
const utcDate = t => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${utc(t)}`; };
/** How long ago, in one unit. */
function ago(t) {
  if (!t) return 'never';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
/** How long since, in one or two units. */
function dur(t) {
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h${pad(Math.floor((s % 3600) / 60))}`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}
const pill = (ok, yes, no, warn = true) => h('span', { class: 'pill ' + (ok ? 'ok' : warn ? 'warn' : '') }, ok ? yes : no);

// ------------------------------------------------------------------ state

const S = { me: null, status: null, view: 'dashboard', live: {}, logs: [], ws: null, termBuf: '', termOpen: false, mon: [], monOn: false };

/** Back to the sign-in, and stop the live feed. */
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

/** Dark or light, remembered in this browser. */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('uro-theme', t); } catch { /* private mode */ }
}
try { applyTheme(localStorage.getItem('uro-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')); } catch { applyTheme('dark'); }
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

/** The live feed. It connects again after a drop, and reloads the page when the server is a new version. */
function connectWs() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  S.ws = ws;
  ws.onopen = () => {
    $('#conn-state').classList.add('up');
    if (S.termOpen) { S.termOpen = false; S.live.reopenTerm?.(); }
    if (S.monOn) wsSend({ type: 'monitor', on: true });
  };
  ws.onclose = () => {
    $('#conn-state').classList.remove('up');
    S.termOpen = false;
    setTimeout(async () => { try { await get('/api/me'); connectWs(); } catch { /* login shown */ } }, 3000);
  };
  ws.onmessage = ev => {
    const { type, data } = JSON.parse(ev.data);
    switch (type) {
      case 'hello':
        if (S.build && data.build && S.build !== data.build) { location.reload(); return; }
        S.build = data.build;
        setStatus(data.status); break;
      case 'status': setStatus(data); break;
      case 'log': S.logs.push(data); if (S.logs.length > 1000) S.logs.shift(); break;
      case 'monitor': S.mon.push(data); if (S.mon.length > 2000) S.mon.splice(0, S.mon.length - 2000); break;
      case 'term': S.termBuf = (S.termBuf + data).slice(-200000); break;
      case 'term-closed': S.termOpen = false; break;
    }
    S.live[type]?.(data);
  };
}

/** The numbers in the menu and the title. */
function setStatus(s) {
  S.status = s;
  $('#node-id').textContent = `${s.alias}:${s.call}`;
  $('#nav-nodes').textContent = s.nodes ?? 0;
  $('#nav-users').textContent = Array.isArray(s.sessions) ? s.sessions.length : (s.users ?? 0);
  document.title = `${s.alias}:${s.call} · URONode-NG`;
}

// ------------------------------------------------------------------ router

const VIEWS = {};
const TITLES = { dashboard: 'Dashboard', terminal: 'Terminal', nodes: 'NET/ROM nodes & routes', heard: 'Heard', sessions: 'Sessions & links',
  monitor: 'Frame monitor', ports: 'Ports', users: 'Users', log: 'Log', settings: 'Settings', account: 'My account', stats: 'Stats', aprs: 'APRS', winlink: 'Winlink RMS gateway', rose: 'ROSE (FPAC network)', radios: 'Radios (shared HF radio, channel schedule)' };
const USER_VIEWS = new Set(['terminal', 'nodes', 'heard', 'stats', 'account', 'aprs']);
const isSysop = () => !!S.me?.sysop;

function go(v) { if (location.hash !== '#/' + v) location.hash = '#/' + v; else render(); }

function applyRole() {
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('hidden', !isSysop() && !USER_VIEWS.has(a.dataset.view));
}

/** Draw the page named in the address. Whatever the old page had live is dropped first. */
async function render() {
  const home = isSysop() ? 'dashboard' : 'terminal';
  const v = (location.hash.replace(/^#\/?/, '') || home).split('?')[0];
  S.view = VIEWS[v] && (isSysop() || USER_VIEWS.has(v)) ? v : home;
  S.live = {};
  if (S.view !== 'monitor' && S.monOn) { S.monOn = false; wsSend({ type: 'monitor', on: false }); }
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
/**
 * A table from column definitions (`t` title, `f` cell, `num` right-aligned, `cls` class), or a line of text when it
 * is empty.
 */
function table(cols, rows, onclick, empty = 'Nothing here yet.') {
  if (!rows.length) return h('div', { class: 'empty' }, empty);
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map(c => h('th', { class: c.num ? 'num' : '' }, c.t)))),
    h('tbody', {}, rows.map(r => h('tr', { class: onclick ? 'click' : '', onclick: onclick && (() => onclick(r)) },
      cols.map(c => h('td', { class: [c.num && 'num', c.cls].filter(Boolean).join(' ') }, c.f(r))))))));
}

function openDrawer(...content) { $('#drawer-panel').replaceChildren(...content.filter(x => x)); $('#drawer').classList.remove('hidden'); }
function closeDrawer() { $('#drawer').classList.add('hidden'); $('#drawer-panel').replaceChildren(); }
$('#drawer').addEventListener('click', e => { if (e.target.id === 'drawer') closeDrawer(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
const drawerHead = (title, ...extra) => h('div', { class: 'drawer-head' }, h('h2', {}, title), ...extra, h('button', { class: 'btn ghost x', onclick: closeDrawer }, '✕'));

/** One line of the log, in the browser's own time. */
function logRow(e) {
  const d = new Date(e.ts);
  return h('div', { class: 'row' }, h('span', { class: 'muted' }, `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`),
    h('span', { class: `lv lv-${e.level}` }, e.level), h('span', { class: 'cat' }, e.cat), h('span', {}, e.text));
}

// ------------------------------------------------------------------ dashboard

const PORT_COLS = [
  { t: 'Port', cls: 'call', f: p => p.name },
  { t: 'Kind', f: p => KIND_NAME[p.kind] || p.kind },
  { t: 'State', f: p => pill(p.up, 'up', p.enabled ? 'down' : 'off') },
  { t: 'Description', f: p => p.description },
  { t: 'Detail', cls: 'muted', f: p => p.detail },
  { t: 'Rx', num: true, f: p => p.rxFrames },
  { t: 'Tx', num: true, f: p => p.txFrames },
  { t: 'Bad', num: true, f: p => p.rxErrors || '' },
];

const SESSION_COLS = [
  { t: 'Call', cls: 'call', f: s => s.call },
  { t: 'Via', f: s => s.via },
  { t: 'From', cls: 'muted', f: s => s.from },
  { t: 'Doing', f: s => s.remote ? `→ ${s.remote}` : s.state },
  { t: 'On for', f: s => dur(s.started) },
];

VIEWS.dashboard = async view => {
  const s = await get('/api/status');
  setStatus(s);
  const stat = (k, v, sub, accent) => h('div', { class: 'card stat' + (accent ? ' accent' : '') }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), h('div', { class: 's' }, sub));
  const stats = h('div', { class: 'stats' });
  const ports = h('div'), users = h('div'), nbs = h('div');
  const draw = st => {
    stats.replaceChildren(
      stat('Users on', st.sessions.length, `${st.circuits.length} NET/ROM circuit(s)`, true),
      stat('Nodes', st.nodes, `${st.neighbours.length} neighbour(s)`),
      stat('AX.25 links', st.links.length, `${st.ports.filter(p => p.up).length} of ${st.ports.length} ports up`),
      stat('NET/ROM packets', st.l3.in + st.l3.out, `${st.l3.fwd} forwarded`),
      stat('Up', dur(st.started), st.software));
    ports.replaceChildren(table(PORT_COLS, st.ports, () => go('ports'), 'No ports are running. Add one under Ports.'));
    users.replaceChildren(table(SESSION_COLS, st.sessions, () => go('sessions'), 'Nobody is on the node.'));
    nbs.replaceChildren(table([
      { t: 'Neighbour', cls: 'call', f: n => n.call }, { t: 'Port', f: n => n.port }, { t: 'Quality', num: true, f: n => `${n.quality}${n.locked ? ' !' : ''}` },
      { t: 'Nodes', num: true, f: n => n.dests }, { t: 'Link', f: n => n.link ? pill(n.link === 'connected', n.link, n.link) : h('span', { class: 'muted' }, '—') },
      { t: 'Heard', f: n => ago(n.lastHeard) },
    ], st.neighbours, () => go('nodes'), 'No NET/ROM neighbours yet: they appear when their NODES broadcasts arrive.'));
  };
  draw(s);
  S.live.status = draw;

  const log = h('div', { class: 'log compact' });
  const addLog = e => { log.prepend(logRow(e)); while (log.childNodes.length > 60) log.lastChild.remove(); };
  (await get('/api/logs')).slice(-40).forEach(addLog);
  S.live.log = addLog;

  view.replaceChildren(stats,
    card('Ports', ports, h('a', { onclick: () => go('ports') }, 'manage')),
    h('div', { class: 'grid g2' }, card('On the node', users), card('NET/ROM neighbours', nbs)),
    card('Activity', log, h('a', { onclick: () => go('log') }, 'full log')));
};

// ------------------------------------------------------------------ terminal

VIEWS.terminal = async view => {
  const term = h('pre', { class: 'term' });
  const history = [];
  let hi = 0;
  const input = h('input', { class: 'term-input', placeholder: 'Type a node command (? for the list, N for nodes, C <node> to connect) and press Enter', autocomplete: 'off', spellcheck: false,
    onkeydown: e => {
      if (e.key === 'Enter') { sendLine(input.value); input.value = ''; }
      else if (e.key === 'ArrowUp' && hi > 0) { input.value = history[--hi]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { input.value = hi < history.length - 1 ? history[++hi] : ''; if (hi >= history.length - 1) hi = history.length; e.preventDefault(); }
      else if (e.key === 't' && e.ctrlKey) { wsSend({ type: 'term', text: '\x14' }); e.preventDefault(); }
    } });
  const sendLine = v => {
    wsSend({ type: 'term', text: v });
    S.termBuf += v + '\n'; // the node does not echo; show what was typed
    show();
    if (v.trim()) { history.push(v); hi = history.length; }
  };
  input.addEventListener('paste', e => pasteLines(e, input, sendLine));
  const show = () => { term.textContent = S.termBuf; term.scrollTop = term.scrollHeight; };
  S.live.term = show;
  const open = () => { if (!S.termOpen) { S.termOpen = true; wsSend({ type: 'term-open' }); } };
  S.live.reopenTerm = open;
  S.live['term-closed'] = () => { S.termBuf += '\n*** session closed — press Reconnect\n'; show(); };
  actions(
    h('button', { class: 'btn', title: 'Drop the outgoing connection (Ctrl-T)', onclick: () => wsSend({ type: 'term', text: '\x14' }) }, 'Escape ^T'),
    h('button', { class: 'btn', onclick: () => { S.termBuf = ''; show(); } }, 'Clear'),
    h('button', { class: 'btn', onclick: () => { wsSend({ type: 'term-close' }); S.termOpen = false; setTimeout(open, 300); } }, 'Reconnect'));
  view.replaceChildren(h('div', { class: 'card console' }, term, input),
    h('div', { class: 'muted', style: { marginTop: '8px' } }, isSysop()
      ? `A node session as ${S.me.call}-15 with sysop rights, the same as telnet. Ctrl-T (or the Escape button) drops an outgoing connection.`
      : `Your own node session as ${S.me.call}, the same as telnet. Ctrl-T (or the Escape button) drops an outgoing connection.`));
  open();
  if (S.termConnect) { const c = `C ${S.termConnect}`; S.termConnect = null; wsSend({ type: 'term', text: c }); S.termBuf += c + '\n'; }
  show();
  input.focus();
};

/** Nodes page → Connect: open the Terminal and connect to that node. */
function connectTo(target) { S.termConnect = target; go('terminal'); }
const connectBtn = target => h('button', { class: 'btn small', title: `Open the Terminal and connect to ${target}`, onclick: e => { e.stopPropagation(); connectTo(target); } }, 'Connect');

// ------------------------------------------------------------------ nodes

VIEWS.nodes = async view => {
  const r = await get('/api/nodes');
  if (isSysop()) actions(h('button', { class: 'btn', onclick: guard(async () => { await api('POST', '/api/nodes/broadcast', {}); toast('NODES broadcast sent'); }) }, 'Broadcast NODES now'));
  let q = '';
  const box = h('div');
  const draw = () => box.replaceChildren(table([
    { t: 'Alias', cls: 'call', f: n => n.alias || '—' },
    { t: 'Node', cls: 'call', f: n => n.call },
    { t: 'Quality', num: true, f: n => n.quality },
    { t: 'Obs', num: true, f: n => n.obs },
    { t: 'Time', num: true, f: n => n.time === null || n.time === undefined ? '—' : `${n.time} ms / ${n.hops} hop${n.hops === 1 ? '' : 's'}` },
    { t: 'Via', f: n => n.via === n.call ? h('span', { class: 'muted' }, 'direct') : n.via },
    { t: 'Port', f: n => n.port },
    { t: 'Routes', num: true, f: n => n.routes },
    { t: '', f: n => connectBtn(n.alias || n.call) },
  ], r.nodes.filter(n => !q || `${n.alias} ${n.call}`.toLowerCase().includes(q)), null, 'No nodes yet. They are learned from neighbours’ NODES broadcasts.'));
  draw();
  view.replaceChildren(
    card(`Nodes (${r.nodes.length})`, box, h('input', { placeholder: 'Filter', oninput: e => { q = e.target.value.toLowerCase(); draw(); } })),
    card('Neighbours (routes)', table([
      { t: 'Port', f: n => n.port }, { t: 'Neighbour', cls: 'call', f: n => n.call },
      { t: 'Quality', num: true, f: n => `${n.quality}${n.locked ? ' (fixed)' : ''}` }, { t: 'Nodes', num: true, f: n => n.dests },
      { t: 'INP3', f: n => n.inp3 ? `yes${n.rtt !== null ? `, RTT ${n.rtt} ms` : ''}` : '—' },
      { t: 'Link', f: n => n.link || '—' }, { t: 'Last NODES', f: n => ago(n.lastHeard) }, { t: '', f: n => connectBtn(`${n.port} ${n.call}`) },
    ], r.routes, null, 'No neighbours yet.')));
};

// ------------------------------------------------------------------ heard

VIEWS.heard = async view => {
  const rows = await get('/api/heard');
  let port = '';
  const ports = [...new Set(rows.map(r => r.port))];
  const box = h('div');
  const draw = () => box.replaceChildren(table([
    { t: 'Call', cls: 'call', f: x => x.call },
    { t: 'Port', f: x => x.port },
    { t: 'Last', f: x => `${utcDate(x.last)} (${ago(x.last)})` },
    { t: 'First', cls: 'muted', f: x => utcDate(x.first) },
    { t: 'Frames', num: true, f: x => x.frames },
    { t: 'To', f: x => x.dest },
    { t: 'Via', cls: 'muted', f: x => x.via },
    { t: '', f: x => x.kind === 'node' ? h('span', { class: 'pill ok' }, 'node') : '' },
  ], rows.filter(x => !port || x.port === port), null, 'Nothing heard yet.'));
  draw();
  actions(h('select', { onchange: e => { port = e.target.value; draw(); } }, h('option', { value: '' }, 'All ports'), ports.map(p => h('option', { value: p }, p))));
  view.replaceChildren(card(`Heard (${rows.length})`, box));
};

// ------------------------------------------------------------------ APRS

const SVGNS = 'http://www.w3.org/2000/svg';
/** Make an SVG element. */
function svgEl(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  for (const k of kids) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}

/** stations around the node: distance and bearing from the node's locator, the farthest at the edge */
function aprsPlot(rows) {
  const pts = rows.filter(r => r.km !== null && r.bearing !== null);
  const W = 360, R = 160, c = W / 2;
  const far = Math.max(5, ...pts.map(r => r.km));
  const step = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000].find(x => x * 2 >= far / 2) || 5000;
  const max = Math.ceil(far / step) * step;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${W}`, class: 'aprs-plot', role: 'img' });
  for (let k = step; k <= max; k += step) {
    const r = k / max * R;
    svg.append(svgEl('circle', { cx: c, cy: c, r, fill: 'none', stroke: 'var(--line)' }), svgEl('text', { x: c + 3, y: c - r - 2, 'font-size': 10, fill: 'var(--muted)' }, `${k} km`));
  }
  for (const r of pts) {
    const t = r.bearing * Math.PI / 180, d = r.km / max * R;
    const x = c + d * Math.sin(t), y = c - d * Math.cos(t);
    svg.append(svgEl('circle', { cx: x, cy: y, r: 4, fill: r.via === 'APRS-IS' ? 'var(--muted)' : 'var(--accent)' }, svgEl('title', {}, `${r.call} ${r.km} km ${r.bearing}° · ${r.comment}`)),
      svgEl('text', { x: x + 6, y: y + 3, 'font-size': 10, fill: 'var(--text)' }, r.call));
  }
  svg.append(svgEl('circle', { cx: c, cy: c, r: 5, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2 }));
  return h('div', { style: { maxWidth: '480px', margin: '0 auto' } }, svg);
}

VIEWS.aprs = async view => {
  const data = await get('/api/aprs');
  const st = data.status;
  let via = '';
  const box = h('div');
  const draw = () => {
    const rows = data.positions.filter(r => !via || r.via === via);
    box.replaceChildren(rows.length ? aprsPlot(rows) : null, table([
      { t: 'Call', cls: 'call', f: r => r.call },
      { t: 'Symbol', cls: 'mono', f: r => r.symbol },
      { t: 'Locator', cls: 'mono', f: r => r.locator },
      { t: 'Lat / lon', cls: 'mono muted', f: r => `${r.lat.toFixed(4)} ${r.lon.toFixed(4)}` },
      { t: 'km', num: true, f: r => r.km ?? '' },
      { t: 'Bearing', num: true, f: r => r.bearing === null ? '' : `${r.bearing}°` },
      { t: 'Comment', f: r => r.from ? `${r.comment} (object from ${r.from})` : r.comment },
      { t: 'Heard on', f: r => r.via },
      { t: 'Path', cls: 'muted', f: r => r.path },
      { t: 'Last', f: r => ago(r.last) },
      { t: 'Count', num: true, f: r => r.count },
    ], rows, null, st.enabled ? 'No positions heard yet.' : 'APRS is off. The sysop switches it on below.'));
  };
  draw();
  const vias = [...new Set(data.positions.map(r => r.via))];
  actions(h('select', { onchange: e => { via = e.target.value; draw(); } }, h('option', { value: '' }, 'Everywhere'), vias.map(v => h('option', { value: v }, v))));
  const ig = st.igate;
  const statusCard = card('APRS', h('div', { class: 'card-body' }, h('div', { class: 'kv' },
    h('b', {}, 'State'), h('span', {}, st.enabled ? `on as ${st.call}` : 'off'),
    h('b', {}, 'iGate'), h('span', {}, ig.enabled ? `${ig.state}${ig.server ? ' · ' + ig.server : ''}${ig.detail ? ' · ' + ig.detail : ''}` : 'off'),
    h('b', {}, 'Ports'), h('span', {}, st.ports.map(p => `${p.name}${p.up ? '' : ' (down)'}: digi ${p.digi}${p.igate ? ', RF→IS' : ''}${p.isToRf ? ', IS→RF' : ''}`).join(' · ') || 'none'),
    h('b', {}, 'Counts'), h('span', {}, `heard ${st.counts.heard} · digipeated ${st.counts.digipeated} · RF→IS ${st.counts.rfToIs} · IS→RF ${st.counts.isToRf} · from IS ${st.counts.fromIs} · beacons ${st.counts.beacons}`))),
    isSysop() && st.enabled ? h('button', { class: 'btn small', onclick: guard(async () => { await api('POST', '/api/aprs/beacon', {}); toast('Beacons sent'); }) }, 'Beacon now') : null);
  const parts = [statusCard, card(`Positions heard (${data.positions.length})`, box)];
  if (isSysop()) parts.push(await aprsSettings());
  view.replaceChildren(...parts);
};

/** The APRS settings, filled in and saved as part of the whole settings. */
async function aprsSettings() {
  const cfg = await get('/api/config');
  const a = cfg.aprs;
  const radioPorts = cfg.ports.filter(p => ['axudp', 'kiss-tcp', 'sixpack'].includes(p.kind)).map(p => p.name);
  for (const n of radioPorts) if (!a.ports.some(p => p.name === n)) a.ports.push({ name: n, digi: 'off', maxHops: 2, igate: false, isToRf: false, _new: true });
  const portsBox = h('div'), beaconsBox = h('div');
  const sec = (title, ...kids) => h('div', { class: 'card-body form-grid', style: { borderTop: '1px solid var(--line)' } }, h('b', { class: 'full' }, title), ...kids);
  /** The APRS choices of each port. */
  const drawPorts = () => portsBox.replaceChildren(...a.ports.filter(p => radioPorts.includes(p.name)).map(p => sec(`Port ${p.name}`,
    field(p, 'digi', 'Digipeater', 'select', [['off', 'Off'], ['fillin', 'Fill-in (WIDE1-1 and its own call)'], ['wide', 'Wide (WIDE1-1 and WIDEn-N)']]),
    field(p, 'maxHops', 'Largest WIDEn-N repeated (wide)', 'number'),
    field(p, 'igate', 'iGate what is heard here to APRS-IS', 'check'),
    field(p, 'isToRf', 'Send APRS-IS messages for local stations here', 'check'))));
  const newBeacon = () => ({ enabled: true, kind: 'station', name: '', lat: null, lon: null, symbol: '/#', comment: 'URONode-NG', everyMin: 30, ports: radioPorts.slice(0, 1), path: 'WIDE2-1', toIs: true });
  /** The beacons with their fields. */
  const drawBeacons = () => beaconsBox.replaceChildren(...a.beacons.map((b, i) => sec(`Beacon ${i + 1}`,
    field(b, 'enabled', 'On', 'check'), field(b, 'kind', 'What', 'select', [['station', 'This station'], ['object', 'An object (repeater, net, event)']]),
    field(b, 'name', 'Object name (up to 9 characters)'), field(b, 'symbol', 'Symbol (table + code: /# digi, I& iGate, /r repeater)'),
    h('label', {}, 'Latitude (decimal, empty = node locator)', h('input', { value: b.lat ?? '', oninput: e => { b.lat = e.target.value.trim() === '' ? null : Number(e.target.value); } })),
    h('label', {}, 'Longitude (decimal, west negative)', h('input', { value: b.lon ?? '', oninput: e => { b.lon = e.target.value.trim() === '' ? null : Number(e.target.value); } })),
    field(b, 'comment', 'Comment'), field(b, 'everyMin', 'Every (minutes, at least 10 on RF please)', 'number'),
    field(b, 'ports', 'RF ports (names)', 'list'), field(b, 'path', 'RF path (e.g. WIDE2-1, empty = direct)'),
    field(b, 'toIs', 'Also to APRS-IS', 'check'),
    h('div', {}, h('button', { class: 'btn small danger', onclick: () => { a.beacons.splice(i, 1); drawBeacons(); } }, 'Remove beacon')))),
    h('div', { class: 'card-body' }, h('button', { class: 'btn small', onclick: () => { a.beacons.push(newBeacon()); drawBeacons(); } }, '+ Add beacon')));
  drawPorts(); drawBeacons();
  return card('APRS settings', h('div', {},
    h('div', { class: 'card-body form-grid' },
      field(a, 'enabled', 'APRS on', 'check'), field(a, 'call', 'APRS call (empty = the node call)'),
      field(a, 'dupeSec', 'Seconds a packet counts as a duplicate', 'number'),
      field(a.positions, 'fromIs', 'Also list positions APRS-IS sends (needs a filter)', 'check'), field(a.positions, 'keepHours', 'Keep positions (hours)', 'number'),
      h('div', { class: 'muted full' }, 'The digipeater follows the New-N rules: WIDE1-1 (fill-in) and WIDEn-N up to the number set, traced (the node call is put in the path), the same packet never twice in the duplicate time. APRS runs on KISS and AXUDP ports.')),
    portsBox,
    sec('iGate (APRS-IS)',
      field(a.igate, 'enabled', 'Connect to APRS-IS', 'check'), field(a.igate, 'server', 'Server (rotate.aprs2.net, noam.aprs2.net, euro.aprs2.net …)'),
      field(a.igate, 'port', 'Port (14580)', 'number'), field(a.igate, 'passcode', 'Passcode for the APRS call', 'password'),
      field(a.igate, 'filter', 'Server filter (e.g. r/45.0/-123.0/50; empty = messages for local stations only)'),
      field(a.igate, 'isToRfPath', 'Path for messages sent to RF'), field(a.igate, 'localMin', 'A station is local if heard on RF in the last (minutes)', 'number'),
      h('div', { class: 'muted full' }, 'Without a right passcode the node logs in receive only and sends nothing to APRS-IS. Packets with TCPIP, TCPXX, NOGATE or RFONLY in the path are not gated, nor generic queries. Messages from APRS-IS go to RF only for stations heard on RF lately (and not when the sender is on RF too), at most 6 a minute.')),
    beaconsBox,
    h('div', { class: 'card-body actions' }, h('button', { class: 'btn primary', onclick: guard(async () => {
      a.call = String(a.call || '').trim().toUpperCase();
      a.ports = a.ports.filter(p => !p._new || p.digi !== 'off' || p.igate || p.isToRf).map(({ _new, ...p }) => ({ ...p, maxHops: Number(p.maxHops) || 2 }));
      for (const b of a.beacons) if (b.kind === 'object' && !String(b.name || '').trim()) throw new Error('An object beacon needs a name.');
      await saveConfig(cfg);
      render();
    }) }, 'Save APRS settings'))));
}

// ------------------------------------------------------------------ sessions

VIEWS.sessions = async view => {
  const users = h('div'), links = h('div'), circ = h('div'), rose = h('div');
  const draw = st => {
    users.replaceChildren(table([...SESSION_COLS, { t: '', f: s => h('span', { class: 'actions' },
      h('button', { class: 'btn small', onclick: guard(async e => { e.stopPropagation(); const t = prompt(`Message to ${s.call}:`); if (t) { await api('POST', `/api/sessions/${s.channel}/message`, { text: t }); toast('Sent'); } }) }, 'Message'),
      h('button', { class: 'btn small danger', onclick: guard(async e => { e.stopPropagation(); if (confirm(`Disconnect ${s.call}?`)) await api('POST', `/api/sessions/${s.channel}/disconnect`, {}); }) }, 'Disconnect')) }],
    st.sessions, null, 'Nobody is on the node.'));
    links.replaceChildren(table([
      { t: 'Port', f: l => l.port }, { t: 'Local', cls: 'call', f: l => l.local }, { t: 'Remote', cls: 'call', f: l => l.remote }, { t: 'Via', f: l => l.via },
      { t: 'State', f: l => pill(l.state === 'connected', l.state, l.state) }, { t: 'Use', f: l => l.owner }, { t: 'In', f: l => l.outgoing ? 'out' : 'in' },
      { t: 'V(S) V(R) V(A)', cls: 'mono', f: l => `${l.vs} ${l.vr} ${l.va}` }, { t: 'Queued', num: true, f: l => l.queued }, { t: 'Up', f: l => dur(l.started) },
      { t: '', f: l => h('button', { class: 'btn small danger', onclick: guard(async () => { if (confirm(`Drop the link ${l.local} ⇄ ${l.remote}?`)) await api('POST', `/api/links/${encodeURIComponent(l.key)}/disconnect`, {}); }) }, 'Drop') },
    ], st.links, null, 'No AX.25 links up.'));
    circ.replaceChildren(table([
      { t: 'Index', num: true, f: c => c.idx }, { t: 'User', cls: 'call', f: c => c.user }, { t: 'Their node', f: c => c.userNode },
      { t: 'Far node', cls: 'call', f: c => c.remoteNode }, { t: 'State', f: c => pill(c.state === 'connected', c.state, c.state) },
      { t: 'Direction', f: c => c.outgoing ? 'out' : 'in' }, { t: 'Window', num: true, f: c => c.window }, { t: 'Up', f: c => dur(c.started) },
    ], st.circuits, null, 'No NET/ROM circuits.'));
    rose.replaceChildren(...(st.rose?.running ? [card('ROSE calls', roseCalls(st.rose))] : []));
  };
  draw(await get('/api/status'));
  S.live.status = draw;
  view.replaceChildren(card('Users on the node', users), card('AX.25 links', links), card('NET/ROM circuits', circ), rose);
};

// ------------------------------------------------------------------ monitor

// ------------------------------------------------------------------ stats (stats.js draws the page)

VIEWS.stats = view => statsPage(view, (s, per) => {
  const t = s.totals, b = s.buckets;
  const kinds = s.loginsByKind.map(k => `${statsN(k.n)} ${k.k}`).join(', ') || 'none';
  return [
    h('div', { class: 'stats' },
      statsTile('Logins', t.logins, kinds, true),
      statsTile('Users', t.users, 'different calls logged in'),
      statsTile('NET/ROM circuits', t.circuits, `with ${statsN(t.nodes)} node${t.nodes === 1 ? '' : 's'}`),
      statsTile('Frames in', t.rx, `${statsN(Math.round(t.rx / b.length))} per ${per} on average`),
      statsTile('Frames out', t.tx, 'sent on all ports'),
      statsTile('Stations heard', t.heard, 'different calls heard'),
      statsTile('Nodes known', t.known, t.knownAvg ? `${statsN(t.knownAvg)} on average in this period` : 'in the NET/ROM table now')),
    card(`Logins per ${per}`, statsBars(s, i => b[i].logins, i => `${statsN(b[i].logins)} logins by ${statsN(b[i].users)} users`)),
    card(`NET/ROM circuits per ${per}`, statsBars(s, i => b[i].circuits, i => `${statsN(b[i].circuits)} circuits`, ['var(--bull)'])),
    card(`Frames per ${per}`, statsBars(s, i => [b[i].rx, b[i].tx], i => `${statsN(b[i].rx)} in, ${statsN(b[i].tx)} out`), statsKey('in', 'out')),
    h('div', { class: 'grid g2' },
      card('Logins by how they came in', statsRank(s.loginsByKind)),
      card('Logins by radio / AXUDP port', statsRank(s.loginsByPort))),
    h('div', { class: 'grid g2' },
      card('Frames by port', statsRank(s.ports, x => x.k, x => `${x.kind ? x.kind + ': ' : ''}${statsN(x.rx)} in, ${statsN(x.tx)} out`)),
      card('NET/ROM circuits by node', statsRank(s.circuitNodes, x => x.k, x => x.secs >= 1 ? statsSecs(x.secs) + ' up' : ''))),
    h('div', { class: 'grid g2' },
      card('Nodes per NET/ROM partner (now)', statsRank(s.partners, x => x.k,
        x => `${x.port ? x.port + ': ' : ''}best route to ${statsN(x.best)}${x.avg ? `, ${statsN(x.avg)} on average` : ''}`, x => x.now)),
      card(`Nodes known per ${per} (average)`, statsBars(s, i => b[i].known, i => `${statsN(b[i].known)} nodes on average`, ['var(--bull)']))),
    h('div', { class: 'grid g2' },
      card('Most heard (frames)', statsRank(s.heard)),
      statsUsersCard(s)),
    statsSource(s, 'logins, circuits and frame counts')];
});

VIEWS.monitor = async view => {
  const box = h('div', { class: 'log mono' });
  let paused = false, port = '', q = '';
  const line = e => {
    const d = new Date(e.ts);
    return h('div', { class: 'row' }, h('span', { class: 'muted' }, `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`),
      h('span', { class: `lv lv-${e.dir === 'tx' ? 'warn' : 'info'}` }, `${e.port} ${e.dir}`), h('span', {}, e.text, e.info ? h('div', { class: 'msg-text' }, e.info) : null));
  };
  const ok = e => (!port || e.port === port) && (!q || `${e.text} ${e.info}`.toLowerCase().includes(q));
  const draw = () => box.replaceChildren(...S.mon.filter(ok).slice(-400).reverse().map(line));
  S.monOn = true;
  wsSend({ type: 'monitor', on: true });
  S.live.monitor = e => { if (paused || !ok(e)) return; box.prepend(line(e)); while (box.childNodes.length > 400) box.lastChild.remove(); };
  const pauseBtn = h('button', { class: 'btn', onclick: () => { paused = !paused; pauseBtn.textContent = paused ? 'Resume' : 'Pause'; if (!paused) draw(); } }, 'Pause');
  actions(
    h('select', { onchange: e => { port = e.target.value; draw(); } }, h('option', { value: '' }, 'All ports'), (S.status?.ports || []).map(p => h('option', { value: p.name }, p.name))),
    h('input', { placeholder: 'Filter (call, text)', oninput: e => { q = e.target.value.toLowerCase(); draw(); } }),
    pauseBtn, h('button', { class: 'btn', onclick: () => { S.mon = []; draw(); } }, 'Clear'));
  draw();
  view.replaceChildren(card('Frames sent and received (live while this page is open)', box));
};

// ------------------------------------------------------------------ forms

function getPath(o, p) { return p.split('.').reduce((a, k) => (a == null ? a : a[k]), o); }
function setPath(o, p, v) { const ks = p.split('.'); const last = ks.pop(); const t = ks.reduce((a, k) => (a[k] ??= {}), o); t[last] = v; }

/** One form field tied to a value in the settings: `path` may go deeper ("perms.rf"), `kind` is the type of field. */
function field(obj, path, label, kind = 'text', options = null, cls = '') {
  const v = getPath(obj, path);
  let input;
  if (kind === 'check') {
    input = h('input', { type: 'checkbox', checked: !!v, onchange: e => setPath(obj, path, e.target.checked) });
    return h('label', { class: 'check ' + cls }, input, label);
  }
  if (kind === 'select') input = h('select', { onchange: e => setPath(obj, path, e.target.value) }, options.map(([k, t]) => h('option', { value: k, selected: String(v) === String(k) }, t)));
  else if (kind === 'textarea') input = h('textarea', { rows: 4, value: v ?? '', oninput: e => setPath(obj, path, e.target.value) });
  else if (kind === 'list') input = h('input', { value: (v || []).join(' '), oninput: e => setPath(obj, path, e.target.value.split(/[\s,]+/).filter(Boolean)) });
  else input = h('input', { type: kind, value: v ?? '', oninput: e => setPath(obj, path, kind === 'number' ? Number(e.target.value) : e.target.value) });
  return h('label', { class: cls }, label, input);
}

/** What a port tells its neighbours in NODES broadcasts: nothing, only this node and its application calls, or every node it knows. */
function nodesField(p) {
  const now = !p.nodesBroadcast ? 'off' : p.nodesOwnOnly ? 'own' : 'full';
  return h('label', {}, 'Send NODES broadcasts', h('select', { onchange: e => { p.nodesBroadcast = e.target.value !== 'off'; p.nodesOwnOnly = e.target.value === 'own'; } },
    [['off', 'Off (neighbours do not see this node)'], ['own', 'Only my own nodes (node, BBS, cluster, chat): best on radio'], ['full', 'Full list (every node known here)']]
      .map(([k, t]) => h('option', { value: k, selected: k === now }, t))));
}

/** Save the whole settings. The server restarts the ports, which ends the links on them. */
async function saveConfig(cfg) {
  const r = await api('POST', '/api/config', cfg);
  toast(r.needRestart ? 'Saved. Restart the node for callsign, alias, telnet or web changes.' : 'Saved; ports restarted.');
  return r;
}

// ------------------------------------------------------------------ ports

const KIND_NAME = { axudp: 'AXUDP', 'kiss-tcp': 'KISS-TCP', sixpack: '6PACK', vara: 'VARA', ardop: 'ARDOP', pk232: 'Pactor (PK-232)' };
/** session modems (VARA, ARDOP): no AX.25 or NET/ROM settings of their own */
const isModem = p => p.kind === 'vara' || p.kind === 'ardop' || p.kind === 'pk232';
/** A new port of a kind with sensible values. */
const newPort = kind => kind === 'pk232'
  ? { name: 'pactor', enabled: true, kind, description: 'HF Pactor I (PK-232)', host: '127.0.0.1', tcpPort: 8232, pactorCall: '', radio: '', pttKind: 'none', paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: false, digipeat: false, beacon: '', beaconMin: 0 }
  : kind === 'ardop'
  ? { name: 'ardop', enabled: true, kind, description: 'HF ARDOP', host: '127.0.0.1', tcpPort: 8515, dataPort: 0, bandwidth: 500, arqRepeats: 10, arqTimeout: 120, radio: '', pttKind: 'none', pttHost: '', pttPort: 0, pttMaxSec: 60, paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: false, digipeat: false, beacon: '', beaconMin: 0 }
  : kind === 'freedata'
  ? { name: 'freedata', enabled: true, kind: 'vara', description: 'HF FreeDATA', host: '127.0.0.1', tcpPort: 9000, dataPort: 0, varaMode: 'freedata', radio: '', pttKind: 'none', pttHost: '', pttPort: 0, pttMaxSec: 60, paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: true, digipeat: false, beacon: '', beaconMin: 0 }
  : kind === 'vara'
  ? { name: 'vara', enabled: true, kind, description: '2 m VARA FM', host: '127.0.0.1', tcpPort: 8300, dataPort: 0, varaMode: 'fm', bandwidth: 2300, radio: '', pttKind: 'none', pttHost: '', pttPort: 0, pttMaxSec: 60, paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 0, nodesBroadcast: false, users: true, digipeat: false, beacon: '', beaconMin: 0 }
  : kind === 'sixpack'
  ? { name: 'sixp', enabled: true, kind, description: '2 m 1200 bd (6PACK TNC)', host: '127.0.0.1', tcpPort: 4001, txDelay: 250, persist: 63, slotTime: 100, paclen: 128, maxframe: 2, frack: 4, retries: 10, quality: 192, nodesBroadcast: true, users: true, digipeat: true, beacon: '$A:$C node', beaconMin: 20 }
  : kind === 'axudp'
  ? { name: 'udp', enabled: true, kind, description: 'AXUDP internet links', udpPort: 10093, udpBind: '0.0.0.0', peers: [], paclen: 236, maxframe: 4, frack: 7, retries: 10, quality: 192, nodesBroadcast: true, users: true, digipeat: false, beacon: '', beaconMin: 0 }
  : { name: 'vhf', enabled: true, kind, description: '2 m 1200 bd', host: '127.0.0.1', tcpPort: 8001, channel: 0, paclen: 128, maxframe: 2, frack: 4, retries: 10, quality: 192, nodesBroadcast: true, users: true, digipeat: true, beacon: '$A:$C node', beaconMin: 20 };

VIEWS.ports = async view => {
  const cfg = await get('/api/config');
  const st = await get('/api/status');
  const live = Object.fromEntries(st.ports.map(p => [p.name, p]));
  varaBoxes.clear();
  // VARA activity updates live; nothing else on the page is redrawn (an open editor stays as it is)
  S.live.status = s => { for (const p of s.ports || []) { const el = varaBoxes.get(p.name); if (el && el.isConnected) drawVara(el, p); } };
  actions(
    h('button', { class: 'btn', onclick: () => editPort(cfg, cfg.ports.push(newPort('axudp')) - 1, true) }, '+ AXUDP port'),
    h('button', { class: 'btn', onclick: () => editPort(cfg, cfg.ports.push(newPort('kiss-tcp')) - 1, true) }, '+ Radio (KISS) port'),
    h('button', { class: 'btn', onclick: () => editPort(cfg, cfg.ports.push(newPort('sixpack')) - 1, true) }, '+ 6PACK port'),
    h('button', { class: 'btn', onclick: () => editPort(cfg, cfg.ports.push(newPort('vara')) - 1, true) }, '+ VARA port'),
    h('button', { class: 'btn', onclick: () => editPort(cfg, cfg.ports.push(newPort('ardop')) - 1, true) }, '+ ARDOP port'),
    h('button', { class: 'btn', onclick: () => editPort(cfg, cfg.ports.push(newPort('freedata')) - 1, true) }, '+ FreeDATA port'),
    h('button', { class: 'btn', onclick: () => editPort(cfg, cfg.ports.push(newPort('pk232')) - 1, true) }, '+ Pactor (PK-232) port'));
  view.replaceChildren(
    ...cfg.ports.map((p, i) => card(`${p.name} · ${p.varaMode === 'freedata' ? 'FreeDATA' : KIND_NAME[p.kind] || p.kind}`, h('div', { class: 'card-body' },
      h('div', { class: 'kv' },
        h('b', {}, 'State'), h('span', {}, live[p.name] ? pill(live[p.name].up, 'up', 'down') : pill(false, '', 'off', false)),
        h('b', {}, 'Description'), h('span', {}, p.description),
        h('b', {}, p.kind === 'axudp' ? 'UDP' : isModem(p) ? KIND_NAME[p.kind] : 'TNC'), h('span', {}, p.kind === 'axudp' ? `${p.udpBind}:${p.udpPort}`
          : p.kind === 'pk232' ? `PK-232 through the relay at ${p.host}:${p.tcpPort}${live[p.name]?.detail ? ' · ' + live[p.name].detail.split(' · ').slice(1).join(' · ') : ''}`
          : p.kind === 'ardop' ? `ardopcf ${p.bandwidth || 500} Hz at ${p.host}:${p.tcpPort}/${p.dataPort || p.tcpPort + 1}${live[p.name]?.detail ? ' · ' + live[p.name].detail.split(' · ').slice(1).join(' · ') : ''}`
          : p.kind === 'vara' ? `${p.varaMode === 'mercury' ? 'Mercury' : p.varaMode === 'data2g' ? 'Data2G' : p.varaMode === 'freedata' ? 'FreeDATA' : 'VARA ' + String(p.varaMode || 'fm').toUpperCase()} at ${p.host}:${p.tcpPort}/${p.dataPort || p.tcpPort + 1}${live[p.name]?.detail ? ' · ' + live[p.name].detail.split(' · ').slice(1).join(' · ') : ''}`
          : p.kind === 'sixpack' ? `6PACK TNC through ${p.host}:${p.tcpPort}`
          : `${p.host}:${p.tcpPort} channel ${p.channel}`),
        p.radio ? [h('b', {}, 'Radio'), h('span', {}, `${p.radio} (shared with ${cfg.ports.filter(o => o !== p && o.radio === p.radio).map(o => o.name).join(', ') || 'no other port'})`,
          !isModem(p) && live[p.name]?.held ? [' ', pill(false, '', `${live[p.name].held}: not sending`, false)] : null)] : null,
        h('b', {}, 'NET/ROM'), h('span', {}, p.quality ? `quality ${p.quality}${p.nodesBroadcast ? p.nodesOwnOnly ? ', broadcasts only its own nodes' : ', broadcasts NODES' : ''}${p.inp3 ? ', INP3' : ''}` : 'off'),
        h('b', {}, 'Users'), h('span', {}, p.users ? 'may connect in' : 'node links only'),
        live[p.name] ? [h('b', {}, 'Frames'), h('span', {}, `${live[p.name].rxFrames} in, ${live[p.name].txFrames} out, ${live[p.name].rxErrors} bad`)] : null),
      p.kind === 'axudp' ? h('div', { style: { marginTop: '12px' } }, table([
        { t: 'Peer', cls: 'call', f: x => x.call }, { t: 'Host', f: x => x.host || h('span', { class: 'muted' }, 'dynamic') }, { t: 'UDP', num: true, f: x => x.port },
        { t: 'Address', cls: 'muted', f: x => x.ip }, { t: 'Last frame', f: x => ago(x.lastRx) }, { t: '', f: x => x.enabled ? '' : 'off' },
      ], live[p.name]?.peers || (p.peers || []).map(x => ({ ...x, ip: '', lastRx: 0 })), null, 'No peers yet: add the nodes you link with.')) : null,
      isModem(p) ? varaBox(p.name, live[p.name]) : null),
    h('span', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => editPort(cfg, i) }, 'Edit')))),
    ...(cfg.ports.length ? [] : [h('div', { class: 'card card-body empty' }, 'No ports. Add an AXUDP port to link with other nodes over the internet, or a KISS port for a radio.')]),
    h('div', { class: 'muted' }, 'AXUDP is the same as BPQ32 / LinBPQ "AXIP" with UDP, Xrouter and JNOS AXUDP: each side lists the other’s call, address and UDP port. Open the UDP port in the router / firewall. AXIP over raw IP (protocol 93) is not supported; use UDP.'));
};

/** A VARA port's live view: channel busy or clear, link quality, and what VARA has reported. */
const varaBoxes = new Map();
/** The live box of a modem port; remembered so that only this box is redrawn. */
function varaBox(name, st) {
  const el = h('div', { style: { marginTop: '12px' } });
  varaBoxes.set(name, el);
  drawVara(el, st);
  return el;
}
/** Fill the live box: the channel, the link and what the modem reported. */
function drawVara(el, st) {
  const v = st?.vara;
  if (!v) { el.replaceChildren(h('div', { class: 'muted' }, st ? 'The modem is not connected.' : 'Port off.')); return; }
  const t = ts => { const d = new Date(ts); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`; };
  el.replaceChildren(
    h('div', { class: 'kv' },
      h('b', {}, 'Channel'), h('span', {}, v.keyed ? pill(false, '', 'transmitting', false) : v.heldBy ? pill(false, '', v.held || `radio in use by ${v.heldBy}`, false) : v.busy ? pill(false, '', `signal heard (${Math.max(0, Math.round((Date.now() - v.busySince) / 1000))} s)`, false) : pill(true, 'clear')),
      v.sn ? [h('b', {}, 'S/N'), h('span', {}, `${v.sn} dB`)] : null,
      v.bitrate ? [h('b', {}, st.kind === 'vara' ? 'Speed' : 'State'), h('span', {}, v.bitrate)] : null),
    h('div', { class: 'card-head', style: { padding: '10px 0 4px' } }, 'Activity (UTC, newest first)'),
    v.activity.length
      ? h('div', { class: 'mono', style: { maxHeight: '260px', overflow: 'auto', fontSize: '12px' } },
          v.activity.slice().reverse().map(a => h('div', {}, h('span', { class: 'muted' }, t(a.ts) + '  '), a.what)))
      : h('div', { class: 'muted' }, st.kind === 'pk232' ? 'Nothing yet. The PK-232 reports calls in and out, connects and disconnects.' : st.kind === 'ardop' ? 'Nothing heard yet. ARDOP reports signals on the frequency, station IDs and pings it decodes, and stations calling the node (while "Stations may connect in" is on).' : 'Nothing heard yet. VARA reports signals on the frequency, VARA CQs it decodes, and stations calling the node (while "Stations may connect in" is on).'));
}

/** The form of one port. It works on a copy; nothing changes before Save. */
function editPort(cfg, idx, isNew = false) {
  const p = JSON.parse(JSON.stringify(cfg.ports[idx]));
  p.peers ??= [];
  const sec = (title, ...kids) => h('div', { class: 'card' }, h('div', { class: 'card-head' }, title), h('div', { class: 'card-body form-grid' }, ...kids));
  const peersBox = h('div');
  /** The AXUDP partners with their fields. */
  const drawPeers = () => peersBox.replaceChildren(
    ...p.peers.map((x, i) => h('div', { class: 'card-body form-grid', style: { borderTop: '1px solid var(--line)' } },
      field(x, 'call', 'Peer node call (e.g. W7XYZ-2)'), field(x, 'host', 'Host name or IP (empty = learn it from their frames)'),
      field(x, 'port', 'Their UDP port', 'number'), field(x, 'quality', 'Fixed NET/ROM quality (0 = from the port)', 'number'),
      field(x, 'broadcast', 'Send NODES / beacons to it', 'check'), field(x, 'enabled', 'Enabled', 'check'),
      h('div', {}, h('button', { class: 'btn small danger', onclick: () => { p.peers.splice(i, 1); drawPeers(); } }, 'Remove peer')))),
    h('div', { class: 'card-body' }, h('button', { class: 'btn small', onclick: () => { p.peers.push({ call: '', host: '', port: 10093, broadcast: true, enabled: true, quality: 0 }); drawPeers(); } }, '+ Add peer')));
  drawPeers();
  openDrawer(drawerHead(isNew ? 'New port' : `Port ${p.name}`),
    sec('Port', field(p, 'name', 'Name (used in "C <port> <call>")'), field(p, 'description', 'Description'), field(p, 'enabled', 'Enabled', 'check'),
      p.kind === 'axudp'
        ? [field(p, 'udpBind', 'Listen on'), field(p, 'udpPort', 'UDP port', 'number')]
        : p.kind === 'vara'
        ? [field(p, 'varaMode', 'VARA program', 'select', [['fm', 'VARA FM (VHF/UHF)'], ['hf', 'VARA HF'], ['sat', 'VARA SAT (QO-100)'], ['mercury', 'Mercury (free HF modem, talks VARA; only to other Mercury stations)'], ['data2g', 'Data2G (free HF modem, talks VARA; only to other Data2G stations)'], ['freedata', 'FreeDATA (free HF modem, its socket interface; only to other FreeDATA stations)']]),
          field(p, 'host', p.varaMode === 'freedata' ? 'Computer running FreeDATA' : 'Computer running VARA'), field(p, 'tcpPort', p.varaMode === 'freedata' ? 'FreeDATA socket interface command port (9000)' : 'VARA command port (8300)', 'number'), field(p, 'dataPort', 'VARA data port (0 = command port + 1)', 'number'),
          p.varaMode === 'hf' || p.varaMode === 'mercury' || p.varaMode === 'data2g' ? field(p, 'bandwidth', 'HF bandwidth', 'select', [[500, '500 Hz narrow'], [2300, '2300 Hz standard'], [2750, '2750 Hz tactical']]) : null,
          field(p, 'users', 'Stations may connect in on this port', 'check'),
          field(p, 'pttKind', 'Who keys the radio', 'select', [['none', 'VARA itself or the radio’s VOX (VARA FM, RA-Board)'], ['hrd', 'HRD Rig Control (port 7809)'], ['rigctld', 'Hamlib rigctld (port 4532)']]),
          field(p, 'pttHost', 'Computer running HRD / rigctld (empty = the VARA computer)'), field(p, 'pttPort', 'Its port (0 = 7809 HRD, 4532 rigctld)', 'number'),
          field(p, 'pttMaxSec', 'Unkey after (seconds keyed, safety)', 'number'),
          field(p, 'radio', 'Radio (ports with the same name share it)'),
          h('div', { class: 'muted full' }, 'VARA carries one session at a time. VARA FM keys the radio itself (CAT / PTT in VARA); VARA HF cannot, so it tells the node PTT ON / OFF and the node keys the radio through HRD or rigctld on the radio’s computer. Users call out with "C ', p.name, ' <call>", on VARA FM also "via <digi> [<digi>]". Stations calling the node call or an application call get the node prompt or that program. Mercury (Rhizomatica’s free modem) uses the same interface: run it on another port than VARA (mercury.exe -p 8400) and key the radio with its own -P option or through HRD / rigctld here. Data2G likewise: give it its own command port (--command-port 8500, data on 8501) and let it key the radio (Hamlib, RTS/DTR, CM108 or VOX), or through HRD / rigctld here. FreeDATA: turn on its socket interface (FreeDATA settings → Socket interface, command port 9000, data 9001) and let FreeDATA key the radio. Its interface is new and passes text a line at a time: fine for the node prompt, chat and reading mail; not for binary (B1F / B2F compressed forwarding).')]
        : p.kind === 'pk232'
        ? [field(p, 'host', 'Computer with the PK-232 (running PK232-Relay)'), field(p, 'tcpPort', 'Relay TCP port (8232)', 'number'),
          field(p, 'pactorCall', 'Pactor call (empty = the node call)'),
          field(p, 'users', 'Stations may connect in (Pactor standby)', 'check'),
          field(p, 'radio', 'Radio (ports with the same name share it)'),
          h('div', { class: 'muted full' }, 'An AEA / Timewave PK-232MBX (firmware 7.x) for Pactor I. It sits on a serial port of the radio’s computer, where PK232-Relay.ps1 passes it to a TCP port; the node puts it in host mode. The PK-232 keys the radio itself (its PTT line to the radio’s DATA jack). One session at a time, no digipeaters: users call out with "C ', p.name, ' <call>". With this off the PK-232 sits in packet mode and calls are refused.')]
        : p.kind === 'ardop'
        ? [field(p, 'host', 'Computer running ardopcf'), field(p, 'tcpPort', 'ardopcf command port (8515)', 'number'), field(p, 'dataPort', 'Data port (0 = command port + 1)', 'number'),
          field(p, 'bandwidth', 'Widest bandwidth', 'select', [[200, '200 Hz'], [500, '500 Hz'], [1000, '1000 Hz'], [2000, '2000 Hz']]),
          field(p, 'arqRepeats', 'Call attempts when calling out (2-15)', 'number'), field(p, 'arqTimeout', 'Drop a silent session after (seconds, 30-240)', 'number'),
          field(p, 'users', 'Stations may connect in on this port', 'check'),
          field(p, 'pttKind', 'Who keys the radio', 'select', [['none', 'ardopcf itself (its -p / -c options) or VOX'], ['hrd', 'HRD Rig Control (port 7809)'], ['rigctld', 'Hamlib rigctld (port 4532)']]),
          field(p, 'pttHost', 'Computer running HRD / rigctld (empty = the ardopcf computer)'), field(p, 'pttPort', 'Its port (0 = 7809 HRD, 4532 rigctld)', 'number'),
          field(p, 'pttMaxSec', 'Unkey after (seconds keyed, safety)', 'number'),
          field(p, 'radio', 'Radio (ports with the same name share it)'),
          h('div', { class: 'muted full' }, 'ARDOP (ardopcf) carries one session at a time. Users call out with "C ', p.name, ' <call>"; no digipeaters. Give a VARA port, an ARDOP port and an HF packet (KISS) port on the same radio the same Radio name: all listen, and while one has a session the others stop listening and refuse calls, so only one transmits. The Radios page can also tune the radio on a schedule.')]
        : p.kind === 'sixpack'
        ? [field(p, 'host', 'Computer with the TNC’s serial port (serial-to-TCP bridge)'), field(p, 'tcpPort', 'Bridge TCP port', 'number'),
          field(p, 'txDelay', 'TX delay (ms)', 'number'), field(p, 'persist', 'Persistence (0-255)', 'number'), field(p, 'slotTime', 'Slot time (ms)', 'number'),
          field(p, 'radio', 'Radio (HF: ports with the same name share it; see Radios)'),
          h('div', { class: 'muted full' }, 'A TNC2 (or clone) with 6PACK firmware, on a serial port, usually 9600 baud 8N1. The node reaches it through a serial-to-TCP bridge in raw mode, such as ser2net on Linux ("4001:raw:0:/dev/ttyS0:9600 8DATABITS NONE 1STOPBIT") or a COM-port-to-TCP program on Windows. 6PACK leaves channel access to the computer: the node waits for a clear channel (the TNC’s DCD), then sends with the persistence and slot time above.')]
        : [field(p, 'host', 'KISS TCP host (Direwolf, SoundModem)'), field(p, 'tcpPort', 'KISS TCP port', 'number'), field(p, 'channel', 'KISS channel (radio port)', 'number'),
          field(p, 'radio', 'Radio (HF: ports with the same name share it; see Radios)'),
          h('div', { class: 'muted full' }, 'HF packet (300 baud) on the same radio as VARA HF, ARDOP, FreeDATA or Pactor: give all those ports the same Radio name. They all listen together; when a station connects on one, the others stop listening and sending until it is over, so the station that calls picks the mode. Leave Radio empty on a VHF port that has a radio of its own.')]),
    isModem(p) ? null : sec('AX.25', field(p, 'paclen', 'PACLEN (bytes per frame)', 'number'), field(p, 'maxframe', 'MAXFRAME (window, 1-7)', 'number'),
      field(p, 'frack', 'FRACK (seconds before a retry)', 'number'), field(p, 'retries', 'RETRIES', 'number'),
      field(p, 'users', 'Users may connect in on this port', 'check'), field(p, 'digipeat', 'Digipeat for the node call', 'check'),
      field(p, 'beacon', 'ID beacon text ($A alias, $C call)'), field(p, 'beaconMin', 'Beacon every (min, 0 = off)', 'number')),
    isModem(p) ? null : sec('NET/ROM', field(p, 'quality', 'Quality for neighbours on this port (0 = no NET/ROM here)', 'number'), nodesField(p),
      field(p, 'inp3', 'INP3 with neighbours on this port (BPQ, XRouter): measured link times, routes by time', 'check')),
    p.kind === 'axudp' ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, 'Peers'), peersBox) : null,
    h('div', { class: 'actions' },
      isNew ? null : h('button', { class: 'btn danger', onclick: guard(async () => {
        if (!confirm(`Delete port ${p.name}?`)) return;
        cfg.ports.splice(idx, 1); await saveConfig(cfg); closeDrawer(); render();
      }) }, 'Delete port'),
      h('button', { class: 'btn primary', onclick: guard(async () => {
        p.name = String(p.name).trim().toLowerCase();
        if (!/^[a-z0-9]{1,8}$/.test(p.name)) throw new Error('Port names are 1-8 letters or digits.');
        if (cfg.ports.some((x, i) => i !== idx && x.name === p.name)) throw new Error('Another port has that name.');
        p.peers = p.peers.filter(x => x.call.trim());
        cfg.ports[idx] = p;
        await saveConfig(cfg);
        closeDrawer(); render();
      }) }, 'Save')));
  if (isNew) cfg.ports.splice(idx, 1); // only kept when saved
}

// ------------------------------------------------------------------ radios: shared HF radio, rig control, channel schedule

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const mhz = k => `${(Number(k) / 1000).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')} MHz`;
const newRadio = name => ({ name, rigKind: 'none', rigHost: '', rigPort: 0, rigMode: '', dwellSec: 60, channels: [] });
const newChannel = () => ({ enabled: true, label: '', freqKhz: 0, ports: [], days: [], from: '', to: '' });

/** What a shared radio does now. */
function drawRadioLive(el, r) {
  if (!r) { el.replaceChildren(h('div', { class: 'muted' }, 'Not running: none of its ports is on.')); return; }
  el.replaceChildren(h('div', { class: 'kv' },
    h('b', {}, 'In use'), h('span', {}, r.owner ? pill(false, '', `port ${r.owner} has a session`, false) : pill(true, 'free: its ports are listening')),
    h('b', {}, 'Channel'), h('span', {}, r.channel ? `${mhz(r.channel.freqKhz)}${r.channel.label ? ' · ' + r.channel.label : ''} · listening: ${r.channel.ports.join(', ')}` : 'none on the schedule now: every port listens wherever the radio is'),
    h('b', {}, 'Tuning'), h('span', {}, r.rig, r.tunedKhz ? ` · set to ${mhz(r.tunedKhz)}` : ''),
    r.nextSec !== null ? [h('b', {}, 'Scanning'), h('span', {}, `${r.onNow} channels on now · next in ${r.nextSec} s`)] : null,
    r.error ? [h('b', {}, 'Problem'), h('span', {}, pill(false, '', r.error))] : null));
}

VIEWS.radios = async view => {
  const [cfg, st] = await Promise.all([get('/api/config'), get('/api/status')]);
  cfg.radios ??= [];
  const names = [...new Set(cfg.ports.filter(p => p.radio && p.kind !== 'axudp').map(p => p.radio))];
  for (const n of names) if (!cfg.radios.some(r => r.name === n)) cfg.radios.push(newRadio(n));
  const live = Object.fromEntries((st.radios || []).map(r => [r.name, r]));
  const boxes = new Map();
  S.live.status = s => { const now = Object.fromEntries((s.radios || []).map(r => [r.name, r])); for (const [n, el] of boxes) if (el.isConnected) drawRadioLive(el, now[n]); };
  const help = h('div', { class: 'muted' },
    'One HF radio, several modems: give the ports on it (VARA HF, ARDOP, FreeDATA, Pactor, packet through Direwolf / SoundModem) the same Radio name on the Ports page. ',
    'They all listen together; the first one a station connects to gets the radio and the others stop listening, calling and sending until that session is over (a packet NET/ROM link keeps it too, so on HF set NET/ROM quality 0 or a short link idle time). ',
    'With a schedule the node tunes the radio through HRD or rigctld: each channel is a dial frequency, the ports that listen there and the UTC hours. ',
    'When more than one channel is on at once the radio scans them; it never moves during a session or while a station is calling, and "C <port> <call>" first tunes to that port’s channel. ',
    'Sound card: every modem must hear the same radio audio. On Windows open Sound settings → the radio’s sound card (input and output) → Properties → Advanced and untick "Allow applications to take exclusive control of this device", so Direwolf, VARA and ardopcf can all open it; on Linux use ALSA dsnoop / dmix, PulseAudio or PipeWire.');
  if (!names.length) {
    view.replaceChildren(card('Radios', h('div', { class: 'card-body empty' }, 'No shared radio yet. Edit the HF ports on the Ports page and give them the same Radio name (e.g. FTDX10).')), help);
    return;
  }
  const radioCard = r => {
    const ports = cfg.ports.filter(p => p.radio === r.name).map(p => p.name);
    const liveEl = h('div');
    boxes.set(r.name, liveEl);
    drawRadioLive(liveEl, live[r.name]);
    const chBox = h('div');
    const daysPick = c => h('div', { class: 'full' }, 'Days (UTC; none ticked = every day) ',
      ...DAYS.map((d, i) => h('label', { class: 'check', style: { display: 'inline-flex', marginRight: '10px' } },
        h('input', { type: 'checkbox', checked: (c.days || []).includes(i), onchange: e => { c.days = (c.days || []).filter(x => x !== i); if (e.target.checked) c.days.push(i); c.days.sort(); } }), d)));
    const drawChannels = () => chBox.replaceChildren(
      ...r.channels.map((c, i) => h('div', { class: 'card-body form-grid', style: { borderTop: '1px solid var(--line)' } },
        h('b', { class: 'full' }, `Channel ${i + 1}`),
        field(c, 'enabled', 'On', 'check'), field(c, 'label', 'Name (e.g. 30 m packet)'),
        field(c, 'freqKhz', 'Dial frequency (kHz, e.g. 10147.3)', 'number'),
        field(c, 'ports', `Ports that listen here (empty = all: ${ports.join(' ')})`, 'list'),
        field(c, 'from', 'From (UTC, empty = all day)', 'time'), field(c, 'to', 'To (UTC; before From = over midnight)', 'time'),
        daysPick(c),
        h('div', {}, h('button', { class: 'btn small danger', onclick: () => { r.channels.splice(i, 1); drawChannels(); } }, 'Remove channel')))),
      h('div', { class: 'card-body' }, h('button', { class: 'btn small', onclick: () => { r.channels.push(newChannel()); drawChannels(); } }, '+ Add channel')));
    drawChannels();
    return card(`Radio ${r.name} · ports ${ports.join(', ')}`, h('div', {},
      h('div', { class: 'card-body' }, liveEl),
      h('div', { class: 'card-body form-grid', style: { borderTop: '1px solid var(--line)' } },
        field(r, 'rigKind', 'Tune the radio with', 'select', [['none', 'Nothing (set by hand; the schedule only picks the ports that listen)'], ['hrd', 'HRD Rig Control (port 7809)'], ['rigctld', 'Hamlib rigctld (port 4532)']]),
        field(r, 'rigHost', 'Computer running HRD / rigctld'), field(r, 'rigPort', 'Its port (0 = 7809 HRD, 4532 rigctld)', 'number'),
        field(r, 'rigMode', 'Mode set with each frequency (rigctld only: PKTUSB, USB …; empty = leave it)'),
        field(r, 'dwellSec', 'Seconds on each channel when scanning', 'number')),
      chBox,
      h('div', { class: 'card-body actions' }, h('button', { class: 'btn primary', onclick: guard(async () => {
        for (const c of r.channels) {
          c.freqKhz = Number(c.freqKhz);
          if (!(c.freqKhz > 0)) throw new Error('Each channel needs a dial frequency in kHz.');
          for (const k of ['from', 'to']) if (c[k] && !/^\d{1,2}:\d{2}$/.test(c[k])) throw new Error('Times are HH:MM, UTC.');
          const bad = (c.ports || []).filter(p => !ports.includes(p));
          if (bad.length) throw new Error(`Not a port on ${r.name}: ${bad.join(', ')}`);
        }
        r.dwellSec = Math.max(10, Number(r.dwellSec) || 60);
        r.rigPort = Number(r.rigPort) || 0;
        await saveConfig(cfg);
        render();
      }) }, `Save ${r.name}`))));
  };
  view.replaceChildren(...cfg.radios.filter(r => names.includes(r.name)).map(radioCard), help);
};

// ------------------------------------------------------------------ Winlink RMS gateway

VIEWS.winlink = async view => {
  const [cfg, st] = await Promise.all([get('/api/config'), get('/api/winlink')]);
  const w = cfg.winlink;
  const userPorts = cfg.ports.filter(p => p.enabled).map(p => p.name);
  const statusCard = card('Winlink RMS gateway', h('div', { class: 'card-body' }, h('div', { class: 'kv' },
    h('b', {}, 'State'), h('span', {}, st.enabled ? `on as ${st.call || '(no call set)'} → ${st.cms}` : 'off'),
    h('b', {}, 'Connected now'), h('span', {}, st.active.length ? st.active.map(a => `${a.call} on ${a.via} (${dur(a.since)})`).join(' · ') : 'nobody'),
    h('b', {}, 'Sessions'), h('span', {}, `${st.sessions} to the CMS · ${st.failures} failed`),
    h('b', {}, 'Last failure'), h('span', {}, st.lastError || '—'),
    h('b', {}, 'Channel report'), h('span', {}, st.lastReport ? `${st.lastReport.ok ? 'OK' : 'failed'} ${ago(st.lastReport.ts)}: ${st.lastReport.text}` : (w.apiKey ? 'not sent yet (hourly)' : 'off (no web-service key)')))),
    st.enabled && w.apiKey ? h('button', { class: 'btn small', onclick: guard(async () => { const r = await api('POST', '/api/winlink/report', {}); toast(r.ok ? 'Reported to Winlink' : 'Report failed: ' + (r.status.lastReport?.text || ''), !r.ok); render(); }) }, 'Report now') : null);
  const form = h('div', { class: 'card-body form-grid' },
    field(w, 'enabled', 'Gateway on', 'check'), field(w, 'call', 'Gateway call with SSID (e.g. N0CALL-10)'),
    field(w, 'password', 'Winlink password of the gateway call', 'password'), field(w, 'maxUsers', 'Users through the gateway at once', 'number'),
    field(w, 'cmsHost', 'CMS host (cms.winlink.org)'), field(w, 'cmsPort', 'CMS port (8772)', 'number'),
    field(w, 'ports', `Ports it answers on (empty = every port that takes users: ${userPorts.join(' ') || 'none'})`, 'list'),
    field(w, 'banner', 'Banner before the CMS answers (optional)', 'textarea', null, 'full'),
    h('b', { class: 'full' }, 'Channel (sent at login and in the channel report)'),
    field(w, 'frequency', 'Frequency (Hz, e.g. 145050000)', 'number'), field(w, 'mode', 'Winlink mode code (0 = packet 1200, 3 = packet 9600)', 'number'),
    field(w, 'gridSquare', 'Locator (empty = the node locator)'), field(w, 'baud', 'Baud', 'number'),
    field(w, 'power', 'Power (W)', 'number'), field(w, 'height', 'Antenna height (m)', 'number'),
    field(w, 'gain', 'Antenna gain (dBi)', 'number'), field(w, 'direction', 'Antenna direction (0 = omni)', 'number'),
    field(w, 'hours', 'Hours (24/7)'), field(w, 'serviceCode', 'Service code (PUBLIC)'),
    field(w, 'apiKey', 'Winlink web-service key for the hourly channel report (from Winlink; empty = off)', 'password', null, 'full'),
    h('div', { class: 'muted full' }, 'Before switching this on: the gateway call needs its own Winlink account, and Winlink must authorise it as a gateway (winlink.org → Join the Gateway Sysop Team → Request RMS Authorization). Stations connect to the gateway call on a packet port, or on a VARA, ARDOP or Pactor port (set the Pactor call to the gateway call); the node then logs in to the CMS for them (secure gateway login) and passes everything through. Telnet and node users are not gated; they can reach Winlink over the internet themselves.'),
    h('div', { class: 'actions full' }, h('button', { class: 'btn primary', onclick: guard(async () => {
      w.call = String(w.call || '').trim().toUpperCase();
      if (w.enabled && !/^[A-Z0-9]{3,6}(-\d{1,2})?$/.test(w.call)) throw new Error('Give the gateway call, e.g. N0CALL-10.');
      if (w.enabled && w.call === String(cfg.node.call).toUpperCase()) throw new Error('Use a call of its own for the gateway (another SSID), not the node call.');
      await saveConfig(cfg); render();
    }) }, 'Save')));
  view.replaceChildren(statusCard, card('Settings', form));
};

// ------------------------------------------------------------------ ROSE

const roseAddr = a => a && a.length > 4 ? `${a.slice(0, 4)} ${a.slice(4)}` : a;
/** The table of ROSE calls. */
const roseCalls = r => table([
  { t: 'On this node', cls: 'call', f: c => c.localCall }, { t: 'With', cls: 'call', f: c => c.remoteCall }, { t: 'Address', cls: 'mono', f: c => roseAddr(c.remoteAddress) },
  { t: 'Neighbour', f: c => c.neighbour }, { t: 'State', f: c => pill(c.state === 'data', 'connected', c.state) }, { t: 'Direction', f: c => c.outgoing ? 'out' : 'in' },
  { t: 'In / out', num: true, f: c => `${c.bytesIn} / ${c.bytesOut}` }, { t: 'Up', f: c => dur(c.started) },
], r.calls, null, 'No ROSE calls.');

VIEWS.rose = async view => {
  const [cfg, st] = await Promise.all([get('/api/config'), get('/api/rose')]);
  const r = cfg.rose;
  const ports = cfg.ports.filter(p => !isModem(p)).map(p => p.name);
  const state = h('div'), calls = h('div');
  const draw = x => {
    state.replaceChildren(
      h('div', { class: 'card-body' }, x.running ? [pill(true, 'on'), ` as ${x.call} at ${roseAddr(x.address)}`] : x.enabled ? pill(false, '', x.problem || 'not running') : 'off'),
      x.running ? table([
        { t: 'Neighbour', cls: 'call', f: n => n.call }, { t: 'Port', f: n => n.port },
        { t: 'Link', f: n => n.restarted ? pill(true, 'ready') : n.link ? pill(false, '', n.link) : h('span', { class: 'muted' }, 'down (opens with the first call)') },
        { t: 'Calls', num: true, f: n => n.calls },
      ], x.neighbours, null, 'No neighbours yet.') : null);
    calls.replaceChildren(roseCalls(x));
  };
  draw(st);
  S.live.status = s => { if (s.rose) draw(s.rose); };
  const nbBox = h('div'), rtBox = h('div');
  const drawNbs = () => nbBox.replaceChildren(
    ...r.neighbours.map((n, i) => h('div', { class: 'card-body form-grid', style: { borderTop: '1px solid var(--line)' } },
      field(n, 'enabled', 'On', 'check'), field(n, 'call', 'Its ROSE callsign (e.g. N0CALL-9)'),
      field(n, 'port', 'Port', 'select', [...new Set([n.port, ...ports])].map(p => [p, p])), field(n, 'digis', 'Via digipeaters (optional)', 'list'),
      h('div', {}, h('button', { class: 'btn small danger', onclick: () => { r.neighbours.splice(i, 1); drawNbs(); } }, 'Remove neighbour')))),
    h('div', { class: 'card-body' }, h('button', { class: 'btn small', onclick: () => { r.neighbours.push({ enabled: true, call: '', port: ports[0] || '', digis: [] }); drawNbs(); } }, '+ Add neighbour')));
  const drawRoutes = () => rtBox.replaceChildren(
    ...r.routes.map((x, i) => h('div', { class: 'card-body form-grid', style: { borderTop: '1px solid var(--line)' } },
      field(x, 'prefix', 'Addresses that start with (empty = all others)'), field(x, 'neighbours', 'Go to (ROSE callsigns, best first)', 'list'),
      h('div', {}, h('button', { class: 'btn small danger', onclick: () => { r.routes.splice(i, 1); drawRoutes(); } }, 'Remove route')))),
    h('div', { class: 'card-body' }, h('button', { class: 'btn small', onclick: () => { r.routes.push({ prefix: '', neighbours: r.neighbours[0]?.call ? [r.neighbours[0].call] : [] }); drawRoutes(); } }, '+ Add route')));
  drawNbs(); drawRoutes();
  const callOk = c => /^[A-Z0-9]{1,6}(-\d{1,2})?$/.test(c);
  view.replaceChildren(card('ROSE', state), card('Calls', calls),
    card('Settings', h('div', { class: 'card-body form-grid' },
      field(r, 'enabled', 'ROSE on', 'check'), field(r, 'users', 'ROSE callers may use the node (off = only the application calls answer)', 'check'),
      field(r, 'call', 'ROSE call, with an SSID of its own (e.g. N0CALL-9)'), field(r, 'address', 'This node’s ROSE address (10 digits, e.g. 3100 and six more)'))),
    card('Neighbours', nbBox), card('Routes', rtBox),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: guard(async () => {
      r.call = String(r.call || '').trim().toUpperCase();
      r.address = String(r.address || '').replace(/\D+/g, '');
      if (r.enabled && !callOk(r.call)) throw new Error('Give the ROSE call, e.g. N0CALL-9.');
      if (r.enabled && r.address.length !== 10) throw new Error('A ROSE address has 10 digits.');
      for (const n of r.neighbours) { n.call = String(n.call || '').trim().toUpperCase(); if (!callOk(n.call)) throw new Error('Each neighbour needs its ROSE callsign.'); }
      for (const x of r.routes) {
        x.prefix = String(x.prefix || '').replace(/\D+/g, '');
        x.neighbours = x.neighbours.map(n => n.toUpperCase());
        if (!x.neighbours.length) throw new Error('Each route needs a neighbour.');
        const bad = x.neighbours.filter(n => !r.neighbours.some(k => k.call === n));
        if (bad.length) throw new Error(`Not in the neighbours list: ${bad.join(', ')}`);
      }
      await saveConfig(cfg); render();
    }) }, 'Save')),
    h('div', { class: 'muted' }, 'ROSE is the network of FPAC nodes and RATS switches. Over AXUDP, add the neighbour under Ports as a peer too. Users call a station with "C <call> <address>". ',
      'This node makes and answers calls; it does not pass on calls for other nodes, and it does not learn routes. Agree on your address with the other sysops first: two nodes must not have the same one.'));
};

// ------------------------------------------------------------------ users

VIEWS.users = async view => {
  const users = await get('/api/users');
  actions(h('button', { class: 'btn primary', onclick: guard(async () => {
    const call = prompt('Callsign of the new user:'); if (!call) return;
    await api('POST', '/api/users', { call });
    editUser(call.toUpperCase().replace(/-\d+$/, ''));
  }) }, '+ Add user'));
  const acc = await sharedAccountsCard(() => render()).catch(() => null);
  view.replaceChildren(...(acc ? [acc] : []), card(`Users (${users.length})`, table([
    { t: 'Call', cls: 'call', f: u => u.call }, { t: 'Name', f: u => u.name },
    { t: '', f: u => [u.sysop ? h('span', { class: 'pill ok' }, 'sysop') : null, u.lockout ? h('span', { class: 'pill warn' }, 'locked out') : null, u.online ? h('span', { class: 'pill ok' }, 'on now') : null] },
    { t: 'Password', f: u => u.hasPassword ? (u.mustChange ? 'temporary' : 'set') : h('span', { class: 'muted' }, 'none') },
    { t: 'Logins', num: true, f: u => u.logins }, { t: 'Last', f: u => u.lastIn ? ago(u.lastIn) : '—' },
  ], users, u => editUser(u.call))),
  h('div', { class: 'muted' }, 'Everyone who connects gets a record. Over telnet a password is needed (Settings → Telnet). On RF and NET/ROM the callsign is enough; sysop rights need telnet with a password or this web page.'));
};

/** The form of one user. The password is only sent when one is typed. */
async function editUser(call) {
  const u = await get(`/api/users/${encodeURIComponent(call)}`);
  const cfg = await get('/api/config');
  const e = { name: u.name, sysop: u.sysop, lockout: u.lockout, password: '', perms: { ...cfg.perms, ...(u.perms || {}) } };
  openDrawer(drawerHead(u.call),
    h('div', { class: 'card' }, h('div', { class: 'card-body form-grid' },
      field(e, 'name', 'Name'), field(e, 'password', 'Set a password (they choose their own at the next sign-in; empty = no change)'),
      field(e, 'sysop', 'Sysop (all commands, the whole web console)', 'check'), field(e, 'lockout', 'Locked out', 'check'))),
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, 'May use'), h('div', { class: 'card-body form-grid' },
      field(e, 'perms.rf', 'AX.25 connects out (Connect <port> <call>)', 'check'), field(e, 'perms.netrom', 'NET/ROM connects', 'check'),
      field(e, 'perms.telnetLocal', 'Telnet to local / AMPRNet hosts', 'check'), field(e, 'perms.telnetInternet', 'Telnet to internet hosts', 'check'))),
    h('div', { class: 'actions' },
      h('button', { class: 'btn danger', onclick: guard(async () => { if (!confirm(`Delete ${u.call}?`)) return; await api('DELETE', `/api/users/${encodeURIComponent(u.call)}`); closeDrawer(); render(); }) }, 'Delete'),
      u.hasPassword ? h('button', { class: 'btn', onclick: guard(async () => { if (!confirm(`Remove ${u.call}'s password? They can then no longer use telnet or the web page.`)) return; await api('POST', `/api/users/${encodeURIComponent(u.call)}`, { password: '' }); toast('Password removed'); closeDrawer(); render(); }) }, 'Remove password') : null,
      h('button', { class: 'btn primary', onclick: guard(async () => {
        const body = { name: e.name, sysop: e.sysop, lockout: e.lockout, perms: e.perms };
        if (e.password) body.password = e.password;
        await api('POST', `/api/users/${encodeURIComponent(u.call)}`, body);
        toast('Saved'); closeDrawer(); render();
      }) }, 'Save')));
}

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

// ------------------------------------------------------------------ settings: the whole station on one screen (suite-settings.js)

// ------------------------------------------------------------------ my account

/** Choose a new password; `forced` = the sysop had set a temporary one. */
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
  view.replaceChildren(
    card(`${S.me.call}${isSysop() ? ' · sysop' : ''}`, h('div', { class: 'card-body muted' }, 'Your password is used over telnet and on this page.')),
    card('Change password', passwordForm()),
    card('Forgot your password?', h('div', { class: 'card-body muted' }, 'Ask the sysop. They set a temporary password, and you choose your own the next time you sign in.')));
};

/** Nothing else is shown until a password of their own is chosen. */
function forcedChange() {
  $('#login').classList.add('hidden');
  $('#app').classList.add('hidden');
  const box = h('div', { class: 'login' }, h('div', { class: 'login-card' },
    h('div', { class: 'brand big' }, h('span', { class: 'logo' }, '⬢'), ' URONode', h('span', { class: 'ng' }, '-NG')),
    h('p', {}, `Welcome ${S.me.call}. You signed in with a temporary password; please choose your own now.`),
    passwordForm(() => { box.remove(); S.me.mustChange = false; start(); }, true)));
  document.body.append(box);
}

// ------------------------------------------------------------------ boot

/** Signed in: show the pages this user may see. */
async function start() {
  if (S.me?.mustChange) { forcedChange(); return; }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  applyRole();
  if (isSysop()) { try { setStatus(await get('/api/status')); } catch { /* shown by view */ } }
  connectWs();
  render();
}

get('/api/me').then(me => { S.me = me; start(); }).catch(() => showLogin());
