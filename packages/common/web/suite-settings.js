/**
 * File Name suite-settings.js
 * NA7KR Packet Suite - Common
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
 * Part of : Shared web pages
 * Purpose : The Settings screen for the whole station.
 */
'use strict';
/* The Settings page of every console: one screen for the whole station (docs/suite-settings.md).
   Tabs: Station, then the apps A–Z (BBS, Chat, Cluster, Node). Station = what the apps share and which apps are on;
   each app's tab = its own settings (suite-apps.js) plus its line from Station and its Connections with the node.
   One Save saves every tab. Copied into each app's web folder at build time; keep one copy.
   Uses the app's own h(), card(), get(), api(), guard(), actions(), toast(), openDrawer(), closeDrawer(), drawerHead(). */

const SUITE_TABS = [['station', 'Station'], ['bbs', 'BBS'], ['chat', 'Chat'], ['cluster', 'Cluster'], ['node', 'Node']];
const SUITE_LINKED = ['bbs', 'chat', 'cluster'];
const SUITE_ALIAS = { bbs: 'bbsAlias', node: 'nodeAlias', cluster: 'clusterAlias', chat: 'chatAlias' };
const SUITE_PORTS = { bbs: ['bbs', 'bbsWeb'], node: ['node', 'nodeWeb'], cluster: ['cluster', 'clusterWeb'], chat: ['chat', 'chatWeb'] };
const SUITE_WHAT = { bbs: 'BBS', node: 'node', cluster: 'cluster', chat: 'chat' };
const SUITE_CSRF = { 'x-fbb': '1', 'x-uro': '1', 'x-dxc': '1', 'x-chat': '1' };
let suiteTab = '';

const suiteGet = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
function suiteSet(o, p, v) { const ks = p.split('.'); const last = ks.pop(); const t = ks.reduce((a, k) => (a[k] ??= {}), o); t[last] = v; }

/** A labelled input bound to obj[path]. kind: text|number|password|textarea|select|check|list|map (every console's field(), in one). */
function suiteField(obj, path, label, kind = 'text', options = null, cls = '') {
  const v = suiteGet(obj, path);
  let input;
  if (kind === 'check') {
    input = h('input', { type: 'checkbox', checked: !!v, onchange: e => suiteSet(obj, path, typeof v === 'number' ? (e.target.checked ? 1 : 0) : e.target.checked) });
    return h('label', { class: 'check ' + cls }, input, label);
  }
  if (kind === 'select') input = h('select', { onchange: e => suiteSet(obj, path, e.target.value) }, options.map(([k, t]) => h('option', { value: k, selected: String(v) === String(k) }, t)));
  else if (kind === 'textarea') input = h('textarea', { rows: 5, value: v ?? '', oninput: e => suiteSet(obj, path, e.target.value) });
  else if (kind === 'list') input = h('input', { value: (v || []).join(' '), oninput: e => suiteSet(obj, path, e.target.value.split(/[\s,]+/).filter(Boolean)) });
  else if (kind === 'map') {
    input = h('input', { value: Object.entries(v || {}).map(([k, x]) => `${k}=${x}`).join(' '),
      oninput: e => suiteSet(obj, path, Object.fromEntries(e.target.value.split(/[\s,]+/).filter(s => s.includes('=')).map(s => { const [k, x] = s.split('='); return [k.toUpperCase(), Number(x) || 0]; }))) });
  } else {
    // password boxes here hold partners' and services' passwords, never the signed-in sysop's own
    input = h('input', { type: kind, value: v ?? '', autocomplete: kind === 'password' ? 'new-password' : 'off',
      oninput: e => suiteSet(obj, path, kind === 'number' ? Number(e.target.value) : e.target.value) });
  }
  return h('label', { class: cls }, label, input);
}

/** API calls to app `key`, through this console's forwarder (its own key goes the same way, so every tab works alike). */
function suiteApi(key) {
  /** One request; an error is thrown with the app's own words. */
  const call = async (method, path, body, raw) => {
    const r = await fetch(`/api/suite/to/${key}${path.replace(/^\/api/, '')}`, {
      method, credentials: 'same-origin',
      headers: { ...SUITE_CSRF, ...(body !== undefined ? { 'content-type': raw ? 'text/plain' : 'application/json' } : {}) },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    if (r.status === 401 && typeof showLogin === 'function') { showLogin(); throw new Error('not signed in'); }
    const data = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
    if (!r.ok) throw new Error(data?.error || `HTTP ${r.status}`);
    return data;
  };
  return { api: call, get: p => call('GET', p) };
}

const suiteClone = o => JSON.parse(JSON.stringify(o ?? null));
const suiteCall = (st, k) => (st.ssid[k] ? `${st.call}-${st.ssid[k]}` : st.call);
/** a node command / application that telnets to one of this station's apps (made from Connections) */
const suiteLocalPort = c => { const m = /^telnet\s+(?:127\.0\.0\.1|localhost|::1|\[::1\])\s+(\d+)\s*$/i.exec(String(c ?? '').trim()); return m ? Number(m[1]) : 0; };

VIEWS.settings = async view => {
  const d = await get('/api/suite');
  // an app running on its own (no Packet Suite station on this computer, e.g. the desktop app): only its own tab
  const solo = !d.hasKey && !d.stationFile;
  const tabs = solo ? SUITE_TABS.filter(t => t[0] === d.self) : SUITE_TABS;
  const st = suiteClone(d.station);
  st.updateCheck = st.updateCheck !== false;
  const st0 = JSON.stringify(st);
  const apps = {};
  for (const a of d.apps) {
    const cfg = suiteClone(a.config);
    // 127.0.0.1 in the BBS's / chat's trusted hosts comes from Connections; the list shows the others
    if (cfg?.telnet && (a.key === 'bbs' || a.key === 'chat')) cfg.telnet.trustedHosts = (cfg.telnet.trustedHosts || []).filter(x => x !== '127.0.0.1');
    apps[a.key] = { ...a, cfg, orig: JSON.stringify(cfg), A: suiteApi(a.key), hidden: new Set(solo ? [] : (d.owned[a.key] || []).map(o => o.path)) };
  }
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('tab');
  suiteTab = tabs.some(t => t[0] === want) ? want : tabs.some(t => t[0] === suiteTab) ? suiteTab : d.self;
  const bar = h('div', { class: 'suite-tabs' });
  const body = h('div', { class: 'suite-body' });
  const changed = () => JSON.stringify(st) !== st0 || Object.values(apps).some(a => a.cfg && JSON.stringify(a.cfg) !== a.orig);

  const drawBar = () => bar.replaceChildren(...tabs.map(([k, t]) => {
    const off = k !== 'station' && !st.apps.includes(k);
    return h('button', { class: `suite-tab${k === suiteTab ? ' sel' : ''}${off ? ' off' : ''}`, title: off ? `${t} is off on this station` : '',
      onclick: () => { suiteTab = k; history.replaceState(null, '', `#/settings?tab=${k}`); draw(); } }, t, off ? h('span', { class: 'suite-off' }, 'off') : null);
  }));

  const draw = () => {
    drawBar();
    const a = apps[suiteTab];
    actions(...[
      a && a.running && a.cfg ? h('button', { class: 'btn', onclick: () => suiteRaw(a, draw) }, '{ } Raw JSON') : null,
      a && a.running && a.key !== 'bbs' ? h('button', { class: 'btn', onclick: guard(async () => {
        if (!confirm(`Restart the ${SUITE_WHAT[a.key]} now? Users and links come back after it starts again.`)) return;
        await a.A.api('POST', '/api/restart', {}); toast('Restarting…');
      }) }, `Restart ${SUITE_WHAT[a.key]}`) : null,
      h('button', { class: 'btn primary', onclick: save }, 'Save')].filter(Boolean));
    body.replaceChildren(...[suiteTab === 'station' ? suiteStation(d, st, apps, draw) : suiteAppTab(d, st, apps, a, draw, solo)].flat(9).filter(n => n != null && n !== false));
  };

  const save = guard(async () => {
    if (!changed()) { toast('Nothing changed.'); return; }
    const notes = [];
    // the apps' own settings first (each app saves and applies them itself) …
    for (const a of Object.values(apps)) {
      if (!a.cfg || JSON.stringify(a.cfg) === a.orig) continue;
      if (!a.running) { notes.push(`${a.label}: not running, not saved`); continue; }
      const out = suiteClone(a.cfg);
      if (out.telnet && (a.key === 'bbs' || a.key === 'chat')) {
        const c = st.connect[a.key];
        const trust = c.trust && (a.key === 'chat' || (c.on && st.apps.includes('node')));
        out.telnet.trustedHosts = [...(trust ? ['127.0.0.1'] : []), ...(out.telnet.trustedHosts || []).filter(x => x !== '127.0.0.1')];
      }
      const r = await a.A.api(a.saveMethod, '/api/config', out);
      a.orig = JSON.stringify(a.cfg);
      notes.push(`${a.label}: saved${r?.needRestart || r?.restartNeeded ? ' (restart it for port or callsign changes)' : ''}`);
    }
    // … then the station: setup.json, and the apply step writes the apps' files, switches apps on/off, restarts
    if (!solo && JSON.stringify(st) !== st0) {
      const leavingSelf = !st.apps.includes(d.self);
      if (leavingSelf && !confirm(`You switched off the ${SUITE_WHAT[d.self]}, whose console this is. It stops after Save; use another app's console (or the landing page) for Settings then. Go on?`)) return;
      const t0 = Date.now();
      await api('PUT', '/api/suite/station', { station: st });
      toast('Saved. Applying to the apps…');
      const res = await suiteWaitApply(t0);
      if (res === 'signed-out') return;
      notes.push(res ? `Station: ${res.ok ? 'applied' : 'applied with problems'} — ${res.lines.join('; ')}` : 'Station: saved; the apps have not picked it up yet (Linux: is packet-suite-apply.path running? Or run: sudo packet-suite-setup --apply)');
    }
    toast(notes.join(' · ') || 'Saved.');
    await new Promise(r => setTimeout(r, 400));
    render();
  });

  view.replaceChildren(...[
    d.hasKey || solo ? null : h('div', { class: 'page-alert' }, 'This computer has no suite key yet, so the other apps’ settings can’t be reached from here. Reinstall the suite, or run: sudo packet-suite-setup --apply'),
    bar, body].filter(Boolean));
  draw();
};

/** after Save on Station: wait (up to a minute) for the apply step's result */
async function suiteWaitApply(since) {
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 1500));
    try {
      const d = await get('/api/suite');
      if (d.apply && d.apply.at >= since - 1000) return d.apply;
    } catch (e) {
      // the apply step restarted this app: web sign-ins don't outlive a restart, so the page asks to sign in again
      if (/not (logged|signed) in/.test(String(e?.message))) { toast('Saved. This app was restarted to apply it: sign in again.'); return 'signed-out'; }
      /* the app restarting: keep waiting */
    }
  }
  return null;
}

/** An app's settings as JSON, to edit by hand. */
function suiteRaw(a, done) {
  const ta = h('textarea', { rows: 30, value: JSON.stringify(a.cfg, null, 2) });
  openDrawer(drawerHead(`Raw settings: ${a.label}`), ta, h('div', { class: 'muted' }, 'Changes here go in when you press Save on the page.'),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: guard(() => { a.cfg = JSON.parse(ta.value); closeDrawer(); done(); }) }, 'Use these')));
}

// ------------------------------------------------------------------ Station tab

/** The Station tab. */
function suiteStation(d, st, apps, draw) {
  const F = suiteField;
  const pill = a => !st.apps.includes(a.key) ? h('span', { class: 'pill' }, 'off')
    : a.running ? h('span', { class: 'pill ok' }, 'running') : h('span', { class: 'pill warn' }, a.on ? 'not running' : 'on after Save');
  const num = (o, k, w = '80px') => h('input', { type: 'number', value: o[k], style: { width: w }, oninput: e => { o[k] = Number(e.target.value); } });
  const txt = (o, k, w = '90px') => h('input', { value: o[k] ?? '', style: { width: w }, oninput: e => { o[k] = e.target.value.toUpperCase().trim(); } });
  const rows = SUITE_TABS.filter(t => t[0] !== 'station').map(([k, t]) => {
    const a = apps[k];
    const on = h('input', { type: 'checkbox', checked: st.apps.includes(k), onchange: e => {
      if (e.target.checked) st.apps = [...new Set([...st.apps, k])];
      else if (st.apps.length === 1) { e.target.checked = true; toast('At least one app stays on.', true); return; }
      else st.apps = st.apps.filter(x => x !== k);
      draw();
    } });
    const callOut = h('span', { class: 'mono' }, suiteCall(st, k));
    return h('tr', { class: st.apps.includes(k) ? '' : 'suite-row-off' },
      h('td', {}, h('label', { class: 'check' }, on, h('b', {}, t))),
      h('td', { class: 'muted' }, a.label),
      h('td', {}, h('input', { type: 'number', min: 0, max: 15, value: st.ssid[k], style: { width: '60px' }, oninput: e => { st.ssid[k] = Number(e.target.value); callOut.textContent = suiteCall(st, k); } }), ' ', callOut),
      h('td', {}, txt(st, SUITE_ALIAS[k])),
      h('td', {}, num(st.ports, SUITE_PORTS[k][0])),
      h('td', {}, num(st.ports, SUITE_PORTS[k][1])),
      h('td', {}, pill(a)),
      h('td', {}, a.running && k !== d.self ? h('button', { class: 'btn small', onclick: guard(async () => { const r = await api('POST', '/api/apps/go', { to: k }); location.href = r.url; }) }, 'Open console') : null));
  });
  const res = d.apply;
  return [
    d.stationFile ? null : h('div', { class: 'page-alert' }, 'This station has no station file yet: what you see was read from the apps’ own settings. Save makes it (nothing in the apps changes unless you change it here).'),
    card('Apps on this station', h('div', { class: 'card-body' },
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ...['On', 'App', 'SSID → call', 'NET/ROM alias', 'Telnet port', 'Web port', '', ''].map(x => h('th', {}, x)))),
        h('tbody', {}, rows))),
      h('div', { class: 'form-grid', style: { marginTop: '10px' } },
        F(st.ports, 'axudp', 'Node AXUDP port (UDP)', 'number'), F(st, 'nodeAlias', 'Node alias (also above)')),
      h('p', { class: 'muted' }, 'An app switched off is stopped and not started at boot; its settings and data stay, and switching it on brings it back as it was. It disappears from the app switcher, the landing page and the node’s Connections. Saving changes here rewrites only what changed in the apps’ files (a copy of each is kept) and restarts the apps it changed.'))),
    card('Station', h('div', { class: 'card-body form-grid' },
      F(st, 'call', 'Callsign (no SSID)'), F(st, 'name', 'Your name (sysop)'),
      F(st, 'qth', 'QTH / town'), F(st, 'locator', 'Maidenhead locator (6 characters)'),
      F(st, 'hierarchy', 'BBS hierarchical address (CALL.#AREA.ST.CTRY.CONT)'), F(st, 'zip', 'Postcode (BBS R: line)'),
      F(st, 'hostName', 'Host name people telnet to (node and chat banners)'), h('div'),
      F(st, 'webOnLan', 'Web consoles open to the whole LAN (off = this computer only)', 'check'),
      F(st, 'updateCheck', 'Landing page checks for a new release', 'check'),
      F(st, 'accountsFile', 'Shared accounts file: one password per user in every app (empty = each app its own users)', 'text', null, 'full'))),
    res ? card(`Last applied ${new Date(res.at).toLocaleString()}${res.by ? ` by ${res.by}` : ''}`, h('div', { class: 'card-body' },
      h('div', { class: res.ok ? 'muted' : 'error' }, ...res.lines.map(l => h('div', {}, l))))) : null,
  ];
}

// ------------------------------------------------------------------ an app's tab

/** The tab of one app. `solo` = the app runs on its own, without a station. */
function suiteAppTab(d, st, apps, a, draw, solo) {
  const name = SUITE_WHAT[a.key];
  if (solo) {
    const x = { A: a.A, F: suiteField, isLocal: () => false };
    return a.cfg ? SUITE_APPS[a.key](a.cfg, x) : [h('div', { class: 'card card-body error' }, a.error || 'Settings could not be read.')];
  }
  if (!st.apps.includes(a.key)) {
    return [h('div', { class: 'card card-body suite-offcard' },
      h('p', {}, `The ${a.label} is switched off on this station. Its settings and data are kept.`),
      h('button', { class: 'btn primary', onclick: () => { st.apps = [...new Set([...st.apps, a.key])]; suiteTab = 'station'; draw(); } }, `Switch the ${name} on`),
      h('span', { class: 'muted', style: { marginLeft: '10px' } }, 'then Save.')),
    suiteConnections(st, apps, a.key === 'node' ? SUITE_LINKED : [a.key], a.key, draw)];
  }
  const head = suiteIdentity(st, a, draw);
  if (!a.running || !a.cfg) {
    return [head, h('div', { class: 'card card-body' },
      h('p', {}, `The ${name} is not answering (${a.error || 'not running'}), so its own settings can’t be shown. ${a.on ? 'Is its service running?' : 'It starts when you Save.'}`)),
    suiteConnections(st, apps, a.key === 'node' ? SUITE_LINKED : [a.key], a.key, draw)];
  }
  const x = {
    A: a.A,
    F: (obj, path, ...rest) => (obj === a.cfg && a.hidden.has(path) ? null : suiteField(obj, path, ...rest)),
    isLocal: e => { const p = suiteLocalPort(e?.command); return !!p && SUITE_LINKED.some(k => st.ports[SUITE_PORTS[k][0]] === p); },
  };
  return [
    head,
    suiteConnections(st, apps, a.key === 'node' ? SUITE_LINKED : [a.key], a.key, draw),
    ...SUITE_APPS[a.key](a.cfg, x),
  ];
}

/** the app's line from the Station table (one value: editing it here edits Station), and values its file holds differently */
function suiteIdentity(st, a, draw) {
  const F = suiteField;
  const k = a.key;
  const diffs = a.differences || [];
  const callOut = h('span', { class: 'mono' }, suiteCall(st, k));
  return card(`${a.label} on this station`, h('div', { class: 'card-body' },
    h('div', { class: 'form-grid' },
      h('label', {}, `SSID → callsign`, h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
        h('input', { type: 'number', min: 0, max: 15, value: st.ssid[k], style: { width: '70px' }, oninput: e => { st.ssid[k] = Number(e.target.value); callOut.textContent = suiteCall(st, k); } }), callOut)),
      F(st, SUITE_ALIAS[k], 'NET/ROM alias'),
      F(st.ports, SUITE_PORTS[k][0], 'Telnet port', 'number'), F(st.ports, SUITE_PORTS[k][1], 'Web port', 'number'),
      k === 'node' ? F(st.ports, 'axudp', 'AXUDP port (UDP)', 'number') : null,
      k === 'node' || k === 'chat' ? F(st, 'hostName', 'Host name (login banner)') : null),
    h('p', { class: 'muted' }, `Callsign ${st.call}, sysop, QTH, locator, web on the LAN and shared accounts are on the Station tab; these are the same values as this app’s line there.`),
    diffs.length ? h('div', { class: 'suite-diff' },
      h('div', {}, h('b', {}, 'Set differently in this app: '), 'these stay as they are until you change them on the Station tab.'),
      h('table', {}, h('tbody', {}, diffs.map(x => h('tr', {}, h('td', {}, x.label), h('td', { class: 'mono' }, String(x.file ?? '')), h('td', { class: 'muted' }, `Station: ${x.station ?? ''}`)))))) : null));
}

/**
 * How the node reaches the BBS, chat and cluster on this computer. The Node tab shows all three; each app's tab shows
 * its own row. Both edit the same setting, so they always agree; Save writes the node's and the app's files.
 */
function suiteConnections(st, apps, keys, tab, draw) {
  const nodeOn = st.apps.includes('node');
  const rows = keys.map(k => {
    const c = st.connect[k];
    const appOn = st.apps.includes(k);
    const call = suiteCall(st, k);
    const live = h('span', { class: 'mono' }, `${st[SUITE_ALIAS[k]]}:${call}`);
    return h('tr', { class: appOn && nodeOn ? '' : 'suite-row-off' },
      h('td', {}, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: c.on, onchange: e => { c.on = e.target.checked; draw(); } }), h('b', {}, apps[k].label))),
      h('td', {}, live, appOn ? null : h('div', { class: 'muted' }, 'app is off')),
      h('td', {}, h('input', { value: c.command, placeholder: '(none)', style: { width: '110px' }, oninput: e => { c.command = e.target.value.trim(); } })),
      h('td', {}, h('input', { type: 'number', min: 1, value: c.minLen, style: { width: '60px' }, oninput: e => { c.minLen = Number(e.target.value); } })),
      h('td', { class: 'mono' }, `telnet 127.0.0.1 ${st.ports[SUITE_PORTS[k][0]]}`),
      h('td', {}, k === 'cluster' ? h('span', { class: 'muted' }, 'asks for the call') :
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: c.trust, onchange: e => { c.trust = e.target.checked; } }), 'by callsign')));
  });
  const other = tab === 'node' ? 'each app’s own tab' : 'the Node tab';
  return card(tab === 'node' ? 'Connections to the apps on this computer' : 'Connections: reached from the node',
    h('div', { class: 'card-body' },
      nodeOn ? null : h('div', { class: 'page-alert' }, 'The node is off on this station: these come into use when it is switched on.'),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ...['Node offers', 'NET/ROM alias:call', 'Node command', 'Letters', 'Node runs', 'Users logged in'].map(x => h('th', {}, x)))),
        h('tbody', {}, rows))),
      h('p', { class: 'muted' }, `Users reach the app from the node by its NET/ROM call (C ${st[SUITE_ALIAS[keys[0]]]}) or the node command. The same row is on ${other}: change it in either place. Save writes the node’s applications and aliases and the app’s trusted host 127.0.0.1; other entries the node has stay as they are.`)));
}
