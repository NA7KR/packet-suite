/**
 * File Name rig.ts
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
 * Part of : Main process – Radio
 * Purpose : Radio control: Ham Radio Deluxe, Hamlib, radio sharing or VOX.
 *
 * Rig control for transmitting, the way WSJT-X offers it:
 *
 *   HRD     Ham Radio Deluxe's rig control over TCP (default port 7809),
 *           v5 binary framing, same commands WSJT-X's HRD driver sends.
 *   Hamlib  a rigctld daemon (one this app starts for your radio model and
 *           serial port, or one already running), text protocol.
 *   VOX     no CAT: the radio keys itself from the transmit audio.
 */
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { spawn, ChildProcess, execFile } from 'node:child_process';
import fs from 'node:fs';
import type { RigSettings } from '../shared/types';

/** Radio modes a spot can ask for (DATA = USB-D / PKTUSB, for FT8 and other sound-card modes). */
export type RadioMode = 'CW' | 'USB' | 'LSB' | 'DATA' | 'RTTY' | 'FM' | 'AM';

/**
 * What every kind of radio control offers. Transmitters use only this, so a new kind needs no change elsewhere but
 * makeRig. 'close' means the link was lost.
 */
export interface Rig extends EventEmitter {
  readonly kind: string;
  open(): Promise<void>;
  close(): void;
  getFreq(): Promise<number | null>;
  setFreq(hz: number): Promise<void>;
  /** USB / data-USB for FT8 */
  setDataMode(): Promise<void>;
  /** best match the radio offers; a radio without the mode is left as it is */
  setMode(m: RadioMode): Promise<void>;
  ptt(on: boolean): Promise<void>;
  /** optional: the radio's own split — put the TX VFO on this frequency and mode, or null to turn split off. Rigs without it fall back to a VFO shift. */
  setSplit?(txHz: number | null, mode?: RadioMode): Promise<void>;
}

/**
 * Put the radio on a mode and a frequency, the mode first: many radios move the dial when the mode changes (an FTDX10
 * 700 Hz between USB and DATA, 1400 Hz between USB and LSB), so the frequency is set after it.
 */
export async function tuneRig(rig: Rig, hz: number, mode?: RadioMode): Promise<void> {
  // a mode the radio refuses must not keep it off the band: the frequency is set either way
  const modeErr = mode ? await rig.setMode(mode).then(() => null, (e: Error) => e) : null;
  await rig.setFreq(hz);
  if (modeErr) throw new Error(`The radio is on the frequency, but its mode was not changed to ${mode}: ${modeErr.message}`);
}

/** Change only the mode: the dial is put back where it was, for the radios that move it. */
export async function modeKeepDial(rig: Rig, mode: RadioMode): Promise<void> {
  const hz = await rig.getFreq().catch(() => null);
  await rig.setMode(mode);
  if (hz) await rig.setFreq(hz);
}

/** HRD mode drop-down entries for each mode, best first. */
const HRD_MODES: Record<RadioMode, RegExp[]> = {
  DATA: [/^(PKTUSB|USB-D|DATA-U|USB\(D\)|D-USB|USB-DATA)$/i, /^(USB\(N\)|USB)$/i],
  USB: [/^(USB|USB\(N\))$/i],
  LSB: [/^(LSB|LSB\(N\))$/i],
  CW: [/^(CW|CW-U|CW\(U\)|CW-USB|CWU)$/i, /^CW/i],
  RTTY: [/^(RTTY|RTTY-L|FSK|RTTY\(L\))$/i, /^(PKTUSB|USB-D|DATA-U|USB\(D\)|D-USB)$/i],
  FM: [/^(FM|FM-N|NFM|FM\(N\))$/i, /^FM/i],
  AM: [/^(AM|AM-N|AM\(N\))$/i, /^AM/i],
};
/** Hamlib mode names for each mode, best first. */
export const HAMLIB_MODES: Record<RadioMode, string[]> = {
  DATA: ['PKTUSB', 'USB'], USB: ['USB'], LSB: ['LSB'], CW: ['CW'], RTTY: ['RTTY', 'PKTUSB'], FM: ['FM'], AM: ['AM'],
};

/** Serialises request/response exchanges on one socket. */
class Queue {
  private chain: Promise<unknown> = Promise.resolve();
  /** Runs jobs one after another; a job that fails does not stop the next. */
  run<T>(f: () => Promise<T>): Promise<T> {
    const p = this.chain.then(f, f);
    this.chain = p.catch(() => undefined);
    return p;
  }
}

/** A TCP connection, or an error after `timeoutMs`. */
export function connect(host: string, port: number, timeoutMs = 4000): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    const t = setTimeout(() => { s.destroy(); reject(new Error(`No answer from ${host}:${port}`)); }, timeoutMs);
    s.once('connect', () => { clearTimeout(t); s.setNoDelay(true); resolve(s); });
    s.once('error', e => { clearTimeout(t); reject(e); });
  });
}

// ---------------------------------------------------------------- HRD

const HRD_MAGIC1 = 0x1234abcd, HRD_MAGIC2 = 0xabcd1234;

/** A command in HRD's framing: 16-byte header, then UTF-16 text ending in NUL. */
export function hrdFrame(text: string): Buffer {
  const payload = Buffer.from(text + '\0', 'utf16le');
  const h = Buffer.alloc(16);
  h.writeUInt32LE(16 + payload.length, 0);
  h.writeUInt32LE(HRD_MAGIC1, 4);
  h.writeUInt32LE(HRD_MAGIC2, 8);
  h.writeUInt32LE(0, 12);
  return Buffer.concat([h, payload]);
}

/** Pulls complete replies out of the byte stream. */
export function hrdUnframe(buf: Buffer): { text: string; rest: Buffer } | null {
  if (buf.length < 16) return null;
  const size = buf.readUInt32LE(0);
  if (size < 16 || size > 1 << 20) throw new Error('HRD: bad reply');
  if (buf.length < size) return null;
  const text = buf.subarray(16, size).toString('utf16le').replace(/\0+$/, '').trim();
  return { text, rest: buf.subarray(size) };
}

/** Ham Radio Deluxe's rig control. */
export class HrdRig extends EventEmitter implements Rig {
  readonly kind = 'HRD';
  private sock: net.Socket | null = null;
  private rx: Buffer = Buffer.alloc(0);
  private waiting: ((t: string) => void) | null = null;
  private q = new Queue();
  private ctx = '';
  private txButton = 'TX';
  private modeDropdown: string | null = null;
  radioName = '';

  constructor(private host: string, private port: number) { super(); }

  /** Connects, and learns this radio's context and the names of its buttons. */
  async open() {
    const s = await connect(this.host, this.port);
    this.sock = s;
    s.on('data', d => {
      this.rx = Buffer.concat([this.rx, d]);
      for (let m = hrdUnframe(this.rx); m; m = hrdUnframe(this.rx)) {
        this.rx = m.rest;
        const w = this.waiting; this.waiting = null;
        w?.(m.text);
      }
    });
    s.on('close', () => { this.sock = null; this.emit('close'); });
    s.on('error', () => undefined);
    const context = await this.cmd('get context', false);
    this.ctx = `[${context}] `;
    const radios = await this.cmd('get radios', false); // "1:IC-7300,2:FT-991A"
    const current = await this.cmd('get radio');
    this.radioName = current || radios.split(',')[0]?.split(':')[1] || 'radio';
    const buttons = (await this.cmd('get buttons')).split(',').map(b => b.trim());
    this.txButton = buttons.find(b => /^TX$/i.test(b)) ?? buttons.find(b => /^TX~(Alt|Data)$/i.test(b)) ?? 'TX';
    const dds = (await this.cmd('get dropdowns')).split(',').map(b => b.trim());
    this.modeDropdown = dds.find(d => /^(Main Mode|Mode|Mode A)$/i.test(d)) ?? null;
  }

  /**
   * Asks HRD one thing at a time. No answer means the link is dropped: a late one would be taken for the next
   * command's.
   */
  private cmd(text: string, withContext = true): Promise<string> {
    return this.q.run(() => new Promise<string>((resolve, reject) => {
      if (!this.sock) { reject(new Error('HRD not connected')); return; }
      const t = setTimeout(() => {
        this.waiting = null;
        // The reply never came, but it may still arrive and would then be matched to the NEXT command (a stale
        // frequency taken as the OK for PTT on). The protocol has no request ids, so the only safe cure is to drop
        // the desynchronised link; core clears the rig on 'close', halts TX, and reconnects on next use.
        const s = this.sock; this.sock = null; this.rx = Buffer.alloc(0);
        try { s?.destroy(); } catch { /* already gone */ }
        reject(new Error(`HRD did not answer "${text}" — reconnecting`));
      }, 3000);
      this.waiting = r => { clearTimeout(t); resolve(r); };
      this.sock.write(hrdFrame(withContext ? this.ctx + text : text));
    }));
  }

  /** A command that is answered with OK; anything else is an error. */
  private async simple(text: string) {
    const r = await this.cmd(text);
    if (r.toUpperCase() !== 'OK') throw new Error(`HRD: "${text}" → ${r || 'no reply'}`);
  }

  /** The dial in Hz. */
  async getFreq() {
    const n = parseInt(await this.cmd('get frequency'), 10);
    return Number.isFinite(n) ? n : null;
  }

  /** Sets the dial. */
  setFreq(hz: number) { return this.simple(`set frequency-hz ${Math.round(hz)}`); }

  /** The data mode the digital modes use. */
  setDataMode() { return this.setMode('DATA'); }

  /** Picks the mode in HRD's mode list, whose names differ from radio to radio. */
  async setMode(mode: RadioMode) {
    if (!this.modeDropdown) return;
    const list = (await this.cmd(`get dropdown-list {${this.modeDropdown}}`)).split(',').map(s => s.trim());
    let i = -1;
    for (const re of HRD_MODES[mode]) { i = list.findIndex(m => re.test(m)); if (i >= 0) break; }
    if (i < 0) return;
    const set = `set dropdown ${this.modeDropdown.replace(/ /g, '~')} ${list[i].replace(/ /g, '~')} ${i}`;
    const r = await this.cmd(set);
    if (r.toUpperCase() === 'OK') return;
    // some HRD versions answer a drop-down change with nothing: ask what the drop-down shows now ("Mode: DATA-U")
    const now = await this.cmd(`get dropdown-text {${this.modeDropdown}}`).catch(() => '');
    if (now.split(':').pop()?.trim().toUpperCase() === list[i].toUpperCase()) return;
    throw new Error(`HRD: "${set}" → ${r || 'no reply'}${now ? ` (the radio shows ${now})` : ''}`);
  }

  /** Presses HRD's TX button. */
  ptt(on: boolean) { return this.simple(`set button-select ${this.txButton.replace(/ /g, '~')} ${on ? 1 : 0}`); }

  /** Closes the link. */
  close() { this.sock?.end(); this.sock = null; }
}

// ---------------------------------------------------------------- Hamlib rigctld

/** Hamlib's rigctld. */
export class HamlibRig extends EventEmitter implements Rig {
  readonly kind = 'Hamlib';
  private sock: net.Socket | null = null;
  private rx = '';
  private waiting: ((lines: string[]) => void) | null = null;
  private q = new Queue();
  private daemon: ChildProcess | null = null;

  constructor(private o: { host: string; port: number; start?: { rigctld: string; model: number; device: string; baud: number; pttDevice?: string; pttType?: string } }) { super(); }

  /** Starts rigctld if DigiStation is to do that, then connects to it. */
  async open() {
    if (this.o.start) {
      const st = this.o.start;
      const args = ['-m', String(st.model), '-r', st.device, '-s', String(st.baud), '-t', String(this.o.port), '-T', '127.0.0.1'];
      if (st.pttType && st.pttType !== 'CAT') args.push('-P', st.pttType, ...(st.pttDevice ? ['-p', st.pttDevice] : []));
      const d = spawn(st.rigctld, args, { windowsHide: true });
      this.daemon = d;
      let err = '';
      d.stderr?.on('data', c => { err += c.toString(); });
      // a wrong rigctld path makes spawn emit 'error' (ENOENT) with no listener = an uncaught exception; record it
      // and clear the daemon so the wait loop below throws a useful message instead
      d.on('error', e => { err += (err ? ' ' : '') + e.message; if (this.daemon === d) this.daemon = null; });
      d.on('exit', code => { if (this.daemon === d) { this.daemon = null; this.emit('close', `rigctld exited (${code}) ${err.trim().slice(-200)}`); } });
      // rigctld needs a moment to open the radio
      for (let i = 0; i < 25 && !this.sock; i++) {
        await new Promise(r => setTimeout(r, 200));
        if (!this.daemon) throw new Error(`rigctld stopped: ${err.trim().slice(-300) || 'check the model, port and baud rate'}`);
        try { this.sock = await connect('127.0.0.1', this.o.port, 1000); } catch { /* not listening yet */ }
      }
      if (!this.sock) throw new Error('rigctld did not start listening');
    } else {
      this.sock = await connect(this.o.host, this.o.port);
    }
    const s = this.sock;
    s.on('data', d => {
      this.rx += d.toString('latin1');
      // A reply ends with "RPRT n" or, for get commands, after its value lines.
      const lines = this.rx.split('\n');
      if (!this.rx.endsWith('\n')) return;
      this.rx = '';
      const w = this.waiting; this.waiting = null;
      w?.(lines.filter(Boolean));
    });
    s.on('close', () => { this.sock = null; this.emit('close'); });
    s.on('error', () => undefined);
    await this.getFreq(); // proves the radio answers
  }

  /** Asks rigctld one thing at a time. No answer drops the link, as in HrdRig.cmd. */
  private cmd(text: string): Promise<string[]> {
    return this.q.run(() => new Promise<string[]>((resolve, reject) => {
      if (!this.sock) { reject(new Error('rigctld not connected')); return; }
      const t = setTimeout(() => {
        this.waiting = null;
        // see the HRD cmd(): a late reply would be matched to the next command, so drop the desynchronised link
        const s = this.sock; this.sock = null; this.rx = '';
        try { s?.destroy(); } catch { /* already gone */ }
        reject(new Error(`rigctld did not answer "${text}" — reconnecting`));
      }, 3000);
      this.waiting = lines => { clearTimeout(t); resolve(lines); };
      this.sock.write(text + '\n');
    }));
  }

  /** A command that is answered with RPRT 0; anything else is an error. */
  private async simple(text: string) {
    const [r] = await this.cmd(text);
    if (r !== 'RPRT 0') throw new Error(`Hamlib: "${text}" → ${r ?? 'no reply'}`);
  }

  /** The dial in Hz. */
  async getFreq() {
    const [r] = await this.cmd('f');
    if (r?.startsWith('RPRT')) throw new Error(`Hamlib: radio not answering (${r})`);
    const n = parseInt(r ?? '', 10);
    return Number.isFinite(n) ? n : null;
  }

  /** Sets the dial. */
  setFreq(hz: number) { return this.simple(`F ${Math.round(hz)}`); }

  /** The data mode the digital modes use. */
  setDataMode() { return this.setMode('DATA'); }

  /**
   * Tries the names Hamlib has for this mode until the radio takes one. When none fits, the mode stays as it is,
   * without an error.
   */
  async setMode(mode: RadioMode) {
    for (const m of HAMLIB_MODES[mode]) {
      try { await this.simple(`M ${m} 0`); return; } catch { /* the radio lacks it: try the next */ }
    }
  }

  /** Keys or unkeys the radio. */
  ptt(on: boolean) { return this.simple(`T ${on ? 1 : 0}`); }

  /** Transmits on VFO B at this frequency and in this mode; null switches split off. */
  async setSplit(txHz: number | null, mode?: RadioMode) {
    if (txHz === null) { await this.simple('S 0 VFOA'); return; }
    await this.simple('S 1 VFOB');           // split on, transmit on VFO B
    // VFO B has a mode of its own, perhaps CW or LSB from before. Before the frequency: a new mode may move the dial
    if (mode) for (const m of HAMLIB_MODES[mode]) {
      try { await this.simple(`X ${m} 0`); break; } catch { /* the radio lacks it: try the next */ }
    }
    await this.simple(`I ${Math.round(txHz)}`); // VFO B frequency
  }

  /** Closes the link, and rigctld if it is ours. */
  close() {
    this.sock?.end(); this.sock = null;
    if (this.daemon) { const d = this.daemon; this.daemon = null; d.kill(); }
  }
}

/** rigctld that comes with WSJT-X (Windows) or Hamlib (Linux). */
export function findRigctld(configured?: string): string | null {
  const cands = [configured, ...(process.platform === 'win32'
    ? ['C:\\WSJT\\wsjtx\\bin\\rigctld-wsjtx.exe', 'C:\\Program Files\\hamlib\\bin\\rigctld.exe', 'C:\\Program Files (x86)\\hamlib\\bin\\rigctld.exe']
    : ['/usr/bin/rigctld', '/usr/local/bin/rigctld'])].filter((p): p is string => !!p);
  return cands.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) ?? null;
}

let modelCache: { id: number; name: string }[] | null = null;

/** Radio models Hamlib knows (`rigctld -l`). */
export function hamlibModels(rigctld: string): Promise<{ id: number; name: string }[]> {
  if (modelCache) return Promise.resolve(modelCache);
  return new Promise(resolve => {
    execFile(rigctld, ['-l'], { windowsHide: true, maxBuffer: 4 << 20 }, (_e, out) => {
      const models: { id: number; name: string }[] = [];
      for (const line of String(out ?? '').split(/\r?\n/)) {
        // " 3073  Icom                   IC-7300                 20230327.0      Stable      RIG_MODEL_IC7300"
        const m = /^\s*(\d+)\s+(.+?)\s{2,}(.+?)\s{2,}\S+\s+\S+/.exec(line);
        if (m) models.push({ id: Number(m[1]), name: `${m[2].trim()} ${m[3].trim()}` });
      }
      if (models.length) modelCache = models;
      resolve(models);
    });
  });
}

// ---------------------------------------------------------------- VOX

// ---------------------------------------------------------------- the radio itself, through radio sharing

/** radio sharing's CAT port, as DigiStation uses it */
export interface CatCommander { command(cmd: string, answer: boolean): Promise<string> }

/** Yaesu (FTDX10, FT-991A, FT-710 …): MD0 main-band modes */
export const YAESU_MODES: Record<RadioMode, string> = { LSB: '1', USB: '2', CW: '3', FM: '4', AM: '5', RTTY: '6', DATA: 'C' };

/**
 * DigiStation controls the radio on the CAT port radio sharing holds, so it needs no other program running; HRD
 * connects to DigiStation's port and keeps working alongside.
 */
export class ShareRig extends EventEmitter implements Rig {
  readonly kind = 'share';
  constructor(private cat: () => CatCommander | null) { super(); }
  /** Radio sharing's command channel, asked for each time: sharing may have been restarted. */
  private c(): CatCommander {
    const c = this.cat();
    if (!c) throw new Error('radio sharing is off: turn it on in Settings → Radio');
    return c;
  }
  /** Checks that the radio answers. */
  async open() { if ((await this.getFreq()) === null) throw new Error('the radio did not give its frequency'); }
  close() { /* the port belongs to radio sharing */ }
  /** The dial in Hz. */
  async getFreq() {
    const m = /^FA(\d{8,11});$/.exec(await this.c().command('FA;', true));
    return m ? Number(m[1]) : null;
  }
  /** Sets the dial. */
  async setFreq(hz: number) { await this.c().command(`FA${String(Math.round(hz)).padStart(9, '0')};`, false); }
  /** The data mode the digital modes use. */
  setDataMode() { return this.setMode('DATA'); }
  /** Sets the mode by its Yaesu number. */
  async setMode(m: RadioMode) { await this.c().command(`MD0${YAESU_MODES[m]};`, false); }
  /** Keys or unkeys the radio. */
  async ptt(on: boolean) { await this.c().command(on ? 'TX1;' : 'TX0;', false); }
}

/** No radio control: the radio keys itself from the sound, so all of this does nothing. */
export class VoxRig extends EventEmitter implements Rig {
  readonly kind = 'VOX';
  async open() { /* nothing to open */ }
  close() { /* nothing */ }
  /** Not known. */
  async getFreq() { return null; }
  async setFreq() { /* no CAT */ }
  async setDataMode() { /* no CAT */ }
  async setMode() { /* no CAT */ }
  async ptt() { /* the radio keys on the audio */ }
}

/** The radio control for these settings. ('share' is made in core.ts, which has radio sharing.) */
export function makeRig(s: RigSettings): Rig {
  switch (s.kind) {
    case 'hrd': return new HrdRig(s.host || '127.0.0.1', s.port || 7809);
    case 'hamlib': {
      const start = s.hamlibStart && s.model && s.device
        ? { rigctld: findRigctld(s.rigctldPath) ?? 'rigctld', model: s.model, device: s.device, baud: s.baud || 19200, pttType: s.pttType, pttDevice: s.pttDevice }
        : undefined;
      return new HamlibRig({ host: s.host || '127.0.0.1', port: s.port || 4532, start });
    }
    default: return new VoxRig();
  }
}

/** The radio control in words, for the screen. */
export const rigLabel = (s: RigSettings) =>
  s.kind === 'share' ? 'Radio (radio sharing)'
    : s.kind === 'hrd' ? `HRD ${s.host || '127.0.0.1'}:${s.port || 7809}`
    : s.kind === 'hamlib' ? (s.hamlibStart ? `Hamlib model ${s.model} on ${s.device}` : `rigctld ${s.host || '127.0.0.1'}:${s.port || 4532}`)
      : 'VOX (no CAT)';
