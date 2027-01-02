/**
 * File Name app.ts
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
 * Part of : User interface – Main window
 * Purpose : The main window: sidebar, terminals, dialogs.
 */
import type { AppInfo, KeyboardMode, PacketApi, Profile, SessionEvent, SessionInfo, Settings, TransferStatus, ConnKind, SendDestination, PickedFile } from '../shared/types';
import { CHARSETS } from '../shared/codepage.js';
import { parsePartList, partListText } from '../shared/partlist.js';
import { MAX_LINES, MAX_PARTS, RATES, charsToSend, linesToFit, mostBytes, partCount, roughTime } from '../shared/fit7plus.js';
import { PSK_KEYBOARD_MODES, orderedModes } from '../shared/types.js';
// In a browser, web-api.js (loaded first) provides window.packet; in the desktop app the preload does.

declare global { interface Window { packet: PacketApi } }
const api = window.packet;

import { leaveTune } from './txbar.js';
import { markBoxes, pasteTo } from './copytext.js';
import { h, $, toast, field, keptHow, Attrs, PLATFORM_NAMES } from './ui.js';
import { createFt8View } from './ft8view.js';
import { createRttyView } from './rttyview.js';
import { createFreeDvView } from './freedvview.js';
import { openMail, mailEvent } from './mailview.js';
import { watchRemote } from './remoteview.js';
import { editSettings } from './settingsview.js';

const KIND_LABEL: Record<ConnKind, string> = { telnet: 'TEL', agw: 'AGW', kiss: 'KSS', serial: 'TNC', monitor: 'MON', dxcluster: 'DXC', aprs: 'APR', js8: 'JS8', ardop: 'ARD', vara: 'VAR' };
/** connections that are not a BBS session: no mail, 7PLUS or YAPP */
const NOT_BBS: ConnKind[] = ['monitor', 'dxcluster', 'aprs', 'js8'];

const kissWhere = (p: Profile) => ((p.kissLink ?? 'tcp') === 'tcp' ? `${p.host || '127.0.0.1'}:${p.port || 8001}` : p.kissLink === 'soundcard' ? `sound card, ${p.packetSpeed ?? '1200'} Bd` : `${p.serialPath || '?'}`);

/** The small line under a connection's name in the sidebar. */
function profileSub(p: Profile) {
  switch (p.kind) {
    case 'telnet': return `${p.host || '?'}:${p.port || 23}${p.loginUser ? ' · ' + p.loginUser : ''}`;
    case 'agw': return `${(p.target || '?').toUpperCase()}${p.via ? ' via ' + p.via.toUpperCase() : ''} · port ${p.radioPort ?? 0}`;
    case 'kiss': return `${(p.target || '?').toUpperCase()}${p.via ? ' via ' + p.via.toUpperCase() : ''} · ${kissWhere(p)}`;
    case 'monitor': return p.monitorVia === 'kiss' ? `KISS ${kissWhere(p)}` : `${p.host || '127.0.0.1'}:${p.port || 8000}`;
    case 'serial': return `${p.serialPath || '?'} · ${p.baud || 9600}`;
    case 'ardop': case 'vara': return `${(p.target || '?').toUpperCase()} · ${p.kind === 'ardop' ? 'ARDOP' : 'VARA'} ${p.host || '127.0.0.1'}:${p.port || (p.kind === 'ardop' ? 8515 : 8300)}`;
    case 'js8': return `JS8Call · ${p.host || '127.0.0.1'}:${p.port || 2442}`;
    case 'aprs': return `APRS · ${kissWhere(p)}${p.aprsBeaconMin ? ` · beacon ${Math.max(10, p.aprsBeaconMin)} min` : ''}`;
    case 'dxcluster': return p.clusterView === 'native'
      ? `${p.host || '?'}:${p.port || 7300} · own window`
      : `${(p.webUrl || '?').replace(/^https?:\/\//, '').replace(/\/$/, '')} · console`;
  }
}

// ---------------------------------------------------------------- state

let settings: Settings;
/** the program's facts, once they have come */
let appFacts: AppInfo | null = null;
const transfers = new Map<string, TransferStatus>();

/** A terminal tab: its elements, typed history and scroll state. */
interface View {
  info: SessionInfo;
  profile: Profile;
  tab: HTMLElement;
  dot: HTMLElement;
  view: HTMLElement;
  term: HTMLElement;
  input: HTMLTextAreaElement;
  jump: HTMLElement;
  sendbar: HTMLElement;
  connectBtn: HTMLButtonElement;
  state: 'connecting' | 'connected' | 'closed';
  history: string[];
  /** takes the send bar away a moment after the end */
  barTimer?: number;
  histPos: number;
  stick: boolean;
  lastSpan: HTMLElement | null;
  lastKind: string;
}
const views = new Map<string, View>();
let active: string | null = null;
const MAX_NODES = 6000;

// ---------------------------------------------------------------- sidebar

/** the sidebar's modes: those kept at the top A to Z, then the rest A to Z, without those hidden (Settings → Modes) */
function applyModeList() {
  const first = document.getElementById('open-ft8');
  const list = first?.parentElement;
  if (!list) return;
  const hidden = new Set(settings.hiddenModes ?? []);
  for (const f of orderedModes(settings.topModes)) {
    const li = document.getElementById(`open-${f.id}`);
    if (!li) continue;
    list.appendChild(li);
    li.hidden = hidden.has(f.id);
  }
}

/** Draws the sidebar's list of connections. */
function renderProfiles() {
  applyModeList();
  const ul = $('#profiles');
  ul.replaceChildren(...settings.profiles.map(p =>
    h('li', { class: 'profile', title: p.kind === 'dxcluster' ? 'Open in its own window' : 'Open',
      onclick: () => p.kind === 'dxcluster' ? void api.openCluster(p.id).catch(e => toast(String((e as Error).message ?? e), 'err')) : openSession(p.id) },
      h('div', { class: `kind ${p.kind}` }, KIND_LABEL[p.kind]),
      h('div', { class: 'meta' }, h('div', { class: 'name' }, p.name), h('div', { class: 'sub' }, profileSub(p))),
      !NOT_BBS.includes(p.kind) ? h('button', {
        class: 'icon-btn mail', title: 'Mail: read and write messages (no connection needed)',
        onclick: (e: Event) => { e.stopPropagation(); mailWindow(p.id); },
      }, '✉') : null,
      h('button', {
        class: 'icon-btn edit', title: 'Edit',
        onclick: (e: Event) => { e.stopPropagation(); editProfile(p); },
      }, '✎'),
    )));
  const mc = $('#mycall');
  mc.textContent = settings.mycall || 'SET CALL';
  $('#auto7-badge').className = `badge ${settings.auto7plus ? 'on' : ''}`;
  $('#auto7-badge').textContent = settings.auto7plus ? 'AUTO' : 'OFF';
  document.documentElement.style.setProperty('--term-size', `${settings.fontSize}px`);
  // WSJT-Z's "Decoded text highlight style": how CQs and calls to me stand out in the decode list
  const hl = settings.reporting?.highlightStyle ?? 'color';
  for (const c of [...document.body.classList]) if (c.startsWith('hl-')) document.body.classList.remove(c);
  document.body.classList.add(`hl-${hl}`);
  // stations worked before on this band: their own colour, or dimmed
  const b4 = settings.ft8?.b4Color;
  // the old default amber (before the B S C Cty P columns) is yellow now
  document.documentElement.style.setProperty('--b4', b4 && /^#[0-9a-f]{6}$/i.test(b4) && b4.toLowerCase() !== '#f59e0b' ? b4 : '#eab308');
}

/** Opens the Mail window, ready to send to and receive from this connection (or the first BBS). */
function mailWindow(profileId: string | null = null) {
  openMail(api, settings.profiles.filter(p => !NOT_BBS.includes(p.kind)), profileId, settings.mycall).catch(e => toast(String((e as Error).message ?? e), 'err'));
}

/** Shows on the Mail button how many messages in the Inbox are unread. */
async function mailBadge() {
  const n = await api.mailBoxes().then(b => b.counts.inbox.unread, () => 0);
  const b = $('#mail-unread');
  b.textContent = n ? String(n) : '';
  b.hidden = !n;
}

/** Draws the list of 7PLUS transfers, with a dot for each part. */
function renderTransfers() {
  const ul = $('#transfers');
  const list = [...transfers.values()].reverse();
  $('#transfers-empty').style.display = list.length ? 'none' : '';
  ul.replaceChildren(...list.map(t => {
    const dots = h('div', { class: 'dots' });
    if (t.parts <= 64) {
      for (let i = 1; i <= t.parts; i++) {
        const cls = t.have.includes(i) ? 'have' : t.current?.part === i ? 'cur' : '';
        dots.append(h('i', { class: `dot ${cls}`, title: `part ${i}` }));
      }
    }
    const pct = t.state === 'decoded' ? 100 : Math.round(((t.have.length + (t.current ? t.current.lines / Math.max(1, t.current.expected) : 0)) / t.parts) * 100);
    const stateLabel = { receiving: 'receiving', waiting: 'waiting', decoded: 'done', error: 'needs parts' }[t.state];
    return h('li', { class: 'transfer' },
      h('div', { class: 'top' },
        h('span', { class: 'fname', title: t.name }, t.name),
        h('span', { class: `state ${t.state}` }, stateLabel),
        h('button', {
          class: 'icon-btn remove',
          title: t.state === 'decoded' ? 'Remove from the list' : 'Remove from the list (parts received so far move to 7plus/incoming/removed)',
          onclick: () => api.removeTransfer(t.key),
        }, '✕')),
      h('div', { class: 'msg' },
        t.current && t.state === 'receiving'
          ? `part ${t.current.part}/${t.parts} · line ${t.current.lines} of ${t.current.expected}`
          : (t.message || `${t.size.toLocaleString()} bytes`)),
      t.parts > 1 ? dots : null,
      t.state !== 'decoded' ? h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })) : null,
      t.savedPath ? h('button', { class: 'ghost', onclick: () => api.showFile(t.savedPath!) }, 'Show file') : null,
      t.errPath && t.state === 'error' ? h('div', { class: 'row' },
        h('button', { class: 'ghost', title: 'Send this 7PLUS error report to whoever sent the file; their correction file is applied automatically when it arrives', onclick: () => sendTextFileFromCard(t.errPath!) }, 'Send report…'),
        h('button', { class: 'ghost', onclick: () => api.showFile(t.errPath!) }, 'Show report')) : null,
    );
  }));
}

// ---------------------------------------------------------------- sessions

/** Opens a connection in a new tab. */
async function openSession(profileId: string) {
  const info = await api.openSession(profileId);
  ensureView(info);
  activate(info.id);
}

/** Sessions are shared by every window and browser: make a tab for one if we don't have it yet. */
function ensureView(info: SessionInfo, activateIt = false) {
  if (!views.has(info.id)) {
    const profile = settings.profiles.find(p => p.id === info.profileId)
      ?? { id: info.profileId, name: info.title, kind: info.kind, eol: 'CR', charset: 'latin1' } as Profile;
    createView(info, profile, activateIt);
  }
  return views.get(info.id)!;
}

/** Takes a tab off the screen; the session itself is closed elsewhere. */
function removeView(id: string) {
  const v = views.get(id);
  if (!v) return;
  v.tab.remove();
  v.view.remove();
  views.delete(id);
  if (active === id) {
    const next = [...views.keys()].pop();
    if (next) activate(next); else if (ft8.open) activate(FT8_ID); else if (freedvOpen) activate(FREEDV_ID); else { active = null; $('#welcome').classList.remove('hidden'); }
  }
}

/** Makes the tab and terminal for a session. */
function createView(info: SessionInfo, profile: Profile, activateIt = true) {
  const dot = h('span', { class: 'status-dot connecting' });
  const tab = h('div', { class: 'tab', role: 'tab', onclick: () => activate(info.id) },
    dot, h('span', {}, info.title),
    h('button', { class: 'close', title: 'Close', onclick: (e: Event) => { e.stopPropagation(); closeView(info.id); } }, '×'));

  const term = h('div', { class: profile.charset === 'cp437' || profile.charset === 'cp850' ? 'term drawing' : 'term', tabindex: 0 });
  const jump = h('button', { class: 'jump', onclick: () => { v.stick = true; term.scrollTop = term.scrollHeight; jump.classList.remove('show'); } }, '↓ New output');
  const sendbar = h('div', { class: 'sendbar' });
  const input = h('textarea', {
    rows: 1, spellcheck: false,
    placeholder: info.kind === 'monitor' ? 'Monitor only — nothing is sent' : info.kind === 'aprs' ? ':CALL text sends a message · /beacon · /status text · /stations · /help' : info.kind === 'js8' ? 'A JS8 message, e.g. N1CALL: HELLO or @ALLCALL CQ · /freq · /speed · /activity · /help' : 'Type and press Enter · ↑/↓ history · Shift+Enter new line',
    disabled: info.kind === 'monitor',
  }) as HTMLTextAreaElement;
  const connectBtn = h('button', { onclick: () => toggleConnect(info.id) }, 'Disconnect') as HTMLButtonElement;

  const view = h('section', { class: 'view' },
    h('div', { class: 'toolbar' },
      h('div', { class: 'title' }, h('span', {}, profile.name), h('span', { class: 'sub' }, profileSub(profile))),
      !NOT_BBS.includes(info.kind) ? h('button', { title: 'Mail: Inbox, Outbox and bulletins, kept on this computer', onclick: () => mailWindow(info.profileId) }, '✉ Mail') : null,
      !NOT_BBS.includes(info.kind) ? h('button', { title: 'Encode a file as 7PLUS and send it over this connection', onclick: () => openSendDialog(info.id) }, '⇡ Send 7PLUS') : null,
      !NOT_BBS.includes(info.kind) ? h('button', { title: 'Send a file with YAPP (binary, no 7PLUS). Start the upload on the BBS first: on FBB type YU, then press this.', onclick: () => void sendYapp(info.id) }, '⇡ YAPP') : null,
      h('button', { title: 'Clear screen (Ctrl+L)', onclick: () => clearTerm(info.id) }, 'Clear'),
      connectBtn),
    h('div', { class: 'term-wrap' }, term, jump, sendbar),
    h('div', { class: 'inputbar' }, input,
      h('button', { class: 'primary', onclick: () => submit(info.id), disabled: info.kind === 'monitor' }, 'Send')),
  );

  const v: View = {
    info, profile, tab, dot, view, term, input, jump, sendbar, connectBtn,
    state: 'connecting', history: [], histPos: 0, stick: true, lastSpan: null, lastKind: '',
  };
  views.set(info.id, v);

  term.addEventListener('scroll', () => {
    v.stick = term.scrollTop + term.clientHeight >= term.scrollHeight - 30;
    if (v.stick) jump.classList.remove('show');
  });
  pasteTo(term, input);
  input.addEventListener('keydown', e => onKey(v, e));
  input.addEventListener('input', () => autosize(input));

  $('#tabs').append(tab);
  $('#views').append(view);
  if (activateIt || !active) activate(info.id);
  else $('#welcome').classList.add('hidden');
}

/** Makes the input box as high as its text. */
function autosize(t: HTMLTextAreaElement) {
  t.style.height = '38px';
  t.style.height = Math.min(160, t.scrollHeight + 2) + 'px';
}

/** Keys in the input box: Enter sends, up and down go through what was typed before. */
function onKey(v: View, e: KeyboardEvent) {
  const t = v.input;
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(v.info.id); return; }
  if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); clearTerm(v.info.id); return; }
  const single = !t.value.includes('\n');
  if (e.key === 'ArrowUp' && single && v.history.length) {
    e.preventDefault();
    v.histPos = Math.max(0, v.histPos - 1);
    t.value = v.history[v.histPos] ?? '';
  } else if (e.key === 'ArrowDown' && single && v.history.length) {
    e.preventDefault();
    v.histPos = Math.min(v.history.length, v.histPos + 1);
    t.value = v.history[v.histPos] ?? '';
  }
}

/** Sends what is in the input box. */
function submit(id: string) {
  const v = views.get(id);
  if (!v || v.info.kind === 'monitor') return;
  const text = v.input.value;
  if (text.trim() && v.history[v.history.length - 1] !== text) v.history.push(text);
  if (v.history.length > 200) v.history.shift();
  v.histPos = v.history.length;
  v.input.value = '';
  autosize(v.input);
  api.send(id, text);
}

/** Shows a tab. */
function activate(id: string) {
  if (active !== id) leaveTune();
  active = id;
  for (const [vid, v] of views) {
    v.tab.classList.toggle('active', vid === id);
    v.view.classList.toggle('active', vid === id);
    if (vid === id) {
      v.tab.querySelector('.unread')?.remove();
      setTimeout(() => { v.input.focus(); if (v.stick) v.term.scrollTop = v.term.scrollHeight; }, 0);
    }
  }
  if (ft8Screen) {
    ft8Screen.tab.classList.toggle('active', id === FT8_ID);
    ft8Screen.view.classList.toggle('active', id === FT8_ID);
  }
  if (rttyScreen) {
    rttyScreen.tab.classList.toggle('active', id === RTTY_ID);
    rttyScreen.view.classList.toggle('active', id === RTTY_ID);
  }
  if (freedvScreen) {
    freedvScreen.tab.classList.toggle('active', id === FREEDV_ID);
    freedvScreen.view.classList.toggle('active', id === FREEDV_ID);
  }
  $('#welcome').classList.toggle('hidden', views.size > 0 || ft8Open || rttyOpen || freedvOpen);
}

// ---------------------------------------------------------------- FreeDV screen (one)

const FREEDV_ID = 'freedv';
let freedvScreen: ReturnType<typeof createFreeDvView> | null = null;
let freedvOpen = false;

/** Opens the digital voice screen, made on first use. */
function openFreedv() {
  freedvScreen ??= createFreeDvView(api, () => settings, closeFreedv, () => activate(FREEDV_ID));
  if (!freedvOpen) {
    $('#tabs').prepend(freedvScreen.tab);
    $('#views').append(freedvScreen.view);
    freedvOpen = true;
  }
  activate(FREEDV_ID);
  freedvScreen.shown();
}

/** Closing the tab only hides the screen; receiving keeps going until Stop. */
function closeFreedv() {
  if (!freedvScreen || !freedvOpen) return;
  leaveTune();
  freedvScreen.tab.remove();
  freedvScreen.view.remove();
  freedvOpen = false;
  if (active === FREEDV_ID) {
    const next = [...views.keys()].pop();
    if (next) activate(next); else if (rttyOpen) activate(RTTY_ID); else if (ft8Open) activate(FT8_ID); else if (freedvOpen) activate(FREEDV_ID); else { active = null; $('#welcome').classList.remove('hidden'); }
  }
}

// ---------------------------------------------------------------- RTTY screen (one, shared)

const RTTY_ID = 'rtty';
let rttyScreen: ReturnType<typeof createRttyView> | null = null;
let rttyOpen = false;

/** The keyboard screen (RTTY, PSK and QPSK, Olivia); `mode` switches it, as the sidebar entries do. */
function openRtty(mode?: KeyboardMode) {
  rttyScreen ??= createRttyView(api, () => settings, closeRtty, () => activate(RTTY_ID));
  if (mode) void rttyScreen.setMode(mode);
  if (!rttyOpen) {
    $('#tabs').prepend(rttyScreen.tab);
    $('#views').append(rttyScreen.view);
    rttyOpen = true;
  }
  activate(RTTY_ID);
  rttyScreen.shown();
}

/** Closing the tab only hides the screen; receiving keeps going until Stop. */
function closeRtty() {
  if (!rttyScreen || !rttyOpen) return;
  leaveTune();
  rttyScreen.tab.remove();
  rttyScreen.view.remove();
  rttyOpen = false;
  if (active === RTTY_ID) {
    const next = [...views.keys()].pop();
    if (next) activate(next); else if (ft8Open) activate(FT8_ID); else if (freedvOpen) activate(FREEDV_ID); else { active = null; $('#welcome').classList.remove('hidden'); }
  }
}

// ---------------------------------------------------------------- FT8 / FT4 screen (one, shared)

const FT8_ID = 'ft8';
let ft8Screen: ReturnType<typeof createFt8View> | null = null;
let ft8Open = false;
/** truthy while the FT8 tab is showing */
const ft8 = { get open() { return ft8Open; } };

/** Opens the FT8 screen, made on first use. */
function openFt8() {
  ft8Screen ??= createFt8View(api, () => settings, closeFt8, () => activate(FT8_ID));
  if (!ft8Open) {
    $('#tabs').prepend(ft8Screen.tab);
    $('#views').append(ft8Screen.view);
    ft8Open = true;
  }
  activate(FT8_ID);
  ft8Screen.shown();
}

/** Closing the tab only hides the screen; decoding keeps running until Stop. */
function closeFt8() {
  if (!ft8Screen || !ft8Open) return;
  leaveTune();
  ft8Screen.tab.remove();
  ft8Screen.view.remove();
  ft8Open = false;
  if (active === FT8_ID) {
    const next = [...views.keys()].pop();
    if (next) activate(next); else if (freedvOpen) activate(FREEDV_ID); else { active = null; $('#welcome').classList.remove('hidden'); }
  }
}

/** Closes a tab and its session. */
async function closeView(id: string) {
  if (!views.has(id)) return;
  await api.closeSession(id);
  removeView(id); // other windows/browsers drop it on the 'closed' event
}

/** Connects again or disconnects. */
function toggleConnect(id: string) {
  const v = views.get(id);
  if (!v) return;
  if (v.state === 'closed') api.reconnect(id);
  else api.disconnect(id);
}

/** Empties the terminal; the log file keeps everything. */
function clearTerm(id: string) {
  const v = views.get(id);
  if (!v) return;
  v.term.replaceChildren();
  v.lastSpan = null;
  v.lastKind = '';
}

/** Adds text to a terminal, joined to the last piece when it is the same kind. */
function append(v: View, kind: string, text: string, extra = '') {
  const term = v.term;
  if (kind === 'data' && v.lastKind === 'data' && v.lastSpan) {
    v.lastSpan.append(text);
  } else {
    const span = h('span', { class: `${kind} ${extra}`.trim() });
    span.append(text);
    term.append(span);
    v.lastSpan = span;
    v.lastKind = kind;
  }
  // keep long sessions light
  if (term.childNodes.length > MAX_NODES) {
    for (let i = 0; i < 500; i++) term.firstChild?.remove();
  }
  if (v.stick) term.scrollTop = term.scrollHeight;
  else v.jump.classList.add('show');
  if (active !== v.info.id && !v.tab.querySelector('.unread')) v.tab.insertBefore(h('span', { class: 'unread' }), v.tab.lastChild);
}

/** Start system lines on their own line even if the remote left a prompt dangling. */
function newlineIfNeeded(v: View) {
  const last = v.term.lastChild?.textContent ?? '';
  return last && !last.endsWith('\n') ? '\n' : '';
}

/** Shows what the main process says about a session. */
function onSessionEvent(e: SessionEvent) {
  const v = views.get(e.id);
  if (!v) return;
  switch (e.type) {
    case 'data':
      append(v, 'data', e.text);
      break;
    case 'echo':
      append(v, 'echo', newlineIfNeeded(v) + e.text);
      break;
    case 'system':
      append(v, 'sys', newlineIfNeeded(v) + '— ' + e.text + '\n', e.level ?? '');
      break;
    case 'sevenplus': {
      const pre = newlineIfNeeded(v);
      if (pre) append(v, 'sys', pre);
      append(v, 'sys', '');
      const span = h('span', { class: `sevenplus ${e.state}` }, e.text);
      v.term.append(span, '\n');
      v.lastKind = 'sevenplus';
      if (v.stick) v.term.scrollTop = v.term.scrollHeight;
      break;
    }
    case 'state':
      v.state = e.state;
      v.dot.className = `status-dot ${e.state}`;
      v.connectBtn.textContent = e.state === 'closed' ? 'Reconnect' : 'Disconnect';
      v.connectBtn.classList.toggle('primary', e.state === 'closed');
      break;
    case 'yapp': {
      const bar = v.sendbar;
      const pct = e.total ? Math.round((e.done / e.total) * 100) : 0;
      if (e.state !== 'active') hideBar(v, e.state === 'done' ? 800 : 2500);
      else showBar(v);
      const label = `YAPP ${e.dir === 'rx' ? 'receiving' : 'sending'} ${e.name} · ${fmtBytes(e.done)}${e.total ? ' of ' + fmtBytes(e.total) : ''}`;
      bar.replaceChildren(
        h('span', {}, e.state === 'error' ? `${label} · stopped` : e.state === 'done' ? `YAPP ${e.name} · done` : label),
        h('div', { class: 'bar' }, h('i', { style: `width:${e.state === 'done' ? 100 : pct}%` })),
        ...(e.state === 'active' ? [h('button', { class: 'ghost', onclick: () => api.stopSending(v.info.id) }, 'Stop')] : []),
      );
      break;
    }
    case 'sending': {
      const bar = v.sendbar;
      if (e.done >= e.total) hideBar(v, 800);
      else showBar(v);
      bar.replaceChildren(
        h('span', {}, `Sending ${e.label}`),
        h('div', { class: 'bar' }, h('i', { style: `width:${Math.round((e.done / e.total) * 100)}%` })),
        h('button', { class: 'ghost', onclick: () => api.stopSending(v.info.id) }, 'Stop'),
      );
      break;
    }
    case 'paused':
      if (!e.on) { hideBar(v, 0); break; }
      showBar(v);
      v.sendbar.replaceChildren(
        h('span', {}, e.label),
        h('button', { class: 'primary', onclick: () => api.continueSending(v.info.id) }, 'Continue'),
        h('button', { class: 'ghost', onclick: () => api.stopSending(v.info.id) }, 'Stop'),
      );
      break;
  }
}

/** Shows the bar over the terminal for a file being sent or received. */
function showBar(v: View) {
  clearTimeout(v.barTimer);
  v.sendbar.classList.add('show');
}

/** Takes that bar away after `ms`, unless it is needed again before that. */
function hideBar(v: View, ms: number) {
  clearTimeout(v.barTimer);
  v.barTimer = window.setTimeout(() => v.sendbar.classList.remove('show'), ms);
}

function fmtBytes(n: number) {
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`;
}

/** Picks a file and sends it with YAPP. */
async function sendYapp(sessionId: string) {
  const f = await api.pickFile('Send file with YAPP');
  if (!f) return;
  api.sendYapp(sessionId, f.path).catch(err => toast(`YAPP send failed: ${err.message ?? err}`, 'err'));
}

// ---------------------------------------------------------------- dialogs

/**
 * The dialog for a new connection or an existing one. A new kind of connection needs its fields in draw and collect.
 */
async function editProfile(existing?: Profile) {
  const dlg = $('#conn-dialog') as HTMLDialogElement;
  const p: Profile = existing ? { ...existing } : {
    id: crypto.randomUUID(), name: '', kind: 'telnet', host: '', port: 23, eol: 'CR', charset: 'latin1',
  };
  const inputs: Record<string, HTMLInputElement | HTMLSelectElement> = {};
  /** An input box for one of the connection's settings. */
  const inp = (key: keyof Profile, attrs: Attrs = {}) => {
    const el = h('input', { value: (p[key] as string | number | undefined) ?? '', ...attrs }) as HTMLInputElement;
    inputs[key] = el;
    return el;
  };
  const body = h('div', { class: 'body' });

  const ports = await api.listSerialPorts();

  /** The port, speed and flow control boxes. */
  const serialFields = (withFlow: boolean): HTMLElement[] => {
    const sel = h('select', {}, ...ports.map(sp => h('option', { value: sp.path, selected: sp.path === p.serialPath },
      `${sp.path}${sp.friendlyName || sp.manufacturer ? ' — ' + (sp.friendlyName || sp.manufacturer) : ''}`)),
      h('option', { value: '', selected: !p.serialPath || !ports.some(sp => sp.path === p.serialPath) }, ports.length ? 'Other… (type below)' : 'No ports found'));
    inputs['serialPathSel'] = sel as HTMLSelectElement;
    const baud = h('select', {}, ...[1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].map(b =>
      h('option', { value: b, selected: (p.baud || 9600) === b }, String(b))));
    inputs['baud'] = baud as HTMLSelectElement;
    const out: HTMLElement[] = [
      field('Serial port', sel),
      field('Baud', baud),
      field('Port path', inp('serialPath', { placeholder: 'COM3 or /dev/ttyUSB0' }), 'full', 'Used when “Other” is picked above'),
    ];
    if (withFlow) out.push(h('label', { class: 'check full' }, (inputs['rtscts'] = h('input', { type: 'checkbox', checked: !!p.rtscts }) as HTMLInputElement), 'RTS/CTS hardware flow control'));
    return out;
  };

  /** Where the KISS TNC is: Direwolf/SoundModem over TCP, or a TNC on a serial port. */
  const kissFields = (): HTMLElement[] => {
    const link = h('div', { class: 'kinds three' }, ...(['tcp', 'serial', 'soundcard'] as const).map(l => h('button', {
      type: 'button', class: (p.kissLink ?? 'tcp') === l ? 'sel' : '',
      title: l === 'soundcard' ? 'DigiStation\'s own packet modem: no Direwolf or TNC needed. It uses the sound card and radio set in Settings → Radio (PTT from the radio, or VOX).' : '',
      onclick: () => { collect(); p.kissLink = l; draw(); },
    }, l === 'tcp' ? 'TCP (Direwolf, SoundModem)' : l === 'serial' ? 'Serial KISS TNC' : 'DigiStation\'s sound card')));
    const out: HTMLElement[] = [field('KISS TNC', link, 'full')];
    if (p.kissLink === 'soundcard') {
      const sp = h('select', {}, ...([['1200', '1200 Bd AFSK: VHF/UHF FM, APRS'], ['300', '300 Bd AFSK 1600/1800 Hz: HF, on SSB'], ['9600', '9600 Bd G3RUH: a radio\'s 9600 data port']] as const)
        .map(([v, t]) => h('option', { value: v, selected: (p.packetSpeed ?? '1200') === v }, t))) as HTMLSelectElement;
      inputs['packetSpeed'] = sp;
      const fe = h('select', {}, ...([['none', 'Plain AX.25'], ['fx25', 'FX.25 (AX.25 with error correction; plain stations still read it)'], ['il2p', 'IL2P (error correction; both ends need IL2P)']] as const)
        .map(([v, t]) => h('option', { value: v, selected: (p.packetFec ?? 'none') === v }, t))) as HTMLSelectElement;
      inputs['packetFec'] = fe;
      out.push(field('Speed', sp, 'full'), field('Send as', fe, 'full', 'Plain AX.25, FX.25 and IL2P are all heard, whichever is chosen here'),
        field('Key-up delay (ms)', inp('txDelayMs', { type: 'number', min: 50, max: 2000, placeholder: '300' }), '', 'Flags sent while the radio switches to transmit'),
        h('div', { class: 'note full' }, 'Uses the sound card and radio (PTT) set in Settings → Radio. One sound card connection at a time.'));
      return out;
    }
    if ((p.kissLink ?? 'tcp') === 'tcp') {
      out.push(field('Host', inp('host', { placeholder: '127.0.0.1', required: true })),
        field('KISS port', inp('port', { type: 'number', min: 1, max: 65535, placeholder: '8001' }), '', 'Direwolf: KISSPORT, default 8001'));
    } else {
      const initEl = inp('kissInit', { placeholder: 'e.g. INTFACE KISS / RESET (leave empty if already in KISS)' });
      initEl.value = (p.kissInit ?? '').split('\n').join(' / ');
      out.push(...serialFields(false),
        field('Init commands', initEl, 'full',
          'Sent once before KISS starts, for TNCs that power up in command mode; separate commands with “/”'));
    }
    out.push(field('Radio port', inp('kissPort', { type: 'number', min: 0, max: 15, placeholder: '0' }), '', 'KISS port number, 0 for single-port TNCs'));
    return out;
  };

  /** Draws the fields for the chosen kind of connection. */
  const draw = () => {
    for (const k of Object.keys(inputs)) delete inputs[k];
    const kindBtns = h('div', { class: 'kinds many' }, ...(['telnet', 'agw', 'kiss', 'serial', 'monitor', 'dxcluster', 'aprs', 'js8', 'ardop', 'vara'] as ConnKind[]).map(k =>
      h('button', {
        type: 'button', class: p.kind === k ? 'sel' : '',
        onclick: () => {
          collect();
          const was = p.kind;
          p.kind = k;
          const defPort = (kind: ConnKind) => kind === 'telnet' ? 23 : kind === 'agw' ? 8000 : kind === 'kiss' || kind === 'aprs' ? 8001 : kind === 'js8' ? 2442 : kind === 'ardop' ? 8515 : kind === 'vara' ? 8300 : kind === 'monitor' ? (p.monitorVia === 'kiss' ? 8001 : 8000) : kind === 'dxcluster' ? 7300 : undefined;
          if (!p.port || p.port === defPort(was)) p.port = defPort(k);
          if (k !== 'telnet' && k !== 'serial' && k !== 'dxcluster') p.host ||= '127.0.0.1';
          if (k === 'dxcluster') { p.clusterView ??= 'console'; p.loginUser ||= settings.mycall; }
          draw();
        },
      }, { telnet: 'Telnet', agw: 'AGW', kiss: 'KISS', serial: 'Serial TNC', monitor: 'Monitor', dxcluster: 'DX cluster', aprs: 'APRS', js8: 'JS8Call', ardop: 'ARDOP', vara: 'VARA-style' }[k])));
    const kids: HTMLElement[] = [
      field('Type', kindBtns, 'full', {
        telnet: 'A BBS or node over the network.',
        agw: 'AX.25 through an AGW engine: Direwolf, SoundModem, BPQ, AGW Packet Engine.',
        kiss: 'AX.25 done by this app, through a KISS TNC or Direwolf/SoundModem\'s KISS port.',
        serial: 'A hardware TNC in its own command mode; you type its commands (C, D, MY …).',
        monitor: 'Watch everything heard on the radio port.',
        dxcluster: 'Spots in a window of their own (put it on another monitor). Click a spot to tune the radio.',
        ardop: 'A connected HF link through ardopcf (Ardop), as Pat and Winlink Express use it: a BBS or node over HF.',
        vara: 'A connected link through VARA HF, VARA FM, FreeDATA (its socket interface on) or Mercury: all speak the VARA host interface. The modem runs the radio.',
        js8: 'JS8 through JS8Call (in JS8Call: Settings → Reporting → enable the TCP server API and accept TCP requests). JS8Call runs the radio.',
        aprs: 'APRS through a KISS TNC, Direwolf, or DigiStation\'s own sound card modem: positions, messages, your beacon.',
      }[p.kind]),
      field('Name', inp('name', { placeholder: 'e.g. W7XYZ BBS', required: true }), 'full'),
    ];
    if (p.kind === 'monitor') {
      const via = h('div', { class: 'kinds two' }, ...(['agw', 'kiss'] as const).map(m => h('button', {
        type: 'button', class: (p.monitorVia ?? 'agw') === m ? 'sel' : '',
        onclick: () => {
          collect();
          const was = p.monitorVia ?? 'agw';
          p.monitorVia = m;
          if (!p.port || p.port === (was === 'kiss' ? 8001 : 8000)) p.port = m === 'kiss' ? 8001 : 8000;
          draw();
        },
      }, m === 'agw' ? 'AGW engine' : 'KISS TNC')));
      kids.push(field('Monitor through', via, 'full'));
    }
    if (p.kind === 'kiss' || p.kind === 'aprs' || (p.kind === 'monitor' && p.monitorVia === 'kiss')) kids.push(...kissFields());
    if (p.kind === 'aprs') {
      kids.push(
        field('Latitude', inp('aprsLat', { type: 'number', step: 'any', min: -90, max: 90, placeholder: 'e.g. 47.6062' }), '', 'Decimal degrees, south negative'),
        field('Longitude', inp('aprsLon', { type: 'number', step: 'any', min: -180, max: 180, placeholder: 'e.g. -122.3321' }), '', 'West negative'),
        field('Symbol', inp('aprsSymbol', { placeholder: '/-', maxlength: 2 }), '', '/- home, /> car, /[ walker, /# digi'),
        field('Beacon every (min)', inp('aprsBeaconMin', { type: 'number', min: 0, max: 1440, placeholder: '0 = off' }), '', '10 or more; 0 sends none'),
        field('Beacon comment', inp('aprsComment', { placeholder: 'e.g. DigiStation' }), 'full'),
        field('Path', inp('aprsPath', { placeholder: 'WIDE1-1,WIDE2-1' }), 'full', 'Digipeaters for what you send'),
      );
    }
    if (p.kind === 'ardop' || p.kind === 'vara') {
      const bws = p.kind === 'ardop' ? [['200', '200 Hz'], ['500', '500 Hz'], ['1000', '1000 Hz'], ['2000', '2000 Hz']] : [['', 'As the modem has it (VARA FM, FreeDATA, Mercury)'], ['500', '500 Hz'], ['2300', '2300 Hz'], ['2750', '2750 Hz']];
      const bw = h('select', {}, ...bws.map(([v, t]) => h('option', { value: v, selected: (p.hfBandwidth ?? (p.kind === 'ardop' ? '500' : '')) === v }, t))) as HTMLSelectElement;
      inputs['hfBandwidth'] = bw;
      kids.push(
        field('Connect to', inp('target', { placeholder: 'W7XYZ-10', required: true })),
        field('Bandwidth', bw, '', p.kind === 'ardop' ? 'The most the link may use' : 'VARA HF'),
      );
      if (p.kind === 'vara') kids.push(field('Via (VARA FM digipeaters)', inp('via', { placeholder: 'optional' }), 'full'));
    }
    if (p.kind === 'telnet' || p.kind === 'agw' || p.kind === 'js8' || p.kind === 'ardop' || p.kind === 'vara' || (p.kind === 'monitor' && p.monitorVia !== 'kiss')) {
      kids.push(
        field(p.kind === 'telnet' ? 'Host' : p.kind === 'js8' ? 'JS8Call host' : p.kind === 'ardop' ? 'ardopcf host' : p.kind === 'vara' ? 'Modem host' : 'AGW host', inp('host', { placeholder: p.kind === 'telnet' ? 'bbs.example.org' : '127.0.0.1', required: true })),
        field('Port', inp('port', { type: 'number', min: 1, max: 65535 })),
      );
    }
    if (p.kind === 'kiss') {
      kids.push(
        field('Connect to', inp('target', { placeholder: 'W7XYZ-1', required: true })),
        field('Via (digipeaters)', inp('via', { placeholder: 'e.g. N7ABC-7, up to 8' })),
        field('Paclen', inp('paclen', { type: 'number', min: 32, max: 256, placeholder: '128' }), '', 'Bytes per frame'),
        field('Maxframe', inp('maxframe', { type: 'number', min: 1, max: 7, placeholder: '4' }), '', 'Frames sent before waiting for an ack'),
      );
    }
    if (p.kind === 'telnet') {
      kids.push(
        field('Login', inp('loginUser', { placeholder: 'callsign (optional)' }), '', 'Sent when the BBS asks for user/callsign'),
        field('Password', inp('loginPassword', { type: 'password', placeholder: p.hasPassword ? '•••••• (saved)' : 'optional', value: '' }), '', keptHow(appFacts)),
      );
    }
    if (p.kind === 'agw') {
      kids.push(
        field('Connect to', inp('target', { placeholder: 'W7XYZ-1', required: true })),
        field('Radio port', inp('radioPort', { type: 'number', min: 0, max: 15 }), '', '0 = first port in Direwolf/AGW'),
        field('Via (digipeaters)', inp('via', { placeholder: 'e.g. WIDE1-1 or N7ABC-7' }), 'full'),
      );
    }
    if (p.kind === 'serial') kids.push(...serialFields(true));
    if (p.kind === 'dxcluster') {
      const view = p.clusterView ?? 'console';
      const views = h('div', { class: 'kinds two' }, ...(['console', 'native'] as const).map(v => h('button', {
        type: 'button', class: view === v ? 'sel' : '',
        onclick: () => { collect(); p.clusterView = v; if (v === 'native' && !p.port) p.port = 7300; draw(); },
      }, v === 'console' ? 'DXCluster-NG console' : 'Any cluster (telnet)')));
      kids.push(field('Window', views, 'full', view === 'console'
        ? 'The cluster\'s own web page (NA7KR and other DXCluster-NG nodes): same look, your watch list on the cluster.'
        : 'DigiStation\'s own spot window for any cluster (DXSpider, AR-Cluster, CC Cluster, DXCluster-NG) over telnet.'));
      if (view === 'native') {
        kids.push(
          field('Host', inp('host', { placeholder: 'dxc.na7kr.radio', required: true })),
          field('Port', inp('port', { type: 'number', min: 1, max: 65535, placeholder: '7300' })));
      }
      kids.push(
        field(view === 'console' ? 'Web address' : 'Web address (to share the watch list)', inp('webUrl', { placeholder: 'https://dxcluster.na7kr.radio/', required: view === 'console' }), 'full',
          view === 'console' ? 'The DXCluster-NG web page' : 'Optional: a DXCluster-NG\'s web page. Your watch list here and there is kept the same, both ways.'),
        field('Callsign', inp('loginUser', { placeholder: 'your call', style: 'text-transform:uppercase' })),
        field('Password', inp('loginPassword', { type: 'password', placeholder: p.hasPassword ? '•••••• (saved)' : 'cluster web password', value: '' }), '', 'Your DXCluster-NG password. ' + keptHow(appFacts)));
    }
    if (p.kind !== 'monitor' && p.kind !== 'dxcluster') {
      const eol = h('select', {}, ...(['CR', 'CRLF', 'LF'] as const).map(x => h('option', { value: x, selected: p.eol === x }, x)));
      const cs = h('select', {}, ...CHARSETS.map(([value, label]) => h('option', { value, selected: p.charset === value }, label)));
      inputs['eol'] = eol as HTMLSelectElement;
      inputs['charset'] = cs as HTMLSelectElement;
      kids.push(field('Line ending', eol), field('Character set', cs),
        field('Delay between lines when sending files (ms)', inp('lineDelayMs', { type: 'number', min: 0, max: 5000, placeholder: p.kind === 'serial' ? '60' : '0' }), 'full'));
    }
    body.replaceChildren(...kids);
  };

  /** Reads the fields into the connection. */
  const collect = () => {
    const val = (k: string) => (inputs[k] as HTMLInputElement | undefined)?.value?.trim();
    const num = (k: string) => { const s = val(k); return s === undefined || s === '' ? undefined : Number(s); };
    p.name = val('name') ?? p.name;
    if (inputs.host) p.host = val('host');
    if (inputs.port) p.port = num('port');
    if (inputs.loginUser) p.loginUser = val('loginUser');
    if (inputs.loginPassword && val('loginPassword')) p.loginPassword = val('loginPassword');
    if (inputs.target) p.target = val('target')?.toUpperCase();
    if (inputs.radioPort) p.radioPort = num('radioPort') ?? 0;
    if (inputs.via) p.via = val('via');
    if (inputs.serialPathSel) p.serialPath = val('serialPathSel') || val('serialPath');
    if (inputs.baud) p.baud = num('baud');
    if (inputs.rtscts) p.rtscts = (inputs.rtscts as HTMLInputElement).checked;
    if (inputs.eol) p.eol = val('eol') as Profile['eol'];
    if (inputs.charset) p.charset = val('charset') as Profile['charset'];
    if (inputs.lineDelayMs) p.lineDelayMs = num('lineDelayMs');
    if (inputs.kissPort) p.kissPort = num('kissPort') ?? 0;
    if (inputs.hfBandwidth) p.hfBandwidth = val('hfBandwidth') || undefined;
    if (inputs.aprsLat) p.aprsLat = num('aprsLat');
    if (inputs.aprsLon) p.aprsLon = num('aprsLon');
    if (inputs.aprsSymbol) p.aprsSymbol = val('aprsSymbol') || undefined;
    if (inputs.aprsBeaconMin) p.aprsBeaconMin = num('aprsBeaconMin');
    if (inputs.aprsComment) p.aprsComment = val('aprsComment') || undefined;
    if (inputs.aprsPath) p.aprsPath = val('aprsPath') || undefined;
    if (inputs.packetSpeed) p.packetSpeed = val('packetSpeed') as Profile['packetSpeed'];
    if (inputs.packetFec) p.packetFec = val('packetFec') as Profile['packetFec'];
    if (inputs.txDelayMs) p.txDelayMs = num('txDelayMs');
    if (inputs.kissInit) p.kissInit = (inputs.kissInit as HTMLInputElement).value.split('/').map(s => s.trim()).filter(Boolean).join('\n');
    if (inputs.paclen) p.paclen = num('paclen');
    if (inputs.maxframe) p.maxframe = num('maxframe');
    if (inputs.webUrl) p.webUrl = val('webUrl');
    if (p.kind === 'dxcluster' && p.loginUser) p.loginUser = p.loginUser.toUpperCase();
  };

  draw();
  const form = h('form', { method: 'dialog' },
    h('h2', {}, existing ? 'Edit connection' : 'New connection'),
    body,
    h('div', { class: 'actions' },
      existing ? h('button', {
        type: 'button', class: 'ghost danger left',
        onclick: async () => {
          await freshSettings();
          settings.profiles = settings.profiles.filter(x => x.id !== p.id);
          settings = await api.saveSettings(settings);
          renderProfiles();
          dlg.close();
        },
      }, 'Delete') : null,
      h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'submit', class: 'primary', value: 'save' }, existing ? 'Save' : 'Add'),
    ),
  );
  form.addEventListener('submit', async e => {
    e.preventDefault();
    collect();
    if (!p.name) p.name = p.kind === 'agw' ? (p.target || 'AGW') : p.host || p.serialPath || 'Connection';
    await freshSettings();
    const i = settings.profiles.findIndex(x => x.id === p.id);
    if (i >= 0) settings.profiles[i] = p; else settings.profiles.push(p);
    settings = await api.saveSettings(settings);
    renderProfiles();
    dlg.close();
  });
  dlg.replaceChildren(form);
  dlg.showModal();
}

// ---------------------------------------------------------------- send 7PLUS

const destLabel = (d: SendDestination) =>
  d.type === 'custom' ? 'Settings template' : `${d.type} ${d.to}${d.at ? ' @ ' + d.at : ''}`;

/** A connected session to send on: the open tab if it's connected, else the first connected one. */
function sendTarget(): string | null {
  const a = active ? views.get(active) : undefined;
  if (a && a.state === 'connected' && !NOT_BBS.includes(a.info.kind)) return a.info.id;
  for (const v of views.values()) if (v.state === 'connected' && !NOT_BBS.includes(v.info.kind)) return v.info.id;
  return null;
}

/** Opens the send dialog for an error report or correction file. */
async function sendTextFileFromCard(p: string) {
  const id = sendTarget();
  if (!id) { toast('Connect to the BBS first, then send the report.', 'err'); return; }
  const f = await api.fileInfo(p);
  if (f) openSendDialog(id, f);
}

/** `rawFile`: send a text file (.err/.cor) as one message instead of encoding a file as 7PLUS. */
async function openSendDialog(sessionId: string, rawFile?: PickedFile) {
  const v = views.get(sessionId);
  if (!v) return;
  if (v.state !== 'connected') { toast('Connect first, then send.', 'err'); return; }
  const raw = !!rawFile;
  const dlg = $('#send-dialog') as HTMLDialogElement;
  const recents = settings.recentSends ?? [];
  const d: SendDestination = { ...(recents.find(r => !raw || r.type === 'SP') ?? recents[0] ?? { type: 'SP', to: settings.mycall, at: '', title: '7+ %O %P/%Q', linesPerPart: 60 }) };
  if (raw) { d.type = 'SP'; d.title = '%N'; }
  let file: PickedFile | null = rawFile ?? null;
  /** the zip made from it when it was too big, in one or more files */
  let pieces: PickedFile[] = [];

  const fileLabel = h('span', { class: 'note' }, 'No file chosen');
  const typeBox = h('div', { class: 'kinds three' });
  const to = h('input', { placeholder: 'PIC or W1AW', style: 'text-transform:uppercase' }) as HTMLInputElement;
  const at = h('input', { placeholder: 'WW (optional)', style: 'text-transform:uppercase' }) as HTMLInputElement;
  const title = h('input', {}) as HTMLInputElement;
  const lpp = h('input', { type: 'number', min: 10, max: 512 }) as HTMLInputElement;
  const only = h('input', { placeholder: 'all' }) as HTMLInputElement;
  const pause = h('input', { type: 'number', min: 0, max: 999, placeholder: 'no pause' }) as HTMLInputElement;
  const preview = h('pre', { class: 'send-preview' });
  const partsNote = h('span', { class: 'note' });
  const allNote = h('span', { class: 'note' });
  const fitText = h('span', {});
  const linesBtn = h('button', { type: 'button', onclick: () => { lpp.value = String(linesToFit(file!.size)); update(); } }) as HTMLButtonElement;
  const zipBtn = h('button', { type: 'button', onclick: () => void zipIt() }, 'Zip it, split if needed') as HTMLButtonElement;
  const fitBox = h('div', { class: 'full send-fit' }, fitText, h('div', { class: 'row' }, linesBtn, zipBtn));
  const which = h('select', { onchange: () => { only.value = ''; update(); } }) as HTMLSelectElement;
  const whichField = field('Files to send', which, 'full', 'The other station needs all of them: 7-Zip opens the one that ends in .001 and takes the rest');
  const sendBtn = h('button', { type: 'submit', class: 'primary' }, 'Send') as HTMLButtonElement;
  const destFields = h('div', { class: 'dest full' },
    field('To', to), field('@ BBS', at), field('Title', title, 'full', '%O file name · %P part · %Q of parts'));

  /** Puts the destination in the boxes. */
  const fill = () => {
    to.value = d.to; at.value = d.at; title.value = d.title; lpp.value = String(d.linesPerPart); pause.value = d.pauseEvery ? String(d.pauseEvery) : '';
    typeBox.replaceChildren(...(['SB', 'SP', 'custom'] as const).map(t => h('button', {
      type: 'button', class: d.type === t ? 'sel' : '',
      onclick: () => { read(); d.type = t; fill(); },
    }, { SB: 'Bulletin (SB)', SP: 'Personal (SP)', custom: 'Settings template' }[t])));
    destFields.style.display = d.type === 'custom' ? 'none' : '';
    update();
  };
  /** Reads the boxes into the destination. */
  const read = () => {
    d.to = to.value.trim().toUpperCase(); d.at = at.value.trim().toUpperCase();
    d.title = title.value; d.linesPerPart = Math.min(512, Math.max(10, Number(lpp.value) || 60));
    d.pauseEvery = Math.min(999, Math.max(0, Math.floor(Number(pause.value) || 0)));
  };
  /** What goes: the file, or the zip made from it (all its files, or the one chosen). */
  const going = () => !file ? [] : !pieces.length ? [file] : which.value ? [pieces[Number(which.value) - 1]] : pieces;
  /** Zips the file; the pieces take its place. */
  const zipIt = async () => {
    const was = file!;
    read();
    zipBtn.disabled = true; zipBtn.textContent = 'Zipping…';
    try {
      const made = await api.pack7plus(was.path, d.linesPerPart);
      if (file === was) {
        pieces = made;
        which.replaceChildren(h('option', { value: '' }, `All ${made.length}, one after the other`), ...made.map((p, i) => h('option', { value: i + 1 }, `Only ${p.name}`)));
        only.value = '';
      }
    } catch (e) { toast(`Zip failed: ${(e as Error).message}`, 'err'); }
    zipBtn.disabled = false; zipBtn.textContent = 'Zip it, split if needed';
    update();
  };
  /** The file's name and size, and what was made from it. */
  const showFile = () => {
    const bytes = (n: number) => `${n.toLocaleString()} bytes`;
    fileLabel.textContent = !file ? 'No file chosen' : `${file.name} · ${bytes(file.size)}`
      + (pieces.length ? ` → ${pieces.length === 1 ? pieces[0].name : `zip in ${pieces.length} files`} · ${bytes(pieces.reduce((a, p) => a + p.size, 0))}` : '');
  };
  /** The lines sent before and after each part. */
  const headFoot = () => {
    if (d.type === 'custom') return { head: settings.sevenPlusHead, foot: settings.sevenPlusFoot };
    return { head: `${d.type} ${d.to}${d.at ? ' @ ' + d.at : ''}\n${d.title}`, foot: '/EX' };
  };
  /** Shows how many parts it makes and what the BBS will get. */
  const update = () => {
    read();
    const list = going(), now = list[0], n = raw ? 1 : now ? partCount(now.size, d.linesPerPart) : 0;
    let chosen = [1], wrong = '';
    const tooBig = !raw && list.some(f => partCount(f.size, d.linesPerPart) > MAX_PARTS);
    showFile();
    whichField.hidden = pieces.length < 2;
    only.disabled = list.length > 1;
    fitBox.hidden = !tooBig;
    if (tooBig) {
      const more = pieces.length ? null : linesToFit(file!.size);
      fitText.textContent = more || pieces.length ? `Too big with ${d.linesPerPart} lines per part: 7PLUS allows ${MAX_PARTS} parts, this makes ${partCount(Math.max(...list.map(f => f.size)), d.linesPerPart)}.`
        : `Too big for 7PLUS, which carries ${mostBytes(MAX_LINES).toLocaleString()} bytes at most. It can go zipped, in more files if needed. YAPP (⇡ YAPP) sends it whole, if the BBS has it.`;
      linesBtn.hidden = !more;
      linesBtn.textContent = `Use ${more} lines per part`;
      wrong = 'too many parts';
    }
    if (!raw && now && !tooBig) try { chosen = parsePartList(only.value, n); } catch (e) { wrong = (e as Error).message; }
    only.setCustomValidity(tooBig ? '' : wrong);
    partsNote.classList.toggle('bad', !!wrong);
    partsNote.textContent = wrong ? wrong : raw ? 'one message' : list.length > 1 ? `${list.reduce((a, f) => a + partCount(f.size, d.linesPerPart), 0)} parts in ${list.length} files, about ${Math.round(d.linesPerPart * 69 / 1024 * 10) / 10} KB each` : now ? `${n} part${n > 1 ? 's' : ''}, about ${Math.round(d.linesPerPart * 69 / 1024 * 10) / 10} KB each${chosen.length < n ? `; sends ${partListText(chosen)}` : ''}` : '';
    const { head, foot } = headFoot();
    // the parts chosen of one file count for their share
    const chars = list.reduce((a, f) => a + charsToSend(f.size, d.linesPerPart, head.length + foot.length + 2), 0) * (list.length === 1 && n ? chosen.length / n : 1);
    allNote.textContent = raw || !now || wrong ? '' : `About ${chars < 1e6 ? `${Math.ceil(chars / 1000)} KB` : `${(chars / 1e6).toFixed(1)} MB`} to send. Very roughly ${RATES.map(r => `${roughTime(chars / r.cps)} at ${r.name}`).join(', ')}; much less over the internet.`;
    const name = now?.name ?? 'FILE.JPG';
    const sub = (s: string) => s.replace(/%([ONPQC%])/g, (_, k) => ({ O: name, N: name.toUpperCase(), P: String(chosen[0]), Q: String(n || 1), C: settings.mycall, '%': '%' } as Record<string, string>)[k]);
    const body = raw ? `  … ${name} …` : `  … 7PLUS part ${chosen[0]} of ${n || '?'} …`;
    preview.textContent = `${sub(head)}\n${body}\n${sub(foot)}`.replace(/^\n/, '');
    sendBtn.disabled = !file || !!wrong || (d.type !== 'custom' && !d.to);
  };
  for (const el of [to, at, title, lpp, only, pause]) el.addEventListener('input', update);

  /** Chooses the file. */
  const pick = async () => {
    const f = await api.pickFile('Send file as 7PLUS');
    if (f) { file = f; pieces = []; which.replaceChildren(); update(); }
  };

  const recentRow = recents.length ? h('div', { class: 'recents full' },
    h('span', { class: 'note' }, 'Recent:'),
    ...recents.map(r => h('button', { type: 'button', class: 'chip', onclick: () => { Object.assign(d, r); if (raw) d.title = '%N'; fill(); } }, destLabel(r)))) : null;

  const form = h('form', { method: 'dialog' },
    h('h2', {}, raw ? `Send ${file!.name}` : 'Send file as 7PLUS'),
    h('div', { class: 'body' },
      field('File', h('div', { class: 'row' }, raw ? null : h('button', { type: 'button', onclick: pick }, 'Choose file…'), fileLabel), 'full'),
      raw ? h('div', { class: 'full note' }, file!.name.toLowerCase().endsWith('.err')
        ? 'Send this to the station that sent the file. Their 7PLUS makes a correction (.cor) from it; when that arrives, it is applied automatically.'
        : 'This correction file repairs the other station\'s copy. Send it to whoever sent you the error report.') : null,
      raw ? null : fitBox,
      raw ? null : whichField,
      recentRow,
      field('Send as', typeBox, 'full'),
      destFields,
      raw ? null : field('Lines per part', lpp, '', '60 ≈ 4 KB messages'),
      raw ? null : h('label', {}, 'Parts', partsNote),
      raw ? null : h('div', { class: 'full' }, allNote),
      raw ? null : field('Send parts', only, '', 'Empty = all. For example 1-2 now, and 3-4 later with the same lines per part'),
      raw ? null : field('Pause after', pause, '', 'parts, then wait for Continue. Empty = no pause'),
      field('Each part is sent as', preview, 'full'),
    ),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'Cancel'),
      sendBtn),
  );
  form.addEventListener('submit', async e => {
    e.preventDefault();
    read();
    const list = going();
    if (!list.length) return;
    const { head, foot } = headFoot();
    dlg.close();
    if (!raw) {
      const dest: SendDestination = { ...d };
      const key = (x: SendDestination) => `${x.type}|${x.to}|${x.at}`;
      await freshSettings();
      settings.recentSends = [dest, ...recents.filter(r => key(r) !== key(dest))].slice(0, 8);
      settings = await api.saveSettings(settings);
    }
    api.send7plus(sessionId, { path: list[0].path, more: list.slice(1).map(f => f.path), head, foot, linesPerPart: d.linesPerPart, raw, parts: only.value, pauseEvery: d.pauseEvery })
      .catch(err => toast(`Send 7PLUS failed: ${err.message ?? err}`, 'err'));
  });
  dlg.replaceChildren(form);
  fill();
  dlg.showModal();
  if (!raw) pick();
}

/**
 * Reads the settings again. Do it before changing one and saving them all: the screens save their own, and so do other
 * windows and phones, and an older copy would undo that.
 */
async function freshSettings() { settings = await api.getSettings(); }

/** Opens Settings; after Save every screen takes the new ones. */
const openSettings = async () => {
  await freshSettings();
  await editSettings(api, settings, s => {
    settings = s;
    renderProfiles();
    rttyScreen?.refresh();
    freedvScreen?.refresh();
    ft8Screen?.refresh();
  });
};

// ---------------------------------------------------------------- about

/** The About dialog, with version and update. */
async function showAbout() {
  const dlg = $('#about-dialog') as HTMLDialogElement;
  const [info, u] = await Promise.all([api.appInfo(), api.updateInfo().catch(() => null)]);
  const version = u?.current || info.version || '';
  const page = u?.page || 'https://packet.na7kr.radio/digistation/';
  const where = `${PLATFORM_NAMES[info.platform] ?? info.platform}${info.arch ? ` (${info.arch})` : ''}`;
  const update = !u ? null
    : u.available ? h('div', { class: 'about-update new' }, h('b', {}, `DigiStation ${u.latest} is available`), ` (${u.date ?? 'new'}). `,
      h('a', { href: page, target: '_blank', rel: 'noopener' }, "What's new and download ›"))
    : u.latest ? h('div', { class: 'about-update ok' }, h('b', {}, '✓ Up to date'), ` — ${u.latest} is the newest version on the DigiStation page.`)
    : h('div', { class: 'about-update' }, settings?.updateCheck === false
      ? 'Checking for new versions is off (Settings).'
      : 'Not checked for a new version yet.');
  const row = (k: string, v: string) => [h('dt', {}, k), h('dd', {}, v)];
  const form = h('form', { method: 'dialog' },
    h('div', { class: 'body' },
      h('div', { class: 'full about-head' },
        h('div', { class: 'brand-name' }, h('span', { class: 'diamond' }, '◆'), ' Digi', h('span', { class: 'ng' }, 'Station')),
        h('span', { class: 'ver' }, `version ${version || '?'} · ${where}`)),
      h('p', { class: 'full about-text' }, 'Packet radio terminal with automatic 7PLUS, BBS mail, DX cluster, the WSJT-X digital modes, RTTY, PSK31 to PSK1000, QPSK31 to QPSK500, PSK125R to PSK1000R, PSK63RC4 to PSK1000RC2, PSK63F, PSK125C12 to PSK1000C2, 8PSK125 to 8PSK1200F, OFDM-500F to OFDM-3500, Olivia, Contestia, JTTY, CW, THOR, DominoEX, MT63, Throb, ThrobX, FSQ, IFKP, NAVTEX and WEFAX (receive), SSTV (48 modes), MFSK4 to MFSK128, and Feld Hell, Slow Hell, Hell X5 and X9, FSK Hell and Hell 80.'),
      ...(update ? [h('div', { class: 'full' }, update)] : []),
      h('div', { class: 'full about-links' },
        h('a', { href: page, target: '_blank', rel: 'noopener' }, 'DigiStation page'),
        h('a', { href: page + 'guide.html', target: '_blank', rel: 'noopener' }, 'User guide'),
        h('a', { href: page + '#changes', target: '_blank', rel: 'noopener' }, 'Release notes')),
      h('dl', { class: 'full about-grid' },
        ...row('Version', version || '?'),
        ...row('System', where),
        ...(info.versions ? row('Built on', `Electron ${info.versions.electron} · Chromium ${info.versions.chrome} · Node ${info.versions.node}`) : []),
        ...row('Data folder', info.dataDir)),
      h('p', { class: 'full about-text' },
        h('b', {}, '© 2026 NA7KR.'), ' Free software under the GNU General Public License, version 3 or later; it comes with no warranty. ',
        'Source code on request from NA7KR.'),
      h('p', { class: 'full about-text' },
        'Thanks to WSJT-X (K1JT and the WSJT Development Group) for the decoders and modes, F6FBB for FBB and LZHUF ',
        '(after Yoshizaki and Okumura), DG1BBQ for the 7PLUS format, AD1C for cty.dat, and the AGWPE, Direwolf, ',
        'SoundModem, BPQ and Hamlib projects. The full list is in CREDITS.md.'),
    ),
    h('div', { class: 'actions' },
      ...(api.isWeb ? [] : [h('button', { type: 'button', class: 'ghost left', onclick: () => api.openFolder('data') }, 'Open data folder')]),
      h('button', { type: 'submit', class: 'primary' }, 'Close')),
  );
  dlg.replaceChildren(form);
  dlg.showModal();
  (form.querySelector('.actions .primary') as HTMLButtonElement).focus();
}

// ---------------------------------------------------------------- boot

/** Starts the window: settings, open sessions, events, buttons. */
async function boot() {
  settings = await api.getSettings();
  renderProfiles();
  for (const t of await api.transfers()) transfers.set(t.key, t);
  renderTransfers();

  // Sessions already open (in this window before a reload, or in another window/browser).
  for (const snap of await api.listSessions()) {
    const v = ensureView(snap.info);
    for (const e of snap.history) onSessionEvent(e);
    onSessionEvent({ id: snap.info.id, type: 'state', state: snap.state });
    v.tab.querySelector('.unread')?.remove();
  }
  api.onSessions(e => {
    if (e.type === 'opened') ensureView(e.info);
    else removeView(e.id);
  });
  if (api.isWeb) document.body.classList.add('web');
  // Narrow screens: the sidebar is a slide-out menu.
  const closeNav = () => document.body.classList.remove('nav-open');
  $('#menu-btn').onclick = () => document.body.classList.toggle('nav-open');
  $('#scrim').onclick = closeNav;
  $('#sidebar').addEventListener('click', e => {
    if ((e.target as HTMLElement).closest('.profile, #decode-files, #encode-files, #open-settings, #open-downloads')) closeNav();
  });

  api.onSessionEvent(onSessionEvent);
  api.onMail(e => { mailEvent(e); if (!e.busy) void mailBadge(); });
  $('#open-mail').addEventListener('click', () => mailWindow());
  void mailBadge();
  api.onTransfer(t => {
    const prev = transfers.get(t.key);
    transfers.delete(t.key);
    if (t.removed) { renderTransfers(); return; }
    transfers.set(t.key, t);
    renderTransfers();
    if (t.state === 'decoded' && prev?.state !== 'decoded') toast(`7PLUS: ${t.name} decoded`, 'ok');
  });

  /** Shows the note that a newer version is out. */
  const showUpdate = async () => {
    const u = await api.updateInfo().catch(() => null);
    const a = $('#update-note') as HTMLAnchorElement;
    a.classList.toggle('hidden', !u?.available);
    if (!u?.available) return;
    a.href = u.page;
    a.title = 'Open the DigiStation page: release notes and downloads';
    a.replaceChildren(h('b', {}, `DigiStation ${u.latest} is available`), h('br'), `You have ${u.current}. What's new and download ›`);
  };
  void showUpdate();
  setInterval(() => void showUpdate(), 30 * 60_000);
  setTimeout(() => void showUpdate(), 20_000);

  $('#open-ft8').onclick = () => openFt8();
  $('#open-rtty').onclick = () => openRtty('RTTY');
  // the PSK speed used last (PSK31 the first time)
  $('#open-psk').onclick = () => { const m = settings.rtty?.mode; openRtty(m && (PSK_KEYBOARD_MODES as readonly string[]).includes(m) ? m : 'PSK31'); };
  $('#open-olivia').onclick = () => openRtty('OLIVIA');
  $('#open-contestia').onclick = () => openRtty('CONTESTIA');
  $('#open-jtty').onclick = () => openRtty('JTTY');
  $('#open-cw').onclick = () => openRtty('CW');
  $('#open-thor').onclick = () => openRtty('THOR');
  $('#open-domino').onclick = () => openRtty('DOMINO');
  $('#open-mt63').onclick = () => openRtty('MT63');
  $('#open-throb').onclick = () => openRtty('THROB');
  $('#open-fsq').onclick = () => openRtty('FSQ');
  $('#open-ifkp').onclick = () => openRtty('IFKP');
  $('#open-navtex').onclick = () => openRtty('NAVTEX');
  $('#open-wefax').onclick = () => openRtty('WEFAX');
  $('#open-sstv').onclick = () => openRtty('SSTV');
  $('#open-mfsk').onclick = () => openRtty('MFSK');
  $('#open-hell').onclick = () => openRtty('HELL');
  $('#open-freedv').onclick = () => openFreedv();
  api.onFt8(e => {
    if (e.type !== 'status') return;
    const s = e.status;
    $('#ft8-sub').textContent = s.running ? `${s.mode} · ${(s.dialHz / 1e6).toFixed(3)} MHz · running` : 'WSJT-X modes';
  });
  watchRemote(api);
  api.onRadio(e => {
    if (e.type === 'notice') toast(e.text, e.level === 'error' ? 'err' : '');
    // the level and the switch are set outside Settings: its next save must not undo them
    if (e.type === 'autoalc' && settings.ft8) { settings.ft8.txLevel = e.level; settings.ft8.autoAlc = e.on; }
    if (e.type !== 'swr') return;
    const el = $('#swr'), { tx, swr, high, alarm } = e.swr;
    el.hidden = !tx;
    el.textContent = `SWR ${swr === null ? '–' : swr.toFixed(2)}${alarm ? ' · 🔔' : ''}`;
    el.classList.toggle('high', high);
    el.classList.toggle('alarm', !!alarm);
    el.title = alarm ? 'Click to silence the alarm for this transmission' : 'SWR';
  });
  $('#swr').onclick = () => void api.alarmSilence();
  $('#add-conn').onclick = () => editProfile();
  $('#welcome-add').onclick = () => editProfile();
  $('#welcome-settings').onclick = () => openSettings();
  $('#open-settings').onclick = () => openSettings();
  $('#mycall').onclick = () => openSettings();
  $('#open-about').onclick = () => void showAbout();
  $('#app-version').onclick = () => void showAbout();
  void api.appInfo().then(i => { appFacts = i; if (i.version) $('#app-version').textContent = 'v' + i.version; else $('#app-version').remove(); }).catch(() => $('#app-version').remove());
  $('#open-downloads').onclick = () => api.openFolder('downloads');
  $('#decode-files').onclick = async () => {
    try {
      const made = (await api.decode7plusFiles()) ?? [];
      for (const cor of made) {
        toast(`Correction file ${cor.name} written to 7plus/outgoing`, 'ok');
        const id = sendTarget();
        if (id) openSendDialog(id, cor);
      }
    } catch (e) { toast(`Decode failed: ${(e as Error).message ?? e}`, 'err'); }
  };
  $('#encode-files').onclick = async () => {
    try { const r = await api.encode7plusToFiles(); if (r) toast(r, 'ok'); }
    catch (e) { toast(`Encode failed: ${(e as Error).message ?? e}`, 'err'); }
  };
  window.addEventListener('unhandledrejection', e => toast(String((e.reason as Error)?.message ?? e.reason), 'err'));

  markBoxes();
  document.addEventListener('keydown', e => {
    if (e.ctrlKey && e.key === 'Tab' && views.size > 1) {
      e.preventDefault();
      const ids = [...views.keys()];
      const i = ids.indexOf(active ?? '');
      activate(ids[(i + (e.shiftKey ? ids.length - 1 : 1)) % ids.length]);
    }
  });

  if (!settings.mycall) setTimeout(() => toast('Tip: set your callsign in Settings before using AGW connections.'), 600);
}

boot();
