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
 * Works like Outlook: folders, the messages in one, and the message itself. Everything is in the mail file on this computer
 * (main/mailfile.ts), so reading, writing and deleting need no connection. "BBS list" has what is on a BBS, with the rules
 * and ticks that say which bulletins are downloaded.
 */
import type { MailBoxes, MailDraft, MailFolder, MailHead, MailRow, MailView, PacketApi, Profile } from '../shared/types';
import { homeBbs, splitMail, SUBJECT_MAX } from '../shared/mailtext.js';
import { listedRows, type MailFilter } from '../shared/mailrows.js';
import { CHARSETS, decodeBytes, guessCharset, hasHighBytes, hasLineDrawing, type Charset } from '../shared/codepage.js';
import { h, toast } from './ui.js';
import { hasMark } from './copytext.js';

/** What the left column has: the folders, and the BBS's own list. */
type Place = MailFolder | 'list';
const PLACES: [Place, string][] = [['inbox', 'Inbox'], ['drafts', 'Drafts'], ['outbox', 'Outbox'], ['sent', 'Sent'], ['deleted', 'Deleted'], ['bulletins', 'Bulletins'], ['list', 'BBS list']];

let current: { event: (e: { profileId: string; status: string; busy: boolean }) => void; shut: () => void } | null = null;

/** Called for every mail event: the open window follows. */
export function mailEvent(e: { profileId: string; status: string; busy: boolean }) { current?.event(e); }

const err = (e: unknown) => toast(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), 'err');
/** Today: the time. This year: day and month. Else the date. Midnight to the second is a BBS list's date without a time. */
function when(t: number, long = false) {
  const d = new Date(t), now = new Date();
  if (long) return d.getHours() + d.getMinutes() + d.getSeconds() + d.getMilliseconds() ? d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString([], { dateStyle: 'medium' });
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}
const kb = (n: number) => (n < 1024 ? n + ' bytes' : n < 1_048_576 ? (n / 1024).toFixed(1) + ' kB' : (n / 1_048_576).toFixed(1) + ' MB');
const STATE: Record<string, string> = { queued: 'waits for the next connect', sending: 'sending…', failed: 'not sent', unsure: 'perhaps sent' };

/** The Mail window. `bbs` are the connections mail can go over, `profileId` the one to start with. */
export async function openMail(api: PacketApi, bbs: Profile[], profileId: string | null, mycall: string) {
  current?.shut();
  let place: Place = 'inbox';
  let boxes: MailBoxes = await api.mailBoxes();
  let rows: MailHead[] = [];
  let view: MailView | null = null;
  let filter: MailFilter = 'all';
  let search = '';
  /** the message in the reader, and those marked in the list */
  let shown: number | null = null;
  let picked = new Set<number>();
  /** where a Shift+click starts from: the message clicked last */
  let anchor: number | null = null;
  /** how many the folder has, when all of it was marked: more than the list shows when it is long. 0: not all */
  let whole = 0;
  let busyWith = '';

  const status = h('span', { class: 'mail-status' });
  const bbsSel = h('select', { title: 'The BBS to send to and receive from', onchange: () => { void bbsChanged(); } }, ...bbs.map(p => h('option', { value: p.id, selected: p.id === profileId }, p.name))) as HTMLSelectElement;
  const bbsNow = () => bbs.find(p => p.id === bbsSel.value);
  const syncBtn = h('button', { type: 'button', class: 'mail-sync', disabled: !bbs.length, title: 'Sends the Outbox, deletes on the BBS what you deleted here, and downloads new mail. Connects first if needed.',
    onclick: () => { const p = bbsNow(); if (p) { status.textContent = 'Working…'; api.mailSync(p.id).catch(err); } } }, '⇅ Send / Receive') as HTMLButtonElement;
  const stopBtn = h('button', { type: 'button', class: 'hidden', onclick: () => { void api.mailStop(busyWith); } }, 'Stop') as HTMLButtonElement;
  const auto = h('input', { type: 'checkbox', onchange: async () => {
    const p = bbsNow();
    if (!p) return;
    await api.mailSetAuto(p.id, auto.checked); p.mailAuto = auto.checked;
    toast(auto.checked ? 'New mail is downloaded each time you connect' : 'New mail comes only when you press Send / Receive');
  } }) as HTMLInputElement;
  const busy = (id: string, on: boolean) => { busyWith = on ? id : ''; syncBtn.disabled = on || !bbs.length; stopBtn.classList.toggle('hidden', !on); };

  const nav = h('nav', { class: 'mail-nav' });
  const listBox = h('div', { class: 'mail-list', tabindex: '0' });
  const listTools = h('div', { class: 'mail-tools' });
  const reader = h('div', { class: 'mail-reader' });
  const bbsBox = h('div', { class: 'mail-bbs' });
  const main = h('div', { class: 'mail-main' }, nav, h('div', { class: 'mail-mid' }, listTools, listBox), reader, bbsBox);
  const fileNote = h('div', { class: 'mail-foot' });
  const searchBox = h('input', { type: 'search', placeholder: 'Search callsign, subject, text…', oninput: () => { search = searchBox.value; mark([]); void refresh(); } }) as HTMLInputElement;

  // ---------------------------------------------------------------- folders

  /** Draws the left column with the counts. */
  function drawNav() {
    nav.replaceChildren(...PLACES.map(([p, name]) => {
      const c = p === 'list' ? null : boxes.counts[p];
      const n = !c ? 0 : p === 'inbox' || p === 'bulletins' ? c.unread : p === 'drafts' || p === 'outbox' ? c.total : 0;
      return h('button', { type: 'button', class: `${p === place ? "sel" : ""} ${n && p === "inbox" ? "new" : ""}`, 'data-place': p, onclick: () => go(p) }, h('span', {}, name), n ? h('b', {}, String(n)) : null);
    }));
    fileNote.replaceChildren(h('span', { title: boxes.file }, `Mail file: ${boxes.file} (${kb(boxes.size)})`), api.isWeb ? '' : h('button', { type: 'button', class: 'ghost', onclick: () => void api.openFolder('data') }, 'Open folder'),
      h('span', { class: 'muted' }, boxes.killing ? `${boxes.killing} to delete on the BBS at the next connect` : ''), h('span', { class: 'warn' }, boxes.notice));
  }

  /** Another folder. */
  function go(p: Place) {
    getSelection()?.removeAllRanges();   // a mark left in the BBS list would keep the old list there
    place = p; shown = anchor = null; mark([]); search = searchBox.value = '';
    main.classList.remove('reading');
    void refresh();
  }

  // ---------------------------------------------------------------- messages

  /** What the marked messages are, or the one that is open. */
  const chosen = () => (picked.size ? [...picked] : shown === null ? [] : [shown]);

  /** Marks these messages in the list, and no others. */
  function mark(ids: number[]) { picked = new Set(ids); whole = 0; }

  /** Marks everything in the folder, or everything the search found. */
  function markAll() {
    mark(rows.map(r => r.id));
    if (!search && place !== 'list') whole = boxes.counts[place].total;
    drawList();
    listBox.focus();
  }

  /**
   * Does something with messages, and with `all` also with those a long folder has beyond the list: again and again, until
   * nothing new comes or as many are done as there were.
   */
  async function each(ids: number[], all: number, fn: (ids: number[]) => Promise<void>) {
    const p = place, done = new Set(ids);
    await fn(ids);
    while (p !== 'list' && done.size < all) {
      const more = (await api.mailList(p, '')).map(m => m.id).filter(id => !done.has(id)).slice(0, all - done.size);
      if (!more.length) return;
      for (const id of more) done.add(id);
      await fn(more);
    }
  }

  /** Deletes messages; `all`: everything in the folder, this many. For good, or the whole Inbox, only after a question. */
  async function remove(ids: number[], all = 0) {
    if (!ids.length) return;
    const n = Math.max(ids.length, all);
    if (place === 'deleted' && !confirm(`Delete ${n === 1 ? "this message" : n + " messages"} for good? This can't be undone.`)) return;
    if (place === 'inbox' && n > 1 && n >= rows.length && !confirm(`Delete all ${n} messages? They are also deleted on the BBS the next time you connect.`)) return;
    // the next one opens, as in Outlook; not on a phone, where the list is hidden behind the message
    const at = rows.findIndex(r => r.id === ids[0]);
    const rest = rows.filter(r => !ids.includes(r.id));
    const next = shown !== null && ids.includes(shown) && ids.length === 1 && place !== 'outbox' && listBox.offsetParent ? rest[Math.min(at, rest.length - 1)]?.id ?? null : null;
    try { await each(ids, all, x => api.mailDelete(x)); } catch (e) { err(e); void refresh(); return; }
    mark([]); shown = anchor = next;
    main.classList.remove('reading');
    await refresh();
    if (next !== null) await read(next);
    listBox.focus();   // the button that was pressed is gone; the keys go on in the list
  }

  /** Puts messages back in the folders they were deleted from. */
  async function putBack(ids: number[], all = 0) {
    await each(ids, all, x => api.mailRestore(x));
    mark([]); shown = null;
    main.classList.remove('reading');
    await refresh();
  }

  /** Draws the messages of the folder. */
  function drawList() {
    const out = place === 'sent' || place === 'outbox' || place === 'drafts';
    const many = bbs.length > 1, total = search || place === 'list' ? rows.length : Math.max(rows.length, boxes.counts[place].total);
    listTools.replaceChildren(searchBox,
      rows.length > 1 && picked.size < rows.length ? h('button', { type: 'button', title: 'Marks all of them (Ctrl+A)', onclick: markAll }, 'Select all') : '',
      picked.size > 1 ? h('button', { type: 'button', class: 'danger', onclick: () => void remove([...picked], whole) }, `Delete ${whole || picked.size}`) : '',
      place === 'deleted' && picked.size > 1 ? h('button', { type: 'button', title: 'Back to the folders they were deleted from', onclick: () => { putBack([...picked], whole).catch(err); } }, `Put back ${whole || picked.size}`) : '',
      place === 'deleted' && rows.length && !search ? h('button', { type: 'button', onclick: () => void remove(rows.map(r => r.id), total) }, 'Empty Deleted') : '',
      h('span', { class: 'note' }, total > rows.length ? `newest ${rows.length} of ${total} messages` : `${rows.length}${search && rows.length >= 2000 ? "+" : ""} ${rows.length === 1 ? "message" : "messages"}`));
    listBox.replaceChildren(...(rows.length ? rows.map(r => h('div', {
      class: `mail-item ${r.read ? "" : "unread"} ${r.id === shown ? "open" : ""} ${picked.has(r.id) ? "sel" : ""}`, 'data-id': r.id,
      onclick: (e: Event) => click(r, e as MouseEvent), ondblclick: () => { if (place === 'drafts') void edit(r.id); },
    }, h('div', { class: 'l1' }, h('span', { class: 'who' }, (out || (place === 'deleted' && r.from === mycall.toUpperCase().replace(/-\d+$/, '')) ? 'To: ' + (r.to || '(nobody yet)') + (r.at ? '@' + r.at : '') : r.from) + (place === 'bulletins' ? ' → ' + r.to : '')), h('span', { class: 'date' }, when(r.date))),
      h('div', { class: 'l2' }, h('span', { class: 'subj' }, r.subject || '(no subject)'),
        r.state && STATE[r.state] && place === 'outbox' ? h('span', { class: 'badge ' + r.state }, STATE[r.state]) : null,
        r.killing ? h('span', { class: 'badge', title: 'Will be deleted on the BBS the next time you connect' }, 'deleting on the BBS') : null,
        many && r.bbs ? h('span', { class: 'from-bbs' }, r.bbs) : null)))
      : [h('div', { class: 'mail-none' }, search ? 'Nothing found.' : place === 'inbox' ? 'No mail yet. Press Send / Receive to fetch it.' : place === 'bulletins' ? 'No bulletins yet. Choose what to download in BBS list.' : 'Nothing here.')]));
  }

  /** A click opens a message; with Ctrl or Shift it marks several. */
  function click(r: MailHead, e: MouseEvent) {
    listBox.focus();
    if (e.ctrlKey || e.metaKey) {
      whole = 0; anchor = r.id;
      if (!picked.size && shown !== null) picked.add(shown);
      if (picked.has(r.id)) picked.delete(r.id); else picked.add(r.id);
      drawList();
    } else if (e.shiftKey && rows.some(x => x.id === anchor)) {
      const a = rows.findIndex(x => x.id === anchor), b = rows.findIndex(x => x.id === r.id);
      mark(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(x => x.id));
      drawList();
    } else { const had = picked.size; mark([]); if (had) drawList(); void read(r.id); }
  }

  /** Opens a message in the reader. */
  async function read(id: number) {
    const m = await api.mailOpen(id);
    if (!m) { toast('That message is not here any more.', 'err'); void refresh(); return; }
    shown = anchor = id;
    main.classList.add('reading');
    drawReader(m.head, m.text);
    for (const x of listBox.querySelectorAll<HTMLElement>('.mail-item')) {
      const on = x.dataset.id === String(id);
      x.classList.toggle('open', on);
      if (on) { x.classList.remove('unread'); x.scrollIntoView({ block: 'nearest' }); }
    }
  }

  /** The right side: what can be done with the message, who and when, and the text. `as` is the character set the user chose. */
  function drawReader(m: MailHead | null, raw = '', as: Charset | 'auto' = 'auto') {
    if (!m) { reader.replaceChildren(h('div', { class: 'mail-none' }, 'Choose a message to read it.')); return; }
    const b = (label: string, fn: () => unknown, title = '', cls = '') => h('button', { type: 'button', class: cls, title, onclick: () => { void (async () => fn())().catch(err); } }, label);
    const mine = m.from === mycall.toUpperCase().replace(/-\d+$/, '');
    // what was written here has real letters already; what came from a BBS is as the bytes came
    const written = m.folder === 'drafts' || m.folder === 'outbox', high = !written && hasHighBytes(raw);
    const guess = guessCharset(raw, mine ? 'latin1' : bbs.find(p => p.id === m.profileId)?.charset);
    const text = high ? decodeBytes(raw, as === 'auto' ? guess : as) : raw;
    const { head, body } = splitMail(text);
    const home = homeBbs(body);
    const acts: HTMLElement[] = [];
    if (m.folder === 'drafts') acts.push(b('Edit', () => edit(m.id), '', 'primary'));
    else if (m.folder === 'outbox') {
      acts.push(b('Edit', () => edit(m.id), 'Takes it out of the Outbox while you change it'));
      if (m.state !== 'queued' && m.state !== 'sending') acts.push(b('Send again', () => api.mailOutbox([m.id], 'again'), 'Goes out the next time you connect, or with Send / Receive'));
      if (m.state === 'unsure') acts.push(b('It arrived', () => api.mailOutbox([m.id], 'arrived'), 'The BBS has it: move it to Sent'));
    } else if (m.folder === 'deleted') acts.push(b('Put back', () => putBack([m.id]), 'Back to its folder, and not deleted on the BBS if that has not happened yet'));
    else {
      if (!mine) acts.push(b('↩ Reply', () => compose({ profileId: m.profileId, to: m.from + (home ? '@' + home : ''), subject: /^re:/i.test(m.subject) ? m.subject : 'Re: ' + m.subject, text: '' }, { from: m.from, body }), '', 'primary'));
      acts.push(b('↪ Forward', () => compose({ profileId: m.profileId, to: '', subject: 'Fw: ' + m.subject, text: `\n\n--- From ${m.from} to ${m.to}, ${when(m.date, true)} ---\n${body}` })));
      if (m.folder !== 'sent') acts.push(b('Mark unread', async () => { await api.mailMark([m.id], false); shown = null; main.classList.remove('reading'); drawReader(null); }));
    }
    acts.push(b(m.folder === 'deleted' ? 'Delete for good' : 'Delete', () => remove([m.id]), m.folder === 'inbox' ? 'Moves it to Deleted, and deletes it on the BBS the next time you connect' : '', 'danger'));
    const pre = h('pre', { class: high && hasLineDrawing(raw) ? 'drawing' : '' }, body);
    const sets = high ? h('select', { title: 'The character set of this message. Change it if letters or line drawings look wrong.', onchange: (e: Event) => drawReader(m, raw, (e.target as HTMLSelectElement).value as Charset | 'auto') },
      h('option', { value: 'auto', selected: as === 'auto' }, `Auto: ${guess === 'utf8' ? 'UTF-8' : guess === 'latin1' ? 'Latin-1' : guess.toUpperCase()}`),
      ...CHARSETS.map(([value, label]) => h('option', { value, selected: as === value }, label))) : '';
    reader.replaceChildren(
      h('div', { class: 'reader-bar' }, b('←', () => { main.classList.remove('reading'); }, 'Back to the list', 'back'), ...acts),
      m.error ? h('div', { class: 'mail-warn' }, m.error + (m.state === 'unsure' ? ' Look on the BBS before you send it again, or it may arrive twice.' : '')) : '',
      h('h3', {}, m.subject || '(no subject)'),
      h('div', { class: 'mail-who' }, h('b', {}, m.from), ' to ', h('b', {}, m.to + (m.at ? '@' + m.at : '')), h('span', { class: 'muted' }, ` · ${when(m.date, true)}${m.bbs ? " · " + m.bbs : ""}`),
        head ? h('button', { type: 'button', class: 'ghost', title: 'The lines the BBS puts above the message', onclick: () => { pre.textContent = pre.textContent === body ? text : body; } }, 'Header') : '', sets),
      pre);
    reader.scrollTop = 0;
  }

  // ---------------------------------------------------------------- writing

  /** Opens a draft, or a message from the Outbox, to write on. */
  async function edit(id: number) {
    const m = await api.mailOpen(id);
    if (!m) return;
    if (m.head.state === 'sending') { toast('This message is being sent right now.', 'err'); return; }
    const d = { id, profileId: m.head.profileId, to: m.head.to + (m.head.at ? '@' + m.head.at : ''), subject: m.head.subject, text: m.text };
    // out of the Outbox while it is being changed: it must not go out half finished
    if (m.head.folder === 'outbox') { await api.mailDraft(d); await refresh(); }
    compose(d);
  }

  /** The window to write a message in. What is not sent is kept in Drafts. */
  function compose(d: MailDraft, quote?: { from: string; body: string }) {
    const start = bbs.some(p => p.id === d.profileId) ? d.profileId : bbsSel.value;
    const from = h('select', {}, ...bbs.map(p => h('option', { value: p.id, selected: p.id === start }, p.name))) as HTMLSelectElement;
    const to = h('input', { value: d.to, placeholder: 'Callsign, or CALL@BBS; several with a comma', list: 'mail-calls', autocomplete: 'off', spellcheck: 'false', class: 'call' }) as HTMLInputElement;
    const subject = h('input', { value: d.subject.slice(0, SUBJECT_MAX), maxlength: String(SUBJECT_MAX) }) as HTMLInputElement;
    const text = h('textarea', { spellcheck: 'true' }) as HTMLTextAreaElement;
    text.value = d.text;
    let done = false, id = d.id;
    const now = (): MailDraft => ({ id, profileId: from.value, to: to.value, subject: subject.value, text: text.value });
    const key = () => JSON.stringify([from.value, to.value, subject.value, text.value]);
    const before = key();
    const problem = h('div', { class: 'mail-warn hidden' });
    const ask = h('div', { class: 'mail-ask hidden' });
    const buttons = h('div', { class: 'compose-buttons' });
    const send = async (at: 'now' | 'next') => {
      try {
        await api.mailSend(now(), at === 'now');
        done = true; end();
        toast(at === 'now' ? 'Sending. It moves to Sent when the BBS has it.' : 'In the Outbox. It goes out the next time you connect.', 'ok');
      } catch (e) {
        // it may be in the Outbox already (only the connecting failed): then it must not be sent a second time
        const out = await api.mailList('outbox', '');
        if (out.some(m => m.subject === subject.value.trim() && m.state === 'queued' && Date.now() - m.date < 5000)) { done = true; end(); err(e); return; }
        problem.textContent = String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
        problem.classList.remove('hidden'); ask.classList.add('hidden'); buttons.classList.remove('hidden');
      }
    };
    ask.append(h('b', {}, 'When should it go out?'),
      h('button', { type: 'button', class: 'primary', title: 'Connects to the BBS first if needed', onclick: () => void send('now') }, 'Send now'),
      h('button', { type: 'button', title: 'Waits in the Outbox', onclick: () => void send('next') }, 'At the next connect'),
      h('button', { type: 'button', class: 'ghost', onclick: () => { ask.classList.add('hidden'); buttons.classList.remove('hidden'); } }, 'Back'));
    buttons.append(
      h('button', { type: 'button', class: 'primary', onclick: () => { problem.classList.add('hidden'); ask.classList.remove('hidden'); buttons.classList.add('hidden'); (ask.querySelector('button') as HTMLElement).focus(); } }, 'Send…'),
      quote ? h('button', { type: 'button', title: 'Puts the message you answer below your text', onclick: (e: Event) => { text.value += `${text.value ? "\n\n" : ""}${quote.from} wrote:\n${quote.body.replace(/^R:.*\n/gm, "").trim().split("\n").map(l => "> " + l).join("\n")}\n`; (e.target as HTMLElement).remove(); text.focus(); } }, 'Quote') : '',
      h('button', { type: 'button', onclick: () => end() }, 'Save and close'),
      h('button', { type: 'button', class: 'danger', onclick: () => { if (key() !== before && !confirm('Throw this message away?')) return; done = true; if (id) void api.mailDelete([id]); end(); } }, 'Discard'));
    const dlg = h('dialog', { class: 'modal mail-compose' }, h('h2', {}, d.subject ? d.subject : 'New message'),
      h('div', { class: 'compose-grid' }, h('label', {}, 'To', to), h('label', {}, 'Send through', from), h('label', { class: 'wide' }, 'Subject', subject)), text,
      h('datalist', { id: 'mail-calls' }, ...boxes.calls.map(c => h('option', { value: c }))), problem, buttons, ask) as HTMLDialogElement;
    /** Closes it, and keeps what was not sent. Not left to the close event alone: that waits while the window is covered. */
    const end = () => {
      if (!dlg.isConnected) return;
      if (!done && key() !== before && (to.value + subject.value + text.value).trim()) api.mailDraft(now()).then(() => toast('Kept in Drafts')).catch(err);
      dlg.close(); dlg.remove();
    };
    dlg.addEventListener('close', end);
    document.body.append(dlg);
    dlg.showModal();
    (d.to ? d.subject ? text : subject : to).focus();
    text.setSelectionRange(0, 0);
  }

  // ---------------------------------------------------------------- the BBS's list

  const saveRules = async (to: string[], subjects: string[]) => { view = await api.mailSetRules(bbsSel.value, { to, subjects }); drawBbs(); };
  const chip = (label: string, onRemove: () => void) => h('span', { class: 'chip' }, label, h('button', { type: 'button', title: 'Remove', onclick: onRemove }, '×'));
  /** A box and button that add an entry. */
  const adder = (placeholder: string, add: (v: string) => void, upper = false) => {
    const i = h('input', { placeholder, style: upper ? 'text-transform:uppercase' : '' }) as HTMLInputElement;
    const ok = () => { const v = i.value.trim(); if (v) { add(upper ? v.toUpperCase() : v); i.value = ''; } };
    i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    return h('span', { class: 'adder' }, i, h('button', { type: 'button', onclick: ok }, 'Add'));
  };

  /** The rows that fit the filter and the search. Ones deleted on the BBS, with no copy here, are left out. */
  function bbsRows(v: MailView) {
    const q = search.toLowerCase();
    return listedRows(v).filter(r => (!q || `${r.num} ${r.to} ${r.at} ${r.from} ${r.subject}`.toLowerCase().includes(q))
      && (filter === 'wanted' ? !!v.want[r.num] && !v.got[r.num] : filter === 'got' ? !!v.got[r.num]?.id : true));
  }

  /** Draws the rules and the list of what is on the BBS. */
  function drawBbs() {
    const v = view;
    if (!v) { bbsBox.replaceChildren(h('div', { class: 'mail-none' }, 'Add a connection to a BBS first.')); return; }
    const r = v.rules, listed = listedRows(v);
    const counts = new Map<string, number>();
    for (const x of listed) if (x.ts[0] === 'B') counts.set(x.to, (counts.get(x.to) ?? 0) + 1);
    const seg = h('div', { class: 'seg' }, ...([['all', 'All'], ['wanted', 'To download'], ['got', 'Downloaded']] as [MailFilter, string][]).map(([f, label]) =>
      h('button', { type: 'button', class: f === filter ? 'sel' : '', onclick: () => { filter = f; drawBbs(); } }, label)));
    /** Ticked: it downloads. By a rule it cannot be unticked, and what is here needs no tick. */
    const tick = (x: MailRow) => {
      if (v.got[x.num]?.id) return h('span');
      const why = v.got[x.num] ? undefined : v.want[x.num], forced = !!why && why !== 'pick';
      const cb = h('input', { type: 'checkbox', checked: !!why, disabled: forced, title: forced ? 'Downloads by your rules' : 'Download this one', onchange: async () => { view = await api.mailPick(v.profileId, [x.num], cb.checked); drawBbs(); } }) as HTMLInputElement;
      return cb;
    };
    const note = (x: MailRow) => {
      const g = v.got[x.num], w = v.want[x.num];
      if (v.kills.includes(x.num)) return h('span', { class: 'badge', title: 'Will be deleted on the BBS the next time you connect' }, 'deleting');
      if (g) return g.id ? h('span', { class: 'badge got' }, '✔ here') : h('span', { class: 'muted' }, 'deleted here');
      return w ? h('span', { class: 'badge want ' + w, title: 'Downloads next time' }, { mine: 'to you', sent: 'from you', to: 'TO', subject: 'subject', pick: 'ticked' }[w]) : null;
    };
    bbsBox.replaceChildren(
      h('div', { class: 'mail-rules' },
        h('div', { class: 'rule-line' }, h('b', {}, 'Always'), h('span', { class: 'chip mine' }, `personal mail to and from ${mycall || "your call"}`)),
        h('div', { class: 'rule-line' }, h('b', {}, 'TO'), ...r.to.map(t => chip(t, () => saveRules(r.to.filter(x => x !== t), r.subjects))), adder('WW, ALL, KEPS…', x => saveRules([...r.to, x], r.subjects), true)),
        h('div', { class: 'rule-line' }, h('b', {}, 'Subject'), ...r.subjects.map(s => chip(s, () => saveRules(r.to, r.subjects.filter(x => x !== s)))), adder('AX25, 7P, 7PLUS…', x => saveRules(r.to, [...r.subjects, x])))),
      h('details', { class: 'mail-seen' }, h('summary', {}, 'Bulletin addresses in this list'), ...[...counts].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([t, n]) => {
        const on = r.to.includes(t);
        return h('button', { type: 'button', class: 'seen ' + (on ? 'on' : ''), title: on ? 'In your TO rules (click to remove)' : 'Download all of these', onclick: () => saveRules(on ? r.to.filter(x => x !== t) : [...r.to, t], r.subjects) }, t + ' ', h('small', {}, String(n)));
      })),
      h('div', { class: 'mail-tools' }, seg, searchBox, h('span', { class: 'note' }, `${listed.length} on ${v.title || "the BBS"}${v.lastRefresh ? ", list from " + when(v.lastRefresh, true) : ": no list yet, press Send / Receive"}`)),
      h('div', { class: 'mail-table' }, h('table', {}, h('thead', {}, h('tr', {}, ...['', 'Msg#', 'TS', 'Size', 'To', '@', 'From', 'Date', 'Subject', ''].map(t => h('th', {}, t)))),
        h('tbody', {}, ...bbsRows(v).slice(0, 500).map(x => {
          const at = v.got[x.num]?.id;
          return h('tr', { class: at ? 'got click' : '', onclick: at ? () => { if (!hasMark(bbsBox)) void show(at); } : undefined }, h('td', {}, tick(x)), h('td', { class: 'num' }, String(x.num)), h('td', {}, x.ts), h('td', { class: 'num' }, String(x.size)),
            h('td', { class: 'call' }, x.to), h('td', { class: 'call' }, x.at), h('td', { class: 'call' }, x.from), h('td', {}, x.date), h('td', { class: 'subj' }, x.subject), h('td', {}, note(x)));
        })))));
  }

  /** Goes to the folder a message is in, and opens it. */
  async function show(id: number) {
    for (const f of ['inbox', 'bulletins', 'sent', 'deleted'] as MailFolder[]) {
      if ((await api.mailList(f, '')).some(m => m.id === id)) { place = f; search = searchBox.value = ''; await refresh(); await read(id); return; }
    }
  }

  /** Another BBS in the box at the top. */
  async function bbsChanged() {
    const p = bbsNow();
    getSelection()?.removeAllRanges();
    auto.disabled = !p; auto.checked = !!p && p.mailAuto !== false;
    if (place === 'list') await refresh();
  }

  // ---------------------------------------------------------------- the window

  let asked = 0;
  /** the BBS list was not drawn again because text in it is marked */
  let late = false;
  /** Reads the folder again and draws it. An answer that comes after a newer question is not drawn. */
  async function refresh() {
    const n = ++asked, p = place;
    const [b, l, v] = await Promise.all([api.mailBoxes(), p === 'list' ? [] : api.mailList(p, search), p === 'list' && bbsNow() ? api.mailView(bbsSel.value) : null]);
    if (n !== asked) return;
    boxes = b; rows = l; view = v;
    main.classList.toggle('bbs-list', p === 'list');
    drawNav();
    if (p === 'list' && hasMark(bbsBox)) { late = true; return; }   // not while the user marks text to copy
    if (p === 'list') { const typing = document.activeElement === searchBox; drawBbs(); if (typing) searchBox.focus(); return; }
    const here = new Set(l.map(r => r.id));
    picked = new Set([...picked].filter(id => here.has(id)));
    if (whole && b.counts[p].total !== whole) whole = 0;   // something came or went: only what the user saw stays marked
    const typing = document.activeElement === searchBox, top = listBox.scrollTop;
    drawList();
    listBox.scrollTop = top;
    if (typing) searchBox.focus();
    const open = l.find(r => r.id === shown);
    if (!open) { shown = null; main.classList.remove('reading'); drawReader(null); } else if (p === 'outbox' && !hasMark(reader)) { const m = await api.mailOpen(open.id); if (m && n === asked) drawReader(m.head, m.text); }
  }

  const dlg = h('dialog', { class: 'modal mail-dialog' },
    h('div', { class: 'mail-head' }, h('h2', {}, '✉ Mail'),
      h('div', { class: 'mail-actions' },
        h('button', { type: 'button', class: 'primary', disabled: !bbs.length, onclick: () => compose({ profileId: bbsSel.value, to: '', subject: '', text: '' }) }, '+ New message'),
        bbsSel, syncBtn, stopBtn, h('label', { class: 'check', title: 'Send, delete and download each time you connect to this BBS' }, auto, 'On connect'),
        h('button', { type: 'button', onclick: () => shut() }, 'Close'))),
    h('div', { class: 'mail-sub' }, status), main, fileNote) as HTMLDialogElement;
  listBox.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); if (rows.length) markAll(); return; }
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (d) { e.preventDefault(); const r = rows[rows.findIndex(x => x.id === shown) + d]; if (r) { const had = picked.size; mark([]); if (had) drawList(); void read(r.id); } } else if (e.key === 'Delete') { e.preventDefault(); void remove(chosen(), whole); }
  });
  const unmarked = () => { if (late && !hasMark(bbsBox)) { late = false; void refresh(); } };
  document.addEventListener('selectionchange', unmarked);
  const shut = () => { if (!dlg.isConnected) return; document.removeEventListener('selectionchange', unmarked); if (current?.shut === shut) current = null; dlg.close(); dlg.remove(); };
  dlg.addEventListener('close', shut);
  document.body.append(dlg);
  current = { shut, event: e => {
    if (e.profileId) {
      if (e.status) status.textContent = `${bbs.length > 1 ? (bbs.find(p => p.id === e.profileId)?.name ?? "") + ": " : ""}${e.status}`;
      else if (!e.busy && status.textContent === 'Working…') status.textContent = '';
      busy(e.profileId, e.busy);
    }
    void refresh();
  } };
  busy('', false);
  await bbsChanged();
  if (bbsNow()) { const v = await api.mailView(bbsSel.value); if (v.busy) busy(v.profileId, true); if (v.lastRefresh) status.textContent = `Last received ${when(v.lastRefresh, true)}`; }
  drawReader(null);
  await refresh();
  dlg.showModal();
  listBox.focus();
}
