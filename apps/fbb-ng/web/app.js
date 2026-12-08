/**
 * File Name app.js
 * NA7KR Packet Suite - FBB-NG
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
/* FBB-NG sysop console. Plain JS, no build step. All text goes in through
   textContent (h() below), never innerHTML, since messages are untrusted. */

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

async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: { 'x-fbb': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('not logged in'); }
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
function fdate(t) {
  if (!t) return '—';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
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
  return `${Math.floor(s / 3600)}h${pad(Math.floor((s % 3600) / 60))}`;
}
const statusName = { N: 'new', Y: 'read', F: 'forwarded', $: 'bulletin', K: 'killed', H: 'held', A: 'archived' };
const typeName = { P: 'Private', B: 'Bulletin', T: 'NTS' };
const typePill = (t, s) => h('span', { class: `pill ${t}`, title: `${typeName[t]}, ${statusName[s] || s}` }, `${t}${s}`);
const yes = v => (v ? h('span', { class: 'pill ok' }, 'yes') : h('span', { class: 'muted' }, '—'));

// ------------------------------------------------------------------ state

const S = {
  me: null, status: null, channels: [], pages: [], view: 'dashboard', sel: null,
  logs: [], monitor: [], ws: null, live: {}, termBuf: '', termOpen: false,
};

// ------------------------------------------------------------------ login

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
  try { localStorage.setItem('fbb-theme', t); } catch { /* private mode */ }
}
try { applyTheme(localStorage.getItem('fbb-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')); } catch { applyTheme('dark'); }
$('#theme-btn').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));
$('#menu-btn').addEventListener('click', () => $('.side').classList.toggle('open'));

// ------------------------------------------------------------------ websocket

function connectWs() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  S.ws = ws;
  ws.onopen = () => { $('#conn-state').classList.add('up'); S.live.wsOpen?.(); if (S.view === 'terminal') { S.termOpen = false; S.ws.send(JSON.stringify({ type: 'term-open' })); S.termOpen = true; } };
  ws.onclose = () => {
    $('#conn-state').classList.remove('up');
    S.termOpen = false;
    setTimeout(async () => { try { await get('/api/me'); connectWs(); } catch { /* login shown */ } }, 3000);
  };
  ws.onmessage = ev => {
    const { type, data } = JSON.parse(ev.data);
    switch (type) {
      case 'hello': S.channels = data.channels; S.pages = data.pages; renderPages(); updateChBadge(); break;
      case 'channels': S.channels = data; updateChBadge(); break;
      case 'log': S.logs.push(data); if (S.logs.length > 1000) S.logs.shift(); break;
      case 'page': S.pages.push(data); renderPages(); toast(`${data.call} is paging you`); break;
      case 'message': toast(`New ${typeName[data.type] || ''} #${data.num} ${data.from} → ${data.to}${data.at ? ' @ ' + data.at.split('.')[0] : ''}`); break;
      case 'fwdsession': toast(`Forward ${data.direction === 'in' ? 'from' : 'to'} ${data.partner}: ${data.sent} sent, ${data.received} received${data.error ? ' — ' + data.error : ''}`, !!data.error); break;
      case 'monitor': S.monitor.push(data); if (S.monitor.length > 300) S.monitor.shift(); break;
      case 'term': S.termBuf = (S.termBuf + data.replace(/\r\n?/g, '\n')).slice(-200000); break;
      case 'term-closed': S.termOpen = false; break;
    }
    S.live[type]?.(data);
  };
}

function updateChBadge() { $('#nav-ch').textContent = S.channels.length; }

function renderPages() {
  const box = $('#pages');
  box.replaceChildren(...S.pages.filter(p => S.channels.some(c => c.id === p.id)).map(p => h('div', { class: 'page-alert' },
    '🔔 ', h('b', {}, p.call), ` is paging the sysop${p.text ? ': “' + p.text + '”' : ''}`,
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary small', onclick: guard(async () => {
        await api('POST', `/api/channels/${p.id}/talk`, { on: true });
        S.pages = S.pages.filter(x => x !== p); renderPages();
        S.sel = p.id; go('channels');
      }) }, 'Answer'),
      h('button', { class: 'btn small', onclick: () => { S.pages = S.pages.filter(x => x !== p); renderPages(); } }, 'Dismiss')))));
}

// ------------------------------------------------------------------ router

const VIEWS = {};
const TITLES = { dashboard: 'Dashboard', channels: 'Channels', messages: 'Messages', forward: 'Forwarding', users: 'Users',
  wp: 'White pages', files: 'Files', sevenplus: '7PLUS', satellites: 'Satellites', monitor: 'Monitor', log: 'Log', settings: 'Settings',
  terminal: 'Terminal', account: 'My account', stats: 'Stats' };
/** what a signed-in user who is not the sysop sees */
const USER_VIEWS = new Set(['terminal', 'stats', 'account']);
const isSysop = () => !!S.me?.sysop;

function go(v) { if (location.hash !== '#/' + v) location.hash = '#/' + v; else render(); }

function applyRole() {
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('hidden', !isSysop() && !USER_VIEWS.has(a.dataset.view));
}

async function render() {
  const home = isSysop() ? 'dashboard' : 'terminal';
  const v = (location.hash.replace(/^#\/?/, '') || home).split('?')[0];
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
    h('tbody', {}, rows.map(r => h('tr', { class: (onclick ? 'click ' : '') + (rowClass ? rowClass(r) : ''), onclick: onclick && (() => onclick(r)) },
      cols.map(c => h('td', { class: [c.num && 'num', c.cls].filter(Boolean).join(' ') }, c.f(r))))))));
}

// ------------------------------------------------------------------ drawer

function openDrawer(...content) {
  $('#drawer-panel').replaceChildren(...content);
  $('#drawer').classList.remove('hidden');
}
function closeDrawer() { $('#drawer').classList.add('hidden'); $('#drawer-panel').replaceChildren(); }
$('#drawer').addEventListener('click', e => { if (e.target.id === 'drawer') closeDrawer(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
const drawerHead = (title, ...extra) => h('div', { class: 'drawer-head' }, h('h2', {}, title), ...extra,
  h('button', { class: 'btn ghost x', onclick: closeDrawer }, '✕'));

// ------------------------------------------------------------------ dashboard

VIEWS.dashboard = async view => {
  const s = S.status = await get('/api/status');
  $('#bbs-id').textContent = s.hierarchy;
  actions(h('button', { class: 'btn primary', onclick: () => compose() }, '✎ New message'));

  const stat = (k, v, sub, accent) => h('div', { class: 'card stat' + (accent ? ' accent' : '') }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), h('div', { class: 's' }, sub));
  const ports = h('div', { class: 'card-body', style: { display: 'grid', gap: '10px' } },
    h('div', {}, h('span', { class: `pill ${s.telnet.enabled ? 'ok' : 'warn'}` }, s.telnet.enabled ? 'up' : 'off'), ' ',
      h('b', {}, 'Telnet'), h('span', { class: 'muted mono' }, `  ${s.telnet.bind}:${s.telnet.port}`)),
    s.engines.length ? s.engines.map(e => h('div', {},
      h('span', { class: `pill ${e.up ? 'ok' : 'err'}` }, e.up ? 'up' : 'down'), ' ', h('b', {}, `AGW ${e.name}`),
      h('span', { class: 'muted mono' }, `  ${e.host}:${e.port}  ${e.calls.join(' ')}`),
      e.ports.length ? h('div', { class: 'muted', style: { fontSize: '12px', marginLeft: '46px' } }, e.ports.map((p, i) => `${i}: ${p}`).join(' · ')) : null))
      : h('div', { class: 'muted' }, 'No AGW engines enabled (Direwolf / SoundModem). Add one in Settings.'));

  const fwd = table([
    { t: 'Partner', cls: 'call', f: p => p.call },
    { t: 'Via', f: p => `${p.via} · ${p.protocol}` },
    { t: 'Queue', num: true, f: p => p.pending ? h('span', { class: 'pill warn' }, p.pending) : '0' },
    { t: 'Last', f: p => h('span', { title: p.lastResult }, p.running ? h('span', { class: 'pill ok' }, 'running…') : ago(p.lastAttempt)) },
    { t: '', f: p => h('button', { class: 'btn small', disabled: p.running || !p.enabled, onclick: guard(async ev => { ev.stopPropagation(); await api('POST', `/api/forward/${p.call}/start`, {}); toast(`Forwarding to ${p.call}…`); }) }, 'Forward now') },
  ], s.forward);

  const chans = h('div');
  const drawChans = () => chans.replaceChildren(table([
    { t: 'Ch', num: true, f: c => c.id },
    { t: 'Call', cls: 'call', f: c => c.call || '…' },
    { t: 'Port', f: c => c.port },
    { t: 'Doing', f: c => c.talk ? h('span', { class: 'pill warn' }, 'chat with sysop') : c.state },
    { t: 'Time', f: c => dur(c.started) },
  ], S.channels, c => { S.sel = c.id; go('channels'); }));
  drawChans();
  S.live.channels = drawChans;

  const log = h('div', { class: 'log compact' });
  const addLog = e => { log.prepend(logRow(e)); while (log.childNodes.length > 80) log.lastChild.remove(); };
  (await get('/api/logs')).slice(-60).forEach(addLog);
  S.live.log = addLog;

  view.replaceChildren(
    h('div', { class: 'stats' },
      stat('Private', s.privates, `${s.held} held · ${s.nts} NTS`),
      stat('Bulletins', s.bulletins, `${s.killed} killed`),
      stat('Today', s.today, 'messages in 24 h', true),
      stat('Users', s.users, `${s.wp} in white pages`),
      stat('Connected', S.channels.length, `up ${dur(s.started)}`),
      stat('Last msg', `#${s.lastMsg}`, s.software)),
    h('div', { class: 'grid g2' }, card('Ports', ports), card('Forwarding partners', fwd, h('a', { onclick: () => go('forward') }, 'manage'))),
    h('div', { class: 'grid g2' }, card('Connected now', chans), card('Activity', log, h('a', { onclick: () => go('log') }, 'full log'))),
  );
};

function logRow(e) {
  const d = new Date(e.ts);
  return h('div', { class: 'row' }, h('span', { class: 'muted' }, `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`),
    h('span', { class: `lv lv-${e.level}` }, e.level), h('span', { class: 'cat' }, e.cat), h('span', {}, e.text));
}

// ------------------------------------------------------------------ channels

VIEWS.channels = async view => {
  const list = h('div', { class: 'chan-list' });
  const termCard = h('div', { class: 'card' });
  const drawList = () => {
    if (S.sel && !S.channels.some(c => c.id === S.sel)) { /* keep showing the last transcript */ }
    list.replaceChildren(...(S.channels.length ? S.channels.map(c => h('div', { class: 'item' + (c.id === S.sel ? ' active' : ''), onclick: () => { S.sel = c.id; drawList(); openTerm(); } },
      h('div', { class: 'c' }, c.call || '…', c.talk ? h('span', { class: 'pill warn' }, 'chat') : null, c.outgoing ? h('span', { class: 'pill' }, 'out') : null),
      h('div', { class: 'd' }, `#${c.id} · ${c.port} · ${dur(c.started)}`), h('div', { class: 'd' }, c.state)))
      : [h('div', { class: 'empty' }, 'Nobody connected.')]));
  };

  let termEl = null, curId = null;
  const append = (text, cls) => {
    if (!termEl) return;
    const atBottom = termEl.scrollHeight - termEl.scrollTop - termEl.clientHeight < 40;
    termEl.append(cls ? h('span', { class: cls }, text) : document.createTextNode(text));
    if (atBottom) termEl.scrollTop = termEl.scrollHeight;
  };
  const clean = t => t.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');

  async function openTerm() {
    const c = S.channels.find(x => x.id === S.sel);
    if (!c) { termCard.replaceChildren(h('div', { class: 'empty' }, 'Pick a channel on the left.')); termEl = null; return; }
    curId = c.id;
    const tr = await get(`/api/channels/${c.id}/transcript`);
    termEl = h('div', { class: 'term' });
    termEl.textContent = clean(tr.text);
    const input = h('input', { placeholder: c.talk ? 'Chat with ' + c.call + '…' : 'Send a sysop line to ' + c.call + '…' });
    const send = guard(async () => { if (!input.value) return; await api('POST', `/api/channels/${c.id}/send`, { text: input.value }); input.value = ''; });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
    termCard.replaceChildren(
      h('div', { class: 'card-head' }, h('span', { class: 'mono' }, c.call), h('span', { class: 'muted' }, `${c.port} · ${c.kind}${c.outgoing ? ' · outgoing' : ''}`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small' + (c.talk ? ' primary' : ''), onclick: guard(async () => { await api('POST', `/api/channels/${c.id}/talk`, { on: !c.talk }); }) }, c.talk ? 'End chat' : 'Chat'),
        h('button', { class: 'btn small danger', onclick: guard(async () => { if (confirm(`Disconnect ${c.call}?`)) await api('POST', `/api/channels/${c.id}/disconnect`, {}); }) }, 'Disconnect')),
      termEl, h('div', { class: 'term-input' }, input, h('button', { class: 'btn primary', onclick: send }, 'Send')));
    termEl.scrollTop = termEl.scrollHeight;
  }

  S.live.chdata = d => { if (d.id === curId) append(clean(d.text), d.dir === 'tx' ? 'tx' : null); };
  S.live.channels = () => {
    drawList();
    const c = S.channels.find(x => x.id === curId);
    if (c && termEl && c.talk !== termCard.dataset.talk) { termCard.dataset.talk = c.talk; openTerm(); }
    if (!c && curId) append('\n*** disconnected ***\n', 'sys');
  };

  if (!S.sel && S.channels.length) S.sel = S.channels[0].id;
  drawList();
  await openTerm();
  view.replaceChildren(h('div', { class: 'chan-layout' }, card('Channels', list), termCard));
};

// ------------------------------------------------------------------ messages

VIEWS.messages = async view => {
  actions(h('button', { class: 'btn primary', onclick: () => compose() }, '✎ New message'));
  const q = h('input', { type: 'search', placeholder: 'Search subject, to, from…' });
  const type = h('select', {}, h('option', { value: '' }, 'All types'), h('option', { value: 'P' }, 'Private'), h('option', { value: 'B' }, 'Bulletins'), h('option', { value: 'T' }, 'NTS'));
  const status = h('select', {}, h('option', { value: '' }, 'Any status'), ...Object.entries(statusName).map(([k, v]) => h('option', { value: k }, `${k} ${v}`)));
  const at = h('input', { placeholder: '@ BBS / area', style: { width: '140px' } });
  const out = h('div');
  let timer;
  const load = guard(async () => {
    const p = new URLSearchParams({ limit: '500' });
    if (q.value) p.set('q', q.value);
    if (type.value) p.set('type', type.value);
    if (status.value) p.set('status', status.value);
    if (at.value) p.set('at', at.value);
    const rows = await get('/api/messages?' + p);
    out.replaceChildren(table([
      { t: '#', num: true, f: m => m.num },
      { t: 'TS', f: m => typePill(m.type, m.status) },
      { t: 'To', cls: 'call', f: m => m.to_call },
      { t: '@', f: m => h('span', { class: 'mono', title: m.at_bbs }, m.at_bbs.split('.')[0]) },
      { t: 'From', cls: 'call', f: m => m.from_call },
      { t: 'Date', f: m => fdate(m.created) },
      { t: 'Size', num: true, f: m => m.size },
      { t: 'Subject', cls: 'subj', f: m => m.subject },
      { t: 'Forward', f: m => h('div', { class: 'chips' }, m.fwd.map(f => h('span', { class: `pill ${f.state === 'sent' ? 'ok' : f.state === 'pending' ? 'warn' : 'err'}`, title: f.state }, f.partner))) },
    ], rows, m => messageDetail(m.num), m => `st-${m.status}`));
  });
  for (const el of [type, status]) el.addEventListener('change', load);
  for (const el of [q, at]) el.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  S.live.message = () => { clearTimeout(timer); timer = setTimeout(load, 500); };
  view.replaceChildren(h('div', { class: 'toolbar' }, q, type, status, at), h('div', { class: 'card' }, out));
  await load();
};

async function messageDetail(num) {
  const m = await get(`/api/messages/${num}`);
  const refresh = () => { messageDetail(num); if (S.view === 'messages') render(); };
  const act = (label, fn, cls = '') => h('button', { class: 'btn ' + cls, onclick: guard(async () => { await fn(); refresh(); }) }, label);
  const patch = body => api('PATCH', `/api/messages/${num}`, body);
  const restore = m.type === 'B' ? '$' : 'N';

  const text = h('div', { class: 'msg-text' });
  if (m.headers) text.append(h('span', { class: 'hdr' }, m.headers + '\n\n'));
  text.append(document.createTextNode(m.body));

  const fwdRows = m.fwd.length ? table([
    { t: 'Partner', cls: 'call', f: f => f.partner },
    { t: 'State', f: f => h('span', { class: `pill ${f.state === 'sent' ? 'ok' : f.state === 'pending' ? 'warn' : 'err'}` }, f.state) },
    { t: 'Updated', f: f => fdate(f.updated) },
    { t: '', f: f => h('div', { class: 'actions' },
      f.state !== 'pending' ? act('Resend', () => api('POST', `/api/messages/${num}/fwd`, { partner: f.partner, state: 'pending' }), 'small') : null,
      act('Remove', () => api('POST', `/api/messages/${num}/fwd`, { partner: f.partner, state: 'delete' }), 'small danger')) },
  ], m.fwd) : h('div', { class: 'muted' }, m.type === 'B' && !m.at_bbs ? 'Local bulletin, not forwarded.' : 'Not queued for any partner.');

  openDrawer(
    drawerHead(`Message #${m.num}`, typePill(m.type, m.status)),
    h('dl', { class: 'kv' },
      h('dt', {}, 'From'), h('dd', {}, m.from_call),
      h('dt', {}, 'To'), h('dd', {}, m.to_call + (m.at_bbs ? ' @ ' + m.at_bbs : '')),
      h('dt', {}, 'Subject'), h('dd', {}, m.subject),
      h('dt', {}, 'BID'), h('dd', {}, m.bid),
      h('dt', {}, 'Created'), h('dd', {}, fdate(m.created)),
      h('dt', {}, 'Received'), h('dd', {}, `${fdate(m.received)}${m.source ? ' from ' + m.source : ' (entered here)'}`),
      h('dt', {}, 'Size'), h('dd', {}, `${m.size} bytes`),
      h('dt', {}, 'Read by'), h('dd', {}, m.readers.length ? m.readers.map(r => r.call).join(' ') : '—')),
    h('div', { class: 'actions' },
      m.status !== 'K' ? act('Kill', () => patch({ status: 'K' }), 'danger') : act('Un-kill', () => patch({ status: restore })),
      m.status !== 'H' ? act('Hold', () => patch({ status: 'H' })) : act('Release', async () => { await patch({ status: restore }); await api('POST', `/api/messages/${num}/requeue`, {}); }),
      act('Re-route', async () => { const r = await api('POST', `/api/messages/${num}/requeue`, {}); toast(r.queued.length ? `Queued for ${r.queued.join(', ')}` : 'No route found'); }),
      h('button', { class: 'btn', onclick: () => compose({ type: 'P', to: m.from_call, at: '', subject: m.subject.startsWith('Re:') ? m.subject : 'Re: ' + m.subject, body: '\n\n' + m.body.split('\n').map(l => '> ' + l).join('\n') }) }, 'Reply'),
      h('button', { class: 'btn', onclick: () => editMessage(m) }, 'Edit'),
      act('Delete for good', async () => { if (!confirm('Delete this message permanently? Its BID stays known for duplicate checks.')) throw new Error('cancelled'); await api('DELETE', `/api/messages/${num}?purge=1`); closeDrawer(); }, 'danger')),
    h('div', { class: 'section-title' }, 'Forwarding'), fwdRows,
    h('div', { class: 'section-title' }, 'Text'), text,
  );
}

function editMessage(m) {
  const f = { type: m.type, status: m.status, to_call: m.to_call, at_bbs: m.at_bbs, from_call: m.from_call, subject: m.subject, body: m.body };
  openDrawer(drawerHead(`Edit #${m.num}`),
    h('div', { class: 'form-grid' },
      field(f, 'type', 'Type', 'select', [['P', 'Private'], ['B', 'Bulletin'], ['T', 'NTS']]),
      field(f, 'status', 'Status', 'select', Object.entries(statusName)),
      field(f, 'to_call', 'To'), field(f, 'at_bbs', '@ BBS'),
      field(f, 'from_call', 'From'), field(f, 'subject', 'Subject'),
      field(f, 'body', 'Text', 'textarea', null, 'full')),
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', onclick: guard(async () => { await api('PATCH', `/api/messages/${m.num}`, f); toast('Saved'); messageDetail(m.num); }) }, 'Save'),
      h('button', { class: 'btn', onclick: () => messageDetail(m.num) }, 'Cancel')));
}

function compose(pre = {}) {
  const f = { type: 'P', to: '', at: '', subject: '', body: '', ...pre };
  openDrawer(drawerHead('New message'),
    h('div', { class: 'form-grid' },
      field(f, 'type', 'Type', 'select', [['P', 'Private'], ['B', 'Bulletin'], ['T', 'NTS traffic']]),
      field(f, 'to', 'To (call or category)'),
      field(f, 'at', '@ BBS or distribution (WW, USA, #WOR…)', 'text', null, 'full'),
      field(f, 'subject', 'Subject', 'text', null, 'full'),
      field(f, 'body', 'Text', 'textarea', null, 'full')),
    h('div', { class: 'muted' }, 'Private mail without @ goes to the addressee’s home BBS from the white pages, or stays here.'),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: guard(async () => {
      const m = await api('POST', '/api/messages', f);
      toast(`Message #${m.num} saved`);
      messageDetail(m.num);
    }) }, 'Send')));
}

// ------------------------------------------------------------------ form helpers

const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
function setPath(o, p, v) { const ks = p.split('.'); const last = ks.pop(); const t = ks.reduce((a, k) => (a[k] ??= {}), o); t[last] = v; }

/** A labelled input bound to obj[path]. kind: text|number|password|textarea|select|check|list|map */
function field(obj, path, label, kind = 'text', options = null, cls = '') {
  const v = getPath(obj, path);
  let input;
  if (kind === 'check') {
    input = h('input', { type: 'checkbox', checked: !!v, onchange: e => setPath(obj, path, typeof v === 'number' ? (e.target.checked ? 1 : 0) : e.target.checked) });
    return h('label', { class: 'check ' + cls }, input, label);
  }
  if (kind === 'select') {
    input = h('select', { onchange: e => setPath(obj, path, e.target.value) }, options.map(([k, t]) => h('option', { value: k, selected: String(v) === String(k) }, t)));
  } else if (kind === 'textarea') {
    input = h('textarea', { rows: 10, value: v ?? '', oninput: e => setPath(obj, path, e.target.value) });
  } else if (kind === 'list') {
    input = h('input', { value: (v || []).join(' '), oninput: e => setPath(obj, path, e.target.value.split(/[\s,]+/).filter(Boolean)) });
  } else if (kind === 'map') {
    input = h('input', { value: Object.entries(v || {}).map(([k, x]) => `${k}=${x}`).join(' '),
      oninput: e => setPath(obj, path, Object.fromEntries(e.target.value.split(/[\s,]+/).filter(s => s.includes('=')).map(s => { const [k, x] = s.split('='); return [k.toUpperCase(), Number(x) || 0]; }))) });
  } else {
    // password boxes here hold partners' and users' passwords, never the signed-in sysop's own:
    // stop the browser filling in a saved login
    input = h('input', { type: kind, value: v ?? '', ...(kind === 'password' ? { autocomplete: 'new-password' } : {}),
      oninput: e => setPath(obj, path, kind === 'number' ? Number(e.target.value) : e.target.value) });
  }
  return h('label', { class: cls }, label, input);
}

// ------------------------------------------------------------------ forwarding

VIEWS.forward = async view => {
  const [st, cfg] = await Promise.all([get('/api/forward'), get('/api/config')]);
  actions(h('button', { class: 'btn primary', onclick: () => editPartner(cfg, null) }, '＋ Add partner'));
  const byCall = Object.fromEntries(st.map(s => [s.call, s]));
  const cards = cfg.forwarding.partners.map((p, i) => {
    const s = byCall[p.call.toUpperCase().replace(/-\d+$/, '')] || {};
    const c = p.connect;
    return h('div', { class: 'card card-body partner' },
      h('div', { class: 'row1' }, h('span', { class: 'call' }, p.call),
        h('span', { class: `pill ${p.enabled ? 'ok' : 'warn'}` }, p.enabled ? 'enabled' : 'disabled'),
        h('span', { class: 'pill' }, p.protocol.toUpperCase()),
        s.running ? h('span', { class: 'pill ok' }, 'forwarding…') : null,
        h('span', { style: { marginLeft: 'auto' }, class: 'actions' },
          h('button', { class: 'btn small', disabled: s.running || !p.enabled, onclick: guard(async () => { await api('POST', `/api/forward/${p.call}/start`, {}); toast(`Forwarding to ${p.call}…`); }) }, 'Forward now'),
          h('button', { class: 'btn small', onclick: () => showQueue(p.call) }, `Queue (${s.pending ?? 0})`),
          h('button', { class: 'btn small', onclick: () => editPartner(cfg, i) }, 'Edit'))),
      h('div', { class: 'meta' }, c.via === 'telnet' ? `telnet ${c.host}:${c.port}` : `AX.25 ${c.agw || ''} port ${c.radioPort ?? 0} → ${c.target || p.call}${c.digis?.length ? ' via ' + c.digis.join(',') : ''}`,
        `  ·  every ${p.intervalMin || '—'} min${p.poll === false ? ' (only with mail)' : ''}`),
      h('div', { class: 'chips' }, h('span', { class: 'muted' }, 'Routes:'), (p.routes.length ? p.routes : ['—']).map(r => h('span', { class: 'pill P' }, r)),
        h('span', { class: 'muted', style: { marginLeft: '10px' } }, 'Bulletins:'), (p.bulletins.length ? p.bulletins : ['—']).map(r => h('span', { class: 'pill B' }, r))),
      h('div', { class: 'meta' }, `Last: ${s.lastAttempt ? ago(s.lastAttempt) : 'never'}${s.lastResult ? ' — ' + s.lastResult : ''}  ·  ${s.sent ?? 0} sent in total`));
  });
  view.replaceChildren(
    ...(cfg.forwarding.enabled ? [] : [h('div', { class: 'page-alert' }, 'Forwarding is switched off in Settings.')]),
    ...(cards.length ? cards : [h('div', { class: 'card empty' }, 'No forwarding partners yet. Add the BBSs you exchange mail with.')]),
    card('How routing works', h('div', { class: 'card-body muted' },
      'Private mail goes to the first partner whose call is the first part of the @BBS address, or whose route patterns match the address or any part of it (wildcards * and ?, e.g. ', h('span', { class: 'mono' }, 'K7*  *.#WOR.*  OR  USA'), '). ',
      'Bulletins go to every partner whose bulletin list matches a part of the distribution (WW, USA, NOAM, #WOR…), except the BBS it came from and any BBS already in its R: lines.')));
  S.live.forward = () => render();
};

async function showQueue(call) {
  const rows = await get(`/api/forward/${call}/queue`);
  openDrawer(drawerHead(`Queue for ${call}`), h('div', { class: 'card' }, table([
    { t: '#', num: true, f: m => m.num }, { t: 'TS', f: m => typePill(m.type, m.status) },
    { t: 'To', cls: 'call', f: m => m.to_call }, { t: '@', f: m => m.at_bbs }, { t: 'Subject', f: m => m.subject }, { t: 'Size', num: true, f: m => m.size },
  ], rows, m => messageDetail(m.num))));
}

function editPartner(cfg, idx) {
  const isNew = idx === null;
  const p = isNew ? { call: '', enabled: true, intervalMin: 30, poll: true, protocol: 'auto', routes: [], bulletins: ['WW', 'USA', 'NOAM'], blockSize: 10000,
    connect: { via: 'telnet', host: '', port: 6300, agw: cfg.agw[0]?.name || '', radioPort: 0, target: '', digis: [], script: [] } }
    : JSON.parse(JSON.stringify(cfg.forwarding.partners[idx]));
  p.connect.script ??= [];
  p.connect.digis ??= [];
  const scriptText = { v: p.connect.script.map(s => s.expect !== undefined ? `expect ${s.expect}` : `send ${s.send}`).join('\n') };
  const viaBox = h('div', { class: 'form-grid full' });
  const drawVia = () => viaBox.replaceChildren(...(p.connect.via === 'telnet'
    ? [field(p, 'connect.host', 'Host'), field(p, 'connect.port', 'Port', 'number'),
      field(p, 'connect.password', 'Our password on their BBS (answers Callsign/Password prompts)', 'password', null, 'full')]
    : [field(p, 'connect.agw', 'AGW engine', 'select', cfg.agw.map(a => [a.name, a.name])), field(p, 'connect.radioPort', 'Radio port', 'number'),
      field(p, 'connect.target', 'Connect to (call-SSID)'), field(p, 'connect.digis', 'Digipeaters', 'list')]));
  drawVia();
  openDrawer(drawerHead(isNew ? 'New partner' : `Partner ${p.call}`),
    h('div', { class: 'form-grid' },
      field(p, 'call', 'BBS callsign'),
      field(p, 'protocol', 'Protocol', 'select', [['auto', 'Auto (best both support)'], ['b1', 'FBB B1 compressed'], ['b', 'FBB B compressed'], ['fbb', 'FBB ascii'], ['mbl', 'MBL/RLI']]),
      field(p, 'enabled', 'Enabled', 'check'),
      field(p, 'poll', 'Connect at every interval even without mail', 'check'),
      field(p, 'intervalMin', 'Interval (minutes, 0 = manual)', 'number'),
      field(p, 'blockSize', 'Max bytes per proposal block', 'number'),
      h('label', { class: 'full' }, 'Connect via', h('select', { onchange: e => { p.connect.via = e.target.value; drawVia(); } },
        h('option', { value: 'telnet', selected: p.connect.via === 'telnet' }, 'Telnet / TCP'), h('option', { value: 'agw', selected: p.connect.via === 'agw' }, 'AX.25 radio (AGW engine)'))),
      viaBox,
      h('label', { class: 'full' }, 'Connect script — one step per line: “expect text” or “send text” (node hops, logins); “send {password}” sends the password above',
        h('textarea', { rows: 4, value: scriptText.v, oninput: e => { scriptText.v = e.target.value; } })),
      field(p, 'routes', 'Private routes (space separated, wildcards ok)', 'list', null, 'full'),
      field(p, 'bulletins', 'Bulletin areas', 'list', null, 'full'),
      field(p, 'password', 'Password they use to log in here by telnet (optional)', 'password', null, 'full')),
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', onclick: guard(async () => {
        if (!p.call) throw new Error('callsign required');
        p.call = p.call.toUpperCase().trim();
        p.connect.script = scriptText.v.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
          const m = /^(expect|send)\s?(.*)$/i.exec(l);
          if (!m) throw new Error(`script line "${l}" must start with expect or send`);
          return m[1].toLowerCase() === 'expect' ? { expect: m[2] } : { send: m[2] };
        });
        const next = JSON.parse(JSON.stringify(cfg));
        if (isNew) next.forwarding.partners.push(p); else next.forwarding.partners[idx] = p;
        await api('PUT', '/api/config', next);
        toast('Partner saved'); closeDrawer(); render();
      }) }, 'Save'),
      !isNew ? h('button', { class: 'btn danger', onclick: guard(async () => {
        if (!confirm(`Remove partner ${p.call}? Queued messages stay in the database.`)) return;
        const next = JSON.parse(JSON.stringify(cfg));
        next.forwarding.partners.splice(idx, 1);
        await api('PUT', '/api/config', next);
        closeDrawer(); render();
      }) }, 'Remove') : null));
}

// ------------------------------------------------------------------ email gateway

function emailSettingsCard(cfg, sec) {
  const testTo = { to: '' };
  const out = h('div', { class: 'muted full' });
  return sec('Email (personal mail to approved users’ email; their replies and new personal mail come back)',
    field(cfg, 'email.enabled', 'Email gateway on', 'check'), field(cfg, 'email.allowNew', 'Allow new messages by email (not only replies), with the user’s personal key', 'check'),
    field(cfg, 'email.address', 'BBS mailbox (From and Reply-To), e.g. bbs@na7kr.us'), field(cfg, 'email.fromName', 'Sender name ($C = BBS call)'),
    field(cfg, 'email.smtp.host', 'Send through (mail relay host)'), field(cfg, 'email.smtp.port', 'Relay port', 'number'),
    field(cfg, 'email.imap.host', 'Mailbox server (IMAP)'), field(cfg, 'email.imap.port', 'IMAP port', 'number'),
    field(cfg, 'email.imap.user', 'Mailbox login (empty = the BBS mailbox address)'), field(cfg, 'email.imap.pass', 'Mailbox password', 'password'),
    field(cfg, 'email.imap.tls', 'TLS (port 993)', 'check'), field(cfg, 'email.pollSec', 'Check the mailbox every (seconds)', 'number'),
    field(cfg, 'email.keepDays', 'Delete handled mail from the mailbox after (days)', 'number'), h('div'),
    field(cfg, 'email.repliesPerEmail', 'Replies allowed to one email', 'number'), field(cfg, 'email.perUserPerDay', 'Messages by email per user per day', 'number'),
    field(cfg, 'email.webUrl', 'Web page address for links (https://bbs.example.org)'), field(cfg, 'email.telnetHint', 'Telnet address shown in emails (host port)'),
    field(testTo, 'to', 'Send a test email to'),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: guard(async () => { out.textContent = 'Testing… (save settings first)'; const r = await api('POST', '/api/email/test', testTo); out.textContent = `Test email: ${r.sent}. Mailbox: ${r.mailbox}.`; }) }, 'Test'),
      h('button', { class: 'btn', onclick: guard(async () => { const r = await api('POST', '/api/email/poll', {}); out.textContent = `Mailbox check: ${r.result}.`; }) }, 'Check mailbox now')),
    out,
    h('div', { class: 'muted full' }, 'Users ask on their web page (My account), confirm by a link, and you approve them under Users. Only personal mail goes out, and only personal mail comes back: never bulletins.'));
}

async function emailRequestsCard() {
  const d = await get('/api/email/admin');
  if (!d.users.length && !d.on) return null;
  const act = (call, action) => guard(async () => {
    if (action === 'remove' && !confirm(`Turn email off for ${call}?`)) return;
    await api('POST', `/api/email/admin/${encodeURIComponent(call)}`, { action }); toast('Done'); render();
  });
  const label = { unconfirmed: 'waiting for the user to confirm', requested: 'confirmed, waiting for you', approved: 'on', refused: 'refused' };
  const users = table([
    { t: 'Call', cls: 'call', f: u => u.call },
    { t: 'Email', f: u => u.address },
    { t: 'State', f: u => h('span', { class: `pill ${u.status === 'approved' ? 'ok' : u.status === 'requested' ? 'warn' : u.status === 'refused' ? 'err' : ''}` }, label[u.status] || u.status) },
    { t: 'Asked', f: u => ago(u.requested) },
    { t: '', f: u => h('div', { class: 'chips' },
      u.status === 'requested' || u.status === 'refused' ? h('button', { class: 'btn small primary', onclick: act(u.call, 'approve') }, 'Approve') : null,
      u.status === 'requested' ? h('button', { class: 'btn small', onclick: act(u.call, 'refuse') }, 'Refuse') : null,
      h('button', { class: 'btn small danger', onclick: act(u.call, 'remove') }, u.status === 'approved' ? 'Turn off' : 'Remove')) },
  ], d.users);
  const log = d.log.length ? table([
    { t: 'When', f: l => ago(l.ts) }, { t: 'From', f: l => l.call || l.from_addr }, { t: 'Subject', f: l => l.subject }, { t: 'Result', f: l => l.result },
  ], d.log.slice(0, 15)) : h('div', { class: 'muted' }, 'Nothing arrived by email yet.');
  return card(`Email forwarding${d.on ? '' : ' (off: turn it on in Settings)'}`, h('div', { class: 'card-body' },
    d.users.length ? users : h('div', { class: 'muted' }, 'No requests yet. Users ask on their web page under My account.'),
    h('div', { class: 'section-title' }, `From the mailbox${d.lastPoll ? ` · checked ${ago(d.lastPoll)}${d.lastPollOk ? '' : ' (failed: see Logs)'}` : ''}`), log));
}

async function emailAccountCard() {
  let e;
  try { e = await get('/api/email'); } catch { return null; }
  if (!e.available) return null;
  const f = { address: e.address };
  const body = h('div', { class: 'card-body form-grid' });
  const states = {
    none: 'Get your personal mail by email too, and answer it by email.',
    unconfirmed: `We sent a link to ${e.address}. Open it to confirm the address.`,
    requested: `${e.address} is confirmed. Waiting for the sysop to approve it.`,
    approved: `On: personal mail for you also goes to ${e.address}.`,
    refused: 'The sysop did not approve email for you. You can ask again.',
  };
  body.append(h('div', { class: 'full' }, states[e.status] || ''));
  if (e.status === 'approved') {
    body.append(h('div', { class: 'full muted' },
      `Reply to those emails to answer by packet: keep the subject (its [${e.call} #number:code] part is the password for that reply) and write above the quoted text. `,
      'Bulletins cannot be sent by email.'));
    if (e.allowNew) {
      body.append(
        h('div', { class: 'full' }, 'Your personal key: ', h('b', { class: 'mono', style: { fontSize: '18px', letterSpacing: '2px' } }, e.key), ' — keep it to yourself.'),
        h('div', { class: 'full muted' }, `For new personal mail, email ${e.bbsAddress} with the subject `, h('span', { class: 'mono' }, `[${e.call}:${e.key}][CALL][Your subject]`),
          ', or ', h('span', { class: 'mono' }, `[${e.call}:${e.key}][CALL@BBS.#AREA.ST.USA.NOAM][Your subject]`), ' for someone at another BBS.'),
        h('div', {}, h('button', { class: 'btn', onclick: guard(async () => { if (!confirm('Make a new key? The old one stops working.')) return; await api('POST', '/api/email/key', {}); toast('New key made'); render(); }) }, 'Make a new key')));
    }
  }
  if (e.status === 'none' || e.status === 'refused' || e.status === 'unconfirmed') {
    body.append(field(f, 'address', 'Your email address'),
      h('div', {}, h('button', { class: 'btn primary', onclick: guard(async () => { await api('POST', '/api/email', f); toast('Check your email for the link'); render(); }) }, e.status === 'unconfirmed' ? 'Send the link again' : 'Ask for email')));
  }
  if (e.status !== 'none') body.append(h('div', {}, h('button', { class: 'btn danger', onclick: guard(async () => { await api('DELETE', '/api/email'); toast('Email is off'); render(); }) }, e.status === 'approved' ? 'Turn email off' : 'Cancel')));
  return card('Email', body);
}

// ------------------------------------------------------------------ users

VIEWS.users = async view => {
  actions(h('button', { class: 'btn primary', onclick: () => { const c = prompt('Callsign of the new user'); if (c) editUser(c.toUpperCase().trim(), true); } }, '＋ Add user'));
  const q = h('input', { type: 'search', placeholder: 'Filter by call, name, home BBS…' });
  const out = h('div');
  const users = await get('/api/users');
  const draw = () => {
    const f = q.value.toUpperCase();
    const rows = users.filter(u => !f || `${u.call} ${u.name} ${u.home_bbs} ${u.qth}`.toUpperCase().includes(f));
    out.replaceChildren(table([
      { t: 'Call', cls: 'call', f: u => u.call },
      { t: 'Name', f: u => u.name },
      { t: 'Home BBS', f: u => h('span', { class: 'mono' }, u.home_bbs) },
      { t: 'QTH', f: u => u.qth },
      { t: 'Logins', num: true, f: u => u.logins },
      { t: 'Last', f: u => ago(u.last_login) },
      { t: 'Flags', f: u => h('div', { class: 'chips' }, u.is_sysop ? h('span', { class: 'pill ok' }, 'sysop') : null, u.is_bbs ? h('span', { class: 'pill B' }, 'BBS') : null,
        u.excluded ? h('span', { class: 'pill err' }, 'excluded') : null, u.has_password ? h('span', { class: 'pill' }, 'telnet') : null) },
    ], rows, u => editUser(u.call)));
  };
  q.addEventListener('input', draw);
  draw();
  const acc = await sharedAccountsCard(() => render()).catch(() => null);
  const em = await emailRequestsCard().catch(() => null);
  view.replaceChildren(...(em ? [em] : []), ...(acc ? [acc] : []), h('div', { class: 'toolbar' }, q, h('span', { class: 'muted' }, `${users.length} users`)), h('div', { class: 'card' }, out));
};

async function editUser(call, isNew = false) {
  const u = isNew ? { call, name: '', home_bbs: '', qth: '', zip: '', locator: '', page_lines: 0, expert: 0, show_headers: 0, is_sysop: 0, is_bbs: 0, excluded: 0, notes: '', connects: [] }
    : await get(`/api/users/${encodeURIComponent(call)}`);
  const f = { ...u, password: '', must_change: 1 }; // a password the sysop types is temporary unless unticked
  openDrawer(drawerHead(isNew ? `New user ${call}` : call, u.is_sysop ? h('span', { class: 'pill ok' }, 'sysop') : null),
    h('div', { class: 'form-grid' },
      field(f, 'name', 'Name'), field(f, 'home_bbs', 'Home BBS'),
      field(f, 'qth', 'QTH'), field(f, 'zip', 'Zip'),
      field(f, 'locator', 'Locator'), field(f, 'page_lines', 'Lines per page', 'number'),
      field(f, 'is_sysop', 'Sysop', 'check'), field(f, 'is_bbs', 'Is a BBS (terse prompts, may send as others)', 'check'),
      field(f, 'excluded', 'Excluded (refused at connect)', 'check'), field(f, 'expert', 'Expert mode', 'check'),
      field(f, 'password', u.has_password ? 'New password for telnet and web (leave empty to keep)' : 'Password for telnet and web', 'password', null, 'full'),
      field(f, 'must_change', 'Temporary: they must choose their own at next sign-in', 'check', null, 'full'),
      field(f, 'notes', 'Sysop notes', 'textarea', null, 'full')),
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', onclick: guard(async () => {
        const body = { ...f, must_change: !!f.must_change }; delete body.connects; if (!body.password) delete body.password;
        await api('PUT', `/api/users/${encodeURIComponent(call)}`, body);
        toast('User saved'); closeDrawer(); if (S.view === 'users') render();
      }) }, 'Save'),
      u.has_password ? h('button', { class: 'btn', onclick: guard(async () => { await api('PUT', `/api/users/${encodeURIComponent(call)}`, { clear_password: true }); toast('Password cleared'); editUser(call); }) }, 'Clear password') : null,
      !isNew ? h('button', { class: 'btn danger', onclick: guard(async () => { if (!confirm(`Delete user ${call}?`)) return; await api('DELETE', `/api/users/${encodeURIComponent(call)}`); closeDrawer(); render(); }) }, 'Delete') : null),
    !isNew ? h('div', { class: 'section-title' }, 'Recent connections') : null,
    !isNew ? h('div', { class: 'card' }, table([
      { t: 'Port', f: c => c.port }, { t: 'Kind', f: c => c.kind }, { t: 'Start', f: c => fdate(c.start) },
      { t: 'Length', f: c => c.end ? `${Math.round((c.end - c.start) / 60000)} min` : 'now' },
    ], u.connects || [])) : null);
}

// ------------------------------------------------------------------ white pages

VIEWS.wp = async view => {
  const q = h('input', { type: 'search', placeholder: 'Call, home BBS or name (wildcards ok)' });
  const out = h('div', { class: 'card' });
  let timer;
  const load = guard(async () => {
    const rows = await get('/api/wp?q=' + encodeURIComponent(q.value || '*'));
    out.replaceChildren(table([
      { t: 'Call', cls: 'call', f: e => e.call }, { t: 'Name', f: e => e.name }, { t: 'Home BBS', f: e => h('span', { class: 'mono' }, e.home_bbs) },
      { t: 'Zip', f: e => e.zip }, { t: 'QTH', f: e => e.qth }, { t: 'Updated', f: e => fdate(e.updated) },
      { t: 'Source', f: e => h('span', { class: 'pill', title: { U: 'user update here', WP: 'WP message', R: 'guessed from R: lines' }[e.source] || '' }, e.source) },
    ], rows));
  });
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  view.replaceChildren(h('div', { class: 'toolbar' }, q), out);
  await load();
};

// ------------------------------------------------------------------ 7PLUS

VIEWS.sevenplus = async view => {
  const out = h('div', { class: 'card' });
  const info = h('div', { class: 'muted' });
  const status = r => r.status === 'done' ? h('span', { class: 'pill ok' }, 'decoded')
    : r.status === 'failed' ? h('span', { class: 'pill err' }, 'gave up')
    : h('span', { class: 'pill warn' }, r.requests ? `asked ${r.requests}×` : 'collecting');
  const load = guard(async () => {
    const d = await get('/api/sevenplus');
    info.textContent = `Decoded files are saved in ${d.dir} on the file server, parts in ${d.dir}/parts. ` +
      'Incomplete files: the sender gets an error report when nothing new arrived for the set time (Settings).';
    out.replaceChildren(table([
      { t: 'File', f: r => r.status === 'done' && r.file ? h('a', { href: `/api/files/download?path=${encodeURIComponent(r.file)}` }, r.full_name) : r.full_name },
      { t: 'From', cls: 'call', f: r => r.from_call + (r.reply_at ? ' @ ' + r.reply_at.split('.')[0] : '') },
      { t: 'Size', num: true, f: r => r.length },
      { t: 'Parts', f: r => `${r.parts_seen ? r.parts_seen.split(',').length : 0} / ${r.parts}` },
      { t: 'Missing lines', num: true, f: r => r.status === 'done' ? '' : r.missing },
      { t: 'Status', f: status },
      { t: 'Updated', f: r => ago(r.updated) },
      { t: '', f: r => h('span', { class: 'actions' },
        r.status === 'collecting' ? h('button', { class: 'btn small', title: 'Mail an error report to the sender now', onclick: guard(async ev => { ev.stopPropagation(); const x = await api('POST', `/api/sevenplus/${r.key}/request`, {}); toast(`Request: ${x.result}`); load(); }) }, 'Request now') : null,
        h('button', { class: 'btn small', title: 'Forget this file (deletes its parts, keeps a decoded file)', onclick: guard(async ev => { ev.stopPropagation(); if (confirm(`Forget ${r.full_name}?`)) { await api('DELETE', `/api/sevenplus/${r.key}`); load(); } }) }, 'Forget')) },
    ], d.files));
    if (!d.files.length) out.replaceChildren(h('div', { class: 'card-body muted' }, 'No 7PLUS files received yet.'));
  });
  S.live.sevenplus = () => load();
  view.replaceChildren(h('div', { class: 'card card-body' }, info), out);
  await load();
};

// ------------------------------------------------------------------ files

VIEWS.files = async view => {
  let cur = '';
  const out = h('div', { class: 'card' });
  const crumbs = h('div', { class: 'breadcrumb' });
  const upload = h('input', { type: 'file', multiple: true, style: { display: 'none' }, onchange: guard(async e => {
    for (const file of e.target.files) {
      const r = await fetch(`/api/files/upload?path=${encodeURIComponent(cur)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'x-fbb': '1' }, body: file });
      if (!r.ok) throw new Error((await r.json()).error);
    }
    toast('Uploaded'); e.target.value = ''; load(cur);
  }) });
  actions(h('button', { class: 'btn', onclick: guard(async () => { const n = prompt('Folder name'); if (n) { await api('POST', `/api/files/mkdir?path=${encodeURIComponent(cur)}`, { name: n }); load(cur); } }) }, '＋ Folder'),
    h('button', { class: 'btn primary', onclick: () => upload.click() }, '⇪ Upload'), upload);
  const load = guard(async p => {
    const d = await get('/api/files?path=' + encodeURIComponent(p));
    cur = d.path;
    const parts = cur ? cur.split('/') : [];
    crumbs.replaceChildren(h('a', { onclick: () => load('') }, 'files'), ...parts.flatMap((x, i) => ['/', h('a', { onclick: () => load(parts.slice(0, i + 1).join('/')) }, x)]));
    const items = d.items.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    out.replaceChildren(table([
      { t: 'Name', f: i => i.dir ? h('a', { onclick: () => load((cur ? cur + '/' : '') + i.name) }, '▸ ' + i.name + '/') : h('a', { href: `/api/files/download?path=${encodeURIComponent((cur ? cur + '/' : '') + i.name)}` }, i.name) },
      { t: 'Size', num: true, f: i => i.dir ? '' : i.size.toLocaleString() },
      { t: 'Modified', f: i => fdate(i.mtime) },
      { t: '', f: i => h('button', { class: 'btn small danger', onclick: guard(async () => { if (!confirm(`Delete ${i.name}${i.dir ? ' and everything in it' : ''}?`)) return; await api('DELETE', `/api/files?path=${encodeURIComponent((cur ? cur + '/' : '') + i.name)}`); load(cur); }) }, 'Delete') },
    ], items));
  });
  view.replaceChildren(h('div', { class: 'muted' }, 'This is what users see with W / D / YD and what they upload with U / YU.'), crumbs, out);
  await load('');
};

// ------------------------------------------------------------------ monitor

// ------------------------------------------------------------------ stats (stats.js draws the page)

// every subject in the period, most used first, in a scrolling list
function statsSubjects(rows) {
  const el = statsRank(rows);
  el.classList.add('scroll');
  return el;
}

VIEWS.stats = view => statsPage(view, (s, per) => {
  const t = s.totals, b = s.buckets;
  const kinds = s.loginsByKind.map(k => `${statsN(k.n)} ${k.k}`).join(', ') || 'none';
  return [
    h('div', { class: 'stats' },
      statsTile('Messages in', t.received, `${statsN(t.local)} written here, ${statsN(t.forwardedIn)} forwarded in`, true),
      statsTile('Forwarded out', t.sent, 'messages sent to partners'),
      statsTile('Personal', t.personal, t.traffic ? `and ${statsN(t.traffic)} NTS traffic` : 'private mail received'),
      statsTile('Bulletins', t.bulletins, 'bulletins received'),
      statsTile('Forwarding sessions', t.sessions, `${statsN(t.partners)} partner${t.partners === 1 ? '' : 's'}${t.failed ? `, ${statsN(t.failed)} failed` : ''}`),
      statsTile('Logins', t.logins, kinds),
      statsTile('Users', t.users, 'different calls logged in')),
    card(`Messages in per ${per}`, statsBars(s, i => [b[i].personal, b[i].bulletins, b[i].traffic],
      i => `${statsN(b[i].personal)} personal, ${statsN(b[i].bulletins)} bulletins${b[i].traffic ? `, ${statsN(b[i].traffic)} traffic` : ''}`), statsKey('personal', 'bulletins', 'NTS traffic')),
    card(`Forwarded out per ${per}`, statsBars(s, i => b[i].out, i => `${statsN(b[i].out)} messages in ${statsN(b[i].sessions)} forwarding sessions`, ['var(--bull)'])),
    card(`Logins per ${per}`, statsBars(s, i => b[i].logins, i => `${statsN(b[i].logins)} logins by ${statsN(b[i].users)} users`)),
    h('div', { class: 'grid g2' },
      card('Forwarding by partner', statsRank(s.partners, x => x.k,
        x => `${statsN(x.received)} in, ${statsN(x.sent)} out${x.failed ? `, ${statsN(x.failed)} failed` : ''}`)),
      card('Where messages came from', statsRank(s.sources))),
    h('div', { class: 'grid g2' },
      card('Top senders (all messages)', statsRank(s.allSenders)),
      card('Top writers (here)', statsRank(s.senders))),
    h('div', { class: 'grid g2' },
      card('Bulletins by To (ALL, DX, 7PLUS …)', statsRank(s.bulletinsTo)),
      card('Messages in by type', statsRank([{ k: 'Personal', n: t.personal }, { k: 'Bulletins', n: t.bulletins }, { k: 'NTS traffic', n: t.traffic }].filter(x => x.n)))),
    h('div', { class: 'grid g2' },
      card(`Subjects (${statsN(s.subjects.length)}${s.subjects.length >= 500 ? '+' : ''})`, statsSubjects(s.subjects)),
      card('Logins by how they came in', statsRank(s.loginsByKind))),
    h('div', { class: 'grid g2' }, statsUsersCard(s)),
    statsSource(s, 'logins, messages and forwarding')];
});

VIEWS.monitor = async view => {
  const d = await get('/api/heard');
  const frames = h('div', { class: 'term', style: { height: '46vh' } });
  const addFrame = f => {
    const t = new Date(f.ts);
    const atBottom = frames.scrollHeight - frames.scrollTop - frames.clientHeight < 40;
    frames.append(h('span', { class: 'tx' }, `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())} ${f.engine}:${f.port} `),
      document.createTextNode(f.text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f]/g, '') + (f.text.endsWith('\n') || f.text.endsWith('\r') ? '' : '\n')));
    while (frames.childNodes.length > 1200) frames.firstChild.remove();
    if (atBottom) frames.scrollTop = frames.scrollHeight;
  };
  d.monitor.forEach(addFrame);
  S.live.monitor = addFrame;
  view.replaceChildren(
    card('Live monitor (all AGW radio ports)', frames),
    card('Stations heard', table([
      { t: 'Call', cls: 'call', f: x => x.call }, { t: 'Port', f: x => x.port }, { t: 'Last heard', f: x => `${fdate(x.last)} (${ago(x.last)})` }, { t: 'Frames', num: true, f: x => x.count },
    ], d.heard)));
  frames.scrollTop = frames.scrollHeight;
};

// ------------------------------------------------------------------ log

VIEWS.log = async view => {
  const box = h('div', { class: 'log', style: { maxHeight: '75vh' } });
  const q = h('input', { type: 'search', placeholder: 'Filter…' });
  const lvl = h('select', {}, h('option', { value: '' }, 'All levels'), h('option', { value: 'warn' }, 'Warnings and errors'), h('option', { value: 'error' }, 'Errors'));
  let all = await get('/api/logs');
  const match = e => (!q.value || `${e.cat} ${e.text}`.toLowerCase().includes(q.value.toLowerCase())) &&
    (!lvl.value || (lvl.value === 'warn' ? e.level !== 'info' : e.level === 'error'));
  const draw = () => box.replaceChildren(...all.filter(match).reverse().slice(0, 1000).map(logRow));
  q.addEventListener('input', draw); lvl.addEventListener('change', draw);
  S.live.log = e => { all.push(e); if (match(e)) box.prepend(logRow(e)); };
  draw();
  view.replaceChildren(h('div', { class: 'toolbar' }, q, lvl), h('div', { class: 'card' }, box));
};

// ------------------------------------------------------------------ settings

VIEWS.settings = async view => {
  const cfg = await get('/api/config');
  const save = guard(async () => {
    const r = await api('PUT', '/api/config', cfg);
    toast(r.restartNeeded ? 'Saved. Restart FBB-NG for port changes to take effect.' : 'Saved.');
  });
  actions(h('button', { class: 'btn', onclick: () => rawConfig(cfg) }, '{ } Raw JSON'), h('button', { class: 'btn primary', onclick: save }, 'Save settings'));

  const agwBox = h('div', { class: 'grid' });
  const drawAgw = () => agwBox.replaceChildren(...cfg.agw.map((a, i) => h('div', { class: 'card card-body' },
    h('div', { class: 'form-grid' },
      field(a, 'name', 'Name'), field(a, 'enabled', 'Enabled', 'check'),
      field(a, 'host', 'Host (Direwolf / SoundModem / BPQ)'), field(a, 'port', 'AGW port', 'number'),
      field(a, 'calls', 'Callsigns to answer (first is used for outgoing)', 'list', null, 'full'),
      field(a, 'radioPorts', 'Radio ports open to users (empty = all)', 'list', null, 'full'),
      field(a, 'monitor', 'Monitor traffic (heard list, Monitor page)', 'check')),
    h('div', { class: 'actions', style: { marginTop: '10px' } }, h('button', { class: 'btn small danger', onclick: () => { cfg.agw.splice(i, 1); drawAgw(); } }, 'Remove engine')))),
    h('div', {}, h('button', { class: 'btn', onclick: () => { cfg.agw.push({ name: `radio${cfg.agw.length + 1}`, enabled: true, host: '127.0.0.1', port: 8000, calls: [cfg.bbs.call + '-1'], monitor: true, radioPorts: [] }); drawAgw(); } }, '＋ Add AGW engine')));
  for (const a of cfg.agw) a.radioPorts = (a.radioPorts || []).map(Number);
  drawAgw();

  const sec = (title, ...kids) => card(title, h('div', { class: 'card-body' }, h('div', { class: 'form-grid' }, ...kids)));
  view.replaceChildren(
    sec('Station',
      field(cfg, 'bbs.call', 'BBS callsign'), field(cfg, 'bbs.hierarchy', 'Hierarchical address (CALL.#AREA.ST.CTRY.CONT)'),
      field(cfg, 'bbs.qth', 'QTH'), field(cfg, 'bbs.locator', 'Locator'),
      field(cfg, 'bbs.zip', 'Zip'), field(cfg, 'bbs.firstMessageNumber', 'First message number (new database only)', 'number'),
      field(cfg, 'bbs.sysopCall', 'Sysop callsign'), field(cfg, 'bbs.sysopName', 'Sysop name'),
      field(cfg, 'bbs.welcome', 'Welcome text ($N name, $C BBS call, $Q QTH, $M last msg, $S sysop)', 'textarea', null, 'full'),
      field(cfg, 'bbs.newUserText', 'Text for new users', 'textarea', null, 'full'),
      field(cfg, 'bbs.sysPassword', 'SYS password string (RF sysop challenge, 30+ characters)', 'password', null, 'full')),
    h('div', { class: 'grid g2' },
      sec('Telnet', field(cfg, 'telnet.enabled', 'Enabled', 'check'), field(cfg, 'telnet.allowNewUsers', 'New users may register a password', 'check'),
        field(cfg, 'telnet.trustedHosts', 'Packet nodes trusted to log users in by callsign (IPs, e.g. 127.0.0.1 for URONode-NG; never sysop)', 'list', null, 'full'),
        field(cfg, 'telnet.bind', 'Listen address'), field(cfg, 'telnet.port', 'Port', 'number')),
      sec('Web console', field(cfg, 'web.enabled', 'Enabled', 'check'), h('div'),
        field(cfg, 'web.bind', 'Listen address (127.0.0.1 = this machine only)'), field(cfg, 'web.port', 'Port', 'number'),
        field(cfg, 'web.trustProxy', 'Reverse proxies in front (their IPs; visitor addresses then come from X-Forwarded-For)', 'list', null, 'full'),
        field(cfg, 'accounts.file', 'Shared accounts file (one password for BBS, cluster and node on this computer; empty = this app’s own; restart after changing)', 'text', null, 'full'))),
    card('AX.25 radio ports via AGWPE', h('div', { class: 'card-body' }, agwBox)),
    h('div', { class: 'grid g2' },
      sec('Forwarding', field(cfg, 'forwarding.enabled', 'Enabled', 'check'), field(cfg, 'forwarding.blockSize', 'Default block size (bytes)', 'number')),
      sec('Limits', field(cfg, 'limits.maxMessageSize', 'Max message size', 'number'), field(cfg, 'limits.idleTimeoutMin', 'Idle timeout (min)', 'number'),
        field(cfg, 'limits.maxChannels', 'Max connected', 'number'))),
    sec('Housekeeping (EPURMESS)',
      field(cfg, 'housekeeping.hour', 'Run at hour (local)', 'number'), field(cfg, 'housekeeping.bulletinDays', 'Bulletin lifetime (days)', 'number'),
      field(cfg, 'housekeeping.bulletinDaysByTo', 'Per category, e.g. WX=3 DX=7 SALE=14', 'map', null, 'full'),
      field(cfg, 'housekeeping.privateReadDays', 'Read/forwarded private kept (days)', 'number'), field(cfg, 'housekeeping.privateUnreadDays', 'Unread private kept (days)', 'number'),
      field(cfg, 'housekeeping.killedPurgeDays', 'Killed messages purged after (days)', 'number'), field(cfg, 'housekeeping.bidKeepDays', 'BIDs remembered (days)', 'number'),
      field(cfg, 'housekeeping.expireFrom', 'Count lifetimes from', 'select', [['received', 'when it arrived here'], ['origin', 'when it was first sent (oldest R: line)']], 'full'),
      h('div', { class: 'full actions' }, h('button', { class: 'btn', onclick: guard(async () => { const r = await api('POST', '/api/housekeeping', {}); toast(`Housekeeping: ${r.killed} killed, ${r.purged} purged`); }) }, 'Run housekeeping now'))),
    h('div', { class: 'grid g2' },
      sec('File server', field(cfg, 'files.enabled', 'Enabled', 'check'), field(cfg, 'files.uploads', 'Allow uploads', 'check'),
        field(cfg, 'files.root', 'Folder (relative to the data folder)'), field(cfg, 'files.maxUpload', 'Max upload (bytes)', 'number')),
      sec('White pages', field(cfg, 'wp.enabled', 'Enabled', 'check'), field(cfg, 'wp.sendUpdates', 'Send daily WP updates to partners', 'check'),
        field(cfg, 'wp.updateTo', 'WP update addressee'))),
    h('div', { class: 'grid g2' },
      sec('7PLUS collection', field(cfg, 'sevenPlus.enabled', 'Collect and decode 7PLUS from all mail', 'check'), field(cfg, 'sevenPlus.keepParts', 'Keep the parts after decoding', 'check'),
        field(cfg, 'sevenPlus.dir', 'Folder in the file server'), field(cfg, 'sevenPlus.requestAfterHours', 'Ask sender for missing lines after (hours)', 'number'),
        field(cfg, 'sevenPlus.maxRequests', 'Error reports per file', 'number'), field(cfg, 'sevenPlus.giveUpDays', 'Give up after (days)', 'number')),
      sec('Mail servers (REQDIR, REQFIL, 7PLSRV)', field(cfg, 'servers.enabled', 'Enabled', 'check'), field(cfg, 'servers.maxFileBytes', 'Largest file sent (bytes)', 'number'),
        field(cfg, 'sevenPlus.linesPerPart', '7PLUS lines per part when sending', 'number'))),
    connectFilterCard(cfg),
    messageFilterCard(cfg),
    sec('Satellites (keps, passes, REQKEP — like FBB’s satellite server and SATUPDAT)',
      field(cfg, 'satellites.enabled', 'Satellite server on (F then T, or SAT)', 'check'), field(cfg, 'satellites.reqkep', 'REQKEP mail server', 'check'),
      field(cfg, 'satellites.fromBulletins', 'Take two-line sets from AMSAT / KEPS bulletins', 'check'),
      field(cfg, 'satellites.celestrakGroup', 'CelesTrak group to fetch (amateur; empty = never use the internet)'),
      field(cfg, 'satellites.updateHours', 'CelesTrak every (hours)', 'number'), field(cfg, 'satellites.dropAfterDays', 'Drop elements older than (days)', 'number'),
      field(cfg, 'satellites.minElevation', 'Lowest pass elevation shown (degrees)', 'number')),
    emailSettingsCard(cfg, sec),
    mysqlArchiveCard(cfg, 'logins, messages and forwarding sessions'),
  );
};

// ------------------------------------------------------------------ connection filter (FBB C_FILTER)

function connectFilterCard(cfg) {
  const cf = cfg.connectFilter;
  cf.calls ??= [];
  const box = h('div');
  const draw = () => box.replaceChildren(
    cf.calls.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Call'), h('th', {}, 'Flag'), h('th', {}, 'Password (for flag 1)'), h('th', {}))),
      h('tbody', {}, cf.calls.map((e, i) => h('tr', {},
        h('td', {}, h('input', { value: e.call, style: { width: '110px' }, oninput: ev => { e.call = ev.target.value.toUpperCase().trim(); } })),
        h('td', {}, h('select', { onchange: ev => { e.flag = Number(ev.target.value); } },
          h('option', { value: 0, selected: e.flag === 0 }, cf.mode === 'open' ? '0 — shut out' : '0 — let in, no password'),
          h('option', { value: 1, selected: e.flag === 1 }, '1 — let in with the password'))),
        h('td', {}, h('input', { value: e.password || '', type: 'text', autocomplete: 'off', placeholder: '8+ characters', oninput: ev => { e.password = ev.target.value; } })),
        h('td', {}, h('button', { class: 'btn small danger', onclick: () => { cf.calls.splice(i, 1); draw(); } }, 'Remove'))))))) : h('div', { class: 'muted' }, 'No calls listed.'),
    h('div', { style: { marginTop: '8px' } }, h('button', { class: 'btn small', onclick: () => { cf.calls.push({ call: '', flag: 1, password: '' }); draw(); } }, '＋ Add call')));
  draw();
  return card('Connection filter (FBB C_FILTER)', h('div', { class: 'card-body' },
    h('div', { class: 'form-grid' },
      h('label', {}, 'Mode', h('select', { onchange: ev => { cf.mode = ev.target.value; draw(); } },
        [['open', 'Open — anyone; listed flag 0 are shut out'], ['closed', 'Closed — only listed calls'], ['readonly', 'Read-only — unlisted calls may read but not send']]
          .map(([v, t]) => h('option', { value: v, selected: cf.mode === v }, t)))),
      field(cfg, 'connectFilter.program', 'External C_FILTER program (optional, FBB exit codes)')),
    h('p', { class: 'muted' }, 'Flag 1 calls get FBB’s challenge on radio and through the node: “NA7KR-1> 12 3 27 8 15 [1763876543]”. They answer with the password letters at those places (in any line of text) or the MD5 of the number and password, as FBB terminal programs do. Telnet and web users have given their own password already. Forwarding partners always get in. Passwords here are kept as typed (the challenge needs them).'),
    box));
}

// ------------------------------------------------------------------ message filter (FBB M_FILTER)

function messageFilterCard(cfg) {
  const mf = cfg.messageFilter;
  mf.rules ??= [];
  const box = h('div');
  const draw = () => box.replaceChildren(
    ...mf.rules.map((r, i) => h('div', { class: 'card card-body', style: { marginBottom: '8px' } }, h('div', { class: 'form-grid' },
      field(r, 'name', 'Name'), field(r, 'enabled', 'Enabled', 'check'),
      field(r, 'type', 'Type', 'select', [['', 'any'], ['P', 'private'], ['B', 'bulletin'], ['T', 'NTS traffic']]),
      field(r, 'action', 'Then', 'select', [['hold', 'hold for the sysop'], ['kill', 'kill'], ['archive', 'archive']]),
      field(r, 'from', 'From (calls, * and ? allowed)'), field(r, 'to', 'To (e.g. SALE, WX, *)'),
      field(r, 'at', '@ BBS or area (e.g. WW, #WOR, N0*)'), field(r, 'subject', 'Title contains (or /regex/)'),
      field(r, 'text', 'Text contains (or /regex/)', 'text', null, 'full'),
      field(r, 'olderThanDays', 'Older than (days, from the oldest R: line; empty or 0 = any age)', 'number'),
      h('div', {}, h('button', { class: 'btn small danger', onclick: () => { mf.rules.splice(i, 1); draw(); } }, 'Remove rule'))))),
    h('button', { class: 'btn small', onclick: () => { mf.rules.push({ enabled: true, name: '', type: '', from: '', to: '', at: '', subject: '', text: '', action: 'hold' }); draw(); } }, '＋ Add rule'));
  draw();
  return card('Message filter (FBB M_FILTER)', h('div', { class: 'card-body' },
    h('p', { class: 'muted' }, 'Every new message, typed here or forwarded in, is checked. The first rule whose filled-in fields all match decides. Held messages wait in Messages (status H) for you to release (REL) or kill; killed and archived ones are not forwarded but their BIDs still stop copies.'),
    box,
    h('div', { class: 'form-grid', style: { marginTop: '10px' } }, field(cfg, 'messageFilter.program', 'External M_FILTER program (optional: FILE TYPE FROM TO 0; exit 1 kill, 2 archive, 3 hold)', 'text', null, 'full'))));
}

// ------------------------------------------------------------------ satellites

VIEWS.satellites = async view => {
  const out = h('div', { class: 'card' });
  const info = h('div', { class: 'card-body muted' });
  const hm = t => new Date(t).toISOString().slice(11, 16) + 'Z';
  const load = guard(async () => {
    const d = await get('/api/satellites');
    info.textContent = `${d.sats.length} satellites. Next passes are over the BBS locator ${d.locator}; users see their own (NL). Users: F then T, or SAT. By mail: SP REQKEP.`;
    out.replaceChildren(d.sats.length ? table([
      { t: 'Satellite', f: r => r.name },
      { t: 'Cat.', num: true, f: r => r.catnr },
      { t: 'Elements', f: r => `${Math.round((Date.now() - r.epoch) / 86400000)} days old` },
      { t: 'From', cls: 'muted', f: r => r.source },
      { t: 'Next pass (UTC)', f: r => r.next ? `${new Date(r.next.aos).toISOString().slice(5, 10)} ${hm(r.next.aos)}–${hm(r.next.los)}, max ${Math.round(r.next.maxEl)}°` : h('span', { class: 'muted' }, 'none in 24 h') },
      { t: 'Notes', f: r => r.notes ? '✓' : '' },
    ], d.sats, r => editSat(r, load)) : h('div', { class: 'card-body muted' }, 'No elements yet. Press “Update from CelesTrak”, paste two-line sets, or wait for an AMSAT / KEPS bulletin.'));
  });
  actions(
    h('button', { class: 'btn', onclick: () => {
      const ta = h('textarea', { rows: 16, placeholder: 'Paste NASA two-line sets (name line, then lines 1 and 2)' });
      openDrawer(drawerHead('Paste Keplerian elements'), ta, h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: guard(async () => {
        const r = await api('POST', '/api/satellites/import', { text: ta.value });
        toast(`${r.sets} sets: ${r.added} new, ${r.updated} updated, ${r.old} not newer`); closeDrawer(); load();
      }) }, 'Import')));
    } }, 'Paste elements'),
    h('button', { class: 'btn primary', onclick: guard(async () => { const r = await api('POST', '/api/satellites/update', {}); toast(r.result); load(); }) }, 'Update from CelesTrak'));
  view.replaceChildren(h('div', { class: 'card' }, info), out);
  await load();
};

function editSat(r, done) {
  const e = { notes: r.notes || '' };
  openDrawer(drawerHead(`${r.name} (${r.catnr})`),
    h('pre', { class: 'mono', style: { whiteSpace: 'pre', overflowX: 'auto' } }, `${r.name}\n${r.line1}\n${r.line2}`),
    h('div', { class: 'muted' }, `Elements of ${new Date(r.epoch).toISOString().slice(0, 16).replace('T', ' ')}Z from ${r.source}.`),
    h('div', { class: 'form-grid', style: { marginTop: '12px' } }, field(e, 'notes', 'Notes users see with C (frequencies, modes, news)', 'textarea', null, 'full')),
    h('div', { class: 'actions' },
      h('button', { class: 'btn danger', onclick: guard(async () => { if (!confirm(`Remove ${r.name}? It comes back with the next update that has it.`)) return; await api('DELETE', `/api/satellites/${r.catnr}`); closeDrawer(); done(); }) }, 'Remove'),
      h('button', { class: 'btn primary', onclick: guard(async () => { await api('POST', `/api/satellites/${r.catnr}`, e); toast('Saved'); closeDrawer(); done(); }) }, 'Save')));
}

function rawConfig(cfg) {
  const ta = h('textarea', { rows: 30, value: JSON.stringify(cfg, null, 2) });
  openDrawer(drawerHead('Raw configuration (fbb.json)'), ta, h('div', { class: 'actions' },
    h('button', { class: 'btn primary', onclick: guard(async () => {
      const next = JSON.parse(ta.value);
      const r = await api('PUT', '/api/config', next);
      toast(r.restartNeeded ? 'Saved. Restart for port changes.' : 'Saved.');
      closeDrawer(); render();
    }) }, 'Save')));
}

// ------------------------------------------------------------------ boot

// ------------------------------------------------------------------ terminal (a BBS session in the browser)

VIEWS.terminal = async view => {
  const term = h('pre', { class: 'term', style: { height: 'calc(100vh - 230px)', minHeight: '300px', whiteSpace: 'pre-wrap', overflowY: 'auto' } });
  const show = () => { term.textContent = S.termBuf; term.scrollTop = term.scrollHeight; };
  const history = []; let hi = 0;
  const input = h('input', { class: 'term-input', placeholder: 'Type a BBS command (L, R 123, SP call, H for help) and press Enter', autocomplete: 'off', spellcheck: false,
    onkeydown: e => {
      if (e.key === 'Enter') { sendLine(input.value); input.value = ''; }
      else if (e.key === 'ArrowUp' && hi > 0) { input.value = history[--hi]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { input.value = hi < history.length - 1 ? history[++hi] : ''; if (hi >= history.length - 1) hi = history.length; e.preventDefault(); }
    } });
  input.addEventListener('paste', e => pasteLines(e, input, sendLine));
  const sendLine = v => { wsSend({ type: 'term', text: v }); termEcho(v); if (v.trim()) { history.push(v); hi = history.length; } };
  // the BBS does not echo, so show the line after the prompt as a terminal would; never a password
  const termEcho = v => { S.termBuf += (/pass(word|wd)?\s*[:>?]\s*$/i.test(S.termBuf.slice(-80)) ? (v ? '••••••' : '') : v) + '\n'; show(); };
  const open = () => { if (!S.termOpen) { S.termOpen = true; wsSend({ type: 'term-open' }); } };
  S.live.term = show;
  S.live['term-closed'] = () => { S.termOpen = false; S.termBuf += '\n*** session closed — press Reconnect\n'; show(); };
  actions(h('button', { class: 'btn', onclick: () => { S.termBuf = ''; show(); } }, 'Clear'),
    h('button', { class: 'btn', onclick: () => { wsSend({ type: 'term-close' }); S.termOpen = false; setTimeout(open, 300); } }, 'Reconnect'));
  view.replaceChildren(h('div', { class: 'card' }, term, input),
    h('div', { class: 'muted', style: { marginTop: '8px' } }, `Your own BBS session as ${S.me?.call}, the same as connecting by telnet. H lists the commands; NP changes your password.`));
  if (S.ws && S.ws.readyState === 1) open(); else S.live.wsOpen = open;
  show();
  input.focus();
};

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

// ------------------------------------------------------------------ my account

function passwordForm(onDone, forced) {
  const p = { old: '', new: '', again: '' };
  const err = h('div', { class: 'error' });
  return h('form', { class: 'card-body form-grid', onsubmit: guard(async e => {
    e.preventDefault();
    err.textContent = '';
    if (p.new !== p.again) { err.textContent = 'The two new passwords are not the same.'; return; }
    await api('POST', '/api/password', { old: p.old, new: p.new });
    toast('Password changed');
    e.target.reset();
    onDone?.();
  }) },
    h('label', {}, forced ? 'Temporary password (from the sysop)' : 'Current password', h('input', { type: 'password', autocomplete: 'current-password', required: true, oninput: e => { p.old = e.target.value; } })),
    h('label', {}, 'New password (6 or more characters)', h('input', { type: 'password', autocomplete: 'new-password', minlength: 6, required: true, oninput: e => { p.new = e.target.value; } })),
    h('label', {}, 'New password again', h('input', { type: 'password', autocomplete: 'new-password', minlength: 6, required: true, oninput: e => { p.again = e.target.value; } })),
    err, h('div', {}, h('button', { class: 'btn primary', type: 'submit' }, 'Change password')));
}

VIEWS.account = async view => {
  const a = await get('/api/account');
  const edit = { name: a.name, qth: a.qth, zip: a.zip, home_bbs: a.home_bbs };
  const em = await emailAccountCard();
  view.replaceChildren(
    card(`${a.call}${a.sysop ? ' · sysop' : ''}`, h('div', { class: 'card-body form-grid' },
      field(edit, 'name', 'Name'), field(edit, 'qth', 'QTH'), field(edit, 'zip', 'Zip'), field(edit, 'home_bbs', 'Home BBS (e.g. NA7KR.#WOR.OR.USA.NOAM)'),
      h('div', {}, h('button', { class: 'btn primary', onclick: guard(async () => { await api('POST', '/api/account', edit); toast('Saved'); }) }, 'Save')),
      h('div', { class: 'muted' }, `Signed in ${a.logins} time${a.logins === 1 ? '' : 's'}. The same details are used on telnet (N, NQ, NZ, NH).`))),
    ...(em ? [em] : []),
    card('Change password', passwordForm()),
    card('Forgot your password?', h('div', { class: 'card-body muted' }, 'Ask the sysop. They set a temporary password, and you choose your own the next time you sign in.')));
};

function forcedChange() {
  $('#login').classList.add('hidden');
  $('#app').classList.add('hidden');
  const box = h('div', { class: 'login' }, h('div', { class: 'login-card' },
    h('div', { class: 'brand big' }, h('span', { class: 'logo' }, '◆'), ' FBB', h('span', { class: 'ng' }, '-NG')),
    h('p', {}, `Welcome ${S.me.call}. You signed in with a temporary password; please choose your own now.`),
    passwordForm(() => { box.remove(); S.me.mustChange = false; start(); }, true)));
  document.body.append(box);
}

async function start() {
  if (S.me?.mustChange) { forcedChange(); return; }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  applyRole();
  if (isSysop()) {
    try {
      const s = await get('/api/status');
      $('#bbs-id').textContent = s.hierarchy;
      document.title = `${s.call} · FBB-NG`;
    } catch { /* shown by view */ }
  } else {
    $('#bbs-id').textContent = S.me.call;
  }
  connectWs();
  render();
}

get('/api/me').then(me => { S.me = me; start(); }).catch(() => showLogin());
