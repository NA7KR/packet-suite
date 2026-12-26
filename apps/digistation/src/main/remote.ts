/**
 * File Name remote.ts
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
 * Part of : Main process – Web and remote access
 * Purpose : Remote access: phones, what they may do, and stopping when one is lost.
 *
 * Remote control from a phone or browser away from home, without a VPN or a change in the router.
 *
 * An introduction server on the internet (remote-server/) brings the phone and this station together; after that they
 * talk directly (WebRTC), and it sees nothing more. The phone shows DigiStation's own web screens: they are sent to it
 * over that connection, and use the web interface's API from a shorter list.
 *
 * Off by default (Settings → Remote access). Who may come in is checked here, not at the server (remoteauth.ts): a device let in
 * before, a new one with the code shown in Settings, or one that gives the password and is then allowed on a device let in
 * before, at this computer, or with a backup code. Devices may look; changing the frequency, the mode and the receiver is for one
 * at a time, after Control was tapped on it, and only when Settings allows it. Nothing can be changed while the station is
 * transmitting or ready to.
 *
 * Transmitting is a second setting, off too: Enable TX, Call CQ and answering on the FT8 screen, typing and macros in the keyboard
 * modes, SSTV pictures, and talking with the phone's microphone. Tune, Auto and Fox and Hound stay at the station. It lasts only while the phone is there: its page says so a few times
 * a second, and after TX_LOST_MS without that the radio is unkeyed and the phone loses control (lost() below). The same when it
 * gives control back, leaves, is removed, or the setting is turned off. After such a stop nothing starts by itself (Ft8Tx.hold).
 */
import { app, BrowserWindow, ipcMain } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { WebSocket } from 'ws';
import type { Core } from './core';
import type { WebServer } from './web';
import { dirs, getSettings, remoteSecret } from './settings';
import { deviceName, Gate, proofOk } from './remoteauth';
import type { Ft8Role, Ft8TxCommand, RemoteCommand, RemoteStatus } from '../shared/types';
import { themedCss } from '../shared/theme';
import { MODES } from '../shared/modes';
import { fromMulaw, toMulaw } from '../shared/mulaw';

/** What a phone may ask for now: reading only. A name that is not here is refused, so new API calls stay shut until added. */
export const LOOK_ONLY: ReadonlySet<string> = new Set([
  'getSettings', 'listSessions', 'transfers', 'updateInfo', 'dataFiles', 'clockStatus', 'lotwLogStatus', 'appInfo',
  'ft8Status', 'ft8TxState', 'rttyStatus', 'freedvStatus', 'catShareStatus', 'audioDevices', 'hamlibModels',
  'scanClips', 'sstvPictures', 'sstvPicture', 'mailView', 'mailBoxes', 'mailList',
]);
export const LOOKING_ONLY = 'Looking only: the station doesn\'t let phones change anything.';
export const TAKE_CONTROL = 'Looking only: tap Control at the top first.';
export const NOT_YET = 'Not from the phone yet.';
export const ON_AIR = 'The station is transmitting, or ready to: nothing is changed meanwhile. Halt TX stops it.';

const isHz = (v: unknown) => typeof v === 'number' && v >= 100_000 && v <= 1_300_000_000;
const plain = (v: unknown) => typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 40);
/** The keyboard modes' settings on their screens (not the macros, the pilot tone or what the scanner does). */
const KEYBOARD_KEYS = new Set(['mode', 'centerHz', 'shift', 'baud', 'reverse', 'squelch', 'usos', 'rttyBits', 'rttyParity', 'rttyStop', 'pskHz', 'cwHz', 'jttyHz',
  'oliviaPreset', 'oliviaHz', 'contestiaPreset', 'contestiaHz', 'thorSpeed', 'thorHz', 'dominoSpeed', 'dominoHz', 'mt63Speed', 'mt63Hz', 'throbSpeed', 'throbHz',
  'fsqSpeed', 'fsqHz', 'ifkpSpeed', 'ifkpHz', 'navtexMode', 'navtexHz', 'wefaxMode', 'wefaxLpm', 'wefaxHz', 'sstvMode', 'mfskSpeed', 'mfskHz', 'hellMode', 'hellHz', 'scanRx', 'cwWpm', 'rsidTx', 'sstvText']);
/** Whether p is an object that has fields and each of them passes `ok`: the way requests from a phone are checked. */
const only = (p: unknown, ok: (k: string, v: unknown) => boolean) => {
  const e = p && typeof p === 'object' && !Array.isArray(p) ? Object.entries(p) : [];
  return e.length > 0 && e.every(([k, v]) => ok(k, v));
};
const first = (a: unknown[]) => a[0] as Record<string, unknown> | undefined;

/** What the phone in control may do: each call with a check of what it is given. All of it receiving, none of it transmitting. */
export const CONTROL: Readonly<Record<string, (a: unknown[]) => boolean>> = {
  ft8Start: a => !a.length, ft8Stop: a => !a.length, rttyStart: a => !a.length, rttyStop: a => !a.length, freedvStart: a => !a.length, freedvStop: a => !a.length,
  ft8Set: a => only(a[0], (k, v) => (k === 'mode' ? MODES.some(m => m.id === v) : k === 'dialHz' ? isHz(v) : k === 'period' ? typeof v === 'number' && v > 0 && v <= 1800 : k === 'submode' && plain(v))),
  rigTune: a => isHz(first(a)?.dialHz) && only(a[0], (k, v) => k === 'dialHz' || (k === 'mode' && (v === undefined || ['USB', 'LSB', 'DATA', 'FM'].includes(String(v))))),
  rttySet: a => only(a[0], (k, v) => KEYBOARD_KEYS.has(k) && plain(v)),
  freedvSet: a => only(a[0], (k, v) => k === 'mode' && plain(v)),
};
/** Stopping a transmission: allowed to the phone in control also while the station is transmitting. */
const STOP: Readonly<Record<string, (a: unknown[]) => boolean>> = {
  ft8Tx: a => first(a)?.a === 'halt', rttyAbort: a => !a.length, freedvTalk: a => a[0] === false,
};
const isCall = (v: unknown, max = 15) => typeof v === 'string' && v.length <= max && /^[A-Za-z0-9/]*$/.test(v);
const whole = (v: unknown, from: number, to: number) => Number.isInteger(v) && (v as number) >= from && (v as number) <= to;
/** What the phone in control may do on the FT8 screen to transmit, when Settings allows that too. */
const TRANSMIT: Readonly<Record<string, (c: Record<string, unknown>) => boolean>> = {
  enable: c => typeof c.on === 'boolean', cq: () => true, clearSpot: () => true, log: () => true, dismissLog: () => true,
  call: c => { const d = c.decode as Record<string, unknown> | undefined; return !!d && typeof d === 'object' && typeof d.msg === 'string' && d.msg.length <= 60 && [d.slot, d.snr, d.freq].every(Number.isFinite); },
  caller: c => isCall(c.call) && c.call !== '' && (c.drop === undefined || typeof c.drop === 'boolean'),
  set: c => only(c.p, (k, v) => (k === 'parity' ? v === 0 || v === 1 : k === 'txFreq' ? whole(v, 0, 5000) : k === 'report' ? whole(v, -50, 50) : k === 'next' ? whole(v, 0, 5)
    : k === 'dxCall' ? isCall(v) : k === 'dxGrid' ? isCall(v, 6) : k === 'freeText' && typeof v === 'string' && v.length <= 37 && /^([A-Z0-9+./?][A-Z0-9+./? -]*)?$/.test(v))),
};
const text = (v: unknown, max: number) => v === undefined || (typeof v === 'string' && v.length <= max);
const isPicture = (v: unknown) => typeof v === 'string' && /^[\w-]{1,20}$/.test(v);
/** a picture comes in parts of this many base64 characters at most, and no more parts than the largest SSTV mode needs */
const PART_MAX = 48_000, PARTS_MAX = 60;
/** The same in the other modes. A picture comes in parts first (sstvPart, only for phones), then rttySendPicture sends it. */
const TRANSMIT_OTHER: Readonly<Record<string, (a: unknown[]) => boolean>> = {
  rttySend: a => a.length === 1 && typeof a[0] === 'string' && a[0].length <= 4000,
  rttyRx: a => !a.length,
  sstvPart: a => a.length === 2 && whole(a[0], 0, PARTS_MAX - 1) && typeof a[1] === 'string' && a[1].length <= PART_MAX && /^[A-Za-z0-9+/=]+$/.test(a[1]),
  rttySendPicture: a => a.length === 2 && a[0] === '' && isPicture(a[1]),
  freedvTalk: a => a.length === 1 && a[0] === true,
  rttyLog: a => { const q = first(a); return isCall(q?.call) && Number.isFinite(q?.timeOn) && only(q, (k, v) => ['call', 'timeOn'].includes(k) || (['rstSent', 'rstRcvd', 'name', 'qth', 'grid', 'notes'].includes(k) && text(v, 200))); },
};
/** these start nothing by themselves, so they are never too late: ending an over, and the parts of a picture */
const NEVER_LATE = new Set(['rttyRx', 'sstvPart', 'rttyLog']);
/** Whether a request from a phone would put us on the air, so it needs the transmit permission. */
const transmits = (m: string, a: unknown[]) => {
  if (Object.hasOwn(TRANSMIT_OTHER, m)) return TRANSMIT_OTHER[m](a);
  const c = first(a);
  return m === 'ft8Tx' && !!c && typeof c === 'object' && Object.hasOwn(TRANSMIT, String(c.a)) && TRANSMIT[String(c.a)](c);
};
export const NO_SOUND = 'Tap Sound at the top first, and allow the microphone.';
export const TX_OFF = 'Transmitting from the phone is turned off at the station (Settings → Remote access).';
export const NOT_AS_FOX = 'The station is set to Fox or Hound: that is worked at the station. Set Operating as to Normal there first.';
export const TOO_LATE = 'That took too long to arrive, so nothing was sent. Try again.';
/** Transmitting stops after this long without a sign of life from the phone. */
export const TX_LOST_MS = 2000;

/**
 * Is the phone still there, and how late does what it sends arrive? Each message has the phone's own time on it. The two clocks
 * differ, but the smallest difference of the last half minute or so is a message that came straight through.
 */
export class Pulse {
  private seen = -Infinity; private now = Infinity; private before = Infinity; private turn = 0;
  /** how late this one is, ms; one that is too late is no sign of life */
  heard(sent: unknown, at: number): number {
    if (typeof sent !== 'number' || !Number.isFinite(sent)) return Infinity;
    if (at - this.turn > 30_000) { this.before = this.now; this.now = Infinity; this.turn = at; }
    this.now = Math.min(this.now, at - sent);
    const late = at - sent - Math.min(this.now, this.before);
    if (late <= TX_LOST_MS) this.seen = at;
    return late;
  }
  /** Whether the phone in control has been silent too long to go on transmitting. */
  lost(at: number) { return at - this.seen > TX_LOST_MS; }
}

/** transmit: Settings allows it; late: this request was too long on the way; busy: the station itself is transmitting, or ready to; role: as what it works in FT8 */
export interface Standing { allowed: boolean; mine: boolean; onAir: () => boolean; transmit?: boolean; late?: boolean; busy?: () => boolean; role?: Ft8Role }
/** on the FT8 screen: this starts nothing */
const startsNothing = (c: Record<string, unknown> | undefined) => c?.a === 'log' || c?.a === 'dismissLog' || (c?.a === 'enable' && !c.on);
/** Why this call is refused; '' when it may go on. */
export function refusal(m: string, a: unknown[], s: Standing): string {
  if (LOOK_ONLY.has(m)) return '';
  const stop = Object.hasOwn(STOP, m) && STOP[m](a), change = Object.hasOwn(CONTROL, m), tx = !stop && transmits(m, a);
  if (!s.allowed) return LOOKING_ONLY;
  if (!stop && !change && !tx) return NOT_YET;
  if (!s.mine) return TAKE_CONTROL;
  if (stop) return '';
  if (tx) return !s.transmit ? TX_OFF : m === 'ft8Tx' && (s.role ?? 'normal') !== 'normal' && !startsNothing(first(a)) ? NOT_AS_FOX : s.late && !NEVER_LATE.has(m) ? TOO_LATE : s.busy?.() ?? s.onAir() ? ON_AIR : '';
  return !CONTROL[m](a) ? NOT_YET : s.onAir() ? ON_AIR : '';
}

const EVENTS = ['session', 'transfer', 'sessions', 'ft8', 'mail', 'rtty', 'freedv', 'radio'] as const;
export const SERVER = 'https://remote.na7kr.radio:8443';
const ASK_MS = 300_000, LOG_MAX = 1_000_000;

/** https only, except to this computer itself (tests) */
const serverOf = (s: string | undefined) => { try { const u = new URL(s || SERVER); return u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1') ? u : new URL(SERVER); } catch { return new URL(SERVER); } };

/** the backup a server tells of: another one, with the same rule */
function backupOf(s: unknown, main: URL): URL | null {
  if (typeof s !== 'string' || s.length > 200) return null;
  try { const u = new URL(s); return (u.protocol === 'https:' || (main.protocol === 'http:' && u.protocol === 'http:' && u.hostname === '127.0.0.1')) && u.origin !== main.origin ? u : null; } catch { return null; }
}

/** What the phone needs to show the screens: the page's body, the stylesheet and the script, all from this version. */
export function screens(rendererDir: string, theme: Parameters<typeof themedCss>[1]) {
  const html = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
  return {
    html: html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, ''),
    css: themedCss(fs.readFileSync(path.join(rendererDir, 'styles.css'), 'utf8'), theme),
    js: fs.readFileSync(path.join(rendererDir, '..', 'remote', 'app.js'), 'utf8'),
  };
}

/** Answer one request from a phone. `call` is the web interface's API; only what refusal() lets through reaches it. */
export async function answer(text: string, call: (m: string, a: unknown[]) => Promise<unknown>, rendererDir: string, standing: Standing, refused?: (why: string) => void): Promise<string | null> {
  let msg: { id?: unknown; m?: unknown; a?: unknown };
  try { msg = JSON.parse(text); } catch { return null; }
  if (!msg || typeof msg !== 'object' || typeof msg.id !== 'number' || typeof msg.m !== 'string') return null;
  try {
    let r: unknown;
    if (msg.m === 'flag') {
      const f = String((msg.a as unknown[])?.[0] ?? '');
      if (!/^[a-z]{2}(-[a-z]{2,3})?$/.test(f)) throw new Error('No such flag');
      r = fs.readFileSync(path.join(rendererDir, 'flags', f + '.svg'), 'utf8');
    } else {
      const a = Array.isArray(msg.a) ? msg.a : [], why = refusal(msg.m, a, standing);
      if (why) { refused?.(why); throw new Error(why); }
      r = await call(msg.m, a);
    }
    return JSON.stringify({ id: msg.id, r: r ?? null });
  } catch (e) {
    return JSON.stringify({ id: msg.id, e: (e as Error).message });
  }
}


/** What a phone or computer says when it comes in, as the server passes it on. */
interface Hello { phone: number; name?: string; code?: string; pass?: string; login?: 1; proof?: string; backup?: string; sdp?: unknown; cand?: unknown; report?: string; gone?: 1 }

/** an introduction server this station is on: first the main one, then the backup that the main one told it of */
interface Door { url: URL; ws: WebSocket | null; pause: number; state: RemoteStatus['state']; error?: string }

/**
 * Remote access. Every request from a phone is checked here against a list of what is allowed; nothing else may trust
 * them.
 */
export class Remote {
  private state: RemoteStatus['state'] = 'off';
  private error?: string;
  private running = '';
  private doors: Door[] = [];
  private win: BrowserWindow | null = null;
  private ready: Promise<void> = Promise.resolve();
  private gate: Gate;
  private showCode = false;
  /** let in, by the number the server gave: the device's id, '' when only for this once */
  private let = new Map<number, string>();
  private linked = new Set<number>();
  private logins = new Map<number, { nonce: string; name: string; asked: boolean; timer?: NodeJS.Timeout }>();
  private controller = 0;
  private was = '';
  private pulses = new Map<number, Pulse>();
  /** The phone in control started transmitting, or chose what to send: what goes on the air is its doing. ft8: that can go on by
   * itself, so until the station halts it or somebody starts FT8 there. over: one transmission in a keyboard mode or voice, which is
   * no longer its doing once it has ended. */
  private sending = { ft8: false, over: false };
  /** a command of the phone is on its way to the core: what it starts is not the station's */
  private asked = false;
  /** phones with Sound on; true: with a microphone */
  private sound = new Map<number, boolean>();
  private picture: string[] = [];
  private watch: NodeJS.Timeout | null = null;
  private air = '';

  /** `changed` tells Settings about a new status. Nothing connects before the setting is on. */
  constructor(private core: Core, private web: WebServer, private rendererDir: string, private changed: (s: RemoteStatus) => void) {
    // A device can only use this computer's IPv6 address if it is told it; only one that was let in is.
    app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
    this.gate = new Gate(path.join(app.getPath('userData'), 'remote-devices.json'));
    for (const ev of EVENTS) {
      core.on(ev, (d: unknown) => {
        if (!this.linked.size) return;
        const type = (d as { type?: string })?.type, s = JSON.stringify({ ev, d });
        // the waterfall and the level meter may be left out when the connection can't keep up
        for (const id of this.linked) this.push(id, s, type === 'spectrum' || type === 'level');
      });
    }
    core.on('ft8-by-hand', () => { if (!this.asked) this.release('ft8'); });   // somebody at the station took over
    core.on('ft8', (d: { type?: string }) => { if (d?.type === 'tx' && this.linked.size && this.airNow() + this.voice() !== this.air) this.tellControl(); });
    for (const ev of ['rtty', 'freedv']) core.on(ev, (d: { type?: string }) => { if (d?.type === 'status' && this.linked.size && this.airNow() + this.voice() !== this.air) this.tellControl(); });
    core.on('speech', (s: Float32Array, rate: number) => {
      if (!this.sound.size) return;
      const text = JSON.stringify({ c: 'speech', r: rate, s: Buffer.from(toMulaw(Int16Array.from(s, x => Math.max(-32768, Math.min(32767, Math.round(x * 32767)))))).toString('base64') });
      for (const id of this.sound.keys()) if (this.linked.has(id)) this.push(id, text, true);
    });
    core.on('settings', () => this.apply());
    const ours = (e: Electron.IpcMainEvent) => !!this.win && !this.win.isDestroyed() && e.sender === this.win.webContents;
    ipcMain.on('remote:intro', (e, m: { to?: number }) => { if (ours(e)) this.tell(m); });
    ipcMain.on('remote:state', (e, id: number, s: string) => { if (ours(e)) this.linkState(id, s); });
    ipcMain.on('remote:heard', (e, id: number, text: string) => { if (ours(e)) this.heard(id, text); });
  }

  // ------------------------------------------------------------ settings and status

  /** The settings with their defaults. */
  private cfg() { const r = getSettings().remote; return { enabled: !!r?.enabled, name: (r?.name || getSettings().mycall).trim().toUpperCase(), server: serverOf(r?.server), control: r?.control === true, transmit: r?.control === true && r?.transmit === true }; }
  /** One line in logs/remote.log; one older file is kept. */
  private log(t: string) {
    try {
      const f = path.join(dirs.logs(), 'remote.log');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (fs.existsSync(f) && fs.statSync(f).size > LOG_MAX) fs.renameSync(f, f + '.old');
      fs.appendFileSync(f, `${new Date().toISOString().slice(0, 19)} ${t}\n`);
    } catch { /* the log is not worth stopping for */ }
  }
  /** reachable through either server is reachable; otherwise it is the main one that counts */
  private door(d: Door, state: Door['state'], error?: string) {
    d.state = state; d.error = error;
    const b = this.doors.find(x => x.state === 'online') ?? this.doors[0];
    if (b) this.set(b.state, b.error);
  }
  /** Notes the state and tells Settings. */
  private set(state: RemoteStatus['state'], error?: string) { this.state = state; this.error = error; this.changed(this.status()); }

  /** What Settings shows: state, code, devices and who asks to come in. */
  status(): RemoteStatus {
    const c = this.cfg(), on = new Set([...this.linked].map(id => this.let.get(id)));
    return {
      state: this.state, error: this.error, name: c.name, page: c.server.origin,
      ...(this.doors[1] ? { also: { page: this.doors[1].url.origin, online: this.doors[1].state === 'online' } } : {}),
      ...(this.showCode && this.state === 'online' ? { code: this.gate.freshCode(), codeEnds: this.gate.codeEnds } : {}),
      devices: this.gate.list().map(d => ({ ...d, online: on.has(d.id), control: !!this.controller && this.let.get(this.controller) === d.id })),
      asks: [...this.logins].filter(([, l]) => l.asked).map(([id, l]) => ({ id, name: l.name })),
      backupLeft: this.gate.backupLeft(),
    };
  }

  /** The buttons in Settings. */
  command(c: RemoteCommand): RemoteStatus & { backup?: string[] } {
    let backup: string[] | undefined;
    if (c.a === 'code') { this.showCode = c.on; if (!c.on) this.gate.endCode(); }
    if (c.a === 'remove') {
      const d = this.gate.list().find(x => x.id === c.id);
      this.gate.remove(c.id);
      for (const [id, dev] of this.let) if (dev === c.id) this.drop(id);
      if (d) this.log(`removed: ${d.name}`);
    }
    if (c.a === 'backup') { backup = this.gate.newBackup(); this.log('new backup codes'); }
    if (c.a === 'answer') this.decide(c.id, c.ok, 'this computer');
    return { ...this.status(), backup };
  }

  /** Start, stop or start again, to match the settings. */
  apply() {
    const c = this.cfg(), { key } = remoteSecret(), want = c.enabled ? JSON.stringify([c.name, c.server.href, key]) : '';
    const may = `${c.control} ${c.transmit}`;
    if (may !== this.was) {
      this.was = may;
      if (!c.transmit) this.quiet('Transmitting from the phone was turned off: stopped.');
      if (!c.control && this.controller) this.control(this.controller, false); else this.tellControl();
    }
    if (want === this.running) return;
    this.stop();
    if (!want) return;
    if (!c.name) { this.set('error', 'Set your callsign first.'); return; }
    if (!key) { this.set('error', 'This station\'s key can\'t be read on this computer. Turn remote access off, save, and on again.'); return; }
    this.running = want;
    this.set('connecting');
    this.ready = this.open();
    this.doors = [c.server, this.keptAlso(c.server)].filter(u => !!u).map(url => ({ url, ws: null, pause: 2000, state: 'connecting' }));
    for (const d of this.doors) this.join(want, c.name, d, key);
  }

  /** Closes everything. A transmission a phone started is stopped first. */
  stop() {
    this.quiet('Remote access stopped: the phone\'s transmission too.');
    this.running = '';
    const doors = this.doors;
    this.doors = [];
    for (const d of doors) d.ws?.terminate();
    const w = this.win;
    this.win = null;
    if (w && !w.isDestroyed()) w.destroy();
    for (const l of this.logins.values()) clearTimeout(l.timer);
    this.logins.clear(); this.let.clear(); this.linked.clear(); this.pulses.clear(); this.sound.clear();
    this.controller = 0;
    this.showCode = false;
    this.gate.endCode();
    this.set('off');
  }

  // ------------------------------------------------------------ the introduction server

  /** Each server counts its phones itself, and from 1 again after a restart: here every phone gets a number of its own. */
  private routes = new Map<number, { ws: WebSocket; to: number }>();
  private lastPhone = 0;
  /** Our own number for a phone: each introduction server counts its phones by itself, so theirs could clash. */
  private numberOf(ws: WebSocket, to: number) {
    for (const [id, r] of this.routes) if (r.ws === ws && r.to === to) return id;
    this.routes.set(++this.lastPhone, { ws, to });
    return this.lastPhone;
  }
  /** Sends a message to a phone through the introduction server it came from. */
  private tell(m: { to?: number; [k: string]: unknown }) {
    const r = this.routes.get(Number(m.to));
    if (r?.ws.readyState === WebSocket.OPEN) r.ws.send(JSON.stringify({ ...m, to: r.to }));
  }

  /** Where the backup server's address is kept. */
  private alsoFile() { return path.join(app.getPath('userData'), 'remote-server.json'); }
  /** the backup the main server told of last time, for when the main one is down at the start */
  private keptAlso(main: URL): URL | null {
    try { const k = JSON.parse(fs.readFileSync(this.alsoFile(), 'utf8')); return k.main === main.origin ? backupOf(k.also, main) : null; } catch { return null; }
  }
  /** The main server named a backup server: remembers it and connects to it too. */
  private toldAlso(run: string, call: string, key: string, also: unknown) {
    const main = this.doors[0].url, u = backupOf(also, main), was = this.doors[1];
    if (u?.origin === was?.url.origin) return;
    try { if (u) fs.writeFileSync(this.alsoFile(), JSON.stringify({ main: main.origin, also: u.origin })); else fs.rmSync(this.alsoFile(), { force: true }); } catch { /* it is told again next time */ }
    this.doors.length = 1;
    was?.ws?.terminate();
    if (!u) return;
    const d: Door = { url: u, ws: null, pause: 2000, state: 'connecting' };
    this.doors.push(d);
    this.join(run, call, d, key);
  }

  /**
   * Connects to an introduction server and stays connected; `run` tells an old connection that it is no longer
   * wanted.
   */
  private join(run: string, call: string, d: Door, key: string) {
    const here = () => this.running === run && this.doors.includes(d), which = () => (this.doors[0] === d ? 'the introduction server' : 'the backup server');
    if (!here()) return;
    const w = d.ws = new WebSocket(`${d.url.origin.replace(/^http/, 'ws')}/ws`, { maxPayload: 65536, handshakeTimeout: 10_000 });
    let heard = Date.now();
    const watch = setInterval(() => { if (Date.now() - heard > 70_000) w.terminate(); }, 5000);
    w.on('open', () => w.send(JSON.stringify({ station: key, call })));
    w.on('ping', () => { heard = Date.now(); });
    w.on('error', e => { if (here()) this.door(d, 'connecting', e.message); });
    w.on('close', () => {
      clearInterval(watch);
      for (const [id, r] of [...this.routes]) if (r.ws === w) { this.comes({ phone: id, gone: 1 }); this.routes.delete(id); }
      if (!here()) return;
      if (d.state === 'online') this.log(`${which()} went away`);
      if (d.state === 'online' || d.state === 'waiting') this.door(d, 'connecting');
      setTimeout(() => this.join(run, call, d, key), d.pause);
      d.pause = Math.min(d.pause * 2, 60_000);
    });
    w.on('message', raw => {
      heard = Date.now();
      let m: Partial<Hello> & { welcome?: 1; also?: unknown; waiting?: 1; no?: string };
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!here()) return;
      if (m.welcome) { d.pause = 2000; this.log(`on ${which()} as ${call}`); this.door(d, 'online'); if (d === this.doors[0]) this.toldAlso(run, call, key, m.also); }
      else if (m.waiting) { d.pause = 60_000; this.door(d, 'waiting'); }
      else if (m.no) { d.pause = 300_000; this.door(d, m.no === 'taken' ? 'taken' : 'error', m.no === 'taken' ? undefined : m.no === 'call' ? `${call} is not a callsign the server takes.` : 'The server has no room or had too many tries. It is tried again later.'); }
      else if (typeof m.phone === 'number') {
        const id = this.numberOf(w, m.phone);
        this.comes({ ...m, phone: id } as Hello);
        if (m.gone) this.routes.delete(id);
      }
    });
  }

  // ------------------------------------------------------------ who may come in

  /**
   * A message from a phone that is not let in yet, or its connection details. Password, code and backup code are
   * checked here.
   */
  private comes(m: Hello) {
    const id = m.phone, l = this.logins.get(id);
    if (m.gone) { if (l) { clearTimeout(l.timer); this.logins.delete(id); this.asksChanged(); } return; }
    if (m.sdp || m.cand) { if (this.let.has(id)) this.win?.webContents.send('remote:intro', m); return; }
    if (m.report) { if (this.let.has(id)) this.log(`${id}: ${m.report}`); return; }
    const name = deviceName(m.name);
    if (m.pass) { const dev = this.gate.byPass(m.pass); if (dev) this.admit(id, dev, name); else this.refuse(id, 'pass'); return; }
    if (m.proof === undefined && m.backup === undefined && this.gate.locked()) { this.refuse(id, 'locked'); return; }
    if (m.code) { if (this.gate.byCode(m.code)) { this.showCode = false; this.admitNew(id, name, 'with the code'); } else { this.gate.failed(); this.refuse(id, 'code'); } return; }
    if (m.login) {
      const p = remoteSecret().password;
      if (!p) { this.refuse(id, 'nopassword'); return; }
      const nonce = randomBytes(24).toString('hex');
      this.logins.set(id, { nonce, name, asked: false, timer: setTimeout(() => this.decide(id, 'no', 'nobody answered'), ASK_MS) });
      this.tell({ to: id, ask: { salt: p.salt, iterations: p.iterations, nonce } });
      return;
    }
    if (!l) return;
    if (m.proof !== undefined && !l.asked) {
      const p = remoteSecret().password, ok = !!p && !this.gate.locked() && proofOk(p, l.nonce, m.proof);
      l.nonce = randomBytes(24).toString('hex');       // each number is used once
      if (!ok) { this.gate.failed(); clearTimeout(l.timer); this.logins.delete(id); this.log(`${l.name}: wrong password`); this.refuse(id, this.gate.locked() ? 'locked' : 'password'); return; }
      l.asked = true;
      this.log(`${l.name}: right password, waiting to be allowed`);
      this.tell({ to: id, wait: 1, backup: this.gate.backupLeft() > 0 });
      this.asksChanged();
    } else if (m.backup !== undefined && l.asked) {
      if (!this.gate.locked() && this.gate.useBackup(m.backup)) this.decide(id, 'always', 'a backup code');
      else { this.gate.failed(); this.tell({ to: id, no: this.gate.locked() ? 'locked' : 'backup' }); this.decide(id, 'no', 'a wrong backup code'); }
    }
  }
  /** Tells a phone why it is not let in. */
  private refuse(id: number, why: string) { this.tell({ to: id, no: why }); }

  /** The answer to a phone that asks to come in. */
  private decide(id: number, ok: 'no' | 'once' | 'always', by: string) {
    const l = this.logins.get(id);
    if (!l) return;
    if (ok !== 'no' && !l.asked) return;
    clearTimeout(l.timer);
    this.logins.delete(id);
    this.log(`${l.name}: ${ok === 'no' ? 'not let in' : ok === 'once' ? 'let in this once' : 'let in'} (${by})`);
    if (ok === 'no') this.refuse(id, 'denied'); else if (ok === 'once') this.admit(id, '', l.name); else this.admitNew(id, l.name, by);
    this.asksChanged();
  }
  /** Lets a new device in and gives it a pass for next time. */
  private admitNew(id: number, name: string, how: string) { const d = this.gate.add(name); this.log(`new device: ${name} (${how})`); this.admit(id, d.id, name, d.pass); }
  /** Lets a phone in: from now on it may set up the direct connection. */
  private admit(id: number, dev: string, name: string, pass = '') {
    this.let.set(id, dev);
    this.log(`${id}: ${name}`);
    void this.ready.then(() => { if (!this.let.has(id) || !this.win) return; this.win.webContents.send('remote:new', id, this.stun()); this.tell({ to: id, ok: 1, pass }); });
    this.changed(this.status());
  }
  /** The station's window and the devices let in for good are asked; any of them may answer. */
  private asksChanged() {
    const s = this.status();
    this.changed(s);
    for (const id of this.linked) if (this.let.get(id)) this.push(id, JSON.stringify({ c: 'asks', list: s.asks }));
  }

  // ------------------------------------------------------------ the direct connections (held by a window that is not shown)

  /**
   * Opens the hidden window that holds the direct connections (renderer/remotelink.ts); a crashed one is opened
   * again.
   */
  private async open() {
    const w = this.win = new BrowserWindow({ show: false, webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'remote-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
    } });
    w.webContents.on('render-process-gone', () => {
      if (this.win !== w) return;
      this.log('the connection window ended, starting it again');
      for (const id of [...this.let.keys()]) this.linkState(id, 'closed');
      w.destroy();
      if (this.running) this.ready = this.open();
    });
    await w.loadFile(path.join(this.rendererDir, 'remote-link.html')).catch(() => { /* closed meanwhile */ });
  }
  /** The servers a direct connection asks for its internet address; tests set their own. */
  private stun() { return process.env.DIGISTATION_REMOTE_STUN !== undefined ? [process.env.DIGISTATION_REMOTE_STUN].filter(Boolean) : this.doors.map(d => `stun:${d.url.hostname}:3478`); }
  /** Sends text to one phone, compressed when it is long. `live` text may be dropped when the line is slow. */
  private push(id: number, text: string, live = false) {
    if (!this.win || this.win.isDestroyed()) return;
    const big = text.length > 1024;
    this.win.webContents.send('remote:send', { id, live, zip: big, data: big ? zlib.gzipSync(text) : Buffer.from(text) });
  }
  /** Ends a phone's connection. */
  private drop(id: number) { if (this.win && !this.win.isDestroyed()) this.win.webContents.send('remote:drop', id); this.linkState(id, 'closed'); }
  /** A direct connection's state changed; when it closed, control and sound end with it. */
  private linkState(id: number, s: string) {
    if (!this.let.has(id)) return;
    this.log(`${id}: ${s}`);
    if (s !== 'closed') return;
    this.linked.delete(id);
    this.pulses.delete(id);
    this.sound.delete(id);
    if (this.controller === id) this.control(id, false);
    this.let.delete(id);
    this.changed(this.status());
  }

  /** A message from a phone that is let in: hello, pulse, control, sound or an API request. */
  private heard(id: number, text: string) {
    if (!this.let.has(id)) return;
    let m: { c?: string; info?: unknown; on?: unknown; id?: unknown; ok?: unknown; w?: unknown; mic?: unknown; r?: unknown; s?: unknown } = {};
    try { m = JSON.parse(text); } catch { return; }
    if (m?.c === 'hello') {
      this.linked.add(id);
      this.pulses.set(id, new Pulse());
      this.log(`${id}: connected directly ${JSON.stringify(m.info)?.slice(0, 300)}`);
      this.push(id, JSON.stringify({ c: 'screens', ...screens(this.rendererDir, getSettings().theme) }));
      this.tellControl();
      this.asksChanged();
      return;
    }
    if (!this.linked.has(id)) return;
    const late = this.pulses.get(id)?.heard(m?.w, performance.now()) ?? Infinity;
    if (m?.c === 'beat') return;
    if (m?.c === 'stop') { if (this.controller === id) { this.log(`${id}: Stop TX`); this.halt(); } return; }
    if (m?.c === 'sound') { if (m.on === true) this.sound.set(id, m.mic === true); else this.sound.delete(id); return; }
    if (m?.c === 'mic') {
      // the phone's voice: only while its own Talk is on, and nothing that was held up on the way
      if (this.controller === id && this.sending.over && this.core.freedvStatus().talking && late <= TX_LOST_MS && whole(m.r, 8000, 48000) && typeof m.s === 'string' && m.s.length <= 20_000)
        this.core.micIn(fromMulaw(Buffer.from(m.s, 'base64')), m.r as number);
      return;
    }
    if (m?.c === 'control') { this.control(id, m.on === true); return; }
    if (m?.c === 'answer') { if (this.let.get(id) && (m.ok === 'no' || m.ok === 'once' || m.ok === 'always')) this.decide(Number(m.id), m.ok, this.nameOf(id)); return; }
    const c = this.cfg(), standing = { allowed: c.control, mine: this.controller === id, onAir: () => this.onAir(), transmit: c.transmit, late: late > TX_LOST_MS, busy: () => this.busy(), role: this.core.ft8TxState().role };
    void answer(text, (n, a) => { if (!LOOK_ONLY.has(n)) this.log(`${id}: ${text.slice(0, 120)}`); return this.transmit(id, n, a); }, this.rendererDir, standing,
      () => this.log(`${id}: refused ${text.slice(0, 80)}`)).then(r => { if (r) this.push(id, r); });
  }
  /** The device's name, for messages. */
  private nameOf(id: number) { const d = this.let.get(id); return this.gate.list().find(x => x.id === d)?.name ?? 'a device'; }

  // ------------------------------------------------------------ one device in control

  /** Whether the FT8 screen is transmitting or may start to by itself. */
  private ft8Air() { const t = this.core.ft8TxState(); return t.enabled || t.transmitting || t.tuning || t.autoCq || t.autoCall; }
  /** Whether a keyboard mode or digital voice is transmitting. */
  private overAir() { const k = this.core.rttyStatus(); return k.transmitting || k.queued > 0 || this.core.freedvStatus().talking; }
  /** Either of the two. */
  private onAir() { return this.ft8Air() || this.overAir(); }
  /** on the air, or ready to, by the station's own doing (Tune always is) */
  private busy() { return (this.ft8Air() && !this.sending.ft8) || (this.overAir() && !this.sending.over) || this.core.ft8TxState().tuning; }
  /** For the phone's display: on the air, ready to go, or neither. */
  private airNow() {
    const t = this.core.ft8TxState(), k = this.core.rttyStatus();
    return t.transmitting || t.tuning || k.transmitting || this.core.freedvStatus().talking ? 'on' : t.enabled || t.autoCq || t.autoCall || k.queued > 0 ? 'ready' : '';
  }
  /** the voice screen receives ('rx') or sends ('talk'): phones offer Sound then */
  private voice() { const v = this.core.freedvStatus(); return v.talking ? 'talk' : v.running ? 'rx' : ''; }

  // ------------------------------------------------------------ transmitting, for as long as the phone is there

  /** A phone's request to transmit; it was checked already that this phone is in control and may. */
  private async transmit(id: number, m: string, a: unknown[]): Promise<unknown> {
    if (m === 'ft8Tx') {
      const c = a[0] as Ft8TxCommand;
      if (c.a === 'halt') return this.halt();
      if (!startsNothing(c as unknown as Record<string, unknown>)) this.mine('ft8');
      this.asked = true;
      try { return this.core.ft8Tx(c); } finally { this.asked = false; }
    }
    if (m === 'sstvPart') {
      if (a[0] === 0) this.picture = [];
      if (a[0] !== this.picture.length) throw new Error('The picture did not arrive whole. Send it again.');
      this.picture.push(a[1] as string);
      return null;
    }
    if (m === 'rttySendPicture') { const p = this.picture.join(''); this.picture = []; this.mine('over'); return this.core.rttySendPicture(p, a[1] as string); }
    if (m === 'freedvTalk' && a[0] === true) {
      if (!this.sound.get(id)) throw new Error(NO_SOUND);
      this.mine('over');
      return this.core.freedvTalk(true, true);
    }
    if (m === 'rttySend' || m === 'rttyRx') this.mine('over');
    return this.web.call(m, a);
  }
  /**
   * A phone started this transmission: from now on it must be heard from, or transmitting stops. Safety: do not
   * weaken.
   */
  private mine(what: 'ft8' | 'over') {
    this.sending[what] = true;
    this.watch ??= setInterval(() => {
      if (this.pulses.get(this.controller)?.lost(performance.now()) ?? true) this.lost();
      else if (this.sending.over && !this.overAir()) this.release('over');
    }, 200);
  }
  /** That transmission is over. */
  private release(what: 'ft8' | 'over') {
    this.sending[what] = false;
    if (!this.sending.ft8 && !this.sending.over) this.done();
  }
  /** Nothing of a phone's is on the air any more: stops watching. */
  private done() {
    this.sending = { ft8: false, over: false };
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
  }
  /** Halt TX from a phone. Always allowed. */
  private halt() {
    this.done();
    return this.core.holdTx();
  }
  /** Stop what the phone started (not what the station does itself), and see to it that nothing goes on without it. */
  private quiet(why: string) {
    const { ft8, over } = this.sending;
    if (!ft8 && !over) return;
    const on = (ft8 && this.ft8Air()) || (over && this.overAir());
    this.done();
    this.core.holdTx(ft8, over);
    if (!on) return;
    this.log(why);
    this.core.emit('ft8', { type: 'notice', text: why, level: 'error' });
  }
  /** Nothing heard from the phone: stop, and it has to tap Control again, so that nothing still on its way starts it again. */
  private lost() {
    const id = this.controller;
    this.quiet('Nothing heard from the phone for 2 seconds: transmitting stopped.');
    if (id) this.control(id, false);
  }
  /** Tells every phone who is in control and whether we are on the air. */
  private tellControl() {
    const air = this.airNow(), voice = this.voice();
    this.air = air + voice;
    for (const id of this.linked) this.push(id, JSON.stringify({ c: 'control', allowed: this.cfg().control, mine: this.controller === id, taken: !!this.controller && this.controller !== id, transmit: this.cfg().transmit, air, voice }));
  }
  /** Gives control to a phone or takes it back. One at a time; transmitting stops when it is given back. */
  private control(id: number, on: boolean) {
    if (on ? this.controller || !this.cfg().control : this.controller !== id) { this.tellControl(); return; }
    if (!on) this.quiet('The phone in control left or gave control back: transmitting stopped.');
    this.controller = on ? id : 0;
    this.log(`${id}: ${on ? 'in control' : 'gave control back'}`);
    this.core.emit('ft8', { type: 'notice', text: on ? `${this.nameOf(id)} took control: it can change the frequency and the mode${this.cfg().transmit ? ', and transmit' : ''}.` : 'The phone gave control back.', level: 'info' });
    this.tellControl();
    this.changed(this.status());
  }
}
