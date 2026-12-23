/**
 * File Name catshare.test.ts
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
 * Part of : Tests – npm test
 * Purpose : Tests radio sharing, and that the radio is always unkeyed.
 *
 * Radio sharing with a simulated FTDX10 and a stand-in for HRD. No real radio or COM port.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { CatShare, openCatPort, refusePort, rm6ToSwr, type RadioLink } from '../main/catshare';
import { ShareRig } from '../main/rig';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function until(what: string, f: () => boolean, ms = 4000) {
  for (const end = Date.now() + ms; !f();) { if (Date.now() > end) assert.fail(`timed out: ${what}`); await sleep(5); }
}

/** Answers one command at a time, in order; settings are silent, as on the real one. */
class SimRadio {
  log: string[] = [];
  cat = false; mox = false; mic = false;
  rm6 = 52;
  rm4 = 0;
  hz = '014074000';
  mode = '2';
  link: (RadioLink & { drop(): void }) | null = null;
  opens = 0;
  /** ms per command */
  delay = () => 0;
  /** swallow this many unkeyings */
  deaf = 0;
  /** most commands waiting in the radio at once */
  deepest = 0;
  private busy: string[] = [];
  private working = false;

  /** Whether it transmits, for whatever reason. */
  get tx() { return this.cat || this.mox || this.mic; }

  open = async (): Promise<RadioLink> => {
    this.opens++;
    const l = Object.assign(new EventEmitter(), {
      write: (s: string, done: (e?: Error | null) => void) => {
        if (this.link !== l) { done(new Error('port gone')); return; }
        this.busy.push(...s.match(/[^;]*;/g)!);
        this.deepest = Math.max(this.deepest, this.busy.length);
        setImmediate(done);
        void this.work();
      },
      close: () => { if (this.link === l) this.link = null; },
      drop: () => { this.link = null; this.busy = []; l.emit('close'); },
    });
    this.link = l;
    return l;
  };

  /** Answers the commands one after another, as slowly as asked. */
  private async work() {
    if (this.working) return;
    this.working = true;
    for (let c = this.busy[0]; c; c = this.busy[0]) {
      const d = this.delay();
      if (d) await sleep(d); else await new Promise(r => setImmediate(r));
      if (!this.busy.length) break;
      this.busy.shift();
      const a = this.run(c);
      if (a) this.link?.emit('data', a);
    }
    this.working = false;
  }

  /** One CAT command; gives the answer. */
  private run(c: string): string | null {
    this.log.push(c);
    if (c === 'TX;') return `TX${this.cat ? 1 : this.mox || this.mic ? 2 : 0};`;
    if (c === 'TX1;') { this.cat = true; return null; }
    if (c === 'TX0;') { if (this.deaf) this.deaf--; else this.cat = false; return null; }
    if (c === 'MX1;') { this.mox = true; return null; }
    if (c === 'MX0;') { this.mox = false; return null; }
    if (c === 'RM4;') return `RM4${String(this.tx ? this.rm4 : 0).padStart(3, '0')}000;`;
    if (c === 'RM6;') return `RM6${String(this.tx ? this.rm6 : 0).padStart(3, '0')}000;`;
    if (c === 'FA;') return `FA${this.hz};`;
    if (/^FA\d{9};$/.test(c)) { this.hz = c.slice(2, 11); return null; }
    if (/^MR\d{3};$/.test(c)) return `${c.slice(0, 5)}014074000+000000;`;
    if (c === 'AI1;' || c === 'AI0;') return null;
    if (c === 'MD0;') return `MD0${this.mode};`;
    if (/^MD0[0-9A-D];$/.test(c)) { this.mode = c[3]; return null; }
    return '?;';
  }
}

/** Stands in for Ham Radio Deluxe. */
class Hrd {
  got: string[] = [];
  closed = false;
  private buf = '';
  /** Collects what it is told. */
  constructor(readonly s: net.Socket) {
    s.on('data', d => { this.buf += d.toString('latin1'); const p = this.buf.split(';'); this.buf = p.pop()!; this.got.push(...p.map(x => x + ';')); });
    s.on('close', () => { this.closed = true; });
    s.on('error', () => undefined);
  }
  /** Sends commands. */
  send(t: string) { this.s.write(t); }
}
const connectHrd = (port: number) => new Promise<Hrd>((res, rej) => { const s = net.connect(port, '127.0.0.1', () => res(new Hrd(s))); s.once('error', rej); });

/** Radio sharing with a simulated radio. */
async function setup(t: TestContext, o: { silentMs?: number; radio?: SimRadio } = {}) {
  const radio = o.radio ?? new SimRadio();
  const share = new CatShare({ open: radio.open, port: 0, retryMs: 60, silentMs: o.silentMs });
  const notices: string[] = [], meter: { tx: boolean; swr: number | null; alc?: number | null }[] = [];
  share.on('notice', (n: string) => notices.push(n));
  share.on('meter', m => meter.push(m));
  t.after(() => share.stop());
  await share.start();
  await until('radio open', () => share.status().radio);
  const hrd = await connectHrd(share.port);
  await until('HRD connected', () => share.status().hrd);
  return { radio, share, hrd, notices, meter };
}

test('SWR from the RM6 meter follows Hamlib\'s FTDX10 table', () => {
  for (const [raw, swr] of [[0, 1], [26, 1.2], [52, 1.5], [89, 2], [126, 3], [173, 4], [236, 5], [255, 25]]) assert.equal(rm6ToSwr(raw), swr);
  assert.ok(Math.abs(rm6ToSwr(39) - 1.35) < 1e-9);
  assert.equal(rm6ToSwr(300), 25);
});

test('2,000 queued commands under load: each answer to whoever asked, in order, 8 in the radio at most', async t => {
  const radio = new SimRadio();
  let n = 0;
  radio.delay = () => (++n % 97 === 0 ? 30 : 0); // it stalls now and then
  const { hrd, meter } = await setup(t, { radio });
  radio.mic = true; // so DigiStation asks for SWR all the time too
  const want: string[] = [];
  let all = '';
  for (let i = 0; i < 2000; i++) {
    const k = i % 10;
    if (k === 3) { all += 'TX;'; want.push('TX2;'); }
    else if (k === 5) { all += 'RM6;'; want.push('RM6052000;'); }
    else if (k === 7) { all += 'ZZ9;'; want.push('?;'); }
    else if (k === 9) all += 'FA014074000;'; // a setting: no answer
    else { const c = `MR${String(i % 1000).padStart(3, '0')}`; all += c + ';'; want.push(`${c}014074000+000000;`); }
  }
  hrd.send(all);
  await until('all answers', () => hrd.got.length >= want.length, 60_000);
  await sleep(400);
  assert.deepEqual(hrd.got, want);
  assert.ok(radio.deepest <= 8, `${radio.deepest} at once`);
  const asked = (c: string) => radio.log.filter(x => x === c).length;
  assert.ok(asked('TX;') + asked('RM6;') > 400, 'DigiStation asked for itself in between');
  assert.ok(meter.some(m => m.tx && m.swr === 1.5));
});

test('a stalled radio is not sent more than 8 questions', async t => {
  const radio = new SimRadio();
  const { hrd } = await setup(t, { radio });
  radio.delay = () => 60;
  hrd.send('FA;'.repeat(40));
  await until('all answers', () => hrd.got.length === 40, 10_000);
  assert.ok(radio.deepest <= 8, `${radio.deepest} at once`);
  assert.ok(hrd.got.every(x => x === 'FA014074000;'));
});

test('HRD never sees an answer it did not ask for, and a setting is not its own answer', async t => {
  const { radio, hrd, meter } = await setup(t);
  radio.mic = true;
  await until('SWR', () => meter.some(m => m.swr === 1.5));
  assert.deepEqual(hrd.got, []);
  radio.mic = false;
  hrd.send('TX1;');
  await until('keyed', () => radio.cat);
  await sleep(700); // DigiStation's own TX; is answered "TX1;" meanwhile
  assert.deepEqual(hrd.got, []);
  hrd.send('TX;');
  await until('answer', () => hrd.got.length > 0);
  hrd.send('TX0;');
  await until('receive', () => !radio.tx);
  assert.deepEqual(hrd.got, ['TX1;']);
  // unasked reports only once HRD switched them on
  radio.link!.emit('data', 'FA007074000;');
  await sleep(50);
  assert.deepEqual(hrd.got, ['TX1;']);
  hrd.send('AI1;');
  await until('AI1', () => radio.log.includes('AI1;'));
  radio.link!.emit('data', 'FA007074000;');
  await until('report', () => hrd.got.includes('FA007074000;'));
});

test('answers owed to an earlier connection do not reach the next one', async t => {
  const radio = new SimRadio();
  const { share, hrd } = await setup(t, { radio });
  radio.delay = () => 80;
  hrd.send('MR001;MR002;MR003;');
  await sleep(30);
  hrd.s.destroy();
  await until('gone', () => !share.status().hrd);
  const again = await connectHrd(share.port);
  again.send('FA;');
  await until('answer', () => again.got.length > 0);
  await sleep(300);
  assert.deepEqual(again.got, ['FA014074000;']);
});

test('HRD\'s own fresh polls are used: no second question', async t => {
  const { radio, hrd, meter } = await setup(t);
  radio.mic = true;
  await until('SWR', () => meter.some(m => m.swr !== null));
  const poll = setInterval(() => hrd.send('TX;RM6;'), 50);
  t.after(() => clearInterval(poll));
  await sleep(300);
  const from = radio.log.length, seen = hrd.got.length;
  await sleep(1000);
  // HRD does not read the ALC: DigiStation asks for that one itself
  const sent = radio.log.slice(from).filter(c => c !== 'RM4;').length, answered = hrd.got.length - seen;
  assert.ok(Math.abs(sent - answered) <= 2, `${sent} sent, ${answered} for HRD`);
});

test('the meter goes away in receive', async t => {
  const { radio, hrd, meter } = await setup(t);
  hrd.send('TX1;');
  await until('SWR', () => meter.at(-1)?.swr === 1.5);
  hrd.send('TX0;');
  await until('receive', () => !radio.tx);
  await until('cleared', () => meter.at(-1)!.tx === false && meter.at(-1)!.swr === null);
});

test('HRD keyed it and disconnects: back to receive', async t => {
  for (const [key, undo] of [['TX1;', ['TX0;']], ['MX1;', ['MX0;', 'TX0;']]] as const) {
    const { radio, hrd, notices, share } = await setup(t);
    hrd.send(key);
    await until('keyed', () => radio.tx);
    hrd.s.destroy();
    await until('receive', () => !radio.tx && !share.keyed);
    assert.deepEqual(radio.log.filter(c => /^(TX0|MX0);$/.test(c)), [...undo]);
    assert.match(notices.join(), /disconnected/);
  }
});

test('a key-down still queued when HRD disconnects is never sent', async t => {
  const radio = new SimRadio();
  const { hrd, share } = await setup(t, { radio });
  radio.delay = () => 60;
  hrd.send('FA;'.repeat(30) + 'TX1;');
  await sleep(100);
  hrd.s.destroy();
  await until('gone', () => !share.status().hrd);
  await sleep(900);
  assert.ok(!radio.log.includes('TX1;'));
});

test('HRD keyed it and falls silent: back to receive; while it talks, not', async t => {
  const { radio, hrd, notices } = await setup(t, { silentMs: 300 });
  hrd.send('TX1;');
  await until('keyed', () => radio.tx);
  for (let i = 0; i < 12; i++) { hrd.send('FA;'); await sleep(50); }
  assert.ok(radio.tx, 'still transmitting while HRD talks');
  await until('receive', () => !radio.tx);
  assert.match(notices.join(), /silent/);
  assert.equal(radio.log.filter(c => c === 'TX0;').length, 1);
  // it may key again afterwards
  hrd.send('TX1;');
  await until('keyed again', () => radio.tx);
});

test('silent for 15 seconds is the default', async t => {
  const { radio, hrd, share } = await setup(t);
  hrd.send('TX1;');
  await until('keyed', () => radio.tx);
  const heard = share as unknown as { heard: number };
  heard.heard -= 14_000;
  await sleep(200);
  assert.ok(radio.tx);
  heard.heard -= 1_000;
  await until('receive', () => !radio.tx);
});

test('DigiStation closes: back to receive before the port is let go', async t => {
  for (const key of ['TX1;', 'MX1;']) {
    const { radio, hrd, share } = await setup(t);
    hrd.send(key);
    await until('keyed', () => radio.tx);
    await share.stop();
    await sleep(20);
    assert.equal(radio.tx, false);
    assert.equal(radio.link, null);
    await until('HRD let go', () => hrd.closed);
  }
});

test('the serial link drops while HRD has it keyed: back to receive when it returns', async t => {
  const { radio, hrd, share, notices } = await setup(t);
  hrd.send('TX1;');
  await until('keyed', () => radio.tx);
  radio.link!.drop();
  hrd.send('TX1;FA;'); // nobody is there: this must not come out later
  const from = radio.log.length;
  await until('open again', () => radio.opens === 2 && share.status().radio);
  await until('receive', () => !radio.tx && !share.keyed);
  assert.equal(radio.log[from], 'TX0;');
  assert.ok(!radio.log.slice(from).includes('TX1;'));
  assert.match(notices.join(), /lost/);
});

test('HRD leaves while the serial link is down: still back to receive when it returns', async t => {
  const { radio, hrd, share } = await setup(t);
  hrd.send('MX1;');
  await until('keyed', () => radio.tx);
  const open = radio.open;
  (share as unknown as { o: { open: () => Promise<RadioLink> } }).o.open = async () => { throw new Error('unplugged'); };
  radio.link!.drop();
  hrd.s.destroy();
  await sleep(200);
  assert.ok(radio.tx);
  (share as unknown as { o: { open: () => Promise<RadioLink> } }).o.open = open;
  await until('receive', () => !radio.tx && !share.keyed);
});

test('an unkeying the radio missed is sent again', async t => {
  const { radio, hrd } = await setup(t);
  hrd.send('TX1;');
  await until('keyed', () => radio.tx);
  radio.deaf = 1;
  hrd.s.destroy();
  await until('receive', () => !radio.tx);
  assert.equal(radio.log.filter(c => c === 'TX0;').length, 2);
});

test('keyed at the microphone: never cut off', async t => {
  const { radio, hrd, share } = await setup(t, { silentMs: 150 });
  hrd.send('TX1;TX0;'); // HRD keyed it before, and finished
  await until('done', () => radio.log.includes('TX0;'));
  radio.log = [];
  radio.mic = true;
  await sleep(500); // HRD silent
  hrd.s.destroy();
  await sleep(200);
  radio.link!.drop();
  await until('open again', () => radio.opens === 2);
  await sleep(100);
  await share.stop();
  assert.ok(radio.mic);
  assert.deepEqual(radio.log.filter(c => /^(TX|MX)\d;$/.test(c)), []);
});

test('only this computer can connect by default, and only one program', async t => {
  const { share, hrd } = await setup(t);
  const server = (share as unknown as { server: net.Server }).server;
  assert.equal((server.address() as net.AddressInfo).address, '127.0.0.1');
  const second = await connectHrd(share.port);
  await until('refused', () => second.closed);
  hrd.send('FA;');
  await until('the first still works', () => hrd.got.length === 1);
});

test('a port already in use is reported', async t => {
  const { share } = await setup(t);
  const other = new CatShare({ open: new SimRadio().open, port: share.port });
  await assert.rejects(other.start(), /another program uses it/);
});

test('the Standard port is refused, and a COM port that is not there', () => {
  const ports = [
    { path: 'COM3', friendlyName: 'Silicon Labs Dual CP2105 USB to UART Bridge: Enhanced COM Port (COM3)' },
    { path: 'COM4', friendlyName: 'Silicon Labs Dual CP2105 USB to UART Bridge: Standard COM Port (COM4)' },
    { path: '/dev/ttyUSB1', pnpId: 'usb-Silicon_Labs_CP2105_Dual_USB_to_UART_Bridge_Controller_01A2-if01-port0' },
    { path: '/dev/ttyUSB0', pnpId: 'usb-Silicon_Labs_CP2105_Dual_USB_to_UART_Bridge_Controller_01A2-if00-port0' },
  ];
  assert.equal(refusePort('com3', ports), null);
  assert.match(refusePort('COM4', ports)!, /Standard/);
  assert.match(refusePort('COM9', ports)!, /no COM9/);
  assert.equal(refusePort('/dev/ttyUSB0', ports), null);
  assert.match(refusePort('/dev/ttyUSB1', ports)!, /Standard/);
  assert.match(refusePort('/dev/serial/by-id/usb-Silicon_Labs_CP2105_Dual_USB_to_UART_Bridge_Controller_01A2-if01-port0', [])!, /Standard/);
});

test('the serial port: 38400 8N2, RTS on, DTR off; the Standard port is never opened', async () => {
  const made: Record<string, unknown>[] = [], lines: unknown[] = [];
  class FakePort extends EventEmitter {
    isOpen = false;
    static async list() { return [{ path: 'COM3', friendlyName: 'Enhanced COM Port' }, { path: 'COM4', friendlyName: 'Standard COM Port' }]; }
    constructor(o: Record<string, unknown>) { super(); made.push(o); }
    open(cb: (e: null) => void) { this.isOpen = true; cb(null); }
    set(o: unknown, cb: (e: null) => void) { lines.push(o); cb(null); }
    close() { this.isOpen = false; this.emit('close'); }
  }
  const SP = FakePort as unknown as Parameters<typeof openCatPort>[2];
  const l = await openCatPort('COM3', 38400, SP);
  assert.deepEqual(made, [{ path: 'COM3', baudRate: 38400, dataBits: 8, parity: 'none', stopBits: 2, rtscts: false, hupcl: false, autoOpen: false }]);
  assert.deepEqual(lines, [{ rts: true, dtr: false }]);
  let closed = false;
  l.on('close', () => { closed = true; });
  l.close();
  assert.ok(closed);
  await assert.rejects(openCatPort('COM4', 38400, SP), /Standard/);
  assert.equal(made.length, 1);
});

test('DigiStation controls the radio itself through sharing while HRD polls: each gets only its own answers', async t => {
  const { radio, share, hrd } = await setup(t);
  const rig = new ShareRig(() => share);
  let polling = true;
  void (async () => { while (polling) { hrd.send('FA;'); await sleep(15); } })();
  t.after(() => { polling = false; });
  await rig.open();
  assert.equal(await rig.getFreq(), 14_074_000);
  await rig.setMode('DATA');
  await rig.setFreq(28_074_000);
  await until('on 10 m', () => radio.hz === '028074000');
  assert.equal(radio.mode, 'C');
  assert.equal(await rig.getFreq(), 28_074_000);
  await rig.ptt(true);
  await until('keyed', () => radio.cat);
  await rig.ptt(false);
  await until('receive', () => !radio.cat);
  polling = false;
  await sleep(100);
  assert.ok(hrd.got.length > 0);
  assert.ok(hrd.got.every(a => /^FA\d{9};$/.test(a)), hrd.got.join(' '));
});

test('DigiStation keyed the radio through sharing and closes: back to receive', async t => {
  const { radio, share } = await setup(t);
  const rig = new ShareRig(() => share);
  await rig.ptt(true);
  await until('keyed', () => radio.cat);
  await share.stop();
  assert.equal(radio.cat, false);
  await assert.rejects(rig.getFreq(), /not connected/);
});

test('radio control through sharing with sharing off says so', async () => {
  await assert.rejects(new ShareRig(() => null).getFreq(), /radio sharing is off/);
});

test('ALC from the RM4 meter while transmitting, as a share of the meter; unkey puts the radio back', async t => {
  const { radio, share, hrd, meter } = await setup(t);
  let readings = 0;
  share.on('alc', (x: number) => { if (x === 60) readings++; });
  radio.rm4 = 153; // 60 %
  hrd.send('TX1;');
  await until('ALC read', () => meter.some(m => m.tx && m.alc === 60));
  assert.ok(meter.some(m => m.tx && m.swr !== null), 'SWR still read too');
  await until('every reading is told, also an unchanged one', () => readings >= 3);
  share.unkey();
  await until('back to receive', () => meter.at(-1)?.tx === false);
});
