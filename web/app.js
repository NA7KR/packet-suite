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

const S = { me: null, status: null, view: 'dashboard', live: {}, logs: [], pc: [], ws: null, consoleBuf: '', consoleOpen: false };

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
      case 'hello': setStatus(data.status); break;
      case 'status': setStatus(data); break;
      case 'log': S.logs.push(data); if (S.logs.length > 1000) S.logs.shift(); break;
      case 'pc': S.pc.push(data); if (S.pc.length > 500) S.pc.shift(); break;
      case 'talk': toast(`Talk ${data.from} → ${data.to}: ${data.text}`); break;
      case 'console': S.consoleBuf = (S.consoleBuf + data).slice(-200000); break;
      case 'console-closed': S.consoleOpen = false; break;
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
const TITLES = { dashboard: 'Dashboard', spots: 'Spots', console: 'Console', network: 'Network', users: 'Users',
  propagation: 'WWV, WCY & announcements', monitor: 'PC protocol monitor', log: 'Log', settings: 'Settings', account: 'My account' };
/** what a signed-in user who is not the sysop sees */
const USER_VIEWS = new Set(['spots', 'console', 'propagation', 'account']);
const isSysop = () => (S.me?.priv ?? 0) >= 5;

function go(v) { if (location.hash !== '#/' + v) location.hash = '#/' + v; else render(); }

/** Show only the pages this user may use. */
function applyRole() {
  for (const a of document.querySelectorAll('#nav a')) a.classList.toggle('hidden', !isSysop() && !USER_VIEWS.has(a.dataset.view));
  const c = document.querySelector('#nav a[data-view="console"]');
  if (c) c.lastChild.textContent = isSysop() ? 'Console' : 'Terminal';
  TITLES.console = isSysop() ? 'Console' : 'Terminal';
}

async function render() {
  const home = isSysop() ? 'dashboard' : 'spots';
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

const SPOT_COLS = [
  { t: 'Time', f: s => utc(s.time), cls: 'mono' },
  { t: 'kHz', num: true, f: s => s.freq.toFixed(1), cls: 'mono' },
  { t: 'Band', f: s => s.band ? h('span', { class: 'band' }, s.band) : '' },
  { t: 'DX', cls: 'call', f: s => s.call },
  { t: 'Country', f: s => s.country ? `${s.country}${s.cont ? ' · ' + s.cont : ''}` : '' },
  { t: 'Comment', cls: 'cmt', f: s => s.comment },
  { t: 'Spotter', f: s => s.spotter, cls: 'mono' },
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
      e ? [h('b', {}, 'Country'), h('span', {}, `${e.name} (${e.prefix})`), h('b', {}, 'Continent'), h('span', {}, e.cont),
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

VIEWS.spots = async view => {
  const st = { band: '', call: '', q: '' };
  const bands = ['', '160m', '80m', '60m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m', '2m', 'hf', 'vhf'];
  const box = h('div');
  const load = async () => {
    const qs = new URLSearchParams({ limit: '300', ...(st.band ? { band: st.band } : {}), ...(st.call ? { call: st.call } : {}), ...(st.q ? { q: st.q } : {}) });
    const t = spotsTable(await get('/api/spots?' + qs));
    box.replaceChildren(t);
    S.live.spot = sp => {
      if (st.band && sp.band !== st.band && !(st.band === 'hf' && sp.freq < 30000) && !(st.band === 'vhf' && sp.freq >= 30000)) return;
      if (st.call && !sp.call.startsWith(st.call.toUpperCase().replace(/\*/g, ''))) return;
      if (st.q && !(`${sp.comment} ${sp.spotter}`.toLowerCase().includes(st.q.toLowerCase()))) return;
      t.prepend1(sp);
    };
  };
  const bandBar = h('div', { class: 'filters' }, bands.map(b => h('button', { class: 'btn small' + (b === st.band ? ' sel' : ''), onclick: e => {
    st.band = b; for (const x of bandBar.children) x.classList.remove('sel'); e.target.classList.add('sel'); load();
  } }, b || 'All')));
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
    card('Spots', h('div', {}, bandBar, h('div', { class: 'toolbar', style: { padding: '0 12px 10px', display: 'flex', gap: '8px' } }, callIn, textIn), box), h('span', { class: 'muted' }, 'live')));
  await load();
};

// ------------------------------------------------------------------ console

VIEWS.console = async view => {
  const term = h('pre', { class: 'term' });
  term.textContent = S.consoleBuf;
  const history = [];
  let hi = 0;
  const input = h('input', { class: 'term-input', placeholder: 'Type a cluster command (SH/DX, WHO, SET/…) and press Enter', autocomplete: 'off', spellcheck: false,
    onkeydown: e => {
      if (e.key === 'Enter') {
        const v = input.value;
        wsSend({ type: 'console', text: v });
        if (v.trim()) { history.push(v); hi = history.length; }
        input.value = '';
      } else if (e.key === 'ArrowUp' && hi > 0) { input.value = history[--hi]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { input.value = hi < history.length - 1 ? history[++hi] : ''; if (hi >= history.length - 1) hi = history.length; e.preventDefault(); }
    } });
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
  view.replaceChildren(card('Users and nodes', box));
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
    sec('Web console', field(cfg, 'web.bind', 'Listen on (127.0.0.1 = this computer only)'), field(cfg, 'web.port', 'Port', 'number')),
    sec('Radio (AGWPE: Direwolf, SoundModem)', field(agw, 'enabled', 'Enabled', 'check'), field(agw, 'host', 'Host'), field(agw, 'port', 'Port', 'number'),
      field(agw, 'calls', 'Callsigns to answer on', 'list')),
    sec('Spots', field(cfg, 'spots.keepDays', 'Keep spots for (days)', 'number'), field(cfg, 'spots.dupeMinutes', 'Same spot again refused for (minutes)', 'number'),
      field(cfg, 'spots.showLines', 'SH/DX default lines', 'number')),
    sec('Reverse Beacon Network', field(cfg, 'rbn.enabled', 'Get skimmer spots (users SET/SKIMMER to see them)', 'check'), field(cfg, 'rbn.host', 'Host'),
      field(cfg, 'rbn.port', 'CW/RTTY port', 'number'), field(cfg, 'rbn.ft8Port', 'FT8/FT4 port (0 = off)', 'number'), field(cfg, 'rbn.call', 'Log in as (empty = node call)')),
    sec('Links', field(cfg, 'links.pingIntervalSec', 'Ping interval (s)', 'number'), field(cfg, 'links.pingObscount', 'Unanswered pings before dropping', 'number'),
      field(cfg, 'links.retrySec', 'Reconnect after (s)', 'number')),
    sec('Limits', field(cfg, 'limits.maxUsers', 'Most users at once', 'number'), field(cfg, 'limits.idleTimeoutMin', 'Disconnect idle users after (min, 0 = never)', 'number')),
    card('Country file (cty.dat)', h('div', { class: 'card-body' },
      h('div', { class: 'muted' }, `${S.status?.cty?.entities ?? '?'} countries, ${S.status?.cty?.version || 'version unknown'}. Get the latest cty.dat from country-files.com and load it here.`),
      h('div', { style: { marginTop: '8px' } }, ctyIn))));
};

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
      field(edit, 'name', 'Name'), field(edit, 'qth', 'QTH'), field(edit, 'qra', 'Locator (e.g. CN84kw)'), field(edit, 'email', 'Email'),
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
