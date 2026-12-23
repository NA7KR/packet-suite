/**
 * File Name radio.test.ts
 * NA7KR Packet Suite - URONode-NG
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
 * Purpose : Sharing one HF radio, its schedule and its tuning.
 *
 * A shared HF radio: packet, VARA and ARDOP ports take turns on it, its channel schedule picks
 * the frequency and the ports that listen there (scanning when several channels are on), and
 * the frequency is set through rigctld.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { RadioGroup, channelOn, fmtKhz, type RadioMember } from '../radio';
import type { RadioChannel, RadioConfig, PortConfig } from '../config';
import { defaultConfig } from '../config';
import type { HoldKey } from '../transports/hold';
import { Port } from '../transports/port';
import { Ax25Stack } from '../ax25/stack';
import { Store } from '../store';

process.env.URO_QUIET = '1';

/** A port on the radio that only remembers why it is held. */
class FakePort implements RadioMember {
  active = false;
  pending = false;
  holds = new Map<HoldKey, string>();
  constructor(readonly name: string) {}
  /** Remember the reason. */
  hold(by: string, key: HoldKey = 'session') { this.holds.set(key, by); }
  /** Forget it. */
  release(by: string | null, key: HoldKey = 'session') { if (by === null || this.holds.get(key) === by) this.holds.delete(key); }
  /** Is there any reason left? */
  get held() { return this.holds.size > 0; }
}

const ch = (o: Partial<RadioChannel>): RadioChannel => ({ enabled: true, label: '', freqKhz: 10147.3, ports: [], days: [], from: '', to: '', ...o });
const radio = (channels: RadioChannel[], o: Partial<RadioConfig> = {}): RadioConfig =>
  ({ name: 'ftdx10', rigKind: 'none', rigHost: '', rigPort: 0, rigMode: '', dwellSec: 60, channels, ...o });
/** Friday 2026-12-11 12:00 UTC */
const NOON = Date.UTC(2026, 11, 11, 12, 0, 0);

test('schedule times: all day, a window, over midnight, days of the week', () => {
  const at = (h: number, m = 0, day = 11) => new Date(Date.UTC(2026, 11, day, h, m));
  assert.equal(channelOn(ch({}), at(3)), true);
  assert.equal(channelOn(ch({ enabled: false }), at(3)), false);
  assert.equal(channelOn(ch({ from: '14:00', to: '22:00' }), at(13, 59)), false);
  assert.equal(channelOn(ch({ from: '14:00', to: '22:00' }), at(14)), true);
  assert.equal(channelOn(ch({ from: '14:00', to: '22:00' }), at(22)), false);
  // 22:00-06:00 started Friday: on Friday night and Saturday early, not Friday early (Thursday not listed)
  const night = ch({ from: '22:00', to: '06:00', days: [5] });
  assert.equal(channelOn(night, at(23)), true);
  assert.equal(channelOn(night, at(2, 0, 12)), true);
  assert.equal(channelOn(night, at(2, 0, 11)), false);
  assert.equal(channelOn(ch({ days: [0, 6] }), at(12)), false); // Friday
  assert.equal(fmtKhz(10147.3), '10.1473 MHz');
  assert.equal(fmtKhz(14105), '14.105 MHz');
});

test('ports take turns: a session on one holds the others, and they listen again after', () => {
  const pkt = new FakePort('hfpkt'), vara = new FakePort('vara'), ardop = new FakePort('ardop');
  const r = new RadioGroup('ftdx10', undefined, [pkt, vara, ardop], () => NOON);
  r.tick();
  assert.ok(!pkt.held && !vara.held && !ardop.held);
  pkt.active = true;
  r.tick();
  assert.equal(r.owner, 'hfpkt');
  assert.equal(vara.holds.get('session'), 'hfpkt');
  assert.equal(ardop.holds.get('session'), 'hfpkt');
  assert.ok(!pkt.held);
  pkt.active = false;
  r.tick();
  assert.ok(!pkt.held && !vara.held && !ardop.held);
});

test('channel schedule: scans the channels that are on, never during a session or a call', () => {
  let now = NOON;
  const pkt = new FakePort('hfpkt'), vara = new FakePort('vara');
  const pktCh = ch({ label: '30 m packet', freqKhz: 10147.3, ports: ['hfpkt'] });
  const varaCh = ch({ label: '40 m VARA', freqKhz: 7103.5, ports: ['vara'] });
  const offCh = ch({ freqKhz: 3590, from: '02:00', to: '10:00' });
  const r = new RadioGroup('ftdx10', radio([pktCh, varaCh, offCh], { dwellSec: 60 }), [pkt, vara], () => now);
  r.tick();
  assert.equal(r.channel, pktCh);
  assert.ok(!pkt.held);
  assert.match(vara.holds.get('schedule') ?? '', /10\.1473 MHz \(30 m packet\)/);
  assert.equal(r.status().nextSec, 60);
  now += 30_000; r.tick();
  assert.equal(r.channel, pktCh);
  now += 31_000; r.tick();
  assert.equal(r.channel, varaCh);
  assert.ok(!vara.held && pkt.held);
  // a station calls VARA (PENDING), then connects: the radio stays put however long it takes
  vara.pending = true;
  now += 120_000; r.tick();
  assert.equal(r.channel, varaCh);
  vara.pending = false; vara.active = true;
  now += 600_000; r.tick();
  assert.equal(r.channel, varaCh);
  assert.equal(pkt.holds.get('session'), 'vara');
  assert.equal(r.status().nextSec, null);
  // over: a full dwell on this channel, then on to the next
  vara.active = false;
  now += 1000; r.tick();
  assert.equal(r.channel, varaCh);
  assert.ok(!pkt.holds.has('session'));
  now += 60_000; r.tick();
  assert.equal(r.channel, pktCh);
  // only one channel on: no scanning; none on: every port listens wherever the radio is
  varaCh.enabled = false;
  now += 3_600_000; r.tick();
  assert.equal(r.channel, pktCh);
  pktCh.enabled = false;
  r.tick();
  assert.equal(r.channel, null);
  assert.ok(!pkt.held && !vara.held);
});

test('calling out on a port first moves the radio to that port\'s channel', async () => {
  const pkt = new FakePort('hfpkt'), vara = new FakePort('vara');
  const pktCh = ch({ freqKhz: 10147.3, ports: ['hfpkt'] });
  const varaCh = ch({ freqKhz: 7103.5, ports: ['vara'], from: '00:00', to: '01:00' }); // not on now
  const r = new RadioGroup('ftdx10', radio([pktCh, varaCh]), [pkt, vara], () => NOON);
  r.tick();
  assert.ok(vara.held);
  await r.prepareCall('vara');
  assert.equal(r.channel, varaCh);
  assert.ok(!vara.held && pkt.held);
  // while another port has the radio nothing moves (the call is refused as "in use")
  pkt.active = true; r.tick();
  await r.prepareCall('hfpkt');
  assert.equal(r.channel, varaCh);
});

/** Hamlib rigctld stand-in; `rig.delayMs` and `rig.refuse` make setting the frequency slow or fail */
async function fakeRigctld() {
  const got: string[] = [];
  const rig = { delayMs: 0, refuse: false, khz: 0 };
  const srv = net.createServer(s => {
    s.on('error', () => undefined); // the node hangs up on a late answer
    let buf = '';
    s.on('data', d => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        got.push(l);
        if (l.startsWith('F ')) {
          setTimeout(() => {
            if (!rig.refuse) rig.khz = Number(l.slice(2)) / 1000;
            s.write(rig.refuse ? 'RPRT -1\n' : 'RPRT 0\n');
          }, rig.delayMs);
        } else s.write(l === 't' ? '0\n' : 'RPRT 0\n');
      }
    });
  });
  const port = await new Promise<number>(r => srv.listen(0, '127.0.0.1', () => r((srv.address() as net.AddressInfo).port)));
  return { got, rig, port, close: () => srv.close() };
}

/** Wait until something is true; fail when it takes too long. */
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); }
};

test('rigctld: the radio is tuned to the channel, with the mode, and again on each channel change', async () => {
  const rig = await fakeRigctld();
  let now = NOON;
  const a = new FakePort('hfpkt'), b = new FakePort('vara');
  const r = new RadioGroup('ftdx10', radio([ch({ freqKhz: 10147.3, ports: ['hfpkt'] }), ch({ freqKhz: 7103.5, ports: ['vara'] })],
    { rigKind: 'rigctld', rigHost: '127.0.0.1', rigPort: rig.port, rigMode: 'pktusb', dwellSec: 30 }), [a, b], () => now);
  try {
    r.start();
    await until(() => r.tunedKhz === 10147.3);
    assert.ok(rig.got.includes('F 10147300'));
    assert.ok(rig.got.includes('M PKTUSB 0'));
    now += 31_000; r.tick();
    await until(() => r.tunedKhz === 7103.5);
    assert.ok(rig.got.includes('F 7103500'));
    assert.equal(r.status().error, '');
  } finally { r.stop(); rig.close(); }
});

/** two AX.25 stacks back to back: the node's HF packet port and a station's */
class WirePort extends Port {
  other!: WirePort;
  constructor(cfg: PortConfig) { super(cfg); this.up = true; }
  /** Always up. */
  start() {}
  /** Nothing to close. */
  stop() {}
  /** Not looked at. */
  detail() { return 'wire'; }
  /** The other side receives it 2 ms later. */
  send(frame: Buffer) { this.txFrames++; const o = this.other; setTimeout(() => (o as any).received(Buffer.from(frame)), 2); }
}

/** VARA on 7100 kHz now, packet on 10147.3 (`pktCh` = when), tuned through a rigctld stand-in */
async function callOutSetup(pktCh: Partial<RadioChannel> = {}) {
  const srv = await fakeRigctld();
  const pkt = new FakePort('hfpkt'), vara = new FakePort('vara');
  const r = new RadioGroup('ftdx10', radio([ch({ freqKhz: 7100, ports: ['vara'] }), ch({ ports: ['hfpkt'], ...pktCh })],
    { rigKind: 'rigctld', rigHost: '127.0.0.1', rigPort: srv.port }), [pkt, vara], () => NOON);
  return { srv, pkt, vara, r, done: () => { r.stop(); srv.close(); } };
}

test('calling out while the radio is still tuning to another channel waits for the right frequency', async () => {
  const { srv, pkt, r, done } = await callOutSetup();
  try {
    srv.rig.delayMs = 200;
    r.start();
    await until(() => srv.got.includes('F 7100000'));
    assert.equal(srv.rig.khz, 0); // still on its way to 7100
    // a second user on the same port waits for the same tuning; a call on another port is refused
    const both = Promise.all([r.prepareCall('hfpkt'), r.prepareCall('hfpkt')]);
    await assert.rejects(r.prepareCall('vara'), /tuned for a call on port hfpkt/);
    await both;
    assert.equal(srv.rig.khz, 10147.3);
    assert.ok(!pkt.held);
    assert.deepEqual(srv.got.filter(l => l.startsWith('F ')), ['F 7100000', 'F 10147300']);
  } finally { done(); }
});

test('calling out is refused when the radio can\'t be tuned, and works again after', async () => {
  const { srv, r, done } = await callOutSetup();
  try {
    await assert.rejects(r.prepareCall('hfpkt'), /could not tune the radio to 10\.1473 MHz: .*not connected/);
    r.start();
    await until(() => srv.rig.khz === 10147.3);
    srv.rig.refuse = true;
    await assert.rejects(r.prepareCall('vara'), /could not tune to 7\.1 MHz: rigctld answered "RPRT -1"/);
    srv.rig.refuse = false;
    // straight away, not after the 15 s between the schedule's own tries
    await r.prepareCall('vara');
    assert.equal(srv.rig.khz, 7100);
  } finally { done(); }
});

test('a late answer for the old frequency is not taken for the new one: the call is refused', async () => {
  const { srv, r, done } = await callOutSetup();
  try {
    srv.rig.delayMs = 3300; // longer than the 3 s the node waits
    r.start();
    await until(() => srv.got.includes('F 7100000'));
    await assert.rejects(r.prepareCall('hfpkt'), /could not tune the radio to 10\.1473 MHz: .*not connected/);
    await new Promise(res => setTimeout(res, 600)); // the late answer is in by now
    assert.equal(r.tunedKhz, null);
    await assert.rejects(r.prepareCall('hfpkt'), /not connected/);
  } finally { done(); }
});

test('the schedule does not take the radio back while a call out is being set up', async () => {
  const { srv, pkt, vara, r, done } = await callOutSetup({ from: '00:00', to: '01:00' }); // not on now
  try {
    r.start();
    await until(() => srv.rig.khz === 7100);
    srv.rig.delayMs = 200;
    const call = r.prepareCall('hfpkt');
    r.tick(); r.tick();
    await call;
    assert.equal(srv.rig.khz, 10147.3);
    assert.ok(!pkt.held && vara.held);
    pkt.active = true; r.tick();
    assert.equal(r.owner, 'hfpkt');
    // the session over: back to the schedule
    pkt.active = false; r.tick();
    await until(() => srv.rig.khz === 7100);
    assert.ok(pkt.held && !vara.held);
  } finally { done(); }
});

test('HF packet on the shared radio: a packet caller holds VARA; while VARA has it, packet stays off the air', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uro-radio-'));
  const pc: PortConfig = { ...defaultConfig().ports[1], name: 'hfpkt', radio: 'ftdx10', frack: 1, retries: 2 };
  const nodePort = new WirePort(pc), stationPort = new WirePort(pc);
  nodePort.other = stationPort; stationPort.other = nodePort;
  const node = new Ax25Stack(new Store(tmp)), station = new Ax25Stack(new Store(tmp));
  node.addPort(nodePort); station.addPort(stationPort);
  node.listen('N0CALL-3');
  node.acceptCall = port => !port.heldBy;
  const vara = new FakePort('vara');
  const r = new RadioGroup('ftdx10', undefined, [
    { name: 'hfpkt', get active() { for (const l of node.links.values()) if (l.port === nodePort) return true; return false; },
      hold: (by, key) => nodePort.hold(by, key), release: (by, key) => nodePort.release(by, key) },
    vara,
  ], () => NOON);
  node.on('incoming', () => r.tick());
  r.tick();

  // a packet station connects: VARA is held until it hangs up
  const link = await station.connect('hfpkt', 'N1CALL', 'N0CALL-3');
  r.tick();
  assert.equal(vara.holds.get('session'), 'hfpkt');
  const closed = new Promise(res => link.once('closed', res));
  link.disconnect();
  await closed;
  await until(() => node.links.size === 0);
  r.tick();
  assert.ok(!vara.held);

  // VARA has the radio: the packet port refuses to call and sends nothing, not even a DM to a caller
  vara.active = true; r.tick();
  assert.match(nodePort.holdText, /radio in use by vara/);
  await assert.rejects(node.connect('hfpkt', 'N0CALL-3', 'N1CALL'), /radio in use by vara/);
  const sent = nodePort.txFrames;
  await assert.rejects(station.connect('hfpkt', 'N1CALL', 'N0CALL-3'));
  assert.equal(nodePort.txFrames, sent);
  assert.ok(nodePort.heldDrops > 0);
  assert.match(nodePort.status().detail, /not sending/);
});
