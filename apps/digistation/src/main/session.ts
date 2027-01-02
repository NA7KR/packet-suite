/**
 * File Name session.ts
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
 * Part of : Main process – Packet and terminal
 * Purpose : One terminal tab: connection, login, text, 7PLUS, YAPP and log file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Profile, SessionEvent, Settings } from '../shared/types';
import { AgwTransport, SerialTransport, TelnetTransport, Transport } from './transports';
import { SevenPlusStream, SevenPlusStore, PartEvent, ProgressEvent } from './collector';
import { decodeBytes, encodeBytes } from '../shared/codepage';
import { encode7plus } from './sevenplus';
import { parsePartList, partListText } from '../shared/partlist';
import { Js8Transport } from './js8api';
import { HfLinkTransport } from './hflinks';
import { KissTransport } from './kiss';
import { YappReceiver, YappSender, YappProgress } from './yapp';
import { dirs } from './settings';

const EOL = { CR: '\r', CRLF: '\r\n', LF: '\n' } as const;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** One terminal tab: a transport (whatever the kind of connection), 7PLUS and YAPP on its data, login and log file. */
export class Session {
  private transport: Transport | null = null;
  private stream = new SevenPlusStream();
  private idle: NodeJS.Timeout | null = null;
  private tail = '';
  private login = { user: false, pass: false };
  private log: fs.WriteStream | null = null;
  private sending = false;
  private cancelSend = false;
  /** a 7PLUS file is on its way, also while it waits between parts */
  private sending7plus = false;
  /** ends the wait for Continue: true goes on, false stops */
  private endPause: ((goOn: boolean) => void) | null = null;
  connected = false;
  /** the mini BBS takes the incoming bytes while it runs a command (not shown on screen) */
  tap: ((d: Buffer) => void) | null = null;
  /** when data last came in */
  lastRx = 0;
  /** the first few kB after connecting: the BBS's SID ([FBBNG-…]) is in here */
  private greeting = '';
  /** YAPP file transfer in progress (it takes the incoming bytes through `tap`) */
  private yappRx: YappReceiver | null = null;
  private yappTx: YappSender | null = null;
  /** the last chunk ended in ENQ: a YAPP send-init may be split across two chunks */
  private enqPending = false;

  /** `secret` gives the password when it is needed, so it is not kept here. */
  constructor(
    readonly id: string,
    readonly profile: Profile,
    private settings: () => Settings,
    private store: SevenPlusStore,
    private emit: (e: SessionEvent) => void,
    private secret: () => string | undefined,
    private logDir: () => string,
  ) {
    this.stream.on('text', (t: string) => this.onText(t));
    this.stream.on('start', (h: PartEvent['header']) =>
      this.sys(`⇣ 7PLUS ${h.hdrName} part ${h.part} of ${h.parts} coming in…`));
    this.stream.on('progress', (p: ProgressEvent) => this.store.progress(p));
    this.stream.on('part', (p: PartEvent) => {
      const [t] = this.store.addPartText(p.text);
      if (!t) { this.sys('7PLUS part could not be read.', 'warn'); return; }
      const msg = t.repeat
        ? `7PLUS ${t.name} part ${p.header.part}: already decoded earlier, ignored`
        : t.state === 'decoded'
        ? `✔ 7PLUS decoded ${t.name} (${t.message}) → ${t.savedPath}`
        : t.state === 'error'
          ? `7PLUS ${t.name}: ${t.message}`
          : `7PLUS ${t.name}: part ${p.header.part} stored, have ${t.have.length} of ${t.parts}`;
      this.emit({ id: this.id, type: 'sevenplus', text: msg, state: t.state });
      this.writeLog(`*** ${msg}\n`);
    });
    this.stream.on('correction', (text: string) => {
      const t = this.store.addCorrectionText(text);
      const msg = !t
        ? '7PLUS correction file could not be read.'
        : t.state === 'decoded'
          ? `✔ 7PLUS correction applied: ${t.name} decoded (${t.message}) → ${t.savedPath}`
          : `7PLUS correction for ${t.name} stored: ${t.message}`;
      this.emit({ id: this.id, type: 'sevenplus', text: msg, state: t?.state ?? 'error' });
      this.writeLog(`*** ${msg}\n`);
    });
  }

  /** A line for the user in the terminal. */
  notice(text: string, level: 'info' | 'warn' | 'error' = 'info') { this.sys(text, level); }

  /** Shows a system line and logs it. */
  private sys(text: string, level: 'info' | 'warn' | 'error' = 'info') {
    this.emit({ id: this.id, type: 'system', text, level });
    this.writeLog(`*** ${text}\n`);
  }

  /** Adds to the session's log file, if that is on. A disk error must not break the connection. */
  private writeLog(text: string) {
    if (!this.settings().logSessions) return;
    try {
      if (!this.log) {
        fs.mkdirSync(this.logDir(), { recursive: true });
        const n = new Date();
        const day = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
        const safe = this.profile.name.replace(/[^\w.-]+/g, '_');
        this.log = fs.createWriteStream(path.join(this.logDir(), `${day} ${safe}.log`), { flags: 'a' });
      }
      this.log.write(text);
    } catch { /* logging is best effort */ }
  }

  /** keeps the first bytes of a UTF-8 letter until the rest comes */
  private utf8 = new StringDecoder('utf8');
  /** the start of a colour code whose end has not come yet */
  private escape = '';

  /**
   * Bytes to text for the terminal, without colour codes and control characters. A letter or colour code cut in two
   * between packets waits for its other half.
   */
  private decodeText(latin1: string) {
    let t = this.escape + (this.profile.charset === 'utf8' ? this.utf8.write(Buffer.from(latin1, 'latin1')) : decodeBytes(latin1, this.profile.charset));
    this.escape = /\x1b(\[[0-9;?]{0,30})?$/.exec(t)?.[0] ?? '';
    if (this.escape) t = t.slice(0, -this.escape.length);
    return t
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
      .replace(/[\x00-\x06\x08\x0b-\x1f\x7f]/g, '');
  }

  /** Text that is not 7PLUS: shown, logged, and looked through for login prompts. */
  private onText(latin1: string) {
    const text = this.decodeText(latin1);
    if (!text) return;
    this.emit({ id: this.id, type: 'data', text });
    this.writeLog(text);
    this.recent = (this.recent + text).slice(-200);
    if (this.greeting.length < 4000) this.greeting += text;
    this.autoLogin(text);
  }

  /** The first text of the connection; a BBS says there what it is. */
  greetingText() { return this.greeting; }
  /** The last 200 characters, to look for a prompt. */
  tailText() { return this.recent; }

  /** A command from the mini BBS: sent without echo; the screen shows a short note instead. */
  writeCmd(line: string) {
    this.writeRaw(line + EOL[this.profile.eol]);
    this.recent = '';
  }

  /** Lines of a mail message, sent without echo and no faster than the link takes them. False if the link was lost. */
  async writeLines(lines: string[]): Promise<boolean> {
    const delay = this.profile.lineDelayMs ?? (this.profile.kind === 'serial' ? 60 : 0);
    for (const l of lines) {
      if (!this.connected || !this.transport) return false;
      this.writeCmd(l);
      while (this.transport && this.connected && this.transport.queued() > 2048) await sleep(150);
      if (delay) await sleep(delay);
    }
    return this.connected;
  }

  /** Last bit of what the remote sent; used to spot a password prompt. */
  private recent = '';

  /** Whether the other side is asking for a password: then what is typed is not shown or logged. */
  private atPasswordPrompt() {
    return /pass(word|wd)?\s*[:>?]\s*$/i.test(this.recent);
  }

  /** Answers a telnet login: call or user name, then the password, each once. */
  private autoLogin(text: string) {
    const p = this.profile;
    if (p.kind !== 'telnet' || !p.loginUser) return;
    this.tail = (this.tail + text).slice(-200);
    if (!this.login.user && /(user(name)?|call(sign)?|login)\s*[:>]\s*$/i.test(this.tail)) {
      this.login.user = true;
      this.tail = '';
      this.writeRaw(p.loginUser + EOL[p.eol]);
      this.emit({ id: this.id, type: 'echo', text: p.loginUser + '\n' });
    } else if (this.login.user && !this.login.pass && /pass(word)?\s*[:>]\s*$/i.test(this.tail)) {
      this.login.pass = true;
      this.tail = '';
      const s = this.secret();
      if (s) {
        this.writeRaw(s + EOL[p.eol]);
        this.emit({ id: this.id, type: 'echo', text: '••••••\n' });
      }
    }
  }

  /**
   * Connects: makes the transport for this kind of connection and ties its events to the terminal. Also used to
   * reconnect.
   */
  start() {
    const p = this.profile;
    const s = this.settings();
    this.endPause?.(false);
    if (this.transport) {
      const old = this.transport;
      old.removeAllListeners();
      old.on('error', () => {});
      old.close();
      this.transport = null;
    }
    this.login = { user: false, pass: false };
    this.greeting = '';
    this.utf8 = new StringDecoder('utf8');
    this.escape = '';
    this.tap = null;
    this.stream.enabled = s.auto7plus;
    let t: Transport;
    switch (p.kind) {
      case 'telnet':
        t = new TelnetTransport(p.host || '127.0.0.1', p.port || 23);
        break;
      case 'serial':
        t = new SerialTransport(p.serialPath || '', p.baud || 9600, !!p.rtscts);
        break;
      case 'kiss':
        if (!s.mycall) {
          this.sys('Set your callsign in Settings before connecting over KISS.', 'error');
          this.emit({ id: this.id, type: 'state', state: 'closed' });
          return;
        }
        t = this.kissTransport(false);
        break;
      case 'ardop':
      case 'vara':
        if (!s.mycall) {
          this.sys(`Set your callsign in Settings before connecting over ${p.kind === 'ardop' ? 'ARDOP' : 'VARA'}.`, 'error');
          this.emit({ id: this.id, type: 'state', state: 'closed' });
          return;
        }
        t = new HfLinkTransport({
          modem: p.kind, host: p.host || '127.0.0.1', port: p.port || (p.kind === 'ardop' ? 8515 : 8300), mycall: s.mycall,
          target: (p.target || '').toUpperCase(), via: (p.via || '').split(/[\s,]+/).filter(Boolean), bandwidth: p.hfBandwidth,
        });
        break;
      case 'js8':
        t = new Js8Transport(p.host || '127.0.0.1', p.port || 2442);
        break;
      case 'aprs':
        if (!s.mycall) {
          this.sys('Set your callsign in Settings before using APRS.', 'error');
          this.emit({ id: this.id, type: 'state', state: 'closed' });
          return;
        }
        t = this.kissTransport(true, true);
        break;
      case 'monitor':
        if (p.monitorVia === 'kiss') { t = this.kissTransport(true); break; }
      // falls through: monitor over AGW
      case 'agw':
        if (p.kind === 'agw' && !s.mycall) {
          this.sys('Set your callsign in Settings before connecting over AGW.', 'error');
          this.emit({ id: this.id, type: 'state', state: 'closed' });
          return;
        }
        t = new AgwTransport({
          host: p.host || '127.0.0.1', port: p.port || 8000, mycall: s.mycall,
          radioPort: p.radioPort ?? 0, target: p.kind === 'agw' ? (p.target || '').toUpperCase() : undefined,
          via: (p.via || '').split(/[\s,]+/).filter(Boolean), monitor: p.kind === 'monitor',
        });
        break;
      default:
        // a DX cluster opens in its own window (clusterwin.ts), never as a session
        this.sys('This connection opens in its own window.', 'error');
        this.emit({ id: this.id, type: 'state', state: 'closed' });
        return;
    }
    this.transport = t;
    this.emit({ id: this.id, type: 'state', state: 'connecting' });
    // A replaced transport (reconnect) can still fire events — its socket ends a few seconds after close(). Ignore
    // anything from a transport that is no longer the current one, so a stale 'close' can't tear down the new link.
    t.on('system', (m: string) => { if (this.transport === t) this.sys(m); });
    t.on('open', () => { if (this.transport !== t) return; this.connected = true; this.emit({ id: this.id, type: 'state', state: 'connected' }); });
    t.on('data', (d: Buffer) => {
      if (this.transport !== t) return;
      this.lastRx = Date.now();
      if (this.tap) { this.tap(d); return; }
      if (this.yappAllowed()) {
        // YAPP send-init (ENQ 01) from the other side: a file is coming (FBB: YD)
        if (this.enqPending) { d = Buffer.concat([Buffer.from([0x05]), d]); this.enqPending = false; }
        let i = -1;
        for (let k = 0; k + 1 < d.length; k++) if (d[k] === 0x05 && d[k + 1] === 0x01) { i = k; break; }
        if (i >= 0) {
          if (i) this.stream.push(d.subarray(0, i));
          this.startYappReceive(d.subarray(i + 2));
          return;
        }
        if (d.length && d[d.length - 1] === 0x05) { this.enqPending = true; d = d.subarray(0, -1); }
      }
      this.stream.push(d);
      if (this.idle) clearTimeout(this.idle);
      this.idle = setTimeout(() => this.stream.flush(), 400);
    });
    t.on('close', () => {
      if (this.transport !== t) return;
      this.yappRx?.cancel('link lost', false);
      this.yappTx?.cancel('link lost');
      this.stream.flush();
      this.connected = false;
      this.cancelSend = true;
      this.transport = null;
      this.endPause?.(false);
      this.sys('Connection closed.');
      this.emit({ id: this.id, type: 'state', state: 'closed' });
    });
    t.open();
  }

  /** The KISS connection for a link, a monitor or APRS. */
  private kissTransport(monitor: boolean, aprs = false): Transport {
    const p = this.profile;
    return new KissTransport({
      link: p.kissLink ?? 'tcp', speed: p.packetSpeed ?? '1200', txDelayMs: p.txDelayMs, fec: p.packetFec ?? 'none',
      host: p.host || '127.0.0.1', port: p.port || 8001,
      serialPath: p.serialPath, baud: p.baud || 9600, init: p.kissInit,
      kissPort: p.kissPort ?? 0,
      mycall: this.settings().mycall || 'N0CALL',
      target: monitor ? undefined : p.target,
      via: (p.via || '').split(/[\s,]+/).filter(Boolean),
      paclen: p.paclen, window: p.maxframe, monitor,
      aprs: aprs ? { lat: p.aprsLat, lon: p.aprsLon, symbol: p.aprsSymbol, comment: p.aprsComment, beaconMin: p.aprsBeaconMin, path: p.aprsPath } : undefined,
    });
  }

  /** Sends text in the connection's character set. */
  private writeRaw(text: string) {
    this.transport?.write(Buffer.from(encodeBytes(text, this.profile.charset), 'latin1'));
  }

  /** Sends what the user typed, line by line. Refused while the mini BBS uses the connection. */
  send(text: string) {
    if (!this.transport) { this.sys('Not connected — press Reconnect.', 'warn'); return; }
    if (this.tap) { this.sys('The mail list is working on this connection — wait a moment, or press Stop in Mail.', 'warn'); return; }
    const eol = EOL[this.profile.eol];
    const lines = text.split(/\r\n|\r|\n/);
    this.writeRaw(lines.join(eol) + eol);
    // Never show or log what's typed at a password prompt.
    const shown = this.atPasswordPrompt() ? ['••••••'] : lines;
    this.recent = '';
    this.emit({ id: this.id, type: 'echo', text: shown.join('\n') + '\n' });
    this.writeLog(shown.map(l => '> ' + l).join('\n') + '\n');
  }

  /** Send long text line by line, keeping the link's queue short so Disconnect stays responsive. */
  async sendBulk(lines: string[], label: string, latin1 = true) {
    if (!this.transport) { this.sys('Not connected.', 'warn'); return; }
    if (this.sending) { this.sys('Already sending, wait for it to finish.', 'warn'); return; }
    this.sending = true;
    this.cancelSend = false;
    const eol = EOL[this.profile.eol];
    const delay = this.profile.lineDelayMs ?? (this.profile.kind === 'serial' ? 60 : 0);
    try {
      for (let i = 0; i < lines.length; i++) {
        if (this.cancelSend || !this.transport) {
          this.sys(`Sending ${label} stopped.`, 'warn');
          this.emit({ id: this.id, type: 'paused', on: false, label });   // takes the bar with Stop away
          return;
        }
        const buf = Buffer.from(latin1 ? lines[i] + eol : encodeBytes(lines[i] + eol, this.profile.charset), 'latin1');
        this.transport.write(buf);
        while (this.transport && this.transport.queued() > 2048 && !this.cancelSend) await sleep(150);
        if (delay) await sleep(delay);
        if (i % 10 === 0 || i === lines.length - 1) this.emit({ id: this.id, type: 'sending', done: i + 1, total: lines.length, label });
      }
    } finally {
      this.sending = false;
    }
  }

  /** Cancels a file transfer in either direction. */
  stopSending() {
    this.cancelSend = true;
    this.endPause?.(false);
    this.yappRx?.cancel();
    this.yappTx?.cancel();
  }

  /** Goes on with a 7PLUS file that waits after some parts; not while mail or YAPP uses the connection. */
  continueSending() {
    if (!this.endPause) return;
    if (this.tap || this.sending) { this.sys('Busy with another transfer on this connection — wait for it to finish.', 'warn'); return; }
    this.endPause(true);
  }

  /** Waits for Continue (true), or for Stop or the end of the link (false). The user can type meanwhile. */
  private async pause(label: string): Promise<boolean> {
    this.emit({ id: this.id, type: 'paused', on: true, label });
    const goOn = await new Promise<boolean>(r => { this.endPause = r; });
    this.endPause = null;
    this.emit({ id: this.id, type: 'paused', on: false, label });
    return goOn;
  }

  // ------------------------------------------------------------ YAPP

  /** Whether a YAPP start in the data may begin a transfer. */
  private yappAllowed() {
    return !['monitor', 'aprs', 'js8'].includes(this.profile.kind) && this.settings().yappAuto !== false && !this.yappRx && !this.yappTx;
  }

  /** Tells the terminal how far a transfer is. */
  private yappEvent(dir: 'rx' | 'tx', p: YappProgress, state: 'active' | 'done' | 'error') {
    this.emit({ id: this.id, type: 'yapp', dir, name: p.name, done: p.done, total: p.total, state });
  }

  /** The other side starts a YAPP transfer: from here on the data goes to the receiver, not to the terminal. */
  private startYappReceive(rest: Buffer) {
    this.stream.flush();
    if (this.idle) clearTimeout(this.idle);
    let last: YappProgress = { name: '', done: 0, total: 0 };
    const rx = new YappReceiver(dirs.downloads(), {
      write: b => this.transport?.write(b),
      progress: p => { last = p; this.yappEvent('rx', p, 'active'); },
      done: r => {
        this.yappRx = null; this.tap = null;
        this.yappEvent('rx', last, 'done');
        this.sys(`✔ YAPP received ${r.name} (${r.size.toLocaleString()} bytes${r.checksums ? ', checksums OK' : ''}) → ${r.path}`);
        this.emit({ id: this.id, type: 'sevenplus', text: `YAPP ${path.basename(r.path)} saved in Downloads`, state: 'decoded' });
      },
      failed: why => {
        this.yappRx = null; this.tap = null;
        this.yappEvent('rx', last, 'error');
        this.sys(`YAPP receive stopped: ${why}`, 'warn');
      },
    });
    this.yappRx = rx;
    this.tap = d => rx.feed(d);
    this.sys('⇣ YAPP: a file is coming in…');
    if (rest.length) rx.feed(rest);
  }

  /** Send a file with YAPP. Start the upload on the other side first (FBB: YU). */
  async sendYapp(filePath: string) {
    if (!this.transport) { this.sys('Not connected.', 'warn'); return; }
    if (['monitor', 'aprs', 'js8'].includes(this.profile.kind)) return;
    if (this.tap || this.sending || this.sending7plus) { this.sys('Busy with another transfer on this connection — wait for it to finish.', 'warn'); return; }
    const data = fs.readFileSync(filePath);
    const name = path.basename(filePath);
    const tx = new YappSender({
      write: b => this.transport?.write(b),
      queued: () => this.transport?.queued() ?? 0,
      text: b => { this.stream.push(b); this.stream.flush(); },
      progress: p => this.yappEvent('tx', p, 'active'),
    });
    this.yappTx = tx;
    this.sending = true;
    this.tap = d => tx.feed(d);
    this.sys(`⇡ YAPP: sending ${name} (${data.length.toLocaleString()} bytes)…`);
    try {
      const err = await tx.send(name, data, fs.statSync(filePath).mtime);
      this.yappEvent('tx', { name, done: err ? 0 : data.length, total: data.length }, err ? 'error' : 'done');
      if (err) this.sys(`YAPP send of ${name} stopped: ${err}`, 'warn');
      else this.sys(`✔ YAPP sent ${name}.`);
    } finally {
      this.yappTx = null;
      this.sending = false;
      if (this.tap) this.tap = null;
    }
  }

  /**
   * Encodes a file and sends its parts, or only the ones in `parts`, with a head and foot line around each if wanted.
   * With `pauseEvery` it waits for Continue after that many: some BBSs take only a few messages at a time.
   * The files in `more` follow, all their parts; after a stop none of them is begun.
   */
  async send7plus(filePath: string, opts: { head?: string; foot?: string; linesPerPart?: number; parts?: string; pauseEvery?: number; more?: string[] } = {}) {
    if (!this.transport) { this.sys('Not connected.', 'warn'); return; }
    if (this.sending || this.sending7plus) { this.sys('Already sending, wait for it to finish.', 'warn'); return; }
    this.sending7plus = true;
    const files = [filePath, ...(opts.more ?? [])];
    try {
      for (let i = 0; i < files.length; i++) {
        // the count of parts sent begins again with each file, so the wait between two files is made here
        if (i && opts.pauseEvery && !(await this.pause(`${i} of ${files.length} files sent, next ${path.basename(files[i])}`))) { this.unsent(files.slice(i)); return; }
        if (!(await this.sendParts(files[i], files.length > 1 ? { ...opts, parts: '' } : opts))) { this.unsent(files.slice(i + 1)); return; }
      }
    } finally { this.sending7plus = false; }
  }

  /** Says which files of several were not begun. */
  private unsent(files: string[]) {
    if (files.length) this.sys(`Not sent at all: ${files.map(f => path.basename(f)).join(', ')}. They are in ${path.dirname(files[0])}.`, 'warn');
  }

  /** The work of send7plus for one file: false when it was stopped. */
  private async sendParts(filePath: string, opts: { head?: string; foot?: string; linesPerPart?: number; parts?: string; pauseEvery?: number }): Promise<boolean> {
    const s = this.settings();
    const data = fs.readFileSync(filePath);
    const stat = fs.statSync(filePath);
    const enc = encode7plus(path.basename(filePath), data, opts.linesPerPart ?? s.linesPerPart, stat.mtime);
    const name = path.basename(filePath);
    const total = enc.parts.length;
    const todo = parsePartList(String(opts.parts ?? ''), total);
    const every = Math.max(0, Math.floor(Number(opts.pauseEvery) || 0));
    const some = todo.length < total;
    /** Says what still has to go, so that the user can send the rest later. */
    const stopped = (left: number[]) => this.sys(`${name}: stopped. Not sent: part${left.length > 1 ? 's' : ''} ${partListText(left)} of ${total}. `
      + `To send the rest later, choose the same file and the same lines per part (${opts.linesPerPart ?? s.linesPerPart}), and put ${partListText(left)} in Send parts.`, 'warn');
    this.sys(`⇡ Sending ${name} as 7PLUS: ${some ? `part${todo.length > 1 ? 's' : ''} ${partListText(todo)} of ${total}` : `${total} part${total > 1 ? 's' : ''}`}.`);
    for (let n = 0; n < todo.length; n++) {
      const part = enc.parts[todo[n] - 1];
      if (every && n && n % every === 0) {
        const next = todo.slice(n, n + every);
        const label = `${name}: ${n} of ${todo.length} parts sent, next ${partListText(next)}`;
        this.sys(`${label}. Press Continue when the BBS is ready.`);
        if (!(await this.pause(label))) { stopped(todo.slice(n)); return false; }
      }
      const vars: Record<string, string> = {
        O: name, N: part.fileName.toUpperCase(), P: String(part.part), Q: String(part.parts), C: s.mycall,
      };
      const fill = (tpl: string) => tpl ? tpl.replace(/%([ONPQC%])/g, (_, k) => (k === '%' ? '%' : vars[k])).split(/\r\n|\r|\n/) : [];
      const head = fill(opts.head ?? s.sevenPlusHead);
      const foot = fill(opts.foot ?? s.sevenPlusFoot);
      if (head.length && head[head.length - 1] === '') head.pop();
      if (foot.length && foot[foot.length - 1] === '') foot.pop();
      await this.sendBulk([...head, ...part.lines, ...foot], `${name} part ${part.part}/${part.parts}`);
      if (this.cancelSend || !this.transport) { stopped(todo.slice(n)); return false; }
    }
    this.sys(some ? `✔ ${name}: part${todo.length > 1 ? 's' : ''} ${partListText(todo)} of ${total} sent.` : `✔ ${name} sent.`);
    return true;
  }

  /** Send a text file (a 7PLUS .err or .cor) as one message, line by line. */
  async sendTextFile(filePath: string, head: string, foot: string) {
    if (this.sending7plus) { this.sys('Already sending, wait for it to finish.', 'warn'); return; }
    const name = path.basename(filePath);
    const vars: Record<string, string> = { O: name, N: name.toUpperCase(), P: '1', Q: '1', C: this.settings().mycall };
    const fill = (tpl: string) => tpl ? tpl.replace(/%([ONPQC%])/g, (_, k) => (k === '%' ? '%' : vars[k])).split(/\r\n|\r|\n/) : [];
    const body = fs.readFileSync(filePath).toString('latin1').split(/\r\n|\r|\n/);
    while (body.length && body[body.length - 1] === '') body.pop();
    const head2 = fill(head), foot2 = fill(foot);
    if (head2.at(-1) === '') head2.pop();
    if (foot2.at(-1) === '') foot2.pop();
    this.sys(`⇡ Sending ${name}.`);
    await this.sendBulk([...head2, ...body, ...foot2], name);
    if (!this.cancelSend && this.transport) this.sys(`✔ ${name} sent.`);
  }

  /** Closes the connection; the tab stays. */
  close() {
    this.cancelSend = true;
    this.endPause?.(false);
    if (this.transport) this.transport.close();
    else this.emit({ id: this.id, type: 'state', state: 'closed' });
  }

  /** Closes the connection and the log file, for good. */
  dispose() {
    this.close();
    this.log?.end();
    this.log = null;
  }
}
