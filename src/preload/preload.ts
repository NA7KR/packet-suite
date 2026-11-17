import { contextBridge, ipcRenderer } from 'electron';
import type { Ft8Event, PacketApi, SessionEvent, SessionsEvent, TransferStatus } from '../shared/types';

const api: PacketApi = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: s => ipcRenderer.invoke('settings:save', s),
  listSerialPorts: () => ipcRenderer.invoke('serial:list'),
  openSession: id => ipcRenderer.invoke('session:open', id),
  closeSession: id => ipcRenderer.invoke('session:close', id),
  reconnect: id => ipcRenderer.invoke('session:reconnect', id),
  disconnect: id => ipcRenderer.invoke('session:disconnect', id),
  stopSending: id => ipcRenderer.invoke('session:stopSending', id),
  send: (id, text) => ipcRenderer.invoke('session:send', id, text),
  pickFile: title => ipcRenderer.invoke('file:pick', title),
  fileInfo: p => ipcRenderer.invoke('file:info', p),
  send7plus: (id, req) => ipcRenderer.invoke('session:send7plus', id, req),
  encode7plusToFiles: () => ipcRenderer.invoke('7plus:encodeToFiles'),
  decode7plusFiles: () => ipcRenderer.invoke('7plus:decodeFiles'),
  transfers: () => ipcRenderer.invoke('7plus:list'),
  clearTransfers: () => ipcRenderer.invoke('7plus:clear'),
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
};

contextBridge.exposeInMainWorld('packet', api);
