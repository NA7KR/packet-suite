/**
 * File Name mailview.ts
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
 * Part of : User interface – Mail
 * Purpose : The Mail window.
 *
 * Mini BBS window: the BBS's message list kept between sessions, the user's rules
 * (TO and subject words) and picks, and a reader for downloaded messages.
 * Personal mail for the user's call is always downloaded.
 */
import type { MailRow, MailView, PacketApi, Profile } from '../shared/types';
import { isKilled, isPersonal, listedRows, type MailFilter } from '../shared/mailrows.js';
import { h, toast } from './ui.js';

let current: { dlg: HTMLDialogElement; profileId: string; refresh: () => Promise<void>; status: HTMLElement; busy: (b: boolean) => void } | null = null;

/** called for every mail event: refresh the open window if it is this connection */
export function mailEvent(e: { profileId: string; status: string; busy: boolean }) {
  if (!current || current.profileId !== e.profileId) return;
  current.status.textContent = e.status;
  current.busy(e.busy);
  void current.refresh();
}

/** The Mail window of a connection. All rules are in main/maillist.ts. */
export async function openMail(api: PacketApi, sessionId: string | null, profile: Profile, mycall: string) {
  current?.dlg.close();
  let view: MailView = await api.mailView(profile.id);
  let filter: MailFilter = 'all';
  let search = '';
  let reading: number | null = null;

  const status = h('span', { class: 'mail-status' }, view.lastRefresh ? `List from ${new Date(view.lastRefresh).toLocaleString()}` : 'No list yet: press List & download.');
  const runBtn = h('button', { class: 'primary', type: 'button', disabled: !sessionId, title: sessionId ? '' : 'Open this connection first',
    onclick: async () => { if (sessionId) { busy(true); status.textContent = 'Working…'; await api.mailRun(sessionId).catch(e => toast(String(e), 'err')); } } }, '⇣ List & download') as HTMLButtonElement;
  const stopBtn = h('button', { type: 'button', class: 'hidden', onclick: () => { if (sessionId) void api.mailStop(sessionId); } }, 'Stop') as HTMLButtonElement;
  const busy = (b: boolean) => { runBtn.disabled = b || !sessionId; stopBtn.classList.toggle('hidden', !b); };
  const auto = h('input', { type: 'checkbox', checked: !!profile.mailAuto, onchange: async () => { await api.mailSetAuto(profile.id, auto.checked); profile.mailAuto = auto.checked; toast(auto.checked ? 'Lists and downloads each time you connect' : 'Only when you press List & download'); } }) as HTMLInputElement;

  const rulesBox = h('div', { class: 'mail-rules' });
  const seenBox = h('div', { class: 'mail-seen' });
  const tableBox = h('div', { class: 'mail-table' });
  const reader = h('div', { class: 'mail-reader hidden' });
  const countNote = h('span', { class: 'note' });

  const saveRules = async (to: string[], subjects: string[]) => { view = await api.mailSetRules(profile.id, { to, subjects }); draw(); };

  const chip = (label: string, onRemove: () => void, cls = '') => h('span', { class: `chip ${cls}` }, label, h('button', { type: 'button', title: 'Remove', onclick: onRemove }, '×'));
  /** A box and button that add an entry. */
  const adder = (placeholder: string, add: (v: string) => void, upper = false) => {
    const i = h('input', { placeholder, style: upper ? 'text-transform:uppercase' : '' }) as HTMLInputElement;
    const go = () => { const v = i.value.trim(); if (v) { add(upper ? v.toUpperCase() : v); i.value = ''; } };
    i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    return h('span', { class: 'adder' }, i, h('button', { type: 'button', onclick: go }, 'Add'));
  };

  /** Draws the rules for what is downloaded by itself. */
  function drawRules() {
    const r = view.rules;
    rulesBox.replaceChildren(
      h('div', { class: 'rule-line' }, h('b', {}, 'Always'), h('span', { class: 'chip mine' }, `personal mail for ${mycall || 'your call'}`)),
      h('div', { class: 'rule-line' }, h('b', {}, 'TO'),
        ...r.to.map(t => chip(t, () => saveRules(r.to.filter(x => x !== t), r.subjects))),
        adder('WW, ALL, KEPS…', v => saveRules([...r.to, v], r.subjects), true)),
      h('div', { class: 'rule-line' }, h('b', {}, 'Subject'),
        ...r.subjects.map(s => chip(s, () => saveRules(r.to, r.subjects.filter(x => x !== s)))),
        adder('AX25, 7P, 7PLUS…', v => saveRules(r.to, [...r.subjects, v]))),
    );
  }

  /** TO values in the list with counts: one click makes it a rule (the "build list of TO") */
  function drawSeen() {
    const counts = new Map<string, number>();
    for (const row of listedRows(view)) if (row.ts[0] === 'B') counts.set(row.to, (counts.get(row.to) ?? 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 40);
    seenBox.replaceChildren(
      h('span', { class: 'note' }, top.length ? 'Bulletin TO seen in this list — click to download them automatically:' : ''),
      ...top.map(([t, n]) => {
        const on = view.rules.to.includes(t);
        return h('button', { type: 'button', class: `seen ${on ? 'on' : ''}`, title: on ? 'In your TO rules (click to remove)' : 'Add to your TO rules',
          onclick: () => saveRules(on ? view.rules.to.filter(x => x !== t) : [...view.rules.to, t], view.rules.subjects) }, `${t} `, h('small', {}, String(n)));
      }));
  }

  /** Deleted here, and waiting to be killed on the BBS. `kills` is missing in lists from before 0.1.45. */
  const killing = (n: number) => !!view.kills?.includes(n);
  /** The last column: deleting (with Keep), downloaded, or why it will be downloaded. */
  const badge = (r: MailRow) => {
    if (killing(r.num)) return h('span', {}, h('span', { class: 'badge', title: 'Will be deleted on the BBS the next time you connect' }, 'deleting'), ' ',
      h('button', { type: 'button', title: 'Do not delete it on the BBS; download it again', onclick: async () => { view = await api.mailPick(profile.id, [r.num], true); draw(); } }, 'Keep'));
    if (view.got[r.num]) return h('span', { class: `badge got ${view.got[r.num].read ? '' : 'unread'}`, title: view.got[r.num].compressed ? 'Downloaded compressed' : 'Downloaded' }, view.got[r.num].read ? '✔' : '● new');
    const w = view.want[r.num];
    return w ? h('span', { class: `badge want ${w}`, title: 'Downloads next time' }, { mine: 'mine', to: 'TO', subject: 'subject', pick: 'picked' }[w]) : null;
  };

  /** The messages that fit the filter and the search. Ones deleted on the BBS, with no copy here, are left out. */
  function rowsShown() {
    const q = search.toLowerCase();
    return listedRows(view).filter(r => {
      if (q && !`${r.num} ${r.to} ${r.at} ${r.from} ${r.subject}`.toLowerCase().includes(q)) return false;
      switch (filter) {
        case 'wanted': return !!view.want[r.num] && !view.got[r.num] && !killing(r.num);
        case 'got': return !!view.got[r.num];
        case 'unread': return !!view.got[r.num] && !view.got[r.num].read;
        case 'bulletins': return r.ts[0] === 'B';
        case 'personal': return r.ts[0] !== 'B';
        case 'received': case 'sent': return isPersonal(r, filter, mycall);
        default: return true;
      }
    });
  }

  /** Draws the list. */
  function drawTable() {
    const rows = rowsShown().slice(0, 500);
    const pick = (r: MailRow) => {
      if (view.got[r.num] || killing(r.num)) return h('span');
      const forced = view.want[r.num] && view.want[r.num] !== 'pick';
      const cb = h('input', { type: 'checkbox', checked: !!view.want[r.num], disabled: !!forced, title: forced ? 'Downloads by your rules' : 'Download this one',
        onchange: async () => { view = await api.mailPick(profile.id, [r.num], cb.checked); draw(); } }) as HTMLInputElement;
      return cb;
    };
    tableBox.replaceChildren(h('table', {},
      h('thead', {}, h('tr', {}, ...['', 'Msg#', 'TS', 'Size', 'To', '@', 'From', 'Date', 'Subject', ''].map(t => h('th', {}, t)))),
      h('tbody', {}, ...rows.map(r => {
        const tr = h('tr', { class: `${view.got[r.num] ? 'got' : ''} ${view.got[r.num] && !view.got[r.num].read ? 'unread' : ''}` },
          h('td', {}, pick(r)), h('td', { class: 'num' }, String(r.num)), h('td', {}, r.ts), h('td', { class: 'num' }, String(r.size)),
          h('td', { class: 'call' }, r.to), h('td', { class: 'call' }, r.at), h('td', { class: 'call' }, r.from), h('td', {}, r.date),
          h('td', { class: 'subj' }, r.subject), h('td', {}, badge(r)));
        if (view.got[r.num]) {
          tr.classList.add('click');
          tr.addEventListener('click', e => {
            if ((e.target as HTMLElement).tagName === 'INPUT') return;
            // Prev / Next in the reader walk the downloaded messages in this list's order.
            order = rowsShown().filter(x => view.got[x.num]).map(x => x.num);
            void read(r.num);
          });
        }
        return tr;
      }))));
    const n = Object.keys(view.got).length;
    const listed = listedRows(view);
    const waiting = listed.filter(r => view.want[r.num] && !view.got[r.num] && !killing(r.num)).length;
    countNote.textContent = `${listed.length} in the list · ${n} downloaded · ${waiting} to download${view.kills?.length ? ` · ${view.kills.length} to delete on the BBS` : ''}${view.compressed ? ' · this BBS sends compressed' : ''}`;
  }

  let order: number[] = [];
  /** Shows a message. */
  async function read(num: number) {
    const text = await api.mailRead(profile.id, num);
    if (text === null) { toast('That message is not on this computer any more.', 'err'); return; }
    reading = num;
    const r = view.rows.find(x => x.num === num);
    const i = order.indexOf(num);
    const onBbs = r?.ts[0] === 'P' && view.want[num] === 'mine' && !isKilled(r);
    const step = (d: number) => { const n = order[i + d]; if (n !== undefined) void read(n); };
    reader.replaceChildren(
      h('div', { class: 'reader-bar' },
        h('button', { type: 'button', onclick: () => { reading = null; reader.classList.add('hidden'); tableBox.classList.remove('hidden'); void refresh(); } }, '← List'),
        h('b', {}, `#${num} ${r?.from ? `from ${r.from} · ` : ''}${r?.subject ?? ''}`),
        h('span', { class: 'nav' },
          h('button', { type: 'button', title: 'Previous message (←)', disabled: i <= 0, onclick: () => step(-1) }, '‹ Prev'),
          h('span', { class: 'muted' }, i >= 0 ? `${i + 1} of ${order.length}` : ''),
          h('button', { type: 'button', title: 'Next message (→)', disabled: i < 0 || i >= order.length - 1, onclick: () => step(1) }, 'Next ›')),
        h('button', { type: 'button', class: 'danger', title: onBbs ? 'Deletes it here now, and on the BBS the next time you connect' : 'Deletes the copy on this computer only',
          onclick: async () => { view = await api.mailForget(profile.id, [num]); if (killing(num)) toast('Deleted here. It will be deleted on the BBS the next time you connect.'); reading = null; reader.classList.add('hidden'); tableBox.classList.remove('hidden'); draw(); } }, onBbs ? 'Delete' : 'Delete copy')),
      h('pre', {}, text));
    tableBox.classList.add('hidden');
    reader.classList.remove('hidden');
  }

  function draw() { drawRules(); drawSeen(); if (reading === null) drawTable(); }
  async function refresh() { view = await api.mailView(profile.id); busy(view.busy); draw(); }

  const filters: [MailFilter, string][] = [['all', 'All'], ['wanted', 'To download'], ['got', 'Downloaded'], ['unread', 'Unread'], ['bulletins', 'Bulletins'], ['personal', 'Personal'], ['received', 'Received'], ['sent', 'Sent']];
  const filterBox = h('div', { class: 'seg' }, ...filters.map(([f, label]) => h('button', { type: 'button', class: f === filter ? 'sel' : '',
    onclick: (e: Event) => { filter = f; for (const b of filterBox.children) b.classList.remove('sel'); (e.target as HTMLElement).classList.add('sel'); drawTable(); } }, label)));
  const searchBox = h('input', { type: 'search', placeholder: 'Search call, TO, subject…', oninput: () => { search = searchBox.value; drawTable(); } }) as HTMLInputElement;

  const dlg = h('dialog', { class: 'modal mail-dialog' },
    h('div', { class: 'mail-head' },
      h('h2', {}, `✉ Mail — ${profile.name}`),
      h('div', { class: 'mail-actions' }, runBtn, stopBtn, h('label', { class: 'check' }, auto, 'On connect'),
        h('button', { type: 'button', onclick: () => dlg.close() }, 'Close'))),
    h('div', { class: 'mail-sub' }, status),
    rulesBox, seenBox,
    h('div', { class: 'mail-tools' }, filterBox, searchBox, countNote),
    tableBox, reader) as HTMLDialogElement;
  dlg.addEventListener('close', () => { dlg.remove(); if (current?.dlg === dlg) current = null; });
  document.body.append(dlg);
  current = { dlg, profileId: profile.id, refresh, status, busy };
  busy(view.busy);
  draw();
  dlg.showModal();
}
