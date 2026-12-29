/**
 * File Name forward.test.ts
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
 * Part of : Tests
 * Purpose : Two whole BBSs that forward to each other, and a telnet user.
 *
 * End to end: two BBSs in one process, a telnet user, and forwarding
 * between them in every protocol (B1, B, FBB ascii, MBL) and both directions.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Channel } from '../channel';
import { buildCompressed, fbbExchange, parseFS, parseProposal } from '../forward/fbb';
import { lzhufDecode } from '../lzhuf';
import { bus, LogEntry } from '../bus';
import { badAt } from '../core';
import { sendWpUpdates } from '../housekeeping';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.FBB_QUIET = '1';

const PORT_A = testPorts(), PORT_B = PORT_A + 1;

/** A data folder with these settings. */
function mkData(name: string, cfg: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fbbng-${name}-`));
  fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(cfg, null, 2));
  return dir;
}

/** Settings for one of the two BBSs, with the other as its partner. */
function cfgFor(call: string, area: string, port: number, partner: any) {
  const c: any = defaultConfig();
  c.bbs.call = call;
  c.bbs.hierarchy = `${call}.${area}.XX.USA.NOAM`;
  c.bbs.sysopCall = call;
  c.telnet.port = port;
  c.telnet.bind = '127.0.0.1';
  c.web.enabled = false;
  c.agw = [];
  c.forwarding.partners = [partner];
  return c;
}

const dirA = mkData('a', cfgFor('AA1AAA', '#TST1', PORT_A, {
  call: 'BB1BBB', enabled: true, intervalMin: 0, protocol: 'auto',
  connect: { via: 'telnet', host: '127.0.0.1', port: PORT_B, password: 'pwAonB' },
  routes: ['*.#TST2.*'], bulletins: ['WW', 'USA'],
}));
const dirB = mkData('b', cfgFor('BB1BBB', '#TST2', PORT_B, {
  call: 'AA1AAA', enabled: true, intervalMin: 0, protocol: 'auto', password: 'pwAonB',
  connect: { via: 'telnet', host: '127.0.0.1', port: PORT_A },
  routes: ['*.#TST1.*'], bulletins: ['WW', 'USA'],
}));

const A = boot(dirA);
const B = boot(dirB);

after(() => {
  A.forwarder.stop(); B.forwarder.stop();
  setTimeout(() => process.exit(0), 200).unref();
});

/** A telnet user: send() types a line, waitFor() waits for a text. */
class Term {
  buf = '';
  sock: net.Socket;
  /** Connect to a BBS. */
  constructor(port: number) {
    this.sock = net.connect({ host: '127.0.0.1', port });
    this.sock.on('data', d => { this.buf += d.toString('latin1').replace(/\xff[\xfb-\xfe]./gs, ''); });
  }
  /** Wait until this text has come; gives everything up to there. */
  async waitFor(s: string | RegExp, ms = 5000) {
    const t0 = Date.now();
    for (;;) {
      const i = typeof s === 'string' ? this.buf.indexOf(s) : this.buf.search(s);
      if (i >= 0) { const out = this.buf; this.buf = this.buf.slice(i + (typeof s === 'string' ? s.length : 1)); return out; }
      if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${s}; got: ${JSON.stringify(this.buf.slice(-400))}`);
      await new Promise(r => setTimeout(r, 20));
    }
  }
  /** One line and Enter. */
  send(line: string) { this.sock.write(line + '\r\n'); }
  /** send a command and return everything up to the next prompt */
  async cmd(line: string) { this.buf = ''; this.send(line); return this.waitFor('AA1AAA BBS >'); }
  /** Hang up. */
  close() { this.sock.destroy(); }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test('protocol helpers', () => {
  assert.deepEqual(parseFS('+-=R!120H').map(a => a.code), ['+', '-', '=', 'R', '+', 'H']);
  assert.equal(parseFS('Y!3350')[1].offset, 3350);
  const p = parseProposal('FA P F6FBB FC1GHV.FFPC.FRA.EU FC1MVP 24657_F6FBB 1345');
  assert.deepEqual(p, { compressed: true, type: 'P', from: 'F6FBB', at: 'FC1GHV.FFPC.FRA.EU', to: 'FC1MVP', bid: '24657_F6FBB', size: 1345 });
  // compressed block round trip
  const blk = buildCompressed({ subject: 'Hi', headers: 'R:251117/1200Z @:X', body: 'line one\nline two' }, 'b1');
  assert.equal(blk[0], 1);
  const hl = blk[1];
  const data: Buffer[] = [];
  let i = 2 + hl;
  while (blk[i] === 2) { const n = blk[i + 1] || 256; data.push(blk.subarray(i + 2, i + 2 + n)); i += 2 + n; }
  assert.equal(blk[i], 4);
  assert.equal(lzhufDecode(Buffer.concat(data), 1).toString('latin1'), 'R:251117/1200Z @:X\r\n\r\nline one\r\nline two\r\n');
});

test('B1 restart (!offset) is sent the way LinBPQ expects: 6-byte header block, then data from the offset', () => {
  const m = { subject: 'Long one', headers: 'R:251205/1200Z @:X', body: Array.from({ length: 200 }, (_, i) => `line ${i} of a long bulletin ${'abc'.repeat(i % 7)}`).join('\n') };
  const blocks = (blk: Buffer) => {
    const out: Buffer[] = [];
    let i = 2 + blk[1], sum = 0;
    while (blk[i] === 2) { const n = blk[i + 1] || 256; const d = blk.subarray(i + 2, i + 2 + n); for (const b of d) sum = (sum + b) & 0xff; out.push(d); i += 2 + n; }
    assert.equal(blk[i], 4, 'EOT');
    assert.equal((sum + blk[i + 1]) & 0xff, 0, 'checksum over every data byte sent, the header block included');
    return out;
  };
  const full = Buffer.concat(blocks(buildCompressed(m, 'b1')));
  const offset = 300; // what the partner already has, counted from the start of the compressed file
  const blk = buildCompressed(m, 'b1', offset);
  assert.equal(blk.subarray(2, 2 + blk[1]).toString('latin1'), `Long one\x00${offset}\x00`);
  const bs = blocks(blk);
  assert.equal(bs[0].length, 6, 'first block is the 6-byte restart header alone');
  assert.deepEqual(bs[0], full.subarray(0, 6));
  // LinBPQ drops the header block and appends the rest to what it already has
  const rebuilt = Buffer.concat([full.subarray(0, offset), ...bs.slice(1)]);
  assert.deepEqual(rebuilt, full);
  assert.match(lzhufDecode(rebuilt, 1).toString('latin1'), /line 199 of a long bulletin/);
});

test('telnet user logs in, sends private mail and a bulletin', async () => {
  const t = new Term(PORT_A);
  await t.waitFor('Callsign :');
  t.send('kc1usr');
  await t.waitFor('New password :');
  t.send('hunter22');
  await t.waitFor('Repeat password :');
  t.send('hunter22');
  await t.waitFor('AA1AAA BBS >');
  t.send('N Kevin');
  await t.waitFor('Updated.');
  t.send('SP KC2XYZ @ BB1BBB.#TST2.XX.USA.NOAM');
  await t.waitFor('Subject :');
  t.send('Test private');
  await t.waitFor('end with /EX');
  t.send('Hello across the link.');
  t.send('Second line.');
  t.send('/EX');
  await t.waitFor(/Msg #\d+ saved/);
  await t.waitFor('AA1AAA BBS >');
  t.send('SB TEST @ WW');
  await t.waitFor('Subject :');
  t.send('Bulletin one');
  t.send('Everybody gets this.');
  t.send('/EX');
  await t.waitFor(/Msg #\d+ saved/);
  await t.waitFor('AA1AAA BBS >');
  const ls = await t.cmd('LL 5');
  assert.match(ls, /KC2XYZ/);
  assert.match(ls, /TEST/);
  t.send('B');
  await t.waitFor('73');
  t.close();

  const q = A.bbs.store.fwdCounts();
  assert.equal(q.BB1BBB.pending, 2);
});

test('B1 compressed forward A -> B, and B returns mail in the same session', async () => {
  // something waiting on B for a user at A
  B.bbs.post({ type: 'P', from: 'BB1BBB', to: 'KC1USR', at: 'AA1AAA.#TST1.XX.USA.NOAM', subject: 'Reply from B', body: 'Got it, thanks.' });
  const st = await A.forwarder.run(A.bbs.partner('BB1BBB')!);
  assert.ok(st, 'forward ran');
  assert.equal(st!.error, undefined);
  assert.equal(st!.sent, 2);
  assert.equal(st!.received, 1);
  await sleep(300);

  const onB = B.bbs.store.listMessages({});
  const priv = onB.find(m => m.to_call === 'KC2XYZ')!;
  assert.ok(priv, 'private arrived on B');
  const full = B.bbs.store.getMessage(priv.num)!;
  assert.equal(full.body, 'Hello across the link.\nSecond line.');
  assert.equal(full.source, 'BB1BBB'.replace('BB1BBB', 'AA1AAA'));
  assert.match(full.headers, /^R:\d{6}\/\d{4}Z @:BB1BBB/);
  assert.match(full.headers, /@:AA1AAA\.#TST1/);
  assert.ok(onB.find(m => m.type === 'B' && m.to_call === 'TEST'), 'bulletin arrived on B');

  const onA = A.bbs.store.listMessages({ mineFor: 'KC1USR' });
  assert.equal(onA.length, 1);
  assert.equal(A.bbs.store.getMessage(onA[0].num)!.body, 'Got it, thanks.');
  assert.equal(A.bbs.store.fwdCounts().BB1BBB.pending, 0);
  // the bulletin must not bounce back to A
  assert.equal(B.bbs.store.fwdCounts().AA1AAA?.pending ?? 0, 0);
});

test('duplicate BID is refused with -', async () => {
  for (let i = 0; i < 50 && [...A.bbs.channels, ...B.bbs.channels].length; i++) await sleep(100);
  const m = A.bbs.store.listMessages({ type: 'B' })[0];
  A.bbs.store.setFwd(m.num, 'BB1BBB', 'pending');
  const before = B.bbs.store.listMessages({}).length;
  const st = await A.forwarder.run(A.bbs.partner('BB1BBB')!);
  assert.equal(st!.error, undefined);
  assert.equal(B.bbs.store.listMessages({}).length, before);
  assert.equal(A.bbs.store.fwdCounts().BB1BBB.pending, 0);
});

for (const proto of ['b', 'fbb', 'mbl'] as const) {
  test(`forward with protocol ${proto}`, async () => {
    for (let i = 0; i < 50 && [...A.bbs.channels, ...B.bbs.channels].length; i++) await sleep(100);
    const p = A.bbs.partner('BB1BBB')!;
    p.protocol = proto;
    const body = `Protocol ${proto} test\nwith two lines and some text ${'x'.repeat(300)}`;
    const msg = A.bbs.post({ type: 'P', from: 'KC1USR', to: 'KC3ABC', at: 'BB1BBB', subject: `via ${proto}`, body });
    const logs: LogEntry[] = [];
    const onLog = (e: LogEntry) => logs.push(e);
    bus.on('log', onLog);
    const st = await A.forwarder.run(p);
    bus.off('log', onLog);
    assert.equal(st!.error, undefined, `error: ${st!.error}`);
    assert.equal(st!.sent, 1);
    // every protocol logs a successful outbound session (MBL used to log only its failures)
    assert.ok(logs.some(e => e.cat === 'forward' && /^BB1BBB session done.*: 1 sent/.test(e.text)),
      `session done logged: ${JSON.stringify(logs.map(e => e.text))}`);
    await sleep(300);
    const got = B.bbs.store.getByBid(msg.bid);
    assert.ok(got, 'arrived');
    assert.equal(got!.body, body);
    assert.equal(got!.subject, `via ${proto}`);
    assert.equal(A.bbs.store.getMessage(msg.num)!.status, 'F');
    p.protocol = 'auto';
  });
}

test('@ addresses: normal ones pass, anything that is not one word does not', () => {
  for (const ok of ['WW', 'USA', 'ALLUS', '#WOR', 'N0CALL', 'N0CALL-1', 'N0CALL.#WOR.OR.USA.NOAM', '#WOR.OR.USA.NOAM', 'ww']) assert.equal(badAt(ok), '', ok);
  for (const bad of ['ROSE TEST, ALPHA-5 ELEMENTS', 'WW USA', 'TEST,', 'WW.', '.WW', 'A..B', '<', '#', 'WW\t', 'X'.repeat(41)]) assert.notEqual(badAt(bad), '', bad);
});

for (const proto of ['b1', 'b', 'fbb', 'mbl'] as const) {
  test(`a stored message with a broken address is not offered, the others still go (${proto})`, async () => {
    for (let i = 0; i < 50 && [...A.bbs.channels, ...B.bbs.channels].length; i++) await sleep(100);
    const p = A.bbs.partner('BB1BBB')!;
    p.protocol = proto;
    p.bulletins = ['*'];
    const before = B.bbs.store.listMessages({}).length;
    // as stored by older versions: post() itself does not check
    const bad = A.bbs.post({ type: 'B', from: 'KC1USR', to: 'KEPS', at: 'ROSE TEST, ALPHA-5 ELEMENTS', subject: 'Broken @', body: 'x' });
    const badTo = A.bbs.post({ type: 'B', from: 'KC1USR', to: 'KE PS', at: 'WW', subject: 'Broken to', body: 'x' });
    const good = A.bbs.post({ type: 'B', from: 'KC1USR', to: 'KEPS', at: 'WW', subject: `Good ${proto}`, body: 'y' });
    const logs: LogEntry[] = [];
    const onLog = (e: LogEntry) => logs.push(e);
    bus.on('log', onLog);
    try {
      const st = await A.forwarder.run(p);
      assert.equal(st!.error, undefined);
      assert.equal(st!.sent, 1);
    } finally { bus.off('log', onLog); p.protocol = 'auto'; p.bulletins = ['WW', 'USA']; }
    await sleep(300);
    const got = B.bbs.store.getByBid(good.bid)!;
    assert.deepEqual([got.to_call, got.at_bbs], ['KEPS', 'WW']);
    assert.equal(B.bbs.store.listMessages({}).length, before + 1, 'nothing else arrived');
    for (const m of [bad, badTo]) {
      assert.equal(A.bbs.store.fwdFor(m.num)[0].state, 'rejected');
      assert.equal(logs.filter(e => e.cat === 'forward' && e.text.includes(`#${m.num} not sent`)).length, 1, 'logged once');
    }
    assert.equal(A.bbs.store.getMessage(bad.num)!.status, '$', 'still readable here');
    // corrected by the sysop and re-routed, it is queued again
    A.bbs.store.updateMessage(bad.num, { at_bbs: 'WW' });
    A.bbs.store.db.prepare(`DELETE FROM fwd WHERE num = ? AND state <> 'sent'`).run(bad.num);
    assert.deepEqual(A.bbs.queueForward(A.bbs.store.getMessage(bad.num)!, true), ['BB1BBB']);
    A.bbs.store.setStatus(bad.num, 'K');
  });
}

test('posting: a bad distribution is explained and asked again, or cancelled', async () => {
  const t = new Term(PORT_A);
  await t.waitFor('Callsign :');
  t.send('KC1USR');
  await t.waitFor('Password :');
  t.send('hunter22');
  await t.waitFor('AA1AAA BBS >');
  const last = () => A.bbs.store.listMessages({ limit: 1 })[0];

  t.send('SB KEPS');
  await t.waitFor('for this BBS only :');
  t.send('ROSE TEST, ALPHA-5 ELEMENTS');
  assert.match(await t.waitFor('to cancel :'), /"ROSE TEST, ALPHA-5 ELEMENTS" is not a valid @ address: it must be one word/);
  t.send('TEST,');
  assert.match(await t.waitFor('to cancel :'), /only letters, digits/);
  t.send('#wor');
  await t.waitFor('Subject :');
  t.send('Asked again');
  await t.waitFor('end with /EX');
  t.send('x'); t.send('/EX');
  await t.waitFor(/saved, .* @ #WOR/);
  await t.waitFor('AA1AAA BBS >');
  assert.deepEqual([last().subject, last().at_bbs], ['Asked again', '#WOR']);

  // on the command line, bulletin and personal; <CR> cancels
  const num = last().num;
  for (const c of ['SB KEPS @ TEST,', 'SP KC2XYZ @ BB1BBB,', 'SP KC2XYZ@BB1BBB..USA', 'ST KC2XYZ @ <']) {
    t.send(c);
    await t.waitFor('to cancel :');
    t.send('');
    await t.waitFor('Message cancelled.');
    await t.waitFor('AA1AAA BBS >');
  }
  assert.match(await t.cmd(`SC ${num} KC2XYZ@BB1BBB,`), /not a BBS address/);
  assert.match(await t.cmd(`SC ${num} @WW`), /addressee must be/);
  assert.equal(last().num, num, 'nothing stored');

  // no @ is still a bulletin for this BBS only
  t.send('SB LOCAL');
  await t.waitFor('for this BBS only :');
  t.send('');
  await t.waitFor('Subject :');
  t.send('Local');
  await t.waitFor('end with /EX');
  t.send('x'); t.send('/EX');
  await t.waitFor(/saved/);
  await t.waitFor('AA1AAA BBS >');
  assert.equal(last().at_bbs, '');
  t.close();
});

test('personal mail does not take a broken home BBS from the white pages', () => {
  A.bbs.store.wpUpdate({ call: 'KC9BAD', home_bbs: 'BB1BBB NEAR YORK', updated: Date.now() }, 'U');
  assert.equal(A.bbs.post({ type: 'P', from: 'KC1USR', to: 'KC9BAD', subject: 's', body: 'x' }).at_bbs, '');
});

test('white pages: WP mail and bulletins, and guesses never replace what a user entered', () => {
  const s = A.bbs.store;
  const wp = (type: 'P' | 'B', body: string) => A.bbs.post({ type, from: 'KC2WPX', to: 'WP', at: type === 'B' ? 'WW' : 'AA1AAA', subject: 'WP Update', body, source: 'BB1BBB' });
  // both are read and killed: the only partner is where the bulletin came from, so nobody is left to forward it to
  const b = wp('B', 'On 261201 KC3ONE/G @ BB1BBB.#TST2.XX.USA.NOAM zip ? ? ?\nOn 261201 KC3TWO/U @ BB1BBB zip 12345 Ann New York');
  assert.equal(s.getMessage(b.num)!.status, 'K');
  assert.equal(s.wpGet('KC3ONE')!.source, 'WP');
  assert.deepEqual({ ...s.wpGet('KC3TWO')! , updated: 0 }, { call: 'KC3TWO', home_bbs: 'BB1BBB', name: 'Ann', zip: '12345', qth: 'New York', updated: 0, source: 'WU' });
  // a newer guess does not replace it, a newer user entry does
  const p = wp('P', 'On 261210 KC3TWO/G @ CC1CCC zip ? ? ?\nOn 261210 KC3TWO/I @ CC1CCC zip ? ? ?');
  assert.equal(s.getMessage(p.num)!.status, 'K');
  assert.equal(s.wpGet('KC3TWO')!.home_bbs, 'BB1BBB');
  wp('P', 'On 261211 KC3TWO/U @ CC1CCC zip ? ? ?');
  assert.equal(s.wpGet('KC3TWO')!.home_bbs, 'CC1CCC');
  assert.equal(s.wpGet('KC3TWO')!.name, 'Ann');
  // an older user entry does replace a newer guess
  wp('P', 'On 261101 KC3ONE/U @ DD1DDD zip ? Bob ?');
  assert.equal(s.wpGet('KC3ONE')!.home_bbs, 'DD1DDD');
  // a date in the future is taken as now, and a broken home BBS is left out
  wp('B', 'On 691231 KC3FUT/U @ BB1BBB zip ? ? ?\nOn 261201 KC3BAD/U @ BB1..BBB zip ? ? ?');
  assert.ok(s.wpGet('KC3FUT')!.updated <= Date.now());
  assert.equal(s.wpGet('KC3BAD'), undefined);
});

test('the daily WP update has only what users entered here, @ the partner without its SSID', () => {
  const s = A.bbs.store, partners = A.bbs.cfg.forwarding.partners;
  s.kvSet('wp.lastSent', String(Date.now() - 1000));
  s.wpUpdate({ call: 'KC4LOC', home_bbs: 'AA1AAA', name: 'Lou' }, 'U');
  s.wpUpdate({ call: 'KC4REM', home_bbs: 'BB1BBB', name: 'Rem' }, 'WU');
  const extra = ['EE1EEE-2', 'FF1FFF', 'FF1FFF-6'].map(call => ({ ...partners[0], call }));
  partners.push(...extra);
  try {
    sendWpUpdates(A.bbs);
    const sent = s.listMessages({ type: 'P' }).filter(m => m.to_call === 'WP' && m.from_call === 'AA1AAA');
    assert.deepEqual(sent.map(m => m.at_bbs).sort(), ['BB1BBB', 'EE1EEE', 'FF1FFF', 'FF1FFF-6']);
    const body = s.getMessage(sent[0].num)!.body;
    assert.match(body, /KC4LOC\/U @ AA1AAA zip \? Lou \?/);
    assert.doesNotMatch(body, /KC4REM/);
    // nothing new: nothing sent
    sendWpUpdates(A.bbs);
    assert.equal(s.listMessages({ type: 'P' }).filter(m => m.to_call === 'WP' && m.from_call === 'AA1AAA').length, 4);
    for (const m of sent) s.setStatus(m.num, 'K');
  } finally { partners.splice(-extra.length); }
});

for (const proto of ['b1', 'mbl'] as const) {
  test(`WP messages are killed once read and forwarded, other mail is not (${proto})`, async () => {
    for (let i = 0; i < 50 && [...A.bbs.channels, ...B.bbs.channels].length; i++) await sleep(100);
    const a = A.bbs.store, b = B.bbs.store, p = A.bbs.partner('BB1BBB')!;
    const call = proto === 'b1' ? 'KC5ONE' : 'KC5TWO';
    p.protocol = proto;
    try {
      const bull = A.bbs.post({ type: 'B', from: 'KC2WPX', to: 'WP', at: 'WW', subject: 'WP Update', body: `On 261201 ${call}/U @ CC1CCC zip ? Cy ?`, source: 'CC1CCC' });
      const other = A.bbs.post({ type: 'B', from: 'KC2WPX', to: 'NEWS', at: 'WW', subject: 'Not WP', body: 'x' });
      a.kvSet('wp.lastSent', String(Date.now() - 1000));
      a.wpUpdate({ call: `${call}L`, home_bbs: 'AA1AAA', name: 'Lou' }, 'U');
      sendWpUpdates(A.bbs);
      const own = a.listMessages({ type: 'P', limit: 1 })[0];
      assert.equal(own.to_call, 'WP');
      assert.equal(a.wpGet(call)!.home_bbs, 'CC1CCC', 'read at once');
      assert.equal(a.getMessage(bull.num)!.status, '$', 'kept until the partner has it');
      assert.equal(a.getMessage(own.num)!.status, 'N');
      const st = await A.forwarder.run(p);
      assert.equal(st!.error, undefined);
      await sleep(300);
      assert.equal(a.getMessage(bull.num)!.status, 'K');
      assert.equal(a.getMessage(own.num)!.status, 'K');
      assert.equal(a.getMessage(other.num)!.status, '$');
      // the partner got both, read them and has nobody to pass them on to
      assert.equal(b.wpGet(call)!.home_bbs, 'CC1CCC');
      assert.equal(b.wpGet(`${call}L`)!.home_bbs, 'AA1AAA');
      assert.equal(b.getByBid(bull.bid)!.status, 'K');
      assert.equal(b.getByBid(own.bid)!.status, 'K');
      assert.equal(b.getByBid(other.bid)!.status, '$');
    } finally { p.protocol = 'auto'; }
  });
}

test('a WP message is killed when the last partner refuses it, not before, and never when held', () => {
  const s = A.bbs.store;
  const m = A.bbs.post({ type: 'B', from: 'KC2WPX', to: 'WP', at: 'WW', subject: 'WP Update', body: 'x', source: 'CC1CCC' });
  s.queueFwd(m.num, 'EE1EEE');
  s.setFwd(m.num, 'BB1BBB', 'sent');
  A.bbs.wpDone(m.num);
  assert.equal(s.getMessage(m.num)!.status, '$', 'EE1EEE still has to get it');
  s.setFwd(m.num, 'EE1EEE', 'rejected');
  s.setStatus(m.num, 'H');
  A.bbs.wpDone(m.num);
  assert.equal(s.getMessage(m.num)!.status, 'H');
  s.setStatus(m.num, '$');
  A.bbs.wpDone(m.num);
  assert.equal(s.getMessage(m.num)!.status, 'K');
});

test('reading, listing and killing mail as the user', async () => {
  const t = new Term(PORT_A);
  await t.waitFor('Callsign :');
  t.send('KC1USR');
  await t.waitFor('Password :');
  t.send('hunter22');
  const greet = await t.waitFor('AA1AAA BBS >');
  assert.match(greet, /You have 1 new message/);
  const r = await t.cmd('RM');
  assert.match(r, /Got it, thanks\./);
  assert.match(r, /Title\s+: Reply from B/);
  const lm = await t.cmd('LM');
  assert.match(lm, /PY/);
  assert.match(await t.cmd('KM'), /Killed/);
  const info = await t.cmd('I KC1USR');
  assert.match(info, /Kevin/);
  t.send('B');
  t.close();
});

test('wrong telnet password is refused', async () => {
  const t = new Term(PORT_A);
  await t.waitFor('Callsign :');
  t.send('KC1USR');
  await t.waitFor('Password :');
  t.send('nope');
  await t.waitFor('Invalid password', 6000);
  t.close();
});

test('partner SID is found even after a prompt without a line end (LinFBB)', () => {
  const { sidFlags } = require('../forward/forwarder') as typeof import('../forward/forwarder');
  assert.equal(sidFlags('[FBB-7.0.11-AB1FHMRX$]'), 'AB1FHMRX$');
  assert.equal(sidFlags(' : [FBB-7.0.11-AB1FHMRX$]'), 'AB1FHMRX$');
  assert.equal(sidFlags('[FBBNG-0.1-B1FHM$]'), 'B1FHM$');
  assert.equal(sidFlags('[BPQ-6.0.24.1-B1FIHJM$]'), 'B1FIHJM$');
  assert.equal(sidFlags('W0CALL BBS, QTH CN84KW.'), null);
  assert.equal(sidFlags('(1) W0CALL BBS (H for help) >'), null);
});

test('an MBL partner (JNOS) that sends F> gets our mail by reverse forwarding, then *** DONE', async () => {
  const m = B.bbs.post({ type: 'P', from: 'KB1REV', to: 'KA1REV', at: 'AA1AAA.#TST1.XX.USA.NOAM', subject: 'Reverse test', body: 'Sent back on F>.', headers: '', bid: 'REV1_BB1BBB', source: '' });
  assert.ok(m);
  const t = new Term(PORT_B);
  await t.waitFor('Callsign :');
  t.send('AA1AAA');
  await t.waitFor('Password :');
  t.send('pwAonB');
  await t.waitFor(/\]/);
  t.send('[JNOS-2.0r-IHM$]');
  await t.waitFor('>');
  t.buf = '';
  t.send('F>');
  const s = await t.waitFor(/S[PB] KA1REV @ \S+ < KB1REV \$REV1_BB1BBB/);
  assert.match(s, /SP KA1REV/);
  t.send('OK');
  await t.waitFor('\x1a');
  t.send('>');
  await t.waitFor('*** DONE', 8000);
  t.close();
  await sleep(200);
  const st = B.bbs.store.db.prepare("SELECT state FROM fwd WHERE num = ? AND partner = 'AA1AAA'").get(m!.num) as any;
  assert.equal(st?.state, 'sent');
});

/** A partner that takes every offered message and then says `after`, line by line; '' = it hangs up. */
class PretendPartner extends Channel {
  sent = '';
  private answered = 0;
  /** Nothing is sent before we do. */
  constructor(private after: string[]) { super('BB1BBB', 'test', 'telnet', '\r', true); }
  /** What we send; the end of the proposals gets its answers, and then the data has time to come. */
  protected sendRaw(b: Buffer) {
    const s = b.toString('latin1');
    this.sent += s;
    if (!/(^|\r)F>/.test(s)) return;
    const all = (this.sent.match(/F[AB] [PBT] /g) ?? []).length, n = all - this.answered;
    this.answered = all;
    setTimeout(() => this.feed(Buffer.from(`FS ${'+'.repeat(n)}\r`)), 5);
    setTimeout(() => { for (const l of this.after) { if (l) this.feed(Buffer.from(l + '\r')); else this.ended(); } }, 100);
  }
  /** Gone at once. */
  disconnect() { this.ended(); }
  /** Nothing waits. */
  queued() { return 0; }
}

for (const mode of ['b1', 'b', 'fbb'] as const) {
  test(`${mode}: mail the partner refused after the data stays in the queue, and goes the next time`, async () => {
    for (let i = 0; i < 50 && [...A.bbs.channels, ...B.bbs.channels].length; i++) await sleep(100);
    const p = A.bbs.partner('BB1BBB')!;
    const post = (n: number) => A.bbs.post({ type: 'P', from: 'KC1USR', to: 'KC4REF', at: 'BB1BBB', subject: `refused ${mode} ${n}`, body: 'Do not lose me.' })!;
    const nums = [post(1).num, post(2).num];
    const state = () => nums.map(n => (A.bbs.store.db.prepare("SELECT state FROM fwd WHERE num = ? AND partner = 'BB1BBB'").get(n) as { state: string }).state);
    // refused; a line that makes no sense and then nothing; the link breaks at once
    for (const after of [['*** Erreur checksum'], ['Invalid checksum', ''], ['']]) {
      const st = await fbbExchange(A.bbs, new PretendPartner(after), p, mode, true);
      assert.ok(st.error, `${after}: the session failed`);
      assert.equal(st.sent, 0, `${after}: nothing counted as sent`);
      assert.deepEqual(state(), ['pending', 'pending'], `${after}: still in the queue`);
      assert.notEqual(A.bbs.store.getMessage(nums[0])!.status, 'F');
    }
    const ch = new PretendPartner(['FF']);
    const st = await fbbExchange(A.bbs, ch, p, mode, true);
    assert.equal(st.error, undefined);
    assert.equal(st.sent, 2);
    assert.deepEqual(state(), ['sent', 'sent']);
    assert.equal(A.bbs.store.getMessage(nums[0])!.status, 'F');
  });
}

test('mail counts as sent when the partner goes on with FQ or with its own proposals', async () => {
  const p = A.bbs.partner('BB1BBB')!;
  for (const after of [['FQ'], ['FA P KC2XYZ AA1AAA KC1USR 1_ONWARD 20', '']]) {
    const m = A.bbs.post({ type: 'P', from: 'KC1USR', to: 'KC4REF', at: 'BB1BBB', subject: 'onward', body: 'x' })!;
    const st = await fbbExchange(A.bbs, new PretendPartner(after), p, 'b1', true);
    assert.equal(st.sent, 1, after[0]);
    assert.equal(A.bbs.store.getMessage(m.num)!.status, 'F');
  }
});
