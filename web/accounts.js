'use strict';
/* Shared accounts card (Users page). The same file is in FBB-NG, DXCluster-NG and URONode-NG; keep them identical.
   Uses the app's own h(), card(), api(), toast(), guard(), ago(), openDrawer(), drawerHead() and closeDrawer(). */

async function sharedAccountsCard(onChange) {
  const r = await api('GET', '/api/accounts');
  if (!r.enabled) return null;
  const apps = Object.keys(r.labels);
  const body = h('div');
  const draw = list => {
    body.replaceChildren(list.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Call'), apps.map(a => h('th', {}, r.labels[a])), h('th', {}, 'Password'), h('th', {}, 'Changed'))),
      h('tbody', {}, list.map(a => h('tr', { class: 'click', onclick: () => editSharedAccount(a, r, () => reload()) },
        h('td', { class: 'call' }, a.call),
        apps.map(x => h('td', {}, a.apps.includes(x) ? h('span', { class: 'pill ok' }, 'yes') : h('span', { class: 'muted' }, '—'))),
        h('td', {}, a.hasPassword ? (a.mustChange ? 'temporary' : 'set') : h('span', { class: 'muted' }, 'none')),
        h('td', { class: 'muted' }, a.updated ? `${ago(a.updated)}${a.updatedBy ? ' by ' + a.updatedBy : ''}` : '')))))) : h('div', { class: 'empty' }, 'No shared accounts yet.'));
  };
  const reload = async () => { const x = await api('GET', '/api/accounts'); r.accounts = x.accounts; draw(x.accounts); onChange?.(); };
  draw(r.accounts);
  return card('Shared accounts (BBS, DX cluster and node)', h('div', {},
    h('div', { class: 'card-body muted' }, 'One password per callsign for the three packet apps on this computer. Changing it here, on any of the three web pages, or over telnet changes it everywhere. The ticks say which web pages and password logins each call may use; RF and NET/ROM users still log in by callsign.'),
    body),
    h('button', { class: 'btn small', onclick: () => { const c = prompt('Callsign:'); if (c) editSharedAccount({ call: c.trim().toUpperCase().replace(/-\d+$/, ''), apps: [r.app], hasPassword: false, isNew: true }, r, () => reload()); } }, '+ Add account'));
}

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
        if (!confirm(`Delete the shared account ${a.call}? They can no longer sign in with a password to any of the three.`)) return;
        await api('DELETE', `/api/accounts/${encodeURIComponent(a.call)}`); closeDrawer(); toast('Deleted'); done?.();
      }) }, 'Delete account'),
      a.hasPassword ? h('button', { class: 'btn', onclick: guard(async () => {
        if (!confirm(`Remove ${a.call}'s password from all three apps?`)) return;
        await api('POST', '/api/accounts', { call: a.call, clearPassword: true }); closeDrawer(); toast('Password removed'); done?.();
      }) }, 'Remove password') : null,
      h('button', { class: 'btn primary', onclick: guard(async () => {
        const body = { call: a.call, apps: [...st.apps] };
        if (st.password) body.password = st.password;
        await api('POST', '/api/accounts', body); closeDrawer(); toast('Saved for all three apps'); done?.();
      }) }, 'Save')));
}
