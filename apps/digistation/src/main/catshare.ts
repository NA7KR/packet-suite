/**
 * File Name catshare.ts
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
 * Purpose : Radio sharing: DigiStation and Ham Radio Deluxe on one CAT port.
 *
 * Radio sharing: DigiStation opens a Yaesu radio's CAT port and lets Ham Radio Deluxe connect to it as raw CAT over
 * TCP (tcp://127.0.0.1:2001), while DigiStation asks the radio itself whether it transmits and what the SWR is.
 *
 * A CAT port has no addresses: the radio just answers in the order it was asked. So everything sent is kept in a list,
 * and each answer goes to whoever asked; HRD never gets one it did not ask for.
 *
 * HRD keys the radio over this link and can leave it keyed (closing its radio tab does). When HRD keyed it and then goes
 * away, falls silent, the serial link drops, or DigiStation closes, the radio is put back to receive. A transmission
 * keyed at the microphone is left alone.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import type { CatShareSettings, CatShareStatus, SerialPortInfo } from '../shared/types';
import { serialModule } from './transports';

/** The radio's CAT port. Emits 'data' (string, latin1) and 'close'. */
export interface RadioLink extends EventEmitter {
  /** done: the bytes have left for the radio, or why not */
  write(s: string, done: (err?: Error | null) => void): void;
  close(): void;
}

// ---------------------------------------------------------------- SWR from the radio's RM6 meter

/** Hamlib's FTDX10 table (rigs/yaesu/ftdx10.h): the meter's 0-255 and the SWR it stands for. */
const SWR_CAL: [number, number][] = [[0, 1], [26, 1.2], [52, 1.5], [89, 2], [126, 3], [173, 4], [236, 5], [255, 25]];

/** The FTDX10's raw SWR meter reading (RM6) as a ratio, interpolated in Hamlib's table. */
export function rm6ToSwr(raw: number): number {
  if (raw <= 0) return 1;
  for (let i = 1; i < SWR_CAL.length; i++) {
    const [x0, y0] = SWR_CAL[i - 1], [x1, y1] = SWR_CAL[i];
    if (raw <= x1) return y0 + (raw - x0) * (y1 - y0) / (x1 - x0);
  }
  return SWR_CAL[SWR_CAL.length - 1][1];
}

// ---------------------------------------------------------------- the serial port

/** The radio's second port (CP2105 "Standard"), where RTS can key the radio: never for CAT. */
export const isStandardPort = (p: SerialPortInfo & { pnpId?: string }) =>
  /standard/i.test(p.friendlyName ?? '') || /CP2105.*-if01/i.test(`${p.pnpId ?? ''} ${p.path}`);

/** Why this port must not be opened for CAT, or null. */
export function refusePort(port: string, ports: (SerialPortInfo & { pnpId?: string })[]): string | null {
  let real = port;
  try { real = fs.realpathSync(port); } catch { /* a Windows COM port */ }
  const p = ports.find(x => [port, real].some(n => n.toUpperCase() === x.path.toUpperCase()));
  if (isStandardPort(p ?? { path: port })) return `${port} is the radio's Standard port, where RTS can key the radio. Choose the Enhanced one.`;
  if (!p && /^COM\d+$/i.test(port)) return `There is no ${port} on this computer.`;
  return null;
}

/** 8N2, RTS on, DTR off: what the FTDX10's CAT port wants. */
export async function openCatPort(port: string, baud: number, SP = serialModule()): Promise<RadioLink> {
  const no = refusePort(port, await SP.list());
  if (no) throw new Error(no);
  // hupcl off: the port opens with DTR off
  const p = new SP({ path: port, baudRate: baud, dataBits: 8, parity: 'none', stopBits: 2, rtscts: false, hupcl: false, autoOpen: false });
  const link = Object.assign(new EventEmitter(), {
    write: (s: string, done: (err?: Error | null) => void) => {
      p.write(Buffer.from(s, 'latin1'), (err?: Error | null) => (err ? done(err) : p.drain(done)));
    },
    close: () => { if (p.isOpen) p.close(() => undefined); },
  }) as RadioLink;
  p.on('error', () => link.close()); // the close event follows
  p.on('close', () => link.emit('close'));
  await new Promise<void>((resolve, reject) => p.open(e => (e ? reject(e) : resolve())));
  p.on('data', (d: Buffer) => link.emit('data', d.toString('latin1')));
  try {
    await new Promise<void>((resolve, reject) => p.set({ rts: true, dtr: false }, e => (e ? reject(e) : resolve())));
  } catch (e) { link.close(); throw e; }
  return link;
}

// ---------------------------------------------------------------- sharing

/** A command of DigiStation's own, waiting to be sent or for its answer. */
interface OwnCmd { cmd: string; answer: boolean; resolve: (r: string) => void; reject: (e: Error) => void }

/** A command on its way to the radio. Answers carry no address, so the order of this list says whose they are. */
interface Sent { cmd: string; at: number; /** who asked: DigiStation itself, or that connection */ by: 'own' | net.Socket }

/** commands on their way to the radio at once */
const MAX_IN_FLIGHT = 8;
/** a two-letter command is a question: it counts as on its way until answered, but no longer than this */
const QUESTION_MS = 1000;
/** a longer one may be a setting, which gets no answer */
const SETTING_MS = 150;

/** `open` gives the radio's port, so tests can pass a simulated radio. */
export interface CatShareOptions {
  open(): Promise<RadioLink>;
  port: number;
  /** let other computers connect (default: this one only) */
  lan?: boolean;
  /** HRD keyed the radio and then said nothing for this long: back to receive */
  silentMs?: number;
  /** wait before opening the radio's port again */
  retryMs?: number;
}

/**
 * Events: 'meter' ({ tx, swr }) when it changes, 'status' (CatShareStatus), 'notice' (text, 'info' | 'error').
 */
export class CatShare extends EventEmitter {
  private server: net.Server | null = null;
  private link: RadioLink | null = null;
  private retry: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopping = false;
  private error?: string;
  private rx = '';
  /** writes the port has not finished, and since when */
  private writing = 0;
  private writingSince = 0;

  private client: net.Socket | null = null;
  private heard = 0;
  private queue: string[] = [];
  /** HRD switched the radio's automatic reports on: it wants those too */
  private autoInfo = false;
  private hrdWaits: string | null = null;
  private hrdSent = 0;
  private ownWaits = false;
  private ownSent = 0;
  private sent: Sent[] = [];
  /** DigiStation's own commands (radio control through sharing), and the question waiting for its answer */
  private own: OwnCmd[] = [];
  private ownAsk: OwnCmd | null = null;
  /** DigiStation keyed the radio itself: put back to receive if sharing closes */
  private ownKeyed = false;

  /** keyed by HRD over CAT (not at the microphone) */
  private keyedTx = false;
  private keyedMox = false;
  private keyings = 0;
  /** the keying being undone right now */
  private unkeying = 0;
  private waitSaid = false;
  /** after putting the radio back to receive: check that it went, and ask again if not */
  private recheck = { tries: 0, at: 0 };

  private txState = '0';
  private txSeen = -1e9;
  private txAsked = -1e9;
  private swrRaw = -1;
  private swrSeen = -1e9;
  private swrAsked = -1e9;
  /** the radio's ALC meter (RM4), 0-255, read while transmitting in turn with the SWR */
  private alcRaw = -1;
  private alcSeen = -1e9;
  private alcAsked = -1e9;
  private last = '';

  constructor(private o: CatShareOptions) { super(); }

  /** Whether HRD holds the radio keyed, by TX or by MOX. */
  get keyed() { return this.keyedTx || this.keyedMox; }
  /** The port really listened on (differs from the option when that is 0, as in tests). */
  get port() { return (this.server?.address() as net.AddressInfo | null)?.port ?? this.o.port; }

  /** What Settings shows about radio sharing. */
  status(): CatShareStatus {
    return { on: !!this.server, radio: !!this.link, hrd: !!this.client, port: this.port, error: this.error };
  }

  /** Listens for HRD and opens the radio. A port that is in use is reported in the status, not thrown. */
  async start(): Promise<void> {
    const s = net.createServer(c => this.accept(c));
    await new Promise<void>((resolve, reject) => {
      s.once('error', reject);
      s.listen({ port: this.o.port, host: this.o.lan ? '0.0.0.0' : '127.0.0.1', exclusive: true }, () => { s.off('error', reject); resolve(); });
    }).catch(e => {
      this.error = `Radio sharing can't listen on port ${this.o.port}: ${(e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'another program uses it' : (e as Error).message}`;
      this.changed();
      throw new Error(this.error);
    });
    s.on('error', () => undefined);
    this.server = s;
    this.timer = setInterval(() => this.pump(), 10);
    void this.openRadio();
  }

  /**
   * A command of DigiStation's own, between HRD's: a question (answer true, e.g. "FA;") gets the radio's answer, a
   * setting ("FA014074000;", "TX1;") is done once written.
   */
  command(cmd: string, answer: boolean): Promise<string> {
    if (!this.link || this.stopping) return Promise.reject(new Error('Radio sharing: the radio is not connected'));
    if (cmd === 'TX1;') this.ownKeyed = true; else if (cmd === 'TX0;') this.ownKeyed = false;
    return new Promise((resolve, reject) => { this.own.push({ cmd, answer, resolve, reject }); this.pump(); });
  }

  /** Fails every command of our own that still waits, so no caller hangs. */
  private ownFail(why: string) {
    const all = [...this.own, ...(this.ownAsk ? [this.ownAsk] : [])];
    this.own = []; this.ownAsk = null;
    for (const c of all) c.reject(new Error(`Radio sharing: ${why}`));
  }

  /** Back to receive if HRD keyed the radio, then let go of everything. */
  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true; // nothing more from HRD goes out
    this.queue = [];
    this.ownFail('closing');
    if (this.ownKeyed && this.link) { this.ownKeyed = false; this.write('TX0;'); await new Promise(r => setTimeout(r, 100)); }
    if (this.retry) clearTimeout(this.retry);
    if (this.timer) clearInterval(this.timer);
    if (this.keyed && this.link) {
      this.toReceive('radio sharing is closing');
      for (let i = 0; i < 100 && this.keyed && this.link; i++) await new Promise(r => setTimeout(r, 10));
    }
    this.client?.destroy();
    const s = this.server;
    this.server = null;
    s?.close();
    const l = this.link;
    this.dropRadio();
    l?.close();
    this.changed();
  }

  // ---- the radio

  /** Opens the radio's serial port; when that fails it tries again later. */
  private async openRadio() {
    this.retry = null;
    let l: RadioLink;
    try {
      l = await this.o.open();
    } catch (e) {
      if (this.stopping) return;
      const why = (e as Error).message;
      if (this.error !== why) { this.error = why; this.notice(`Radio sharing: ${why}`, 'error'); this.changed(); }
      this.openLater();
      return;
    }
    if (this.stopping) { l.close(); return; }
    this.link = l;
    this.error = undefined;
    this.writing = 0;
    l.on('data', (d: string) => { if (this.link === l) this.fromPort(d); });
    l.on('close', () => { if (this.link === l) this.lost('the serial link closed'); });
    if (this.keyed) this.toReceive('it was keyed when its connection was lost');
    this.changed();
    this.pump();
  }

  /** One retry at a time. */
  private openLater() {
    if (!this.stopping && !this.retry) this.retry = setTimeout(() => void this.openRadio(), this.o.retryMs ?? 3000);
  }

  /** The serial link broke: cleans up, tells the user and tries again. */
  private lost(why: string) {
    const l = this.link;
    if (!l) return;
    this.dropRadio();
    l.close();
    if (this.stopping) return;
    this.error = `Connection to the radio lost: ${why}`;
    this.notice(`Radio sharing: ${this.error}`, 'error');
    this.changed();
    this.openLater();
  }

  /** Forgets everything that was under way on the serial link. */
  private dropRadio() {
    this.link = null;
    this.rx = '';
    this.sent = [];
    // what HRD still wanted sent is stale by the time the radio is back; a TX above all
    this.queue = [];
    this.hrdWaits = null;
    this.ownWaits = false;
    this.ownFail('the radio is not connected');
    this.unkeying = 0;
    this.recheck.tries = 0;
    this.txState = '0';
    this.swrRaw = -1;
    this.meter();
  }

  /** Writes to the radio and counts writes not finished, so pump notices a port that takes no more data. */
  private write(s: string, done?: () => void) {
    const l = this.link;
    if (!l) return;
    if (!this.writing++) this.writingSince = Date.now();
    l.write(s, err => {
      if (this.link !== l) return;
      this.writing--;
      this.writingSince = Date.now();
      if (err) this.lost(err.message); else done?.();
    });
  }

  /** Sends one command and remembers who asked, for the answer. */
  private send(cmd: string, by: Sent['by']) {
    this.sent.push({ cmd, by, at: Date.now() });
    this.write(cmd);
  }

  /** Undo HRD's keying; kept in mind until the radio has been told. */
  /** put the radio back to receive now, whoever keyed it (the SWR stop) */
  unkey() {
    if (this.link) this.write('MX0;TX0;');
  }

  /**
   * Puts a radio that HRD left keyed back to receive, now or as soon as it is connected again. Safety: do not weaken.
   */
  private toReceive(why: string) {
    if (!this.keyed || this.unkeying === this.keyings) return;
    if (!this.link) {
      if (!this.waitSaid) this.notice(`Radio sharing: ${why}, and the radio is not connected. It is put back to receive as soon as it is.`, 'error');
      this.waitSaid = true;
      return;
    }
    const n = this.unkeying = this.keyings;
    this.notice(`Radio put back to receive: ${why}`, 'error');
    this.write((this.keyedMox ? 'MX0;' : '') + 'TX0;', () => {
      if (this.keyings !== n) return; // HRD keyed it again meanwhile
      this.keyedTx = this.keyedMox = false;
      this.unkeying = 0;
      this.waitSaid = false;
      this.recheck = { tries: 3, at: Date.now() };
    });
  }

  /** Bytes from the radio, cut into messages at each ';'. */
  private fromPort(d: string) {
    this.rx += d;
    for (let i = this.rx.indexOf(';'); i >= 0; i = this.rx.indexOf(';')) {
      const m = this.rx.slice(0, i + 1);
      this.rx = this.rx.slice(i + 1);
      this.answer(m);
    }
    if (this.rx.length > 8192) this.rx = '';
    this.pump();
  }

  /** One message from the radio: reads our own meters from it, then passes it to whoever asked. */
  private answer(m: string) {
    const now = Date.now();
    // HRD's own questions serve here too
    if (/^TX\d;$/.test(m)) {
      this.txState = m[2];
      this.txSeen = now;
      if (this.txState === '0') this.swrRaw = this.alcRaw = -1;
      this.checkReceive(now);
    } else if (/^RM6\d{3}/.test(m) && this.transmitting) { this.swrRaw = Number(m.slice(3, 6)); this.swrSeen = now; }
    else if (/^RM4\d{3}/.test(m) && this.transmitting) {
      this.alcRaw = Number(m.slice(3, 6)); this.alcSeen = now;
      this.emit('alc', Math.round(this.alcRaw / 2.55)); // every reading, for Auto ALC; 'meter' only tells what changed
    }

    const q = this.whose(m, now);
    if (q?.by === 'own') {
      this.ownWaits = false;
      const a = this.ownAsk;
      if (a && q.cmd === a.cmd) { this.ownAsk = null; if (m === '?;') a.reject(new Error(`the radio refused ${a.cmd}`)); else a.resolve(m); }
      return;
    }
    if (this.hrdWaits && (m === '?;' || m.startsWith(this.hrdWaits))) this.hrdWaits = null;
    const c = this.client;
    if (c && (q ? q.by === c : this.autoInfo)) c.write(m, 'latin1');
  }

  /** Who asked for this answer: the radio answers in order, so it is the first question it fits. */
  private whose(m: string, now: number): Sent | undefined {
    this.sent = this.sent.filter(x => now - x.at <= 5000);
    const s = this.sent;
    if (m === '?;') {
      // refused: the oldest one, unless all before our own question were settings that went through without an answer
      const own = s.findIndex(x => x.by === 'own');
      if (this.ownWaits && own >= 0 && s.slice(0, own).every(x => x.cmd.length > 3 && now - x.at > SETTING_MS)) return s.splice(own, 1)[0];
      return s.shift();
    }
    // a setting looks like its own answer (TX1; and TX; -> TX1;): it is never the question
    let i = s.findIndex(x => x.cmd !== m && m.startsWith(x.cmd.slice(0, -1)));
    if (i < 0 && !/^(TX|RM6|RM4)/.test(m)) i = s.findIndex(x => x.cmd !== m && x.by !== 'own' && m.startsWith(x.cmd.slice(0, 2)));
    return i < 0 ? undefined : s.splice(0, i + 1)[i];
  }

  /** "TX1" is keyed over CAT, never at the microphone: if it stays after we undid HRD's keying, ask again. */
  private checkReceive(now: number) {
    const r = this.recheck;
    if (!r.tries || this.keyed) return;
    if (this.txState !== '1') { if (now - r.at > 500) r.tries = 0; return; }
    if (now - r.at < 300) return;
    r.tries--; r.at = now;
    this.write('TX0;');
  }

  // ---- one place decides what goes to the radio next

  /** Whether the radio said within the last 2 s that it transmits. */
  private get transmitting() { return this.txState !== '0' && Date.now() - this.txSeen < 2000; }

  /** what we need to ask now */
  private due(now: number): 'TX;' | 'RM6;' | 'RM4;' | null {
    if (now - this.txSeen > 300 && now - this.txAsked > 300) return 'TX;';
    if (!this.transmitting) return null;
    const swr = now - this.swrSeen > 200 && now - this.swrAsked > 200, alc = now - this.alcSeen > 200 && now - this.alcAsked > 200;
    if (swr && alc) return this.alcAsked < this.swrAsked ? 'RM4;' : 'RM6;';
    return swr ? 'RM6;' : alc ? 'RM4;' : null;
  }

  /** Commands the radio is probably still busy with; ones older than their time limit no longer count. */
  private inFlight(now: number) {
    return this.sent.reduce((n, x) => n + (now - x.at < (x.cmd.length <= 3 ? QUESTION_MS : SETTING_MS) ? 1 : 0), 0);
  }

  /**
   * The heart, run by a timer and after each answer: checks the safety limits, then sends the next command, HRD's or
   * ours.
   */
  private pump() {
    const now = Date.now();
    if (this.ownWaits && now - this.ownSent > 250) this.ownWaits = false;
    if (this.hrdWaits && now - this.hrdSent > 150) this.hrdWaits = null;
    const silent = this.o.silentMs ?? 15_000;
    if (this.keyed && this.client && now - this.heard > silent) this.toReceive(`HRD keyed it and has been silent for ${Math.round(silent / 1000)} seconds`);
    if (this.writing && now - this.writingSince > 2000) this.lost('it takes no more data');

    while (this.link && !this.stopping && !this.ownWaits) {
      if (this.own.length && !this.hrdWaits && !this.ownAsk) {
        const c = this.own.shift()!;
        if (c.answer) {
          this.ownAsk = c;
          this.ownWaits = true;
          this.ownSent = now;
          setTimeout(() => { if (this.ownAsk === c) { this.ownAsk = null; c.reject(new Error(`the radio did not answer ${c.cmd}`)); } }, 1000);
          this.send(c.cmd, 'own');
          break;
        }
        this.sent.push({ cmd: c.cmd, by: 'own', at: now });
        this.write(c.cmd, () => c.resolve(''));
        continue;
      }
      const own = this.due(now);
      const late = !!own && now - (own === 'TX;' ? this.txAsked : own === 'RM4;' ? this.alcAsked : this.swrAsked) > 800;
      if (own && (late || !this.queue.length)) {
        if (this.hrdWaits) break; // only when no answer for HRD is on its way
        if (own === 'TX;') this.txAsked = now; else if (own === 'RM4;') this.alcAsked = now; else this.swrAsked = now;
        this.ownWaits = true;
        this.ownSent = now;
        this.send(own, 'own');
        break;
      }
      if (!this.queue.length || !this.client || this.inFlight(now) >= MAX_IN_FLIGHT) break;
      const c = this.queue.shift()!;
      this.watchKeying(c);
      this.hrdWaits = c.length >= 3 ? c.slice(0, 2) : null;
      this.hrdSent = now;
      this.send(c, this.client);
    }
    this.meter();
  }

  /** Follows HRD's commands to know whether it keyed the radio (TX, MOX) and switched auto information on. */
  private watchKeying(c: string) {
    if (/^TX[12];$/.test(c)) { this.keyedTx = true; this.keyings++; }
    else if (c === 'TX0;') this.keyedTx = false;
    else if (c === 'MX1;') { this.keyedMox = true; this.keyings++; }
    else if (c === 'MX0;') this.keyedMox = false;
    else if (/^AI\d;$/.test(c)) this.autoInfo = c !== 'AI0;';
  }

  /** Emits 'meter' when transmit state, SWR or ALC changed. Readings older than a second are not shown. */
  private meter() {
    const tx = !!this.link && this.transmitting;
    const swr = tx && this.swrRaw >= 0 && Date.now() - this.swrSeen < 1000 ? rm6ToSwr(this.swrRaw) : null;
    const alc = tx && this.alcRaw >= 0 && Date.now() - this.alcSeen < 1000 ? Math.round(this.alcRaw / 2.55) : null;
    const s = `${tx} ${swr} ${alc}`;
    if (s === this.last) return;
    this.last = s;
    this.emit('meter', { tx, swr, alc });
  }

  // ---- HRD

  /** A program connects. Only one at a time: two could not tell their answers apart. */
  private accept(c: net.Socket) {
    c.on('error', () => undefined);
    if (this.client || this.stopping) { this.notice('Radio sharing: a second connection was refused', 'info'); c.destroy(); return; }
    c.setNoDelay(true);
    c.setKeepAlive(true, 5000);
    this.client = c;
    this.heard = Date.now();
    this.queue = [];
    this.autoInfo = false;
    let buf = '';
    c.on('data', d => {
      if (this.client !== c) return;
      this.heard = Date.now();
      buf += d.toString('latin1');
      for (let i = buf.indexOf(';'); i >= 0; i = buf.indexOf(';')) {
        // line ends and spaces around a command mean nothing to the radio
        const cmd = buf.slice(0, i + 1).trim();
        buf = buf.slice(i + 1);
        if (this.link && !this.stopping && cmd.length > 1) this.queue.push(cmd);
      }
      if (buf.length > 8192) buf = '';
      this.pump();
    });
    c.on('end', () => c.destroy());
    c.on('close', () => {
      if (this.client !== c) return;
      this.client = null;
      this.queue = [];
      this.hrdWaits = null;
      this.autoInfo = false;
      if (!this.stopping) this.toReceive('HRD keyed it and then disconnected');
      this.changed();
    });
    this.changed();
  }

  /** A line for the user. */
  private notice(text: string, level: 'info' | 'error') { this.emit('notice', text, level); }
  /** Tells the settings screen that the status changed. */
  private changed() { this.emit('status', this.status()); }
}

/** Radio sharing as set in Settings → Radio. */
export const makeCatShare = (s: CatShareSettings) => new CatShare({
  open: () => openCatPort(s.device ?? '', s.baud || 38400), port: s.port || 2001, lan: s.lan,
});
