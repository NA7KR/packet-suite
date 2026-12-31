/**
 * File Name faults.test.ts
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
 * Purpose : Faults that were found by reading the code: each has a test here that failed before.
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
import { fbbExchange, mblSend } from '../forward/fbb';
import { AgwEngine, Ax25Channel, agwTiming } from '../transports/agw';
import { testPorts } from '@na7kr/packet-common/dist/test/ports';

process.env.FBB_QUIET = '1';
const TEL = testPorts();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbfaults-'));
const cfg: any = defaultConfig();
cfg.bbs.call = 'N0CALL';
cfg.bbs.sysopCall = 'N0CALL';
cfg.telnet = { enabled: true, bind: '127.0.0.1', port: TEL, allowNewUsers: true };
cfg.web.enabled = false;
cfg.agw = [];
cfg.limits.maxMessageSize = 2000;
cfg.satellites = { ...cfg.satellites, enabled: true, celestrakGroup: 'amateur', updateHours: 24 };
/** A partner that is never called by itself. */
const partner = (call: string) => ({ call, enabled: true, intervalMin: 0, protocol: 'auto', connect: { via: 'agw', agw: 'none' }, routes: [], bulletins: [] });
cfg.forwarding.partners = [partner('W1AW'), partner('W1AW-6')];
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(cfg));
// no element sets from the internet in a test
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error('no internet'); }) as typeof fetch;
const S = boot(dir);
after(async () => { globalThis.fetch = realFetch; await S.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Wait until this is true, 5 seconds at most. */
async function until(f: () => boolean, what: string) {
  for (let i = 0; i < 250; i++) { if (f()) return; await sleep(20); }
  throw new Error(`waited in vain for: ${what}`);
}
/** Where a message stands with a partner. */
const state = (num: number, pc = 'W1AW') => S.bbs.store.fwdFor(num).find(f => f.partner === pc)?.state;
/** A private message in the queue of W1AW. */
function queued(subject: string) {
  const m = S.bbs.post({ type: 'P', from: 'KC1USR', to: 'KC4REF', at: 'XX9XX', subject, body: 'text' });
  S.bbs.store.queueFwd(m.num, 'W1AW');
  return m;
}

/** A channel without a link: the test sees each line we send and answers it. */
class Fake extends Channel {
  private part = '';
  constructor(call: string, private onLine: (l: string, ch: Fake) => void, outgoing = true) { super(call, 'test', 'telnet', '\r', outgoing); }
  /** Cut what we send into lines. */
  protected sendRaw(b: Buffer) {
    const l = (this.part + b.toString('latin1')).split('\r');
    this.part = l.pop()!;
    for (const x of l) this.onLine(x, this);
  }
  /** The partner sends a line. */
  say(l: string) { setImmediate(() => { if (!this.closed) this.feed(Buffer.from(l + '\r')); }); }
  /** Gone at once. */
  disconnect() { this.ended(); }
  /** Nothing waits. */
  queued() { return 0; }
}

test('two partners with the same call and another SSID each have their own status', async () => {
  const f = S.forwarder;
  f.st('W1AW').running = true;
  try {
    assert.equal(f.st('W1AW-6').running, false);
    assert.deepEqual(f.allStatus().map(s => [s.call, s.running]), [['W1AW', true], ['W1AW-6', false]]);
  } finally { f.st('W1AW').running = false; }
  // W1AW-6 forwards to us just now: W1AW can be called, W1AW-6 not
  const ch = new Fake('W1AW-6', () => {}, false);
  S.bbs.addChannel(ch);
  ch.setState('forward W1AW-6 B1');
  const [a, b] = S.bbs.cfg.forwarding.partners;
  assert.ok(await f.run(a), 'W1AW was tried');
  assert.equal(await f.run(b), null, 'W1AW-6 is here already');
  ch.disconnect();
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
  await sleep(1300);
  assert.equal(e.kinds.filter(k => k === 'd').length, 1);
}));

test('MBL: only a "NO" for a message the partner has already counts as delivered', async () => {
  const p = S.bbs.partner('W1AW')!;
  for (const [answer, want] of [['NO', 'sent'], ['NO - BID already received', 'sent'], ['NO - bad address', 'rejected'], ['No such user', 'rejected']] as const) {
    const m = queued(`mbl ${answer}`);
    const st = await mblSend(S.bbs, new Fake('W1AW', (l, ch) => { if (/^SP /.test(l)) ch.say(answer); }), p);
    assert.equal(st.error, undefined);
    assert.equal(state(m.num), want, answer);
    assert.equal(st.rejected, want === 'rejected' ? 1 : 0, answer);
    assert.equal(S.bbs.store.getMessage(m.num)!.status, want === 'sent' ? 'F' : 'N', answer);
  }
});

test('MBL: a message the partner finds too long is not marked as sent', async () => {
  const m = queued('mbl long');
  await mblSend(S.bbs, new Fake('W1AW', (l, ch) => {
    if (/^SP /.test(l)) ch.say('OK');
    if (l.includes('\x1a')) { ch.say('*** Message too long, cancelled.'); ch.say('W1AW BBS >'); }
  }), S.bbs.partner('W1AW')!);
  assert.equal(state(m.num), 'rejected');
});

/** A partner that has taken some messages and answers the data of others with an error. */
function picky(refuses: Set<string>, has: Set<string>) {
  let props: string[] = [];
  return new Fake('W1AW', (l, ch) => {
    // right behind the data of the message before, whose last byte (the checksum) can be any character, also a letter
    const fa = /(F[AB] [PBT] .*)$/.exec(l);
    if (fa) props.push(fa[1].split(' ')[5]);
    else if (/F>/.test(l)) {
      const now = props; props = [];
      ch.say(`FS ${now.map(b => has.has(b) ? '-' : '+').join('')}`);
      setTimeout(() => {
        for (const b of now) { if (refuses.has(b)) { ch.say('*** Erreur checksum'); return; } has.add(b); }
        ch.say('FF');
      }, 30);
    }
  });
}

for (const mode of ['b1', 'fbb'] as const) {
  test(`${mode}: a message the partner refuses every time does not hold up the others, and is given up in the end`, async () => {
    const p = S.bbs.partner('W1AW')!;
    const m = [1, 2, 3, 4].map(n => queued(`picky ${mode} ${n}`));
    const has = new Set<string>(), refuses = new Set([m[1].bid]);
    /** One session. */
    const session = () => fbbExchange(S.bbs, picky(refuses, has), p, mode, true);
    await session(); await session(); await session();
    assert.deepEqual(m.map(x => state(x.num)), ['sent', 'pending', 'sent', 'sent'], 'the others are through');
    // nothing else is taken meanwhile: maybe the partner has a problem, so it is kept
    for (let i = 0; i < 5; i++) await session();
    assert.equal(state(m[1].num), 'pending');
    // the partner takes other mail in the same sessions, so it is this message
    for (let i = 0; i < 3; i++) {
      const o = queued(`picky ${mode} other ${i}`);
      await session();
      assert.equal(state(o.num), 'sent', 'new mail goes first');
    }
    assert.equal(state(m[1].num), 'rejected');
    assert.equal(S.bbs.store.getMessage(m[1].num)!.status, 'N', 'not killed, the sysop can queue it again');
  });
}

test('the rest of a message that is too long is not read as commands', async () => {
  const s = net.connect({ host: '127.0.0.1', port: TEL });
  let buf = '';
  s.on('data', d => { buf += d.toString('latin1'); });
  s.on('error', () => {});
  /** Send a line when this text has come. */
  const step = async (re: RegExp, line: string) => { await until(() => re.test(buf), String(re)); buf = ''; s.write(line + '\r\n'); };
  await step(/Callsign :/, 'kc7lng');
  await step(/New password :/, 'hunter22');
  await step(/Repeat password :/, 'hunter22');
  await step(/BBS >/, 'SP W1AW');
  await step(/Subject :/, 'long');
  await step(/end with \/EX/, [...Array(30).fill('x'.repeat(100)), 'N Hacked', 'B', 'more', '/EX'].join('\r\n'));
  await until(() => /too long/.test(buf) && /BBS >/.test(buf), 'the prompt');
  await sleep(200);
  assert.equal(s.destroyed || s.readableEnded, false, 'still connected');
  assert.notEqual(S.bbs.store.getUser('KC7LNG')!.name, 'Hacked');
  assert.equal(buf.match(/BBS >/g)!.length, 1);
  s.destroy();
});

test('satellites: after a failed download the next try is half an hour later, not a day', async () => {
  const sv = S.bbs.satellites!, now = Date.now;
  let asked = 0;
  globalThis.fetch = (async () => { asked++; throw new Error('no internet'); }) as typeof fetch;
  try {
    await sv.fetchCelestrak(true);
    assert.equal(asked, 1);
    assert.equal(await sv.fetchCelestrak(), 'not due');
    Date.now = () => now() + 31 * 60_000;
    assert.match(await sv.fetchCelestrak(), /failed/);
    assert.equal(asked, 2);
    globalThis.fetch = (async () => new Response('')) as typeof fetch;
    await sv.fetchCelestrak(true);
    Date.now = () => now() + 3 * 3600_000;
    assert.equal(await sv.fetchCelestrak(), 'not due', 'after a good one it waits the whole time');
  } finally { Date.now = now; }
});
