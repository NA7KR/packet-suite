/**
 * File Name app.js
 * NA7KR Packet Suite - Chat-NG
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
/* Chat-NG web page. Plain JS, no build step. All text goes in
   through textContent (h() below), never innerHTML: chat text and calls are untrusted. */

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
    headers: { 'x-chat': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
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
const utc = t => { const d = new Date(t); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z`; };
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
const pill = (ok, yes, no, warn = true) => h('span', { class: 'pill ' + (ok ? 'ok' : warn ? 'warn' : '') }, ok ? yes : no);

// ------------------------------------------------------------------ state

const S = { me: null, status: null, view: 'chat', live: {}, logs: [], ws: null, termBuf: '', termOpen: false, chat: { joined: false, topic: null, lines: [], unread: 0 } };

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
  try { localStorage.setItem('chat-theme', t); } catch { /* private mode */ }
}
try { applyTheme(localStorage.getItem('chat-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')); } catch { applyTheme('dark'); }
$('#theme-btn').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));

function getPath(o, p) { return p.split('.').reduce((a, k) => (a == null ? a : a[k]), o); }
function setPath(o, p, v) { const ks = p.split('.'); const last = ks.pop(); const t = ks.reduce((a, k) => (a[k] ??= {}), o); t[last] = v; }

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
  ws.onopen = () => {
    $('#conn-state').classList.add('up');
    // back after a drop: rejoin the chat if we were in it
    if (S.termOpen) { S.termOpen = false; S.live.reopenTerm?.(); }
    else if (S.chat.joined || S.view === 'chat') { S.chat.joined = false; joinChat(); }
  };
  ws.onclose = () => {
    $('#conn-state').classList.remove('up');
    setTimeout(async () => { try { await get('/api/me'); connectWs(); } catch { /* login shown */ } }, 3000);
  };
  ws.onmessage = ev => {
    const { type, data } = JSON.parse(ev.data);
    switch (type) {
      case 'hello':
        if (S.build && data.build && S.build !== data.build) { location.reload(); return; }
        S.build = data.build;
        if (data.status) setStatus(data.status);
        break;
      case 'status': setStatus(data); break;
      case 'log': S.logs.push(data); if (S.logs.length > 1000) S.logs.shift(); break;
      case 'chat': chatEvent(data); break;
      case 'chat-joined':
        S.chat.joined = !!data.topic;
        if (data.topic && data.topic !== S.chat.topic) { S.chat.topic = data.topic; void loadHistory(); }
        break;
      case 'chat-closed': S.chat.joined = false; break;
      case 'term': S.termBuf = (S.termBuf + data).slice(-200000); break;
      case 'term-closed': S.termOpen = false; break;
    }
    S.live[type]?.(data);
  };
}

function setStatus(s) {
  if (!s) return;
  S.status = s;
  $('#node-id').textContent = `${s.alias}:${s.call}`;
  $('#nav-users').textContent = s.users?.length ?? 0;
  document.title = `${s.alias}:${s.call} · Chat-NG`;
}

// ------------------------------------------------------------------ chat state

function joinChat() { if (!S.chat.joined) wsSend({ type: 'chat-join' }); }

function chatEvent(e) {
  S.chat.lines.push(e);
  if (S.chat.lines.length > 800) S.chat.lines.splice(0, S.chat.lines.length - 800);
  if (S.view !== 'chat' && e.type === 'text') {
    S.chat.unread++;
    $('#nav-unread').textContent = S.chat.unread;
    $('#nav-unread').classList.remove('hidden');
    if (e.to && e.to === S.me?.call) toast(`${e.call} (private): ${e.text}`);
  }
}

async function loadHistory() {
  try {
    const hist = await get(`/api/history?topic=${encodeURIComponent(S.chat.topic || '')}`);
    const lastOld = hist.length ? hist[hist.length - 1].ts : 0;
    const live = S.chat.lines.filter(e => !e.old && (e.type !== 'text' || e.to || e.ts > lastOld));
    S.chat.lines = [...hist.map(x => ({ type: 'text', ts: x.ts, call: x.call, node: x.node, topic: x.topic, text: x.text, old: true })), ...live].slice(-800);
  } catch { /* shown empty */ }
  S.live.redraw?.();
}

// ------------------------------------------------------------------ router

const VIEWS = {};
const TITLES = { chat: 'Chat', links: 'Links & nodes', users: 'Users', log: 'Log', settings: 'Settings', account: 'My account', stats: 'Stats', terminal: 'Terminal' };
const USER_VIEWS = new Set(['chat', 'stats', 'terminal', 'account']);
const isSysop = () => !!S.me?.sysop;

function go(v) { if (location.hash !== '#/' + v) location.hash = '#/' + v; else render(); }

function applyRole() {
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('hidden', !isSysop() && !USER_VIEWS.has(a.dataset.view));
}

async function render() {
  const v = (location.hash.replace(/^#\/?/, '') || 'chat').split('?')[0];
  S.view = VIEWS[v] && (isSysop() || USER_VIEWS.has(v)) ? v : 'chat';
  S.live = {};
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('active', a.dataset.view === S.view);
  $('#view-title').textContent = TITLES[S.view];
  $('#top-actions').replaceChildren();
  $('.side').classList.remove('open');
  const view = $('#view');
  view.classList.toggle('chat-view', S.view === 'chat');
  view.replaceChildren(h('div', { class: 'muted' }, 'Loading…'));
  try { await VIEWS[S.view](view); } catch (e) { view.replaceChildren(h('div', { class: 'card card-body error' }, e.message)); }
}
window.addEventListener('hashchange', render);
for (const a of document.querySelectorAll('#nav a')) a.addEventListener('click', () => go(a.dataset.view));

function actions(...btns) { $('#top-actions').replaceChildren(...btns); }
function card(title, body, extra) {
  return h('div', { class: 'card' }, h('div', { class: 'card-head' }, title, h('span', { class: 'spacer' }), extra), body);
}
function table(cols, rows, onclick, empty = 'Nothing here yet.') {
  if (!rows.length) return h('div', { class: 'empty' }, empty);
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map(c => h('th', { class: c.num ? 'num' : '' }, c.t)))),
    h('tbody', {}, rows.map(r => h('tr', { class: onclick ? 'click' : '', onclick: onclick && (() => onclick(r)) },
      cols.map(c => h('td', { class: [c.num && 'num', c.cls].filter(Boolean).join(' ') }, c.f(r))))))));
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

// ------------------------------------------------------------------ chat

const hhmm = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const sameText = (a, b) => String(a || '').toUpperCase() === String(b || '').toUpperCase();

function chatLine(e) {
  const me = S.me?.call;
  const time = h('span', { class: 'when', title: utcDate(e.ts) }, hhmm(e.ts));
  if (e.type === 'info') return h('div', { class: 'msg info' }, h('pre', {}, e.text));
  if (e.type === 'join') return h('div', { class: 'msg sys' }, time, h('span', {}, `${e.call} (${e.name}${e.qth ? ', ' + e.qth : ''}) joined the chat${S.status && e.node !== S.status.call ? ` at ${e.node}` : ''}, topic ${e.topic}`));
  if (e.type === 'leave') return h('div', { class: 'msg sys' }, time, h('span', {}, `${e.call} left the chat`));
  if (e.type !== 'text') return null;
  if (/^\*\*\* (Left|Joined) Topic: /.test(e.text)) return h('div', { class: 'msg sys' }, time, h('span', {}, `${e.call} ${e.text.slice(4).replace(':', '')}`));
  const priv = !!e.to;
  return h('div', { class: 'msg' + (e.call === me ? ' mine' : '') + (priv ? ' private' : '') + (e.old ? ' old' : '') },
    time, h('span', { class: 'who call', title: [e.name, e.node].filter(Boolean).join(' · ') }, e.call),
    priv ? h('span', { class: 'pill warn' }, e.call === me ? `to ${e.to}` : 'private') : null,
    h('span', { class: 'text' }, e.text));
}

VIEWS.chat = async view => {
  S.chat.unread = 0;
  $('#nav-unread').classList.add('hidden');
  const st = await get('/api/chat');
  setStatus({ ...(S.status || {}), ...st });
  const lines = h('div', { class: 'chat-lines' });
  const topicsBox = h('div', { class: 'chat-side-list' });
  const usersBox = h('div', { class: 'chat-side-list' });
  const topicLabel = h('span', { class: 'pill' }, S.chat.topic ? `# ${S.chat.topic}` : '—');
  const send = text => { if (String(text).trim()) wsSend({ type: 'chat-say', text }); };
  const draw = () => {
    const atBottom = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 80;
    const t = S.chat.topic;
    // command output arrives a line at a time: one block per run of lines
    const merged = [];
    for (const e of S.chat.lines) {
      if (e.type === 'text' && !e.to && t && !sameText(e.topic, t)) continue;
      const last = merged[merged.length - 1];
      if (e.type === 'info' && last?.type === 'info' && e.ts - last.ts < 2000) merged[merged.length - 1] = { ...last, text: last.text + '\n' + e.text, ts: e.ts };
      else merged.push(e);
    }
    const shown = merged.map(chatLine).filter(Boolean);
    lines.replaceChildren(...shown);
    if (!shown.length) lines.append(h('div', { class: 'empty' }, S.chat.joined ? 'Nobody has said anything here yet. Say hello!' : 'Joining the chat…'));
    if (atBottom) lines.scrollTop = lines.scrollHeight;
    topicLabel.textContent = t ? `# ${t}` : '—';
  };
  const drawSide = s => {
    if (!s?.users) return;
    const topics = s.topics.length ? s.topics : [{ topic: 'General', users: [] }];
    topicsBox.replaceChildren(...topics.map(t => h('a', { class: 'side-item' + (sameText(t.topic, S.chat.topic) ? ' active' : ''), title: t.users.join(' '), onclick: () => send(`/t ${t.topic}`) },
      h('span', {}, '# ', t.topic), h('b', { class: 'badge' }, t.users.length))),
      h('a', { class: 'side-item muted', onclick: () => { const n = prompt('Topic name (one word):'); if (n && n.trim()) send(`/t ${n.trim().split(/\s+/)[0]}`); } }, '+ another topic'));
    usersBox.replaceChildren(...s.users.map(u => h('div', { class: 'side-item', title: `${u.name}${u.qth ? ', ' + u.qth : ''} · ${u.nodeAlias}${u.web ? ' (web)' : ''} · idle ${Math.floor(u.idle / 60)} min` },
      h('span', {}, h('span', { class: 'call' }, u.call), ' ', h('span', { class: 'muted small' }, u.name)),
      h('span', { class: 'muted small' }, u.local ? `#${u.topic}` : `${u.nodeAlias} #${u.topic}`),
      u.call !== S.me?.call ? h('a', { class: 'small', title: `Private message to ${u.call}`, onclick: () => { input.value = `/s ${u.call} `; input.focus(); } }, '✉') : null)),
      ...(s.users.length ? [] : [h('div', { class: 'muted small' }, 'Nobody yet.')]));
  };
  const history = [];
  let hi = 0;
  const input = h('input', { class: 'chat-input', placeholder: 'Message · /h for commands · /s CALL text for a private message', autocomplete: 'off', spellcheck: true, maxlength: 2000,
    onkeydown: e => {
      if (e.key === 'Enter') { const v = input.value; if (!v.trim()) return; sendLine(v); input.value = ''; }
      else if (e.key === 'ArrowUp' && hi > 0) { input.value = history[--hi]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { input.value = hi < history.length - 1 ? history[++hi] : ''; if (hi >= history.length - 1) hi = history.length; e.preventDefault(); }
    } });
  const sendLine = v => { send(v); history.push(v); hi = history.length; };
  input.addEventListener('paste', e => pasteLines(e, input, sendLine, { skipBlank: true }));
  S.live.chat = () => draw();
  S.live.redraw = () => draw();
  S.live['chat-joined'] = () => { draw(); drawSide(S.status); };
  S.live['chat-closed'] = () => draw();
  S.live.status = s => drawSide(s);
  actions(topicLabel,
    h('button', { class: 'btn', title: 'Who is on the chat, at every linked node', onclick: () => send('/u') }, 'Users'),
    h('button', { class: 'btn', title: 'Linked chat nodes', onclick: () => send('/p') }, 'Links'),
    h('button', { class: 'btn', onclick: () => send('/h') }, 'Help'),
    h('button', { class: 'btn', title: 'Leave the chat (others see you leave)', onclick: () => { wsSend({ type: 'chat-leave' }); S.chat.joined = false; toast('You left the chat. Open Chat again to come back.'); go('account'); } }, 'Leave'));
  view.replaceChildren(h('div', { class: 'chat-wrap' },
    h('aside', { class: 'chat-side card' }, h('div', { class: 'card-head' }, 'Topics'), topicsBox),
    h('div', { class: 'chat-main card' }, lines, h('div', { class: 'chat-bar' }, input,
      h('button', { class: 'btn primary', onclick: () => { send(input.value); input.value = ''; input.focus(); } }, 'Send'))),
    h('aside', { class: 'chat-side card' }, h('div', { class: 'card-head' }, 'On the chat'), usersBox)));
  drawSide(st);
  if (!S.chat.joined) joinChat();
  draw();
  lines.scrollTop = lines.scrollHeight;
  input.focus();
};

// ------------------------------------------------------------------ links & nodes (sysop)

const LINK_STATE = { up: ['ok', 'up'], setup: ['warn', 'connecting'], failed: ['warn', 'failed'], idle: ['', 'idle'] };

// ------------------------------------------------------------------ terminal

/** The same chat session as telnet, in the browser: /commands, text, the lot. */
VIEWS.terminal = async view => {
  const term = h('pre', { class: 'term' });
  const history = [];
  let hi = 0;
  const input = h('input', { class: 'term-input', placeholder: 'Type to chat, or a /command (/h for the list) and press Enter', autocomplete: 'off', spellcheck: false,
    onkeydown: e => {
      if (e.key === 'Enter') { sendLine(input.value); input.value = ''; }
      else if (e.key === 'ArrowUp' && hi > 0) { input.value = history[--hi]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { input.value = hi < history.length - 1 ? history[++hi] : ''; if (hi >= history.length - 1) hi = history.length; e.preventDefault(); }
    } });
  const sendLine = v => {
    wsSend({ type: 'term', text: v });
    S.termBuf += v + '\n'; // the chat server does not echo; show what was typed
    show();
    if (v.trim()) { history.push(v); hi = history.length; }
  };
  input.addEventListener('paste', e => pasteLines(e, input, sendLine, { skipBlank: true }));
  const show = () => { term.textContent = S.termBuf.replace(/\r/g, ''); term.scrollTop = term.scrollHeight; };
  S.live.term = show;
  const open = () => { if (!S.termOpen) { S.termOpen = true; S.chat.joined = false; wsSend({ type: 'term-open' }); } };
  S.live.reopenTerm = open;
  S.live['term-closed'] = () => { S.termBuf += '\n*** session closed — press Reconnect\n'; show(); };
  actions(
    h('button', { class: 'btn', onclick: () => { S.termBuf = ''; show(); } }, 'Clear'),
    h('button', { class: 'btn', onclick: () => { wsSend({ type: 'term-close' }); S.termOpen = false; setTimeout(open, 300); } }, 'Reconnect'));
  view.replaceChildren(h('div', { class: 'card console' }, term, input),
    h('div', { class: 'muted', style: { marginTop: '8px' } },
      `Your own chat session as ${S.me.call}, the same as telnet. You are in the chat from here or from the Chat page, not both: opening one closes the other.`));
  open();
  show();
  input.focus();
};

VIEWS.links = async view => {
  const draw = async () => {
    const s = await get('/api/status');
    setStatus(s);
    view.replaceChildren(
      card('Links to other chat servers', table([
        { t: 'Link', cls: 'call', f: l => `${l.alias ? l.alias + ':' : ''}${l.call}` },
        { t: 'State', f: l => { const [c, t] = LINK_STATE[l.state] || ['', l.state]; return h('span', { class: 'pill ' + c }, l.enabled ? t : 'off'); } },
        { t: 'How', f: l => l.outbound && l.connect.host ? `${l.connect.host}:${l.connect.port}${l.connect.script.length ? ' → ' + l.connect.script.join(' → ') : ''}` : h('span', { class: 'muted' }, 'it calls us') },
        { t: 'Nodes', num: true, f: l => l.circuit ? l.circuit.nodes.length : '' },
        { t: 'Users', num: true, f: l => l.circuit ? l.circuit.users : '' },
        { t: 'RTT', num: true, f: l => l.circuit && l.circuit.rtt !== null ? `${l.circuit.rtt}s` : '' },
        { t: 'Since', f: l => l.since ? ago(l.since) : '' },
        { t: 'Last error', cls: 'muted', f: l => l.lastError },
        { t: '', f: l => l.state === 'up'
          ? h('button', { class: 'btn small', onclick: guard(async e => { e.stopPropagation(); await api('POST', `/api/links/${encodeURIComponent(l.call)}/disconnect`, {}); toast('Link closed'); }) }, 'Close')
          : l.enabled && l.outbound && l.connect.host && l.state !== 'setup'
            ? h('button', { class: 'btn small', onclick: guard(async e => { e.stopPropagation(); await api('POST', `/api/links/${encodeURIComponent(l.call)}/connect`, {}); toast('Connecting…'); }) }, 'Connect') : null },
      ], s.linkStates, l => editLink(l.call), 'No links yet. Add the chat servers you link with.')),
      card(`Chat nodes reached (${s.nodes.length})`, table([
        { t: 'Node', cls: 'call', f: n => `${n.alias}:${n.call}` }, { t: 'Version', f: n => n.version || h('span', { class: 'muted' }, 'not known') }, { t: 'Through', cls: 'call', f: n => n.via },
      ], s.nodes, null, 'None: no links are up.')),
      card(`Users (${s.users.length})`, table([
        { t: 'Call', cls: 'call', f: u => u.call }, { t: 'Name', f: u => u.name }, { t: 'QTH', f: u => u.qth }, { t: 'Topic', f: u => u.topic },
        { t: 'At', f: u => u.local ? (u.web ? 'here (web)' : 'here') : u.nodeAlias }, { t: 'Idle', f: u => `${Math.floor(u.idle / 60)} min` },
        { t: '', f: u => u.local && u.call !== S.me.call ? h('button', { class: 'btn small', onclick: guard(async () => { if (!confirm(`Disconnect ${u.call}?`)) return; await api('POST', '/api/members/kick', { call: u.call }); }) }, 'Disconnect') : null },
      ], s.users, null, 'Nobody is on the chat.')),
      h('div', { class: 'muted' }, 'Links come up while someone is on the chat and close a little after the last user leaves, as BPQ Chat does. One link is tried at a time, two minutes apart after a failure. A node reached through one link is never linked a second way (that would make a loop).'));
  };
  actions(h('button', { class: 'btn primary', onclick: () => editLink(null) }, '+ Add link'));
  await draw();
  let pending = false;
  S.live.status = () => { if (pending) return; pending = true; setTimeout(() => { pending = false; if (S.view === 'links') void draw(); }, 1000); };
};

async function editLink(call) {
  const cfg = await get('/api/config');
  const idx = call ? cfg.links.findIndex(l => l.call === call) : -1;
  const l = idx >= 0 ? JSON.parse(JSON.stringify(cfg.links[idx]))
    : { call: '', alias: '', enabled: true, outbound: true, connect: { via: 'telnet', host: '', port: 3600, login: [{ expect: 'Callsign', send: '$C' }], script: [] }, password: '' };
  const sec = (title, ...kids) => h('div', { class: 'card' }, h('div', { class: 'card-head' }, title), h('div', { class: 'card-body form-grid' }, ...kids));
  const loginBox = h('div');
  const drawLogin = () => loginBox.replaceChildren(
    ...l.connect.login.map((s, i) => h('div', { class: 'card-body form-grid', style: { borderTop: '1px solid var(--line)' } },
      field(s, 'expect', `Wait for (step ${i + 1})`), field(s, 'send', 'Then send ($C = our chat call)'),
      h('div', {}, h('button', { class: 'btn small danger', onclick: () => { l.connect.login.splice(i, 1); drawLogin(); } }, 'Remove')))),
    h('div', { class: 'card-body' }, h('button', { class: 'btn small', onclick: () => { l.connect.login.push({ expect: '', send: '' }); drawLogin(); } }, '+ Add login step')));
  drawLogin();
  const script = { text: l.connect.script.join('\n') };
  openDrawer(drawerHead(call ? `Link ${call}` : 'New link'),
    sec('The other chat server', field(l, 'call', 'Its callsign (the one it connects to us with, e.g. GB7RDG-1)'), field(l, 'alias', 'Its alias (e.g. RDGCHT)'),
      field(l, 'enabled', 'Enabled', 'check'), field(l, 'outbound', 'We call it (off: we only take its calls)', 'check'),
      field(l, 'password', 'Password it gives when it calls us over the internet (not needed through the node; not case-sensitive, as BPQ upper-cases it)', 'text', null, 'full')),
    sec('How we call it (telnet)', field(l, 'connect.host', 'Host'), field(l, 'connect.port', 'Port', 'number'),
      h('div', { class: 'muted full' },
        h('div', {}, 'Another Chat-NG: its telnet port (3600), login “Callsign” → $C, no commands.'),
        h('div', {}, 'A BPQ node: its FBB port (FBBPORT= in bpq32.cfg; the plain telnet port strips the link frames). It shows no prompts: step 1 wait for nothing → your BPQ user, step 2 wait for nothing → its password. With CHAT as that user’s application (USER=user,pw,CALL,CHAT,) no commands are needed; else “C <node>” … and its chat alias.'),
        h('div', {}, 'BPQ calling us: its OtherChatNodes line ALIAS:CALL|ATTACH <its telnet port>|C <our host> 3600 TELNET <its chat call> <password>, with SecureTelnet=0 on that BPQ telnet port.'),
        h('div', {}, 'Through a packet node’s telnet port: its login steps, then “C <node>” and the far chat alias.'))),
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, 'Telnet login'), loginBox),
    sec('Node commands after the login (one per line; each waits for “Connected”)',
      h('label', { class: 'full' }, 'Commands', h('textarea', { rows: 4, value: script.text, oninput: e => { script.text = e.target.value; } }))),
    h('div', { class: 'actions' },
      idx >= 0 ? h('button', { class: 'btn danger', onclick: guard(async () => {
        if (!confirm(`Delete the link to ${l.call}?`)) return;
        cfg.links.splice(idx, 1); await api('POST', '/api/config', cfg); closeDrawer(); render();
      }) }, 'Delete') : null,
      h('button', { class: 'btn primary', onclick: guard(async () => {
        l.call = l.call.trim().toUpperCase(); l.alias = l.alias.trim().toUpperCase();
        if (!/^[A-Z0-9]{1,6}(-\d{1,2})?$/.test(l.call)) throw new Error('Give the other chat server’s callsign, e.g. GB7RDG-1.');
        if (cfg.links.some((x, i) => i !== idx && x.call === l.call)) throw new Error('There is already a link with that call.');
        l.connect.script = script.text.split('\n').map(x => x.trim()).filter(Boolean);
        if (idx >= 0) cfg.links[idx] = l; else cfg.links.push(l);
        await api('POST', '/api/config', cfg);
        toast('Link saved'); closeDrawer(); render();
      }) }, 'Save')));
}

// ------------------------------------------------------------------ users (sysop)

VIEWS.users = async view => {
  const users = await get('/api/users');
  const acc = await sharedAccountsCard(() => render()).catch(() => null);
  view.replaceChildren(...(acc ? [acc] : []), card(`Chat users (${users.length})`, table([
    { t: 'Call', cls: 'call', f: u => u.call }, { t: 'Name', f: u => u.name }, { t: 'QTH', f: u => u.qth },
    { t: '', f: u => [u.sysop ? h('span', { class: 'pill ok' }, 'sysop') : null, u.lockout ? h('span', { class: 'pill warn' }, 'locked out') : null, u.online ? h('span', { class: 'pill ok' }, 'on now') : null] },
    { t: 'Password', f: u => u.hasPassword ? (u.mustChange ? 'temporary' : 'set') : h('span', { class: 'muted' }, 'none') },
    { t: 'Logins', num: true, f: u => u.logins }, { t: 'Last', f: u => u.lastIn ? ago(u.lastIn) : '—' },
  ], users, u => editUser(u.call))),
  h('div', { class: 'muted' }, 'Everyone who joins gets a record. Through the node (CHAT) the callsign is enough; over telnet from the internet and on this page a password is needed.'));
};

async function editUser(call) {
  const u = await get(`/api/users/${encodeURIComponent(call)}`);
  const e = { name: u.name, qth: u.qth, sysop: u.sysop, lockout: u.lockout, password: '' };
  openDrawer(drawerHead(u.call),
    h('div', { class: 'card' }, h('div', { class: 'card-body form-grid' },
      field(e, 'name', 'Name'), field(e, 'qth', 'QTH'),
      field(e, 'password', 'Set a password (they choose their own at the next sign-in; empty = no change)', 'text', null, 'full'),
      field(e, 'sysop', 'Sysop (links, users, settings on this page)', 'check'), field(e, 'lockout', 'Locked out', 'check'))),
    h('div', { class: 'actions' },
      h('button', { class: 'btn danger', onclick: guard(async () => { if (!confirm(`Delete ${u.call}?`)) return; await api('DELETE', `/api/users/${encodeURIComponent(u.call)}`); closeDrawer(); render(); }) }, 'Delete'),
      h('button', { class: 'btn primary', onclick: guard(async () => {
        const body = { name: e.name, qth: e.qth, sysop: e.sysop, lockout: e.lockout };
        if (e.password) body.password = e.password;
        await api('POST', `/api/users/${encodeURIComponent(u.call)}`, body);
        toast('Saved'); closeDrawer(); render();
      }) }, 'Save')));
}

// ------------------------------------------------------------------ log (sysop)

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

// ------------------------------------------------------------------ settings (sysop)

const restartChat = guard(async () => {
  if (!confirm('Restart the chat server now? Everyone on it is disconnected; links come back when someone joins.')) return;
  await api('POST', '/api/restart', {});
  toast('Restarting…');
});

VIEWS.settings = async view => {
  const cfg = await get('/api/config');
  const sec = (title, ...kids) => card(title, h('div', { class: 'card-body form-grid' }, ...kids));
  const save = guard(async () => {
    const r = await api('POST', '/api/config', cfg);
    toast(r.needRestart ? 'Saved. Restart for callsign, telnet or web changes.' : 'Saved.');
  });
  actions(h('button', { class: 'btn', onclick: restartChat }, 'Restart'), h('button', { class: 'btn', onclick: () => rawConfig(cfg) }, 'Raw JSON'), h('button', { class: 'btn primary', onclick: save }, 'Save'));
  view.replaceChildren(
    sec('Chat server', field(cfg, 'chat.call', 'Callsign (e.g. NA7KR-4)'), field(cfg, 'chat.alias', 'Alias (up to 6, e.g. SALCHT)'),
      field(cfg, 'chat.sysopCall', 'Sysop callsign'), field(cfg, 'chat.sysopName', 'Sysop name'),
      field(cfg, 'chat.qth', 'QTH'), field(cfg, 'chat.hostName', 'Host name'),
      field(cfg, 'chat.welcome', 'Welcome text ($A alias, $C call, $U user, $W new line)', 'textarea', null, 'full'),
      field(cfg, 'chat.signoff', 'Said on /B and /QUIT'),
      field(cfg, 'chat.idleMin', 'Disconnect users idle for (min, 0 = never)', 'number'),
      field(cfg, 'chat.historyHours', 'Keep messages for /HISTORY (hours)', 'number')),
    sec('Telnet', field(cfg, 'telnet.enabled', 'Enabled', 'check'), field(cfg, 'telnet.bind', 'Listen on (0.0.0.0 = everywhere)'), field(cfg, 'telnet.port', 'Port', 'number'),
      field(cfg, 'telnet.trustedHosts', 'Packet nodes that log users in by callsign only (their IPs, e.g. 127.0.0.1 for URONode-NG’s CHAT alias)', 'list', null, 'full')),
    sec('Web page', field(cfg, 'web.bind', 'Listen on (127.0.0.1 = this computer only)'), field(cfg, 'web.port', 'Port', 'number'),
      field(cfg, 'web.trustProxy', 'Reverse proxies in front (their IPs)', 'list', null, 'full'),
      field(cfg, 'accounts.file', 'Shared accounts file (one password for the BBS, cluster, node and chat on this computer; empty = this app’s own; restart after changing)', 'text', null, 'full')),
    mysqlArchiveCard(cfg, 'logins, messages and link sessions'));
};

// ------------------------------------------------------------------ stats (stats.js draws the page)

VIEWS.stats = view => statsPage(view, (s, per) => {
  const t = s.totals, b = s.buckets;
  const kinds = s.loginsByKind.map(k => `${statsN(k.n)} ${k.k}`).join(', ') || 'none';
  return [
    h('div', { class: 'stats' },
      statsTile('Messages', t.messages, `${statsN(t.local)} here, ${statsN(t.remote)} from linked nodes`, true),
      statsTile('Talkers', t.talkers, 'different calls who said something'),
      statsTile('Logins', t.logins, kinds),
      statsTile('Users', t.users, 'different calls joined here'),
      statsTile('Link sessions', t.links, `with ${statsN(t.linkNodes)} chat node${t.linkNodes === 1 ? '' : 's'}`),
      statsTile('Link time', Math.round(t.linkSecs / 3600), 'hours linked (ended sessions)')),
    card(`Messages per ${per}`, statsBars(s, i => [b[i].local, b[i].remote], i => `${statsN(b[i].local)} here, ${statsN(b[i].remote)} from linked nodes`), statsKey('here', 'linked nodes')),
    card(`Logins per ${per}`, statsBars(s, i => b[i].logins, i => `${statsN(b[i].logins)} logins by ${statsN(b[i].users)} users`)),
    card(`Link sessions per ${per}`, statsBars(s, i => b[i].links, i => `${statsN(b[i].links)} link sessions`, ['var(--bull)'])),
    h('div', { class: 'grid g2' },
      card('Top talkers', statsRank(s.talkers)),
      card('Topics', statsRank(s.topics))),
    h('div', { class: 'grid g2' },
      card('Linked chat nodes', statsRank(s.links, x => x.k, x => x.secs >= 1 ? statsSecs(x.secs) + ' up' : '')),
      card('Messages by chat node', statsRank(s.nodes))),
    h('div', { class: 'grid g2' },
      card('Logins by how they came in', statsRank(s.loginsByKind)),
      statsUsersCard(s)),
    statsSource(s, 'logins, messages and link sessions')];
});

function rawConfig(cfg) {
  const ta = h('textarea', { rows: 30, value: JSON.stringify(cfg, null, 2) });
  openDrawer(drawerHead('Raw configuration (chat.json)'), ta, h('div', { class: 'actions' },
    h('button', { class: 'btn primary', onclick: guard(async () => { await api('POST', '/api/config', JSON.parse(ta.value)); toast('Saved'); closeDrawer(); render(); }) }, 'Save')));
}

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
  const st = await get('/api/chat');
  const me = st.me || { name: '', qth: '', flags: {} };
  const p = { name: me.name, qth: me.qth, flags: { ...me.flags } };
  view.replaceChildren(
    card(`${S.me.call}${isSysop() ? ' · sysop' : ''}`, h('div', { class: 'card-body form-grid' },
      field(p, 'name', 'Name (one word, as the other chat nodes show it)'), field(p, 'qth', 'QTH'),
      field(p, 'flags.showtime', 'Time before each line (telnet)', 'check'), field(p, 'flags.shownames', 'Name after the call (telnet)', 'check'),
      field(p, 'flags.bells', 'Bell when someone joins (telnet)', 'check'), field(p, 'flags.echo', 'Echo my own text (telnet)', 'check'),
      field(p, 'flags.keepalive', 'Keepalive line every 10 minutes (telnet)', 'check'),
      h('div', {}, h('button', { class: 'btn primary', onclick: guard(async () => { await api('POST', '/api/profile', p); toast('Saved'); }) }, 'Save'))),
      S.chat.joined ? null : h('button', { class: 'btn small', onclick: () => go('chat') }, 'Join the chat')),
    card('Change password', passwordForm()),
    card('Forgot your password?', h('div', { class: 'card-body muted' }, 'Ask the sysop. They set a temporary password, and you choose your own the next time you sign in.')));
};

function forcedChange() {
  $('#login').classList.add('hidden');
  $('#app').classList.add('hidden');
  const box = h('div', { class: 'login' }, h('div', { class: 'login-card' },
    h('div', { class: 'brand big' }, h('span', { class: 'logo' }, '✦'), ' Chat', h('span', { class: 'ng' }, '-NG')),
    h('p', {}, `Welcome ${S.me.call}. You signed in with a temporary password; please choose your own now.`),
    passwordForm(() => { box.remove(); S.me.mustChange = false; start(); }, true)));
  document.body.append(box);
}

// ------------------------------------------------------------------ boot

async function start() {
  if (S.me?.mustChange) { forcedChange(); return; }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  applyRole();
  connectWs();
  render();
}

get('/api/me').then(me => { S.me = me; start(); }).catch(() => showLogin());
$('#menu-btn').addEventListener('click', () => $('.side').classList.toggle('open'));
