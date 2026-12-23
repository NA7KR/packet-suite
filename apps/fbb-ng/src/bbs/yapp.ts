/**
 * File Name yapp.ts
 * NA7KR Packet Suite - FBB-NG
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
 * Part of : BBS session
 * Purpose : YAPP file transfer to and from a user.
 *
 * YAPP binary file transfer (WA7MBL), as in FBB's file server: YD / YU.
 * Supports YAPP-C checksums when the other side asks for them.
 */
import type { Channel } from '../channel';

const SOH = 0x01, STX = 0x02, ETX = 0x03, EOT = 0x04, ENQ = 0x05, ACK = 0x06, NAK = 0x15, CAN = 0x18;
/** how long to wait for the other side's reply (after the link has carried what we sent) */
export const yappTiming = { replyMs: 120_000 };

/** Stop the transfer and say why. */
async function cancel(ch: Channel, reason: string) {
  const r = Buffer.from(reason.slice(0, 200), 'latin1');
  ch.writeBin(Buffer.concat([Buffer.from([CAN, r.length]), r]));
}

/** the reason after NAK / CAN: `r` holds the frame's first two bytes (type, length) */
async function readReason(ch: Channel, r: Buffer) {
  if (!r[1]) return '';
  return (await ch.readBytes(r[1], yappTiming.replyMs))?.toString('latin1') ?? '';
}

/**
 * The other side's reply. The wait starts once the link has carried what we sent: a long file
 * over RF, or a slow Internet link, can take longer than the timeout to get there.
 */
async function reply(ch: Channel, ms = yappTiming.replyMs) {
  await ch.drain(0);
  if (ch.closed) return null;
  return ch.readBytes(2, ms);
}

/** The other side said no: read why, and confirm a cancel. */
async function refused(ch: Channel, r: Buffer) {
  const why = await readReason(ch, r);
  if (r[0] === CAN) ch.writeBin(Buffer.from([ACK, 0x05]));   // CA
  return `refused: ${why || 'by receiver'}`;
}

/** Send `data` as `name` to the user's YAPP receiver. Returns an error text or '' on success. */
export async function yappSend(ch: Channel, name: string, data: Buffer, mtime: Date): Promise<string> {
  ch.flushInput();
  ch.writeBin(Buffer.from([ENQ, 0x01]));
  let r = await reply(ch);
  if (!r) return 'timeout waiting for receiver';
  if (r[0] === NAK || r[0] === CAN) return refused(ch, r);
  if (r[0] !== ACK || r[1] !== 0x01) return 'unexpected reply to send-init';

  // header: SOH len name NUL size NUL [yappc date NUL]
  const dosDate = ((mtime.getFullYear() - 1980) << 9) | ((mtime.getMonth() + 1) << 5) | mtime.getDate();
  const dosTime = (mtime.getHours() << 11) | (mtime.getMinutes() << 5) | Math.floor(mtime.getSeconds() / 2);
  // the length is one byte, so a very long name is cut; its extension stays
  const rest = `\0${data.length}\0${((dosDate << 16) | dosTime).toString(16).padStart(8, '0')}\0`;
  const max = 255 - rest.length;
  const ext = /\.[^.]{1,10}$/.exec(name)?.[0] ?? '';
  const short = name.length > max ? name.slice(0, max - ext.length) + ext : name;
  const hdr = Buffer.from(short + rest, 'latin1');
  ch.writeBin(Buffer.concat([Buffer.from([SOH, hdr.length & 0xff]), hdr]));
  r = await reply(ch);
  if (!r) return 'timeout waiting for header ack';
  if (r[0] === NAK || r[0] === CAN) return refused(ch, r);
  let checksum = false;
  if (r[0] === ACK && r[1] === ACK) checksum = true; // RT: YAPP-C
  else if (r[0] === ACK && r[1] === 0x02) checksum = false; // RF
  else if (r[0] === ACK && r[1] === 0x05) return 'receiver cancelled';
  else return 'unexpected reply to header';

  for (let i = 0; i < data.length; i += 250) {
    const blk = data.subarray(i, i + 250);
    const parts = [Buffer.from([STX, blk.length & 0xff]), blk];
    if (checksum) { let s = 0; for (const b of blk) s = (s + b) & 0xff; parts.push(Buffer.from([s])); }
    ch.writeBin(Buffer.concat(parts));
    await ch.drain(2048);
    if (ch.closed) return 'link lost';
  }
  ch.writeBin(Buffer.from([ETX, 0x01]));
  r = await reply(ch);
  if (r && (r[0] === NAK || r[0] === CAN)) return refused(ch, r);
  if (!r || r[0] !== ACK || r[1] !== 0x03) return 'no end-of-file ack';
  ch.writeBin(Buffer.from([EOT, 0x01]));
  await reply(ch, 10_000); // AT, not essential
  return '';
}

/** Receive one file from the user's YAPP sender. */
export async function yappReceive(ch: Channel, maxSize: number): Promise<{ name: string; data: Buffer } | { error: string }> {
  let b = await ch.readBytes(2, yappTiming.replyMs);
  if (!b) return { error: 'timeout waiting for sender' };
  if (b[0] !== ENQ) return { error: 'sender did not start YAPP' };
  ch.writeBin(Buffer.from([ACK, 0x01]));

  b = await ch.readBytes(2, yappTiming.replyMs);
  if (!b) return { error: 'timeout waiting for header' };
  if (b[0] === CAN) { await readReason(ch, b); ch.writeBin(Buffer.from([ACK, 0x05])); return { error: 'cancelled by sender' }; }
  if (b[0] !== SOH) return { error: 'bad header' };
  const hdr = await ch.readBytes(b[1] || 256, yappTiming.replyMs);
  if (!hdr) return { error: 'timeout reading header' };
  const [name, sizeStr] = hdr.toString('latin1').split('\0');
  const size = parseInt(sizeStr, 10) || 0;
  if (size > maxSize) {
    await cancel(ch, `file too large (max ${maxSize})`);
    return { error: `file too large (${size})` };
  }
  ch.writeBin(Buffer.from([ACK, 0x02]));

  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const t = await ch.readBytes(2, yappTiming.replyMs);
    if (!t) return { error: 'timeout during transfer' };
    if (t[0] === STX) {
      const d = await ch.readBytes(t[1] || 256, yappTiming.replyMs);
      if (!d) return { error: 'timeout during transfer' };
      chunks.push(d);
      total += d.length;
      if (total > maxSize) { await cancel(ch, 'too large'); return { error: 'file too large' }; }
    } else if (t[0] === ETX) {
      if (/^\d+$/.test(sizeStr ?? '') && total !== size) {
        await cancel(ch, `wrong size: ${total} of ${size} bytes`);
        return { error: `wrong size: ${total} bytes came, the header said ${size}` };
      }
      ch.writeBin(Buffer.from([ACK, 0x03]));
    } else if (t[0] === EOT) {
      ch.writeBin(Buffer.from([ACK, 0x04]));
      break;
    } else if (t[0] === CAN) {
      await readReason(ch, t);
      ch.writeBin(Buffer.from([ACK, 0x05]));
      return { error: 'cancelled by sender' };
    } else {
      await cancel(ch, 'protocol error');
      return { error: 'protocol error' };
    }
  }
  return { name: (name || 'upload.bin').replace(/^.*[\\/]/, ''), data: Buffer.concat(chunks) };
}
