/**
 * File Name preload.ts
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
 * Part of : Preload – Bridge between windows and main process
 * Purpose : Gives the main window its API (window.packet).
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { Ft8Event, MailEvent, PacketApi, SessionEvent, SessionsEvent, TransferStatus } from '../shared/types';

const api: PacketApi = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: s => ipcRenderer.invoke('settings:save', s),
  setPalettes: p => ipcRenderer.invoke('settings:palettes', p),
  listSerialPorts: () => ipcRenderer.invoke('serial:list'),
  openSession: id => ipcRenderer.invoke('session:open', id),
  closeSession: id => ipcRenderer.invoke('session:close', id),
  reconnect: id => ipcRenderer.invoke('session:reconnect', id),
  disconnect: id => ipcRenderer.invoke('session:disconnect', id),
  stopSending: id => ipcRenderer.invoke('session:stopSending', id),
  continueSending: id => ipcRenderer.invoke('session:continueSending', id),
  send: (id, text) => ipcRenderer.invoke('session:send', id, text),
  pickFile: title => ipcRenderer.invoke('file:pick', title),
  fileInfo: p => ipcRenderer.invoke('file:info', p),
  send7plus: (id, req) => ipcRenderer.invoke('session:send7plus', id, req),
  pack7plus: (p, lines) => ipcRenderer.invoke('7plus:pack', p, lines),
  sendYapp: (id, p) => ipcRenderer.invoke('session:sendYapp', id, p),
  encode7plusToFiles: () => ipcRenderer.invoke('7plus:encodeToFiles'),
  decode7plusFiles: () => ipcRenderer.invoke('7plus:decodeFiles'),
  transfers: () => ipcRenderer.invoke('7plus:list'),
  clearTransfers: () => ipcRenderer.invoke('7plus:clear'),
  removeTransfer: key => ipcRenderer.invoke('7plus:remove', key),
  updateInfo: () => ipcRenderer.invoke('app:update'),
  dataFiles: () => ipcRenderer.invoke('data:files'),
  clockStatus: () => ipcRenderer.invoke('clock:status'),
  clockCheck: (server?: string) => ipcRenderer.invoke('clock:check', server),
  clockApply: () => ipcRenderer.invoke('clock:apply'),
  updateDataFile: (which: import('../shared/types').DataFileKind) => ipcRenderer.invoke('data:update', which),
  lotwLogStatus: () => ipcRenderer.invoke('lotwlog:status'),
  updateLotwLog: () => ipcRenderer.invoke('lotwlog:update'),
  hrdLogTest: p => ipcRenderer.invoke('hrdlog:test', p),
  hrdLogFind: () => ipcRenderer.invoke('hrdlog:find'),
  openCluster: id => ipcRenderer.invoke('dxc:open', id),
  openFolder: w => ipcRenderer.invoke('open:folder', w),
  showFile: p => ipcRenderer.invoke('open:file', p),
  chooseDataDir: () => ipcRenderer.invoke('choose:dataDir'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  onSessionEvent: cb => { ipcRenderer.on('session', (_e, ev: SessionEvent) => cb(ev)); },
  onTransfer: cb => { ipcRenderer.on('transfer', (_e, t: TransferStatus) => cb(t)); },
  listSessions: () => ipcRenderer.invoke('session:list'),
  onSessions: cb => { ipcRenderer.on('sessions', (_e, ev: SessionsEvent) => cb(ev)); },
  ft8Start: () => ipcRenderer.invoke('ft8:start'),
  ft8Stop: () => ipcRenderer.invoke('ft8:stop'),
  ft8Status: () => ipcRenderer.invoke('ft8:status'),
  ft8Set: p => ipcRenderer.invoke('ft8:set', p),
  audioDevices: () => ipcRenderer.invoke('audio:list'),
  onFt8: cb => { ipcRenderer.on('ft8', (_e, ev: Ft8Event) => cb(ev)); },
  rttyStart: () => ipcRenderer.invoke('rtty:start'),
  rttyStop: () => ipcRenderer.invoke('rtty:stop'),
  rttyStatus: () => ipcRenderer.invoke('rtty:status'),
  freedvStatus: () => ipcRenderer.invoke('freedv:status'),
  freedvStart: () => ipcRenderer.invoke('freedv:start'),
  freedvStop: () => ipcRenderer.invoke('freedv:stop'),
  freedvSet: p => ipcRenderer.invoke('freedv:set', p),
  rigTune: p => ipcRenderer.invoke('rig:tune', p),
  tune: on => ipcRenderer.invoke('tune', on),
  setTxGain: level => ipcRenderer.invoke('tx:gain', level),
  catShareStatus: () => ipcRenderer.invoke('rig:share'),
  alarmTest: (a: unknown) => ipcRenderer.invoke('alarm:test', a),
  alarmSilence: () => ipcRenderer.invoke('alarm:silence'),
  remote: c => ipcRenderer.invoke('remote:cmd', c),
  onRemote: cb => { ipcRenderer.on('remote', (_e, s) => cb(s)); },
  onRadio: cb => { ipcRenderer.on('radio', (_e, ev) => cb(ev)); },
  freedvTalk: on => ipcRenderer.invoke('freedv:talk', on),
  onFreedv: cb => { ipcRenderer.on('freedv', (_e, ev) => cb(ev)); },
  rttySet: p => ipcRenderer.invoke('rtty:set', p),
  rttySend: t => ipcRenderer.invoke('rtty:send', t),
  rttyRx: () => ipcRenderer.invoke('rtty:rx'),
  rttyAbort: () => ipcRenderer.invoke('rtty:abort'),
  rttyPicture: (what: 'start' | 'end') => ipcRenderer.invoke('rtty:picture', what),
  rttySendPicture: (rgb: string, id: string) => ipcRenderer.invoke('rtty:send-picture', rgb, id),
  rttyLog: q => ipcRenderer.invoke('rtty:log', q),
  onRtty: cb => { ipcRenderer.on('rtty', (_e, ev) => cb(ev)); },
  wrlTest: key => ipcRenderer.invoke('wrl:test', key),
  scanClip: d => ipcRenderer.invoke('scan:clip', d),
  scanClips: () => ipcRenderer.invoke('scan:clips'),
  sstvPictures: () => ipcRenderer.invoke('sstv:pictures'),
  sstvPicture: name => ipcRenderer.invoke('sstv:picture', name),
  sstvDelete: name => ipcRenderer.invoke('sstv:delete', name),
  scanAsk: id => ipcRenderer.invoke('scan:ask', id),
  netInterfaces: () => ipcRenderer.invoke('net:interfaces'),
  ft8Tx: c => ipcRenderer.invoke('ft8:tx', c),
  ft8TxState: () => ipcRenderer.invoke('ft8:txState'),
  hamlibModels: () => ipcRenderer.invoke('hamlib:models'),
  mailView: p => ipcRenderer.invoke('mail:view', p),
  mailStop: p => ipcRenderer.invoke('mail:stop', p),
  mailSetRules: (p, r) => ipcRenderer.invoke('mail:rules', p, r),
  mailPick: (p, nums, on) => ipcRenderer.invoke('mail:pick', p, nums, on),
  mailBoxes: () => ipcRenderer.invoke('mail:boxes'),
  mailList: (f, q) => ipcRenderer.invoke('mail:list', f, q),
  mailOpen: id => ipcRenderer.invoke('mail:open', id),
  mailMark: (ids, read) => ipcRenderer.invoke('mail:mark', ids, read),
  mailDelete: ids => ipcRenderer.invoke('mail:delete', ids),
  mailRestore: ids => ipcRenderer.invoke('mail:restore', ids),
  mailDraft: d => ipcRenderer.invoke('mail:draft', d),
  mailSend: (d, now) => ipcRenderer.invoke('mail:send', d, now),
  mailOutbox: (ids, what) => ipcRenderer.invoke('mail:outbox', ids, what),
  mailSync: p => ipcRenderer.invoke('mail:sync', p),
  mailSetAuto: (p, on) => ipcRenderer.invoke('mail:auto', p, on),
  onMail: cb => { ipcRenderer.on('mail', (_e, ev: MailEvent) => cb(ev)); },
};

contextBridge.exposeInMainWorld('packet', api);
