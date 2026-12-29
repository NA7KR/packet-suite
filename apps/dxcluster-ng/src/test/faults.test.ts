/**
 * File Name faults.test.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Purpose : Faults that were found by reading the code: each has a test here that failed before.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AddressInfo } from 'node:net';
import { boot } from '../main';
import { defaultConfig } from '../config';
import { Channel } from '../channel';
import { NodeLink } from '../links';
import { parsePc, pc } from '../protocol';
import { RbnFeed } from '../rbn';
import { AgwEngine, Ax25Channel, agwTiming } from '../transports/agw';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.DXC_QUIET = '1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dxcfaults-'));
const TEL = testPorts();
const cfg = defaultConfig();
cfg.node.call = 'N0CALL-2'; cfg.node.sysopCall = 'N0CALL';
cfg.telnet = { enabled: true, bind: '127.0.0.1', port: TEL, allowNewUsers: true, requirePassword: false };
cfg.web.enabled = false;
cfg.partners = [];
fs.writeFileSync(path.join(dir, 'dxcluster.json'), JSON.stringify(cfg));
const { node } = boot(dir);
after(() => { try { node.store.close(); } catch { /* */ } fs.rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(), 200).unref(); });

/** Wait until this is true, 5 seconds at most. */
async function until(f: () => boolean, what: string) {
  for (let i = 0; i < 250; i++) { if (f()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error(`waited in vain for: ${what}`);
}
/** A channel without a link; `out` has what we sent. */
class Fake extends Channel {
  out: string[] = [];
  constructor(call: string) { super(call, 'test', 'telnet', '\r', true); }
  /** Keep it. */
  protected sendRaw(b: Buffer) { this.out.push(...b.toString('latin1').split('\r').filter(Boolean)); }
  /** Gone at once. */
  disconnect() { this.ended(); }
  /** Nothing waits. */
  queued() { return 0; }
}
/** A partner whose handshake is done. */
function link(call: string, pc9x: boolean) {
  const ch = new Fake(call), l = new NodeLink(node, ch, call, true);
  l.pc9x = pc9x;
  (l as any).state = 'normal';
  node.linkUp(l);
  ch.out.length = 0;
  return { l, ch, rx: (line: string) => (l as any).handle(parsePc(line)), got: (no: number) => ch.out.filter(x => x.startsWith(`PC${no}^`)) };
}
const withHop = (line: string, n: number) => line.replace(/\^H\d+\^/, `^H${n}^`);

test('a line whose hops have run out is not passed on, and a changed one keeps its number of hops', () => {
  const from = link('W1AW-2', true), old = link('W1AW-3', false), neu = link('W1AW-4', true);
  const now = Date.now();
  for (const x of [from, old, neu]) x.ch.out.length = 0;   // the news about each other
  try {
    from.rx(withHop(pc[11](14001, 'VP8AA', now, 'last hop', 'K1ONE', 'W1AW-2'), 1));
    from.rx(withHop(pc[61](14002, 'VP8AB', now, 'last hop', 'K1ONE', 'W1AW-2', '8.8.8.8'), 1));
    from.rx(withHop(pc[12]('K1ONE', '*', 'last hop', false, 'W1AW-2'), 1));
    from.rx(withHop(pc[23](now, 150, 5, 2, 'last hop', 'K1ONE', 'W1AW-2'), 1));
    from.rx(withHop(pc[93]('W1AW-2', '*', 'K1ONE', '*', 'last hop 93'), 1));
    assert.deepEqual([...old.ch.out, ...neu.ch.out], [], 'nothing goes on');


    from.rx(withHop(pc[61](14003, 'VP8AC', now, 'x', 'K1ONE', 'W1AW-2', '8.8.8.8'), 7));
    assert.match(old.got(11)[0], /VP8AC.*\^H6\^/, 'PC61 as PC11');
    assert.match(neu.got(61)[0], /VP8AC.*\^H6\^/, 'PC61 as it came');
    from.rx(withHop(pc[93]('W1AW-2', '*', 'K1ONE', '*', 'some hops'), 5));
    assert.match(old.got(12)[0], /some hops.*\^H4\^/, 'PC93 as PC12');
    assert.match(neu.got(93)[0], /some hops.*\^H4\^/, 'PC93 as it came');
    from.rx(withHop(pc[12]('K1ONE', '*', 'other way', false, 'W1AW-2'), 3));
    assert.match(neu.got(93)[1], /other way.*\^H2\^/, 'PC12 as PC93');
    // a new style line may have far more hops than old nodes use
    from.rx(pc[93]('W1AW-2', '*', 'K1ONE', '*', 'many hops'));
    assert.match(old.ch.out.find(x => /many hops/.test(x))!, /\^H25\^/);
    // our own spot has all of them
    node.spot({ freq: 14004, call: 'VP8AD', comment: '', spotter: 'K1TWO', origin: node.call });
    assert.match(old.ch.out.find(x => /VP8AD/.test(x))!, /\^H25\^/);
  } finally { for (const x of [from, old, neu]) x.l.close(); }
});

test('a second link with the same node replaces the first, which is closed', () => {
  const a = link('W1AW-2', true), b = link('W1AW-2', true);
  assert.equal(a.ch.closed, true);
  assert.equal(a.l.state, 'closed');
  assert.equal(node.links.get('W1AW-2'), b.l);
  assert.ok(node.route.has('W1AW-2'));
  b.l.close();
  assert.equal(node.links.has('W1AW-2'), false);
});

/** A user on telnet. */
async function user(call: string) {
  const s = net.connect(TEL, '127.0.0.1');
  let buf = '';
  s.setEncoding('latin1'); s.on('data', (d: string) => { buf += d; }); s.on('error', () => {});
  /** A line, and what came until this text. */
  const cmd = async (line: string, re: RegExp) => { buf = ''; s.write(line + '\r\n'); await until(() => re.test(buf), `${re} after "${line}", got ${JSON.stringify(buf.slice(-200))}`); return buf; };
  await until(() => /login: /.test(buf), 'the login');
  await cmd(call, /dxspider >/);
  return { cmd, close: () => s.destroy() };
}

test('input filters: what a partner sends is refused, and may still come from another one', async () => {
  node.store.ensureUser('N0CALL', 'U');
  node.store.updateUser('N0CALL', { priv: 9 });
  node.store.ensureUser('W1AW-2', 'S');
  const u = await user('N0CALL-7');
  const s = [...node.locals.values()].find(x => x.call === 'N0CALL-7') as any;
  s.priv = 9;
  const a = link('W1AW-2', true), b = link('W1AW-3', true), c = link('W1AW-4', true);
  const now = Date.now();
  try {
    await u.cmd('reject/spots W1AW-2 input on 20m', /input filter 1 reject/);
    const spot = pc[11](14021, 'VP8BA', now, '', 'K1ONE', 'W1AW-9');
    a.rx(spot);
    assert.equal(c.got(11).length, 0, 'refused');
    a.rx(pc[11](7021, 'VP8BB', now, '', 'K1ONE', 'W1AW-9'));
    assert.equal(c.got(11).length, 1, 'another band is let in');
    b.rx(spot);
    assert.equal(c.got(11).length, 2, 'the other partner has no filter');
    await u.cmd('clear/spots W1AW-2 input all', /cleared for W1AW-2/);
    a.rx(pc[11](14022, 'VP8BC', now, '', 'K1ONE', 'W1AW-9'));
    assert.equal(c.got(11).length, 3);
    // for a user it would do nothing, so it says so
    await u.cmd('reject/spots input on 20m', /for partner nodes/);
    assert.doesNotMatch(node.store.getUser('N0CALL-7')!.filters ?? '', /_in/);
  } finally { for (const x of [a, b, c]) x.l.close(); u.close(); }
});

test('an announcement that is dropped as a repeat is not dropped in silence', async () => {
  const u = await user('KC1USR');
  await u.cmd('announce full hello again', /dxspider >/);
  await u.cmd('announce full hello again', /not sent again/);
  await u.cmd('wx full sunny', /dxspider >/);
  await u.cmd('wx full sunny', /not sent again/);
  u.close();
});

test('skimmer spots: 2359Z handled after midnight is of yesterday', () => {
  const now = Date.now, got: number[] = [];
  const f: any = new RbnFeed({ skimmerSpot: (s: { time: number }) => got.push(s.time) } as any);
  try {
    Date.now = () => Date.UTC(2026, 11, 24, 0, 0, 20);
    f.line('DX de W3LPL-#:   14025.0  VP8LP          CW    12 dB  24 WPM  CQ      2359Z');
    f.line('DX de W3LPL-#:    7025.0  VP8LP          CW    12 dB  24 WPM  CQ      0000Z');
    // our clock may be a little behind
    f.line('DX de W3LPL-#:    3525.0  VP8LP          CW    12 dB  24 WPM  CQ      0002Z');
  } finally { Date.now = now; }
  assert.deepEqual(got, [Date.UTC(2026, 11, 23, 23, 59), Date.UTC(2026, 11, 24, 0, 0), Date.UTC(2026, 11, 24, 0, 2)]);
});

test('skimmer feed: a connection that has gone silent is made again', async () => {
  let calls = 0;
  const srv = net.createServer(s => { calls++; s.on('error', () => {}); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const f: any = new RbnFeed({ call: 'N0CALL-2', cfg: { rbn: { enabled: true, host: '127.0.0.1', port: (srv.address() as AddressInfo).port, ft8Port: 0, call: '' } } } as any);
  Object.assign(f, { idleMs: 100, retryMs: 20 });
  f.start();
  try { await until(() => calls >= 2, 'a second connection'); } finally { f.stop(); srv.close(); }
});
/** What the pretend AGW engine heard, and a way to send it frames. */
interface Engine { kinds: string[]; send(kind: string, from: string, to: string, data?: Buffer): void }
/** One AGW engine with a pretend program behind it. */
async function withEngine(run: (e: Engine, calls: Ax25Channel[], eng: AgwEngine) => Promise<void>) {
  const kinds: string[] = [];
  let sock: net.Socket | null = null;
  const srv = net.createServer(s => {
    sock = s;
    let b = Buffer.alloc(0);
    s.on('error', () => {});
    s.on('data', d => {
      b = Buffer.concat([b, d]);
      while (b.length >= 36 && b.length >= 36 + b.readUInt32LE(28)) { kinds.push(String.fromCharCode(b[4])); b = b.subarray(36 + b.readUInt32LE(28)); }
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const calls: Ax25Channel[] = [];
  const eng = new AgwEngine({ name: 'test', host: '127.0.0.1', port: (srv.address() as net.AddressInfo).port, calls: ['N0CALL'], monitor: false } as any, c => calls.push(c));
  const old = { ...agwTiming };
  try {
    eng.start();
    await until(() => kinds.includes('X'), 'the engine to register our call');
    await run({
      kinds,
      send(kind, from, to, data = Buffer.alloc(0)) {
        const h = Buffer.alloc(36);
        h[4] = kind.charCodeAt(0); h.write(from, 8, 'ascii'); h.write(to, 18, 'ascii'); h.writeUInt32LE(data.length, 28);
        sock!.write(Buffer.concat([h, data]));
      },
    }, calls, eng);
  } finally {
    Object.assign(agwTiming, old);
    eng.stop(); (sock as net.Socket | null)?.destroy(); srv.close();
  }
}

test('AGW: a station can connect again after a disconnect the engine never confirmed', () => withEngine(async (e, calls) => {
  agwTiming.confirmMs = 100;
  e.send('C', 'KC1USR', 'N0CALL');
  await until(() => calls.length === 1, 'the first connect');
  calls[0].disconnect();
  await until(() => calls[0].closed, 'the channel to close');
  e.send('C', 'KC1USR', 'N0CALL');
  await until(() => calls.length === 2, 'the second connect');
  // it connects again while we still wait for the confirmation
  agwTiming.confirmMs = 60_000;
  calls[1].disconnect();
  e.send('C', 'KC1USR', 'N0CALL');
  await until(() => calls.length === 3, 'the third connect');
  assert.equal(calls[1].closed, true);
  assert.equal(calls[2].closed, false);
  // the new one is really the one that gets the data
  e.send('D', 'KC1USR', 'N0CALL', Buffer.from('hello\r'));
  assert.equal(await calls[2].readLine(2000), 'hello');
}));

test('AGW: one disconnect is sent, not two', () => withEngine(async (e, calls) => {
  Object.assign(agwTiming, { drainMs: 900, confirmMs: 5000 });
  e.send('C', 'KC1USR', 'N0CALL');
  await until(() => calls.length === 1, 'the connect');
  calls[0].writeLine('goodbye');
  calls[0].disconnect();
  calls[0].disconnect();
  e.send('Y', 'N0CALL', 'KC1USR', Buffer.alloc(4));   // all confirmed
  await new Promise(r => setTimeout(r, 1300));
  assert.equal(e.kinds.filter(k => k === 'd').length, 1);
}));

