/**
 * File Name yapp.ts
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
 * Purpose : YAPP file transfer, both ways.
 *
 * YAPP binary file transfer (WA7MBL), with the YAPP-C extension (file date, block checksums),
 * as used by the FBB file server (YD / YU), BPQ and most packet terminals.
 *
 * Frames:  SI  ENQ 01            send init          RR  ACK 01   receive ready
 *          HD  SOH len name NUL size NUL [date NUL]  RF  ACK 02   receive file
 *                                                    RT  ACK ACK  receive file, with checksums (YAPP-C)
 *          DT  STX len data [checksum]  (len 0 = 256)
 *          EF  ETX 01            end of file        AF  ACK 03
 *          ET  EOT 01            end of transfer    AT  ACK 04
 *          CN  CAN len reason    cancel             CA  ACK 05
 *          NR  NAK len reason    refused
 *
 * Both sides are driven by the bytes as they come in (feed), so they sit on any connection:
 * telnet, AGW, KISS. Nothing here touches the network or the screen.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SOH = 0x01, STX = 0x02, ETX = 0x03, EOT = 0x04, ENQ = 0x05, ACK = 0x06, NAK = 0x15, CAN = 0x18;

/** How far a transfer is, in bytes. */
export interface YappProgress { name: string; done: number; total: number }

/** The message that cancels a transfer. */
const cancelFrame = (reason: string) => {
  const r = Buffer.from(reason.slice(0, 255), 'latin1');
  return Buffer.concat([Buffer.from([CAN, r.length]), r]);
};

/** DOS date/time packed into 8 hex digits, as YAPP-C sends it */
export function yappDate(d: Date) {
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  return (((date << 16) | time) >>> 0).toString(16).padStart(8, '0');
}

/** The file's date from 8 hex digits (DOS format); null when it makes no sense. */
function fromYappDate(hex: string): Date | null {
  if (!/^[0-9a-f]{8}$/i.test(hex)) return null;
  const v = parseInt(hex, 16), date = v >>> 16, time = v & 0xffff;
  const d = new Date(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2);
  return isNaN(d.getTime()) ? null : d;
}

/** A free name in `dir`: report.txt, report (1).txt, report (2).txt … */
export function freeName(dir: string, name: string) {
  const safe = path.basename(name.replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^\.+/, '') || 'yapp.bin';
  const ext = path.extname(safe), stem = safe.slice(0, safe.length - ext.length);
  let n = 0, out = safe;
  while (fs.existsSync(path.join(dir, out))) out = `${stem} (${++n})${ext}`;
  return out;
}

/** What the receiver tells its session. */
export interface ReceiveCallbacks {
  write: (b: Buffer) => void;
  progress: (p: YappProgress) => void;
  done: (r: { name: string; path: string; size: number; checksums: boolean }) => void;
  failed: (why: string) => void;
}

/**
 * Receiving a file: start it when the other side's SI (ENQ 01) arrives. It answers RR at once,
 * asks for checksums when the sender gave a file date (a YAPP-C sender), and writes to `dir`.
 */
export class YappReceiver {
  private buf: Buffer = Buffer.alloc(0);
  private state = 'header' as 'header' | 'data' | 'end' | 'over';
  private name = '';
  private size = 0;
  private got = 0;
  private checksums = false;
  private date: Date | null = null;
  private fd: number | null = null;
  private tmp = '';
  private final = '';
  private timer: NodeJS.Timeout | null = null;
  private lastProgress = 0;

  /** Answers at once that it is ready to receive. */
  constructor(private dir: string, private cb: ReceiveCallbacks, private timeoutMs = 120_000, private maxBytes = 100 * 1024 * 1024) {
    this.cb.write(Buffer.from([ACK, 0x01]));   // RR
    this.arm();
  }

  /** The transfer is still running. */
  get active() { return this.state !== 'over'; }

  /** Starts the time limit again. */
  private arm() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fail('nothing received for 2 minutes', true), this.timeoutMs);
  }

  /** stop from our side (the user pressed Stop, or the link closed) */
  cancel(reason = 'cancelled by user', tell = true) { this.fail(reason, tell); }

  /** Ends the transfer and removes the half file; `tell` cancels it at the other side too. */
  private fail(why: string, tell: boolean) {
    if (this.state === 'over') return;
    this.state = 'over';
    if (this.timer) clearTimeout(this.timer);
    if (tell) this.cb.write(cancelFrame(why));
    if (this.fd !== null) { try { fs.closeSync(this.fd); } catch { /* */ } this.fd = null; }
    if (this.tmp) fs.rmSync(this.tmp, { force: true });
    this.cb.failed(why);
  }

  /** Takes data from the link and handles every whole message in it. */
  feed(d: Buffer) {
    if (this.state === 'over') return;
    this.arm();
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if ((this.state as string) === 'over' || this.buf.length < 2) return;
      const [t, n] = this.buf;
      if (t === CAN || t === NAK) {
        const len = n;
        if (this.buf.length < 2 + len) return;
        const why = this.buf.subarray(2, 2 + len).toString('latin1');
        this.buf = this.buf.subarray(2 + len);
        if (t === CAN) this.cb.write(Buffer.from([ACK, 0x05]));   // CA
        this.fail(`cancelled by the other side${why ? ': ' + why : ''}`, false);
        return;
      }
      if (this.state === 'header') {
        if (t === ENQ) { this.buf = this.buf.subarray(2); continue; }   // SI again (our RR crossed it)
        if (t !== SOH) return this.fail('bad header', true);
        const len = n || 256;
        if (this.buf.length < 2 + len) return;
        const f = this.buf.subarray(2, 2 + len).toString('latin1').split('\0');
        this.buf = this.buf.subarray(2 + len);
        this.name = f[0] || 'yapp.bin';
        this.size = parseInt(f[1], 10) || 0;
        this.date = fromYappDate(f[2] ?? '');
        this.checksums = this.date !== null;    // only a YAPP-C sender sends the date
        // auto-receive is on, so cap the size: a sender must not be able to fill the disk.
        if (this.maxBytes && this.size > this.maxBytes) return this.fail(`the file is too large (${this.size} bytes, limit ${this.maxBytes})`, true);
        try {
          fs.mkdirSync(this.dir, { recursive: true });
          this.final = path.join(this.dir, freeName(this.dir, this.name));
          this.tmp = this.final + '.yapp-part';
          this.fd = fs.openSync(this.tmp, 'w');
        } catch (e) { return this.fail(`cannot write the file: ${(e as Error).message}`, true); }
        this.cb.write(Buffer.from(this.checksums ? [ACK, ACK] : [ACK, 0x02]));   // RT / RF
        this.state = 'data';
        this.cb.progress({ name: this.name, done: 0, total: this.size });
        continue;
      }
      if (this.state === 'data' && t === STX) {
        const len = n || 256;
        const need = 2 + len + (this.checksums ? 1 : 0);
        if (this.buf.length < need) return;
        const blk = this.buf.subarray(2, 2 + len);
        if (this.checksums) {
          let s = 0;
          for (const b of blk) s = (s + b) & 0xff;
          if (s !== this.buf[2 + len]) return this.fail('checksum error', true);
        }
        // a sender can lie about (or omit) the header size, so cap the running total too.
        if (this.maxBytes && this.got + len > this.maxBytes) return this.fail(`the file is too large (over ${this.maxBytes} bytes)`, true);
        try { fs.writeSync(this.fd!, blk); } catch (e) { return this.fail(`cannot write the file: ${(e as Error).message}`, true); }
        this.got += len;
        this.buf = this.buf.subarray(need);
        const now = Date.now();
        if (now - this.lastProgress > 500) { this.lastProgress = now; this.cb.progress({ name: this.name, done: this.got, total: this.size }); }
        continue;
      }
      if ((this.state === 'data' || this.state === 'end') && t === ETX) {
        this.buf = this.buf.subarray(2);
        this.cb.write(Buffer.from([ACK, 0x03]));   // AF
        // Finalise once: a repeated ETX (its AF was lost, so the sender sent EOF again) must only re-ACK, not
        // close an already-closed fd (closeSync(null) threw) or rename an empty tmp path.
        if (this.state === 'data') {
          this.state = 'end';
          try {
            if (this.fd !== null) { fs.closeSync(this.fd); this.fd = null; }
            if (this.size && this.got !== this.size) return this.fail(`got ${this.got} of ${this.size} bytes`, true);
            if (this.tmp) { fs.renameSync(this.tmp, this.final); this.tmp = ''; }
            if (this.date) { try { fs.utimesSync(this.final, this.date, this.date); } catch { /* keep the file even if the timestamp won't set */ } }
          } catch (e) { return this.fail(`cannot save the file: ${(e as Error).message}`, true); }
        }
        continue;
      }
      if (this.state === 'end' && t === EOT) {
        this.buf = this.buf.subarray(2);
        this.cb.write(Buffer.from([ACK, 0x04]));   // AT
        this.state = 'over';
        if (this.timer) clearTimeout(this.timer);
        this.cb.progress({ name: this.name, done: this.got, total: this.size || this.got });
        this.cb.done({ name: this.name, path: this.final, size: this.got, checksums: this.checksums });
        return;
      }
      return this.fail(`unexpected frame ${t.toString(16).padStart(2, '0')}`, true);
    }
  }
}

/** What the sender needs from its session. */
export interface SendCallbacks {
  write: (b: Buffer) => void;
  /** bytes waiting in the link; the sender keeps this short so Stop works at once */
  queued: () => number;
  /** text that came in before the other side answered (the BBS's "start your upload" line) */
  text: (b: Buffer) => void;
  progress: (p: YappProgress) => void;
}

/** Send one file. Resolves with '' when the other side acknowledged it, or the reason it failed. */
export class YappSender {
  private buf: Buffer = Buffer.alloc(0);
  private waiter: { want: (b: Buffer) => number; resolve: (r: Buffer | null) => void; timer: NodeJS.Timeout } | null = null;
  private stopped = '';

  constructor(private cb: SendCallbacks, private timeoutMs = 60_000) {}

  /** Takes data from the link. */
  feed(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    this.check();
  }

  /** stop from our side */
  cancel(reason = 'cancelled by user') {
    if (this.stopped) return;
    this.stopped = reason;
    this.cb.write(cancelFrame(reason));
    if (this.waiter) { const w = this.waiter; this.waiter = null; clearTimeout(w.timer); w.resolve(null); }
  }

  /** Gives the waiting step its answer once all of it is in. */
  private check() {
    const w = this.waiter;
    if (!w) return;
    const n = w.want(this.buf);
    if (n <= 0) return;
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    this.waiter = null;
    clearTimeout(w.timer);
    w.resolve(Buffer.from(out));
  }

  /**
   * Next reply frame: ACK x, NAK len reason or CAN len reason. Text before it (while
   * `textOk`) goes to the screen; anything else is a protocol error.
   */
  private reply(textOk: boolean, ms = this.timeoutMs): Promise<Buffer | null> {
    return new Promise(resolve => {
      const want = (b: Buffer) => {
        let i = 0;
        if (textOk) {
          while (i < b.length && b[i] !== ACK && b[i] !== NAK && b[i] !== CAN) i++;
          if (i) { this.cb.text(b.subarray(0, i)); this.buf = b.subarray(i); return want(this.buf); }
        }
        if (b.length < 2) return 0;
        if (b[0] === ACK) return 2;
        if (b[0] === NAK || b[0] === CAN) return b.length >= 2 + b[1] ? 2 + b[1] : 0;
        return 1;   // garbage: hand it over, the caller reports it
      };
      const timer = setTimeout(() => { if (this.waiter?.resolve === resolve) { this.waiter = null; resolve(null); } }, ms);
      this.waiter = { want, resolve, timer };
      this.check();
    });
  }

  /** Why the other side said no, in words. */
  private refused(r: Buffer) {
    const why = r.length > 2 ? r.subarray(2).toString('latin1') : '';
    if (r[0] === CAN) this.cb.write(Buffer.from([ACK, 0x05]));
    return `${r[0] === CAN ? 'cancelled' : 'refused'} by the other side${why ? ': ' + why : ''}`;
  }

  /** Sends a file. Gives '' when it went well, else what went wrong. */
  async send(name: string, data: Buffer, mtime: Date): Promise<string> {
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    this.cb.write(Buffer.from([ENQ, 0x01]));                                      // SI
    let r = await this.reply(true);
    if (this.stopped) return this.stopped;
    if (!r) return 'no answer: start the upload on the BBS first (for example YU), then send';
    if (r[0] !== ACK) return r[0] === NAK || r[0] === CAN ? this.refused(r) : 'unexpected answer to send-init';
    if (r[1] !== 0x01) return 'unexpected answer to send-init';

    const hdr = Buffer.from(`${name}\0${data.length}\0${yappDate(mtime)}\0`, 'latin1');
    this.cb.write(Buffer.concat([Buffer.from([SOH, hdr.length & 0xff]), hdr]));    // HD
    r = await this.reply(false);
    if (this.stopped) return this.stopped;
    if (!r) return 'no answer to the file header';
    if (r[0] === NAK || r[0] === CAN) return this.refused(r);
    let checksums: boolean;
    if (r[0] === ACK && r[1] === ACK) checksums = true;          // RT
    else if (r[0] === ACK && r[1] === 0x02) checksums = false;   // RF
    else return 'unexpected answer to the file header';

    let last = 0;
    for (let i = 0; i < data.length; i += 250) {
      if (this.stopped) return this.stopped;
      if (this.buf.length && (this.buf[0] === CAN || this.buf[0] === NAK)) {
        const c = await this.reply(false, 5000);
        return c ? this.refused(c) : 'cancelled by the other side';
      }
      const blk = data.subarray(i, i + 250);
      const parts = [Buffer.from([STX, blk.length]), blk];
      if (checksums) { let s = 0; for (const b of blk) s = (s + b) & 0xff; parts.push(Buffer.from([s])); }
      this.cb.write(Buffer.concat(parts));
      while (this.cb.queued() > 2048 && !this.stopped) await sleep(50);
      const now = Date.now();
      if (now - last > 500) { last = now; this.cb.progress({ name, done: i + blk.length, total: data.length }); }
    }
    this.cb.write(Buffer.from([ETX, 0x01]));                                      // EF
    // the link may still be carrying the file: allow for it before giving up on AF
    while (this.cb.queued() > 0 && !this.stopped) await sleep(100);
    r = await this.reply(false, this.timeoutMs * 2);
    if (this.stopped) return this.stopped;
    if (!r) return 'no end-of-file answer';
    if (r[0] === NAK || r[0] === CAN) return this.refused(r);
    if (r[0] !== ACK || r[1] !== 0x03) return 'unexpected end-of-file answer';
    this.cb.write(Buffer.from([EOT, 0x01]));                                      // ET
    await this.reply(false, 10_000);                                               // AT: not essential
    this.cb.progress({ name, done: data.length, total: data.length });
    return '';
  }
}
