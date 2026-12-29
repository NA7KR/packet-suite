/**
 * File Name web-api.ts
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
 * Purpose : The same API as the preload's, for a browser or phone.
 *
 * window.packet for the web interface: the same API the desktop preload gives
 * the app, carried over a WebSocket. Loaded before app.js only when the page
 * is served by DigiStation's web server, or shown on a phone over the direct
 * connection (remote.ts), which gives a way to send and receive in window.dsRemote.
 */
import type { PacketApi, PickedFile } from '../shared/types';

/** Gets one kind of event. */
type Listener = (d: never) => void;
const listeners: Record<string, Listener[]> = { session: [], transfer: [], sessions: [], ft8: [], mail: [], rtty: [], freedv: [], radio: [] };
const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
const queue: string[] = [];
let ws: WebSocket | null = null;
let nextId = 1;
let everOpen = false;

/** Set on a phone that is connected directly: there is no web server to load from, upload to or go back to. */
const remote = (window as unknown as { dsRemote?: { send(m: string): void; onmessage: (m: string) => void } }).dsRemote;
const notHere = () => Promise.reject(new Error('Not available from the phone yet.'));

/** A message from DigiStation: an event, or the answer to a call. */
function received(text: string) {
  const msg = JSON.parse(text);
  if (msg.ev) { for (const l of listeners[msg.ev] ?? []) l(msg.d as never); return; }
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.e) p.rej(new Error(msg.e)); else p.res(msg.r);
}

/** Opens the WebSocket, and again when it closed. */
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    if (everOpen) { location.reload(); return; } // came back after a drop: reload to get the current state
    everOpen = true;
    for (const m of queue.splice(0)) ws!.send(m);
  };
  ws.onmessage = ev => received(ev.data as string);
  ws.onclose = async () => {
    for (const p of pending.values()) p.rej(new Error('Connection to DigiStation lost'));
    pending.clear();
    // Signed out (or session expired)? Then go to the login page.
    try {
      const r = await fetch('/', { redirect: 'manual' });
      if (r.type === 'opaqueredirect' || r.status === 401) { location.href = '/login'; return; }
    } catch { /* server down: keep retrying */ }
    setTimeout(connect, 2000);
  };
}

/** Calls a method of the API. `m` must be a name that main/web.ts and main/remote.ts allow. */
function call<T>(m: string, ...a: unknown[]): Promise<T> {
  return new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, { res: res as (v: unknown) => void, rej });
    const msg = JSON.stringify({ id, m, a });
    if (remote) remote.send(msg); else if (ws && ws.readyState === WebSocket.OPEN) ws.send(msg); else queue.push(msg);
  });
}

/** Ask the browser for files. Resolves [] if the picker is cancelled. */
function chooseFiles(multiple: boolean): Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    input.style.display = 'none';
    input.addEventListener('change', () => { resolve([...(input.files ?? [])]); input.remove(); });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); });
    document.body.append(input);
    input.click();
  });
}

/** Sends a file to DigiStation before it is used. */
async function upload(f: File): Promise<PickedFile> {
  const r = await fetch(`/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
  if (!r.ok) throw new Error(r.status === 401 ? 'Signed out' : `Upload failed (${r.status})`);
  return r.json();
}

const api: PacketApi = {
  isWeb: true,
  getSettings: () => call('getSettings'),
  saveSettings: s => call('saveSettings', s),
  setPalettes: p => call('setPalettes', p),
  listSerialPorts: () => call('listSerialPorts'),
  openSession: id => call('openSession', id),
  closeSession: id => call('closeSession', id),
  reconnect: id => call('reconnect', id),
  disconnect: id => call('disconnect', id),
  stopSending: id => call('stopSending', id),
  continueSending: id => call('continueSending', id),
  send: (id, text) => call('send', id, text),
  send7plus: (id, req) => call('send7plus', id, req),
  pack7plus: (p, lines) => call('pack7plus', p, lines),
  sendYapp: (id, p) => call('sendYapp', id, p),
  fileInfo: p => call('fileInfo', p),
  transfers: () => call('transfers'),
  clearTransfers: () => call('clearTransfers'),
  removeTransfer: key => call('removeTransfer', key),
  updateInfo: () => call('updateInfo'),
  dataFiles: () => call('dataFiles'),
  clockStatus: () => call('clockStatus'),
  clockCheck: server => call('clockCheck', server),
  clockApply: () => call('clockApply'),
  updateDataFile: which => call('updateDataFile', which),
  lotwLogStatus: () => call('lotwLogStatus'),
  updateLotwLog: () => call('updateLotwLog'),
  hrdLogTest: p => call('hrdLogTest', p),
  hrdLogFind: () => call('hrdLogFind'),
  openCluster: () => Promise.reject(new Error('DX cluster windows open in the DigiStation app on the station computer.')),
  listSessions: () => call('listSessions'),
  appInfo: () => call('appInfo'),

  pickFile: async () => {
    const [f] = await chooseFiles(false);
    return f ? upload(f) : null;
  },
  encode7plusToFiles: async () => {
    const [f] = await chooseFiles(false);
    if (!f) return null;
    const up = await upload(f);
    return call<string>('encodeToOutgoing', up.path);
  },
  decode7plusFiles: async () => {
    const files = await chooseFiles(true);
    const paths: string[] = [];
    const originals: Record<string, string> = {};
    for (const f of files) {
      const up = await upload(f);
      paths.push(up.path);
      // An error report is answered from the original file: ask for it now.
      if ((await f.slice(0, 4096).text()).includes('7PLUS error report:')) {
        if (!confirm(`${f.name} is a 7PLUS error report. Choose the original file to make a correction from.`)) continue;
        const [orig] = await chooseFiles(false);
        if (orig) originals[up.path] = (await upload(orig)).path;
      }
    }
    return paths.length ? call('processFiles', paths, originals) : [];
  },
  openFolder: async which => { window.open(`/files/${which}`, '_blank'); },
  showFile: async p => { window.open(`/download?path=${encodeURIComponent(p)}`, '_blank'); },
  chooseDataDir: async () => { alert('The data folder can only be changed on the computer running DigiStation.'); return null; },

  onSessionEvent: cb => { listeners.session.push(cb as Listener); },
  onTransfer: cb => { listeners.transfer.push(cb as Listener); },
  onSessions: cb => { listeners.sessions.push(cb as Listener); },
  ft8Start: () => call('ft8Start'),
  ft8Stop: () => call('ft8Stop'),
  ft8Status: () => call('ft8Status'),
  ft8Set: p => call('ft8Set', p),
  audioDevices: () => call('audioDevices'),
  onFt8: cb => { listeners.ft8.push(cb as Listener); },
  rttyStart: () => call('rttyStart'),
  rttyStop: () => call('rttyStop'),
  rttyStatus: () => call('rttyStatus'),
  freedvStatus: () => call('freedvStatus'),
  freedvStart: () => call('freedvStart'),
  freedvStop: () => call('freedvStop'),
  freedvSet: p => call('freedvSet', p),
  rigTune: p => call('rigTune', p),
  tune: on => call('tune', on),
  setTxGain: level => call('setTxGain', level),
  catShareStatus: () => call('catShareStatus'),
  alarmTest: a => call('alarmTest', a),
  alarmSilence: () => call('alarmSilence'),
  onRadio: cb => { listeners.radio.push(cb as Listener); },
  remote: () => Promise.reject(new Error('Remote access is set up in the DigiStation app on the station computer.')),
  onRemote: () => { /* the station's own window asks */ },
  freedvTalk: on => call('freedvTalk', on),
  onFreedv: cb => { listeners.freedv.push(cb as Listener); },
  rttySet: p => call('rttySet', p),
  rttySend: t => call('rttySend', t),
  rttyRx: () => call('rttyRx'),
  rttyAbort: () => call('rttyAbort'),
  rttyPicture: (what: 'start' | 'end') => call('rttyPicture', what),
  // a phone's messages are short: the picture goes in parts, one after the other so that its signs of life get through between them
  rttySendPicture: async (rgb: string, id: string) => {
    if (!remote) return call('rttySendPicture', rgb, id);
    for (let i = 0; i * 48000 < rgb.length; i++) await call('sstvPart', i, rgb.slice(i * 48000, (i + 1) * 48000));
    return call('rttySendPicture', '', id);
  },
  rttyLog: q => call('rttyLog', q),
  onRtty: cb => { listeners.rtty.push(cb as Listener); },
  wrlTest: key => call('wrlTest', key ?? ''),
  scanClip: d => call('scanClip', d),
  scanClips: () => call('scanClips'),
  scanAsk: id => call('scanAsk', id),
  sstvPictures: () => call('sstvPictures'),
  sstvPicture: name => call('sstvPicture', name),
  sstvDelete: name => call('sstvDelete', name),
  netInterfaces: () => call('netInterfaces'),
  ft8Tx: c => call('ft8Tx', c),
  ft8TxState: () => call('ft8TxState'),
  hamlibModels: () => call('hamlibModels'),
  mailView: p => call('mailView', p),
  mailStop: p => call('mailStop', p),
  mailSetRules: (p, r) => call('mailSetRules', p, r),
  mailPick: (p, nums, on) => call('mailPick', p, nums, on),
  mailBoxes: () => call('mailBoxes'),
  mailList: (f, q) => call('mailList', f, q),
  mailOpen: id => call('mailOpen', id),
  mailMark: (ids, read) => call('mailMark', ids, read),
  mailDelete: ids => call('mailDelete', ids),
  mailRestore: ids => call('mailRestore', ids),
  mailDraft: d => call('mailDraft', d),
  mailSend: (d, now) => call('mailSend', d, now),
  mailOutbox: (ids, what) => call('mailOutbox', ids, what),
  mailSync: p => call('mailSync', p),
  mailSetAuto: (p, on) => call('mailSetAuto', p, on),
  onMail: cb => { listeners.mail.push(cb as Listener); },
};

if (remote) {
  Object.assign(api, { pickFile: notHere, encode7plusToFiles: notHere, decode7plusFiles: notHere, openFolder: notHere, showFile: notHere });
  remote.onmessage = received;
}
(window as unknown as { packet: PacketApi }).packet = api;
if (!remote) connect();

// Installed as a phone app (PWA): the service worker only shows a "can't be reached" page when
// DigiStation is off or out of reach. Browsers allow it on HTTPS and on localhost.
if (!remote && 'serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* not available here: the page works without it */ });
}
