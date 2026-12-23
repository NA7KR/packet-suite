/**
 * File Name fbb.ts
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
 * Part of : Forwarding
 * Purpose : What two BBSs say to each other while they exchange mail.
 *
 * FBB forward protocol (F6FBB's FORWARD.DOC): ascii FBB, compressed B (v0)
 * and B1 (with CRC16 and resume offsets), plus MBL/RLI fallback for sending.
 */
import type { Channel } from '../channel';
import type { Partner } from '../config';
import { Bbs, baseCall, partnerKey, splitHeaders, wireText } from '../core';
import type { Message } from '../db';
import { bus } from '../bus';
import { lzhufDecode, lzhufEncode } from '../lzhuf';

/** The four ways to forward, best first. */
export type FwdMode = 'b1' | 'b' | 'fbb' | 'mbl';
const SOH = 0x01, STX = 0x02, EOT = 0x04;
const T = 300_000;

/** The best way both sides know: the partner's setting and the letters in the other side's SID. */
export function negotiate(pref: Partner['protocol'], flags: string): FwdMode {
  const f = flags.toUpperCase();
  if (pref === 'mbl' || !f.includes('F')) return 'mbl';
  const b1 = /B1/.test(f), b = f.includes('B');
  if ((pref === 'auto' || pref === 'b1') && b1) return 'b1';
  if ((pref === 'auto' || pref === 'b1' || pref === 'b') && b) return 'b';
  return 'fbb';
}

/** Our own SID with only the letters of the chosen way. */
export function sidFor(bbs: Bbs, mode: FwdMode | 'auto') {
  const base = bbs.sid().slice(1, -1).split('-').slice(0, -1).join('-');
  const flags = mode === 'auto' || mode === 'b1' ? 'B1FHM$' : mode === 'b' ? 'BFHM$' : mode === 'fbb' ? 'FHM$' : 'HM$';
  return `[${base}-${flags}]`;
}

/** What one session did. */
export interface FwdStats { sent: number; received: number; rejected: number; error?: string }

/** After so many refusals (see Bbs.refusedMail) a message is given up for that partner. */
const MAX_REFUSED = 3;

/** The other side said something we cannot go on with; the session ends. */
class ProtocolError extends Error {}

/** We were called by a BBS that sent an F SID: they propose first. */
export async function answerForward(bbs: Bbs, ch: Channel, partner: Partner, remoteFlags: string) {
  const mode = negotiate(partner.protocol === 'mbl' ? 'mbl' : 'auto', remoteFlags);
  bus.info('forward', `${partner.call} called us, protocol ${mode.toUpperCase()}`);
  const st = await fbbExchange(bbs, ch, partner, mode, false);
  bus.emit('forward:session', { partner: partnerKey(partner.call), direction: 'in', ...st, ts: Date.now() });
}

/** The two hex digits after "F>": all proposal bytes and this add up to 0. */
const checksumOf = (lines: string[]) => {
  let s = 0;
  for (const l of lines) { for (const c of Buffer.from(l + '\r', 'latin1')) s = (s + c) & 0xff; }
  return ((-s) & 0xff).toString(16).toUpperCase().padStart(2, '0');
};

function atOf(bbs: Bbs, m: Message) { return m.at_bbs || bbs.mailCall; }

/**
 * Mail waiting for a partner that can be offered. The proposal and S lines are fields separated by spaces, so one
 * with a space in it (or empty) shifts the rest: wrong addressee, distribution and BID at the partner. Such a message
 * stays here, marked rejected for this partner; the sysop can correct its address and re-route it.
 */
function sendable(bbs: Bbs, pc: string): Message[] {
  return bbs.store.pendingFor(pc).filter(m => {
    const fields = { from: m.from_call, '@': atOf(bbs, m), to: m.to_call, BID: m.bid };
    const bad = Object.entries(fields).find(([, v]) => !/^[\x21-\x7e]+$/.test(v));
    if (!bad) return true;
    bbs.store.setFwd(m.num, pc, 'rejected');
    bus.warn('forward', `${pc}: #${m.num} not sent, its ${bad[0]} field "${bad[1]}" is not one word; edit the message and re-route it`);
    return false;
  });
}

/**
 * Run the proposal / FS / data cycle until both sides are empty.
 * caller: we connected, so we propose first.
 */
export async function fbbExchange(bbs: Bbs, ch: Channel, partner: Partner, mode: FwdMode, caller: boolean): Promise<FwdStats> {
  const pc = partnerKey(partner.call);
  const stats: FwdStats = { sent: 0, received: 0, rejected: 0 };
  const compressed = mode === 'b1' || mode === 'b';
  const blockSize = partner.blockSize || bbs.cfg.forwarding.blockSize || 10000;
  ch.eol = '\r';
  ch.setState(`forward ${pc} ${mode.toUpperCase()}`);
  let myTurn = caller;
  let theyHadNone = false;
  /** sent in the last block, committed once the other side carries on */
  let awaitingAck: Message[] = [];
  const offered = new Set<number>();
  const suspect = bbs.refusedMail.get(pc) ?? new Map<number, number>();
  bbs.refusedMail.set(pc, suspect);

  /** The next line that is not empty; null = the link is gone. */
  const readCmd = async () => {
    for (;;) {
      const l = await ch.readLine(T);
      if (l === null) return null;
      const t = l.trim();
      if (t) return t;
    }
  };
  /** The other side went on with FF, FQ or proposals, so it has what we sent last: mark it as sent. */
  const commit = () => {
    for (const m of awaitingAck) {
      bbs.store.setFwd(m.num, pc, 'sent');
      if (bbs.store.allForwarded(m.num) && m.type !== 'B') bbs.store.setStatus(m.num, 'F');
      bbs.wpDone(m.num);
      suspect.delete(m.num);
      stats.sent++;
    }
    awaitingAck = [];
  };
  /**
   * The other side answered our data with an error. It took the messages before the bad one, and says so the next
   * time, so the first one is to blame sooner or later. From now on it goes after all other mail and alone. It is
   * only given up when the partner keeps taking other mail; if not, the fault may well be the partner's.
   */
  const refusedData = (why: string) => {
    const m = awaitingAck[0];
    const n = (suspect.get(m.num) ?? 0) + (suspect.has(m.num) && stats.sent > 0 ? 1 : 0);
    suspect.set(m.num, n);
    if (n < MAX_REFUSED) return;
    suspect.delete(m.num);
    awaitingAck.shift();
    bbs.store.setFwd(m.num, pc, 'rejected');
    stats.rejected++;
    bus.warn('forward', `${pc} refuses #${m.num} "${m.subject.slice(0, 40)}" every time (${why}); given up for this partner. Queue it again on the Messages page if you want.`);
    bbs.wpDone(m.num);
  };

  try {
    for (let round = 0; round < 10000; round++) {
      if (ch.closed) throw new ProtocolError('link lost');
      if (myTurn) {
        const pending = sendable(bbs, pc).filter(m => !offered.has(m.num))
          .sort((a, b) => Number(suspect.has(a.num)) - Number(suspect.has(b.num)));
        const batch: Message[] = [];
        let total = 0;
        for (const m of pending) {
          const sz = Buffer.byteLength(wireText(m), 'latin1');
          if (batch.length && (suspect.has(m.num) || batch.length >= 5 || total + sz > blockSize)) break;
          batch.push(m);
          total += sz;
        }
        if (!batch.length) {
          if (theyHadNone) { ch.writeLine('FQ'); break; }
          ch.writeLine('FF');
          myTurn = false;
          continue;
        }
        const lines = batch.map(m =>
          `${mode === 'fbb' ? 'FB' : 'FA'} ${m.type} ${m.from_call} ${atOf(bbs, m)} ${m.to_call} ${m.bid} ${Buffer.byteLength(wireText(m), 'latin1')}`);
        for (const l of lines) ch.writeLine(l);
        ch.writeLine(compressed ? `F> ${checksumOf(lines)}` : 'F>');
        const fs = await readCmd();
        if (fs === null) throw new ProtocolError('link lost waiting for FS');
        if (fs.startsWith('***')) throw new ProtocolError(`remote: ${fs}`);
        if (!/^FS\s/i.test(fs)) throw new ProtocolError(`expected FS, got "${fs}"`);
        const answers = parseFS(fs.slice(3).trim());
        if (answers.length !== batch.length) throw new ProtocolError(`FS has ${answers.length} answers for ${batch.length} proposals`);
        for (let i = 0; i < batch.length; i++) {
          const m = batch[i], a = answers[i];
          offered.add(m.num);
          if (a.code === '+' || a.code === 'H') {
            if (compressed) await sendCompressed(ch, m, mode, a.offset ?? 0);
            else sendAscii(ch, m);
            awaitingAck.push(m);
          } else if (a.code === '-') {
            suspect.delete(m.num);
            bbs.store.setFwd(m.num, pc, 'sent');
            if (bbs.store.allForwarded(m.num) && m.type !== 'B') bbs.store.setStatus(m.num, 'F');
            bbs.wpDone(m.num);
          } else if (a.code === 'R' || a.code === 'E') {
            bbs.store.setFwd(m.num, pc, 'rejected');
            stats.rejected++;
            bus.warn('forward', `${pc} rejected #${m.num} (${a.code})`);
            bbs.wpDone(m.num);
          }
          // '=' later: stays pending for the next session
        }
        await ch.drain(0);
        myTurn = false;
        theyHadNone = false;
      } else {
        const cmd = await readCmd();
        if (cmd === null) throw new ProtocolError('link lost');
        const up = cmd.toUpperCase();
        // only these mean that it took our last block; after an error ("*** ...") or noise that mail stays in the queue
        if (up === 'FF' || up === 'FQ' || /^F[AB]\s/.test(up)) commit();
        if (up === 'FF') { theyHadNone = true; myTurn = true; continue; }
        if (up === 'FQ') break;
        if (up.startsWith('***')) {
          if (awaitingAck.length) refusedData(cmd);
          throw new ProtocolError(`remote: ${cmd}`);
        }
        if (/^F[AB]\s/.test(up)) {
          const props: string[] = [cmd];
          let end = '';
          for (;;) {
            const l = await readCmd();
            if (l === null) throw new ProtocolError('link lost in proposal');
            if (l.toUpperCase().startsWith('F>')) { end = l; break; }
            if (!/^F[AB]\s/i.test(l)) throw new ProtocolError(`bad proposal line "${l}"`);
            props.push(l);
            if (props.length > 5) throw new ProtocolError('more than 5 proposals');
          }
          const cs = end.slice(2).trim();
          if (cs && compressed && cs.toUpperCase() !== checksumOf(props)) {
            ch.writeLine('*** Checksum error in proposal');
            throw new ProtocolError('proposal checksum error');
          }
          const parsed = props.map(parseProposal);
          const answers = parsed.map(p => {
            if (!p) return 'R';
            // in compressed mode FB means a compressed binary file, which FBB never implemented either
            if (p.compressed !== compressed) return mode === 'b1' ? 'R' : '-';
            if (bbs.store.bidExists(p.bid)) return '-';
            if (bbs.receiving.has(p.bid)) return '=';
            if (p.size > bbs.cfg.limits.maxMessageSize) return mode === 'b1' ? 'R' : '-';
            return '+';
          });
          ch.writeLine(`FS ${answers.join('')}`);
          for (let i = 0; i < parsed.length; i++) {
            const p = parsed[i];
            if (!p || answers[i] !== '+') continue;
            bbs.receiving.add(p.bid);
            try {
              const msg = p.compressed ? await recvCompressed(ch, mode) : await recvAscii(ch);
              if (bbs.store.bidExists(p.bid)) continue;
              const { headers, body } = splitHeaders(msg.text);
              bbs.post({
                type: p.type, from: p.from, to: p.to, at: p.at, subject: msg.title, body, headers, bid: p.bid, source: pc,
              });
              stats.received++;
            } finally {
              bbs.receiving.delete(p.bid);
            }
          }
          theyHadNone = false;
          myTurn = true;
          continue;
        }
        bus.warn('forward', `${pc}: ignoring "${cmd.slice(0, 80)}"`);
      }
    }
  } catch (e) {
    stats.error = (e as Error).message;
    bus.warn('forward', `${pc}: ${stats.error}${awaitingAck.length ? `; not confirmed, so kept in the queue: ${awaitingAck.map(m => `#${m.num}`).join(' ')}` : ''}`);
  } finally {
    if (!ch.closed) ch.disconnect();
  }
  bus.info('forward', `${pc} session done: ${stats.sent} sent, ${stats.received} received${stats.rejected ? `, ${stats.rejected} rejected` : ''}${stats.error ? ` (${stats.error})` : ''}`);
  return stats;
}

/** The answer to one proposal; `offset` = carry on from there. */
interface Answer { code: '+' | '-' | '=' | 'R' | 'E' | 'H'; offset?: number }

/** The answers in an FS line, one for each proposal. */
export function parseFS(s: string): Answer[] {
  const out: Answer[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i].toUpperCase();
    if (c === '+' || c === 'Y') out.push({ code: '+' });
    else if (c === '-' || c === 'N') out.push({ code: '-' });
    else if (c === '=' || c === 'L') out.push({ code: '=' });
    else if (c === 'R' || c === 'E' || c === 'H') out.push({ code: c });
    else if (c === '!') {
      let j = i + 1;
      while (j < s.length && /\d/.test(s[j])) j++;
      out.push({ code: '+', offset: Number(s.slice(i + 1, j)) || 0 });
      i = j - 1;
    }
  }
  return out;
}

/** One message that is offered to us. */
interface Proposal { compressed: boolean; type: 'P' | 'B' | 'T'; from: string; at: string; to: string; bid: string; size: number }

/** Read one FA / FB line; null = not a good one. */
export function parseProposal(line: string): Proposal | null {
  const t = line.trim().split(/\s+/);
  if (t.length < 7) return null;
  const type = t[1].toUpperCase();
  if (type !== 'P' && type !== 'B' && type !== 'T') return null;
  return {
    compressed: t[0].toUpperCase() === 'FA',
    type, from: t[2].toUpperCase(), at: t[3].toUpperCase(), to: t[4].toUpperCase(), bid: t[5].toUpperCase(), size: Number(t[6]) || 0,
  };
}

// ---------------------------------------------------------------- data

/** One message as plain text: title, text, Ctrl-Z. */
function sendAscii(ch: Channel, m: Message) {
  ch.writeLine(m.subject);
  ch.write(wireText(m));
  ch.writeLine('\x1a');
}

/** Receive one message as plain text. */
async function recvAscii(ch: Channel): Promise<{ title: string; text: string }> {
  const title = await ch.readLine(T);
  if (title === null) throw new ProtocolError('link lost reading title');
  const lines: string[] = [];
  for (;;) {
    const l = await ch.readLine(T);
    if (l === null) throw new ProtocolError('link lost reading message');
    const z = l.indexOf('\x1a');
    if (z >= 0) { if (z > 0) lines.push(l.slice(0, z)); break; }
    lines.push(l);
  }
  return { title: title.trim(), text: lines.join('\n') };
}

/**
 * One message packed for the B and B1 ways: title, blocks of compressed data, checksum. RC in bbs/session.ts sends
 * the same.
 */
export function buildCompressed(m: Pick<Message, 'subject' | 'headers' | 'body'>, mode: 'b1' | 'b', offset = 0): Buffer {
  const text = wireText(m).replace(/\n/g, '\r\n');
  const comp = lzhufEncode(Buffer.from(text, 'latin1'), mode === 'b1' ? 1 : 0);
  // B1 restart (the partner answered !offset), as LinBPQ and LinFBB do it: the offset counts from the start of
  // the compressed file, the 6-byte CRC + length header included; the header goes first in a block of its own
  // (BPQ checks that block is exactly 6 bytes, else "*** Restart Header Missing."), then the data from the offset.
  const restart = mode === 'b1' && offset > 0;
  const data = restart ? comp.subarray(Math.max(offset, 6)) : comp.subarray(offset);
  const title = Buffer.from(m.subject.slice(0, 80) || '(no subject)', 'latin1');
  const off = Buffer.from(String(offset), 'latin1');
  const parts: Buffer[] = [Buffer.from([SOH, title.length + off.length + 2]), title, Buffer.from([0]), off, Buffer.from([0])];
  let sum = 0;
  if (restart) {
    const head = comp.subarray(0, 6);
    for (const b of head) sum = (sum + b) & 0xff;
    parts.push(Buffer.from([STX, 6]), head);
  }
  for (let i = 0; i < data.length; i += 250) {
    const blk = data.subarray(i, i + 250);
    for (const b of blk) sum = (sum + b) & 0xff;
    parts.push(Buffer.from([STX, blk.length & 0xff]), blk);
  }
  parts.push(Buffer.from([EOT, (-sum) & 0xff]));
  return Buffer.concat(parts);
}

/** Send one packed message. */
async function sendCompressed(ch: Channel, m: Message, mode: FwdMode, offset: number) {
  ch.writeBin(buildCompressed(m, mode === 'b' ? 'b' : 'b1', offset));
  await ch.drain(8192);
}

/** Receive one packed message; a wrong checksum or CRC ends the session, so nothing damaged is stored. */
async function recvCompressed(ch: Channel, mode: FwdMode): Promise<{ title: string; text: string }> {
  /** Exactly this many bytes. */
  const need = async (n: number) => {
    const b = await ch.readBytes(n, T);
    if (!b) throw new ProtocolError('link lost during compressed message');
    return b;
  };
  const soh = await need(1);
  if (soh[0] !== SOH) throw new ProtocolError(`expected SOH, got 0x${soh[0].toString(16)}`);
  const hl = (await need(1))[0];
  const hdr = await need(hl);
  const z = hdr.indexOf(0);
  const title = hdr.subarray(0, z < 0 ? hdr.length : z).toString('latin1');
  const chunks: Buffer[] = [];
  let sum = 0;
  for (;;) {
    const t = (await need(1))[0];
    if (t === STX) {
      const n = (await need(1))[0] || 256;
      const d = await need(n);
      for (const b of d) sum = (sum + b) & 0xff;
      chunks.push(d);
    } else if (t === EOT) {
      const cs = (await need(1))[0];
      if (((sum + cs) & 0xff) !== 0) {
        ch.writeLine('*** Erreur checksum');
        throw new ProtocolError('message checksum error');
      }
      break;
    } else {
      throw new ProtocolError(`bad block type 0x${t.toString(16)}`);
    }
  }
  const data = Buffer.concat(chunks);
  let plain: Buffer;
  try {
    plain = lzhufDecode(data, mode === 'b' ? 0 : 1);
  } catch (e) {
    ch.writeLine('*** Erreur CRC');
    throw new ProtocolError(`decompression failed: ${(e as Error).message}`);
  }
  return { title, text: plain.toString('latin1').replace(/\r\n?/g, '\n').replace(/\x1a.*$/s, '') };
}

// ---------------------------------------------------------------- MBL/RLI (sending side)

/** Does a "NO" mean that the partner has the message already? A bare NO does; with a reason, the reason tells. */
const isDuplicate = (answer: string) => /^NO[\s.!-]*$/.test(answer) || !/\b(BAD|INVALID)\b/.test(answer) && /\b(BID|MID|DUPE?|DUPLICATE|ALREADY|HAVE)\b/.test(answer);

/**
 * MBL/RLI sending: S commands, OK/NO, text, ^Z, wait for the prompt. reverse: they called us and asked with F>,
 * so we end with "*** DONE" instead of B.
 */
export async function mblSend(bbs: Bbs, ch: Channel, partner: Partner, reverse = false): Promise<FwdStats> {
  const pc = partnerKey(partner.call);
  const stats: FwdStats = { sent: 0, received: 0, rejected: 0 };
  ch.eol = '\r';
  ch.setState(`forward ${pc} MBL`);
  try {
    for (const m of sendable(bbs, pc)) {
      ch.writeLine(`S${m.type} ${m.to_call} @ ${atOf(bbs, m)} < ${m.from_call} $${m.bid}`);
      let answer = '';
      for (;;) {
        const l = await ch.readLine(T);
        if (l === null) throw new ProtocolError('link lost');
        if (/^(OK|NO)/i.test(l.trim())) { answer = l.trim().toUpperCase(); break; }
      }
      if (answer.startsWith('NO')) {
        if (isDuplicate(answer)) {
          bbs.store.setFwd(m.num, pc, 'sent');
          if (bbs.store.allForwarded(m.num) && m.type !== 'B') bbs.store.setStatus(m.num, 'F');
        } else {
          stats.rejected++;
          bbs.store.setFwd(m.num, pc, 'rejected');
          bus.warn('forward', `${pc} rejected #${m.num}: ${answer.slice(0, 80)}`);
        }
        bbs.wpDone(m.num);
        continue;
      }
      ch.writeLine(m.subject);
      ch.write(wireText(m));
      ch.writeLine('\x1a');
      let tooLong = false;
      for (;;) {
        const l = await ch.readLine(T);
        if (l === null) throw new ProtocolError('link lost after message');
        if (/^\*\*\*.*too (long|large|big)/i.test(l.trim())) tooLong = true;
        if (l.trim().endsWith('>')) break;
      }
      if (tooLong) {
        stats.rejected++;
        bbs.store.setFwd(m.num, pc, 'rejected');
        bus.warn('forward', `${pc} rejected #${m.num}: too long`);
        bbs.wpDone(m.num);
        continue;
      }
      bbs.store.setFwd(m.num, pc, 'sent');
      if (bbs.store.allForwarded(m.num) && m.type !== 'B') bbs.store.setStatus(m.num, 'F');
      bbs.wpDone(m.num);
      stats.sent++;
    }
    ch.writeLine(reverse ? '*** DONE' : 'B');
  } catch (e) {
    stats.error = (e as Error).message;
    bus.warn('forward', `${pc} (MBL): ${stats.error}`);
  } finally {
    // logged both ways, so a working MBL session (JNOS, BPQ in MBL mode) shows in the log, not only the failures
    if (reverse) bus.info('forward', `${pc} reverse forward (MBL, F>): ${stats.sent} sent${stats.error ? ` (${stats.error})` : ''}`);
    else bus.info('forward', `${pc} session done (MBL): ${stats.sent} sent${stats.rejected ? `, ${stats.rejected} rejected` : ''}${stats.error ? ` (${stats.error})` : ''}`);
    setTimeout(() => { if (!ch.closed) ch.disconnect(); }, 3000);
  }
  return stats;
}
