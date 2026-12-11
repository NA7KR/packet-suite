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
 *
 */
/*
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

class FakePort implements RadioMember {
  active = false;
  pending = false;
  holds = new Map<HoldKey, string>();
  constructor(readonly name: string) {}
  hold(by: string, key: HoldKey = 'session') { this.holds.set(key, by); }
  release(by: string | null, key: HoldKey = 'session') { if (by === null || this.holds.get(key) === by) this.holds.delete(key); }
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

/** Hamlib rigctld stand-in */
async function fakeRigctld() {
  const got: string[] = [];
  const srv = net.createServer(s => {
    let buf = '';
    s.on('data', d => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        got.push(l);
        s.write(l === 't' ? '0\n' : 'RPRT 0\n');
      }
    });
  });
  const port = await new Promise<number>(r => srv.listen(0, '127.0.0.1', () => r((srv.address() as net.AddressInfo).port)));
  return { got, port, close: () => srv.close() };
}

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
  start() {}
  stop() {}
  detail() { return 'wire'; }
  send(frame: Buffer) { this.txFrames++; const o = this.other; setTimeout(() => (o as any).received(Buffer.from(frame)), 2); }
}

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
