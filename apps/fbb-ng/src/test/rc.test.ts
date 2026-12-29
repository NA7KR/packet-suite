/**
 * File Name rc.test.ts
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
 * Purpose : Reading compressed, and BBSs that come in through a node.
 *
 * RC (read compressed) for terminal programs: over real telnet, each message comes as a
 * "#RC# num ..." line and one FBB B1 block that decodes to its R: lines and text.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { lzhufDecode } from '../lzhuf';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.FBB_QUIET = '1';
const PORT = testPorts();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbng-rc-'));
const c: any = defaultConfig();
c.bbs.call = 'AA1AAA'; c.bbs.hierarchy = 'AA1AAA.#TST.XX.USA.NOAM'; c.bbs.sysopCall = 'AA1AAA';
c.telnet.port = PORT; c.telnet.bind = '127.0.0.1'; c.telnet.trustedHosts = ['127.0.0.1'];
c.web.enabled = false; c.agw = []; c.forwarding.partners = []; c.satellites.celestrakGroup = '';
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(c, null, 2));
const { bbs, forwarder } = boot(dir);
after(() => { forwarder.stop(); setTimeout(() => process.exit(0), 200).unref(); });

/** raw telnet bytes with IAC sequences undone */
class Raw {
  buf = Buffer.alloc(0);
  private st = 0;
  sock = net.connect({ host: '127.0.0.1', port: PORT });
  /** Connect to the test BBS. */
  constructor() {
    this.sock.on('data', (d: Buffer) => {
      const out: number[] = [];
      for (const b of d) {
        if (this.st === 0) { if (b === 255) this.st = 1; else out.push(b); }
        else if (this.st === 1) { if (b === 255) { out.push(255); this.st = 0; } else if (b >= 251 && b <= 254) this.st = 2; else this.st = 0; }
        else this.st = 0;
      }
      this.buf = Buffer.concat([this.buf, Buffer.from(out)]);
    });
  }
  /** Wait until this text has come. */
  async waitText(re: RegExp, ms = 5000) {
    const t0 = Date.now();
    while (!re.test(this.buf.toString('latin1'))) {
      if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${re}: ${JSON.stringify(this.buf.toString('latin1').slice(-200))}`);
      await new Promise(r => setTimeout(r, 20));
    }
  }
  /** One line and Enter. */
  send(l: string) { this.sock.write(l + '\r'); }
}

/** parse "#RC# ..." lines and B1 blocks out of the byte stream */
function parseRc(b: Buffer) {
  const out: { line: string; text?: string; title?: string }[] = [];
  let i = b.indexOf('#RC# ');
  while (i >= 0 && i < b.length) {
    const eol = b.indexOf(13, i);
    const line = b.subarray(i, eol).toString('latin1');
    i = eol + 1;
    if (b[i] === 10) i++;
    const parts = line.split(' ');
    if (parts[1] === 'END') { out.push({ line }); break; }
    if (parts[2] === 'NONE') { out.push({ line }); i = b.indexOf('#RC# ', i); continue; }
    assert.equal(b[i], 1, 'SOH'); const hl = b[i + 1]; const hdr = b.subarray(i + 2, i + 2 + hl); i += 2 + hl;
    const title = hdr.subarray(0, hdr.indexOf(0)).toString('latin1');
    const chunks: Buffer[] = []; let sum = 0;
    for (;;) {
      const t = b[i];
      if (t === 2) { const n = b[i + 1] || 256; const d = b.subarray(i + 2, i + 2 + n); for (const x of d) sum = (sum + x) & 0xff; chunks.push(d); i += 2 + n; }
      else { assert.equal(t, 4, 'EOT'); assert.equal((sum + b[i + 1]) & 0xff, 0, 'checksum'); i += 2; break; }
    }
    out.push({ line, title, text: lzhufDecode(Buffer.concat(chunks), 1).toString('latin1') });
    i = b.indexOf('#RC# ', i);
  }
  return out;
}

test('RC sends each message as one compressed block, marks personal mail read, skips what you may not see', async () => {
  const body = 'Line one\nCaf\xe9 and a \xff byte\n' + 'Repeated text compresses well. '.repeat(40);
  const p = bbs.post({ type: 'P', from: 'K7OTH', to: 'K7USR', subject: 'For you', body });
  const w = bbs.post({ type: 'B', from: 'K7OTH', to: 'WW', at: 'WW', subject: 'AX25 news', body: 'bulletin text' });
  const hidden = bbs.post({ type: 'P', from: 'K7OTH', to: 'K7ELSE', subject: 'not yours', body: 'secret' });
  const t = new Raw();
  await t.waitText(/allsign|login/i); t.send('K7USR');
  await t.waitText(/>\s*$/);
  t.buf = Buffer.alloc(0);
  t.send(`RC ${p.num} ${w.num} ${hidden.num} 99999`);
  await t.waitText(/#RC# END/);
  const r = parseRc(t.buf);
  assert.equal(r.length, 5);
  assert.match(r[0].line, new RegExp(`^#RC# ${p.num} PN K7OTH K7USR \\S+ ${p.bid} \\d+ \\d+$`));
  assert.equal(r[0].title, 'For you');
  assert.match(r[0].text!, /^R:\d{6}\/\d{4}Z @:AA1AAA/);
  assert.ok(r[0].text!.replace(/\r\n/g, '\n').includes(body.replace(/\s+$/, '')), 'text survives, 0xFF included');
  assert.equal(r[1].title, 'AX25 news');
  assert.equal(r[2].line, `#RC# ${hidden.num} NONE`);
  assert.equal(r[3].line, '#RC# 99999 NONE');
  assert.equal(r[4].line, '#RC# END');
  assert.equal(bbs.store.getMessage(p.num)!.status, 'Y', 'personal mail marked read');
  const plain = Buffer.byteLength(body, 'latin1');
  const sent = t.buf.length;
  assert.ok(sent < plain, `compressed (${sent} bytes on the wire for ${plain}+ bytes of text)`);
  t.sock.destroy();
});

test('a partner BBS coming through the trusted node logs in by callsign and gets the SID, no password prompt', async () => {
  bbs.cfg.forwarding.partners.push({ call: 'PI9TST', enabled: true, connect: { via: 'telnet', host: '', port: 0 }, intervalMin: 0, poll: false, protocol: 'auto', routes: [], bulletins: ['WW'] });
  const t = new Raw();
  await t.waitText(/allsign/i); t.send('PI9TST');
  await t.waitText(/\[FBBNG-[^\]]*\]/);
  await new Promise(r => setTimeout(r, 300));
  const text = t.buf.toString('latin1');
  assert.ok(!/password/i.test(text), text);
  t.sock.destroy();
});

test('MBL forwarding without $BID: the BID comes from the R: lines, and a second copy is dropped', async () => {
  const { bidFromRLines } = await import('../bbs/session');
  assert.equal(bidFromRLines('R:261117/2127Z @:PI8ZTM.#ZH1.NLD.EURO #:63147 [Den Haag] $:1439_IW2OHX\nR:261117/2125Z 1439@IW2OHX.ILOM.ITA.EU BPQ6.0.25'), '1439_IW2OHX');
  assert.equal(bidFromRLines('R:261118/0128Z 3088@PI8ZTM.#ZH1.NLD.EURO BPQ6\nR:261118/0127Z 20178@IR0AAB.ITA.EU LinBPQ6.0.26'), '20178_IR0AAB');
  assert.equal(bidFromRLines(''), '');
  const send = async () => {
    const t = new Raw();
    await t.waitText(/allsign/i); t.send('PI9TST');
    await t.waitText(/>\s*$/);
    t.send('SB AMSAT @ WW < I0OJJ');
    await t.waitText(/OK\s*$/);
    for (const l of ['2Line Orbital Elements', 'R:261118/0128Z 3088@PI8ZTM.#ZH1.NLD.EURO BPQ6', 'R:261118/0127Z 20178@IR0AAB.ITA.EU LinBPQ6.0.26', '', 'ISS 1 25544U ...', '\x1a']) t.send(l);
    await new Promise(r => setTimeout(r, 400));
    t.sock.destroy();
  };
  await send();
  const m = bbs.store.getByBid('20178_IR0AAB');
  assert.ok(m, 'stored under the BID from its R: lines');
  assert.equal(m!.body.trim(), 'ISS 1 25544U ...');
  assert.match(m!.headers, /20178@IR0AAB/);
  const before = bbs.store.listMessages({}).length;
  await send();
  assert.equal(bbs.store.listMessages({}).length, before, 'the second copy is dropped');
});

test('two partners with the same base call (K7EK BPQ32 for personal mail, K7EK-6 JNOS for bulletins) stay apart', () => {
  const conn = { via: 'telnet' as const, host: '', port: 0 };
  bbs.cfg.forwarding.partners.push(
    { call: 'K7EK', enabled: true, connect: conn, intervalMin: 0, poll: false, protocol: 'auto', routes: ['*.USA.NOAM', 'USA', 'NOAM'], bulletins: [] },
    { call: 'K7EK-6', enabled: true, connect: conn, intervalMin: 0, poll: false, protocol: 'auto', routes: [], bulletins: ['WW', 'USA'] },
  );
  const p = bbs.post({ type: 'P', from: 'K7USR', to: 'K7EK', at: 'K7EK.#NOKY.KY.USA.NOAM', subject: 'personal', body: 'x' });
  const b = bbs.post({ type: 'B', from: 'K7USR', to: 'ALL', at: 'WW', subject: 'bulletin', body: 'x' });
  assert.deepEqual(bbs.store.fwdFor(p.num).map(f => f.partner), ['K7EK']);
  assert.ok(bbs.store.fwdFor(b.num).some(f => f.partner === 'K7EK-6'));
  assert.ok(!bbs.store.fwdFor(b.num).some(f => f.partner === 'K7EK'), 'no bulletins to the BPQ32 hub');
  assert.equal(bbs.partner('K7EK-6')!.call, 'K7EK-6');
  assert.equal(bbs.partner('K7EK')!.call, 'K7EK');
  assert.equal(bbs.store.pendingFor('K7EK-6').length >= 1 && bbs.store.pendingFor('K7EK').length, 1);
});
