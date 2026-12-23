/**
 * File Name accounts.js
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
 * Purpose : The shared accounts card, and the menu to the other apps.
 */
'use strict';
/* Shared accounts card (Users page). Copied into each app's web folder at build time; keep one copy.
   Uses the app's own h(), card(), api(), toast(), guard(), ago(), openDrawer(), drawerHead() and closeDrawer(). */

/** The list of accounts, for a sysop. Nothing when the apps do not share them. */
async function sharedAccountsCard(onChange) {
  const r = await api('GET', '/api/accounts');
  if (!r.enabled) return null;
  const apps = Object.keys(r.labels);
  const body = h('div');
  /** The table. */
  const draw = list => {
    body.replaceChildren(list.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Call'), apps.map(a => h('th', {}, r.labels[a])), h('th', {}, 'Password'), h('th', {}, 'Changed'))),
      h('tbody', {}, list.map(a => h('tr', { class: 'click', onclick: () => editSharedAccount(a, r, () => reload()) },
        h('td', { class: 'call' }, a.call),
        apps.map(x => h('td', {}, a.apps.includes(x) ? h('span', { class: 'pill ok' }, 'yes') : h('span', { class: 'muted' }, '—'))),
        h('td', {}, a.hasPassword ? (a.mustChange ? 'temporary' : 'set') : h('span', { class: 'muted' }, 'none')),
        h('td', { class: 'muted' }, a.updated ? `${ago(a.updated)}${a.updatedBy ? ' by ' + a.updatedBy : ''}` : '')))))) : h('div', { class: 'empty' }, 'No shared accounts yet.'));
  };
  const reload = async () => { const x = await api('GET', '/api/accounts'); r.accounts = x.accounts; r.links = x.links; draw(x.accounts); onChange?.(); };
  draw(r.accounts);
  const links = h('details', {}, h('summary', { class: 'card-body', style: { cursor: 'pointer' } }, 'Web page addresses (for the app menu at the top left)'), sharedLinksForm(r, () => reload()));
  return card('Shared accounts (BBS, DX cluster, node and chat)', h('div', {},
    h('div', { class: 'card-body muted' }, 'One password per callsign for the packet apps on this computer. Changing it here, on any of their web pages, or over telnet changes it everywhere. The ticks say which web pages and password logins each call may use; RF and NET/ROM users still log in by callsign.'),
    body, links),
    h('button', { class: 'btn small', onclick: () => { const c = prompt('Callsign:'); if (c) editSharedAccount({ call: c.trim().toUpperCase().replace(/-\d+$/, ''), apps: [r.app], hasPassword: false, isNew: true }, r, () => reload()); } }, '+ Add account'));
}

/** The form of one account. */
function editSharedAccount(a, r, done) {
  const st = { apps: new Set(a.apps), password: '' };
  const apps = Object.keys(r.labels);
  openDrawer(drawerHead(a.isNew ? `New account ${a.call}` : a.call),
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, 'May sign in to'), h('div', { class: 'card-body form-grid' },
      apps.map(x => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.apps.has(x), onchange: e => { if (e.target.checked) st.apps.add(x); else st.apps.delete(x); } }), r.labels[x])))),
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, 'Password'), h('div', { class: 'card-body form-grid' },
      h('label', {}, a.hasPassword ? 'New temporary password (they choose their own at the next sign-in; empty = keep)' : 'Temporary password (they choose their own at the first sign-in)',
        h('input', { type: 'text', autocomplete: 'off', oninput: e => { st.password = e.target.value; } })),
      h('div', { class: 'muted' }, a.hasPassword ? (a.mustChange ? 'Has a temporary password now.' : 'Has their own password.') : 'No password yet.'))),
    h('div', { class: 'actions' },
      a.isNew ? null : h('button', { class: 'btn danger', onclick: guard(async () => {
        if (!confirm(`Delete the shared account ${a.call}? They can no longer sign in with a password to any of the apps.`)) return;
        await api('DELETE', `/api/accounts/${encodeURIComponent(a.call)}`); closeDrawer(); toast('Deleted'); done?.();
      }) }, 'Delete account'),
      a.hasPassword ? h('button', { class: 'btn', onclick: guard(async () => {
        if (!confirm(`Remove ${a.call}'s password from all the apps?`)) return;
        await api('POST', '/api/accounts', { call: a.call, clearPassword: true }); closeDrawer(); toast('Password removed'); done?.();
      }) }, 'Remove password') : null,
      h('button', { class: 'btn primary', onclick: guard(async () => {
        const body = { call: a.call, apps: [...st.apps] };
        if (st.password) body.password = st.password;
        await api('POST', '/api/accounts', body); closeDrawer(); toast('Saved for all the apps'); done?.();
      }) }, 'Save')));
}

// ------------------------------------------------------------------ page addresses (Users → Shared accounts)

/** The web address of each app. */
function sharedLinksForm(r, done) {
  const l = { ...(r.links || {}) };
  return h('div', { class: 'card-body form-grid' },
    Object.keys(r.labels).map(a => h('label', {}, `${r.labels[a]} web page`, h('input', { value: l[a] || '', placeholder: 'https://…', oninput: e => { l[a] = e.target.value; } }))),
    h('div', {}, h('button', { class: 'btn', onclick: guard(async () => { await api('POST', '/api/accounts/links', { links: l }); toast('Addresses saved for all the apps'); done?.(); }) }, 'Save addresses')),
    h('div', { class: 'muted full' }, 'Used by the menu under the app’s name at the top left: it signs you in to the other pages without typing the password again.'));
}

// ------------------------------------------------------------------ switcher: click the app's name (top left)

(function packetSwitcher() {
  // 1. arriving from another app's page with a one-time pass
  const m = /^#handoff=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (m) {
    history.replaceState(null, '', location.pathname + location.search);
    fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ handoff: m[1] }) })
      .then(r => r.ok ? location.reload() : r.json().then(j => { const e = document.querySelector('#login-error'); if (e) e.textContent = 'Could not sign you in from the other page (' + (j.error || 'expired') + '). Sign in here.'; }))
      .catch(() => {});
  }

  // 2. once signed in: the name at the top left opens a menu of the apps this account may use
  let info = null, menu = null;
  const brand = () => document.querySelector('.side .brand');
  const close = () => { menu?.remove(); menu = null; };
  const open = async () => {
    if (menu) { close(); return; }
    try { info = await api('GET', '/api/apps'); } catch { return; }
    const mine = info.apps.filter(a => a.allowed);
    menu = h('div', { style: { position: 'absolute', zIndex: 50, marginTop: '6px', minWidth: '200px', background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: '10px', boxShadow: 'var(--shadow)', padding: '6px' } },
      mine.map(a => a.app === info.current
        ? h('div', { style: { padding: '8px 10px', fontWeight: 600, color: 'var(--accent)' } }, '✓ ', a.label, h('span', { class: 'muted', style: { fontWeight: 400 } }, '  (here)'))
        : h('a', { style: { display: 'block', padding: '8px 10px', borderRadius: '7px', cursor: 'pointer', color: 'var(--text)', textDecoration: 'none' },
            onmouseenter: e => { e.target.style.background = 'var(--panel2)'; }, onmouseleave: e => { e.target.style.background = ''; },
            title: a.url || 'address not set (Users → Shared accounts)',
            onclick: guard(async () => { const r = await api('POST', '/api/apps/go', { to: a.app }); close(); location.href = r.url; }) }, '→ ', a.label)));
    const b = brand();
    b.after(menu);
  };
  const setup = async () => {
    const b = brand();
    if (!b || document.querySelector('#app')?.classList.contains('hidden')) return false;
    try { info = await api('GET', '/api/apps'); } catch { return false; }
    if (!info.enabled || info.apps.filter(a => a.allowed).length < 2) return true;
    b.style.cursor = 'pointer';
    b.title = 'Switch to another packet app';
    b.append(h('span', { class: 'muted', style: { fontSize: '13px', marginLeft: '2px' } }, '▾'));
    b.addEventListener('click', e => { e.stopPropagation(); void open(); });
    document.addEventListener('click', e => { if (menu && !menu.contains(e.target)) close(); });
    return true;
  };
  const t = setInterval(async () => { if (await setup()) clearInterval(t); }, 1500);
})();
