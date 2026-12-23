/**
 * File Name hamlibbridge.ts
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
 * Purpose : Lets Ham Radio Deluxe reach a radio that Hamlib controls.
 */
import * as net from 'node:net';
import { connect, YAESU_MODES, HAMLIB_MODES, type RadioMode } from './rig';

/**
 * Serves HRD (and other Yaesu-CAT programs) on a TCP port while DigiStation controls the radio through Hamlib.
 *
 * In Hamlib mode rigctld owns the serial CAT port exclusively, so HRD cannot open it. The bridge gives HRD a
 * Yaesu-CAT socket of its own and reaches the radio through rigctld instead:
 *   - reads (FA;, MD0;, IF;, ID; …) are passed straight to the radio with rigctld's raw `w` command. A Yaesu
 *     command ends in ';', which rigctld takes as the read terminator, so it returns the radio's own reply.
 *   - writes (FA<freq>;, MD0<x>;, TX1;/TX0;) are translated to rigctld's high-level F/M/T. A Yaesu set gets no
 *     reply from the radio, so sending it through `w` would block on a read timeout; the high-level form does not.
 *
 * Experimental: rigctld's multi-client sharing is documented as immature, and the exact framing of `w` is parsed
 * defensively here. One HRD client at a time.
 */

/** What Settings shows about the bridge. */
export interface HrdBridgeStatus { on: boolean; hrd: boolean; port: number; error?: string }

/** Where rigctld is and where HRD connects. */
export interface HamlibBridgeOptions {
  /** rigctld host and port (the same one DigiStation's Hamlib control uses) */
  host: string;
  port: number;
  /** the HRD-facing port to listen on (2001 by convention) */
  listenPort: number;
  /** listen on every interface, not just localhost */
  lan?: boolean;
  notice?: (text: string, level: 'info' | 'error') => void;
}

/** Yaesu MD0 digit → RadioMode (reverse of YAESU_MODES) */
const YAESU_TO_RADIO: Record<string, RadioMode> = Object.fromEntries(
  Object.entries(YAESU_MODES).map(([mode, digit]) => [digit, mode as RadioMode]),
);

/** 'query' waits for the radio's own answer, 'set' for rigctld's RPRT line. */
type RcKind = 'query' | 'set';
/** A command for rigctld, waiting its turn. */
interface RcJob { text: string; kind: RcKind; resolve: (reply: string) => void }

/** The bridge. rigctld is asked one thing at a time, so an answer always belongs to the last question. */
export class HamlibBridge {
  private server: net.Server | null = null;
  private error?: string;

  private rc: net.Socket | null = null;         // the bridge's own connection to rigctld
  private rcRx = '';
  private rcQ: RcJob[] = [];
  private rcPending: { kind: RcKind; resolve: (r: string) => void; timer: NodeJS.Timeout; debounce?: NodeJS.Timeout } | null = null;

  private client: net.Socket | null = null;     // the HRD program
  private clientRx = '';
  private hrdCmds: string[] = [];
  private hrdBusy = false;

  private stopping = false;

  constructor(private o: HamlibBridgeOptions) {}

  /** Whether it listens and whether HRD is connected. */
  status(): HrdBridgeStatus {
    const bound = (this.server?.address() as net.AddressInfo | null)?.port;
    return { on: !!this.server, hrd: !!this.client, port: bound ?? this.o.listenPort, error: this.error };
  }

  /** Connects to rigctld, then listens for HRD. */
  async start(): Promise<void> {
    await this.connectRigctld();
    const s = net.createServer(c => this.accept(c));
    await new Promise<void>((resolve, reject) => {
      s.once('error', reject);
      s.listen({ port: this.o.listenPort, host: this.o.lan ? '0.0.0.0' : '127.0.0.1', exclusive: true }, () => { s.off('error', reject); resolve(); });
    }).catch(e => {
      this.error = `HRD bridge can't listen on port ${this.o.listenPort}: ${(e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'another program already uses it' : (e as Error).message}`;
      this.rc?.destroy(); this.rc = null;
      throw new Error(this.error);
    });
    s.on('error', () => undefined);
    this.server = s;
  }

  /** Closes everything. Waiting commands get an empty answer, so nothing hangs. */
  stop(): void {
    this.stopping = true;
    if (this.rcPending) { clearTimeout(this.rcPending.timer); if (this.rcPending.debounce) clearTimeout(this.rcPending.debounce); this.rcPending = null; }
    for (const j of this.rcQ.splice(0)) j.resolve('');
    this.client?.destroy(); this.client = null;
    const s = this.server; this.server = null; s?.close();
    this.rc?.destroy(); this.rc = null;
  }

  // ---- rigctld side

  /** A connection to rigctld of the bridge's own, apart from the one rig.ts uses. */
  private async connectRigctld(): Promise<void> {
    const sock = await connect(this.o.host, this.o.port, 4000);
    this.rc = sock;
    sock.on('data', d => this.onRcData(d.toString('latin1')));
    sock.on('close', () => { if (this.rc === sock) { this.rc = null; if (this.rcPending) this.rcDone(''); } });
    sock.on('error', () => undefined);
  }

  /** Queues a command and gives its answer; '' when there was none. */
  private rcSend(text: string, kind: RcKind): Promise<string> {
    return new Promise(resolve => { this.rcQ.push({ text, kind, resolve }); this.rcPump(); });
  }

  /** Sends the next command, once the one before is answered or 1.5 s have passed. */
  private rcPump(): void {
    if (this.rcPending || !this.rcQ.length) return;
    const job = this.rcQ.shift()!;
    const sock = this.rc;
    if (!sock) { job.resolve(''); this.rcPump(); return; }
    this.rcRx = '';
    const timer = setTimeout(() => this.rcDone(job.kind === 'query' ? this.extractReply(this.rcRx) : ''), 1500);
    this.rcPending = { kind: job.kind, resolve: job.resolve, timer };
    try { sock.write(job.text + '\n', 'latin1'); } catch { this.rcDone(''); }
  }

  /** The command is over: hands its answer on and sends the next. */
  private rcDone(reply: string): void {
    const p = this.rcPending;
    if (!p) return;
    this.rcPending = null;
    clearTimeout(p.timer);
    if (p.debounce) clearTimeout(p.debounce);
    p.resolve(reply);
    this.rcPump();
  }

  /** Collects rigctld's answer until it is complete for the kind of command. */
  private onRcData(d: string): void {
    this.rcRx += d;
    const p = this.rcPending;
    if (!p) { if (this.rcRx.length > 8192) this.rcRx = ''; return; }
    if (p.kind === 'set') {
      if (this.rcRx.includes('\n')) this.rcDone('');     // high-level reply is "RPRT n\n"
      return;
    }
    // query: rigctld writes "<reply>\0" and usually a trailing "RPRT n\n"
    if (this.rcRx.includes('\n')) { this.rcDone(this.extractReply(this.rcRx)); return; }
    if (this.rcRx.includes(';') && !p.debounce) {         // reply seen but no RPRT line arrived: settle briefly
      p.debounce = setTimeout(() => this.rcDone(this.extractReply(this.rcRx)), 80);
    }
  }

  /** Pull the Yaesu reply out of rigctld's `w` framing (reply, a NUL, maybe an "RPRT n" line, stray leading junk). */
  private extractReply(chunk: string): string {
    let r = (chunk.split('\0')[0] ?? '');
    r = r.replace(/RPRT\s+-?\d+/g, '').replace(/[\r\n]+/g, '').trim();
    if (r && !r.endsWith(';')) r += ';';
    return r;
  }

  // ---- HRD side

  /** HRD connects. A new connection replaces the old one (radio sharing, catshare.ts, refuses it instead). */
  private accept(c: net.Socket): void {
    if (this.stopping) { c.destroy(); return; }
    this.client?.destroy();            // one HRD at a time; the newest wins
    this.client = c;
    this.clientRx = '';
    this.hrdCmds = [];
    c.setNoDelay(true);
    c.on('data', d => this.fromHrd(d.toString('latin1')));
    c.on('close', () => { if (this.client === c) this.client = null; });
    c.on('error', () => undefined);
    this.o.notice?.(`HRD bridge: a program connected on port ${this.o.listenPort}`, 'info');
  }

  /** Bytes from HRD, cut into commands at each ';'. */
  private fromHrd(d: string): void {
    this.clientRx += d;
    for (let i = this.clientRx.indexOf(';'); i >= 0; i = this.clientRx.indexOf(';')) {
      const cmd = this.clientRx.slice(0, i + 1);
      this.clientRx = this.clientRx.slice(i + 1);
      if (cmd.trim()) this.hrdCmds.push(cmd.trim());
    }
    if (this.clientRx.length > 4096) this.clientRx = '';
    void this.drainHrd();
  }

  /** answer HRD's commands in the order they arrived, so replies line up with its questions */
  private async drainHrd(): Promise<void> {
    if (this.hrdBusy) return;
    this.hrdBusy = true;
    try {
      while (this.hrdCmds.length && this.client && !this.stopping) {
        const cmd = this.hrdCmds.shift()!;
        const reply = await this.handle(cmd);
        if (reply && this.client) this.client.write(reply, 'latin1');
      }
    } finally {
      this.hrdBusy = false;
    }
  }

  /** translate a write to rigctld's high-level command, or pass a read straight through with `w` */
  private async handle(cmd: string): Promise<string> {
    let m: RegExpExecArray | null;
    if ((m = /^FA(\d{6,11});$/.exec(cmd))) { await this.rcSend(`F ${Number(m[1])}`, 'set'); return ''; }
    if ((m = /^FB(\d{6,11});$/.exec(cmd))) { await this.rcSend(`I ${Number(m[1])}`, 'set'); return ''; }
    if ((m = /^MD0([0-9A-C]);$/.exec(cmd))) {
      const rm = YAESU_TO_RADIO[m[1]];
      if (rm) await this.rcSend(`M ${HAMLIB_MODES[rm][0]} 0`, 'set');
      return '';
    }
    if ((m = /^TX([01]);$/.exec(cmd))) { await this.rcSend(`T ${m[1]}`, 'set'); return ''; }
    return this.rcSend(`w ${cmd}`, 'query');
  }
}
