import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import type { Ft8Decode, Ft8Qso } from '../shared/types';
import { callFor, encodeFt8, findFt8code, fmtReport, ft8Wave, Ft8Tx, sequence, standardMessages } from '../main/ft8tx';
import { findJt9, runJt9, parseJt9Line, wavBytes } from '../main/ft8';
import { HamlibRig, HrdRig, hrdFrame, hrdUnframe, Rig } from '../main/rig';
import { EventEmitter } from 'node:events';

const dec = (msg: string, snr = -12, slot = Date.UTC(2026, 10, 17, 12, 0, 0)): Ft8Decode =>
  ({ slot, utc: '120000', snr, dt: 0.1, freq: 1200, msg, mode: 'FT8', doubtful: false });

test('messages and reports', () => {
  assert.equal(fmtReport(-7), '-07');
  assert.equal(fmtReport(3), '+03');
  assert.equal(fmtReport(-40), '-30');
  assert.deepEqual(standardMessages('NA7KR', 'CN84kw', 'W9XYZ', -12), [
    'W9XYZ NA7KR CN84', 'W9XYZ NA7KR -12', 'W9XYZ NA7KR R-12', 'W9XYZ NA7KR RR73', 'W9XYZ NA7KR 73', 'CQ NA7KR CN84',
  ]);
});

test('sequence: we answer a CQ', () => {
  const me = 'NA7KR';
  assert.deepEqual(callFor(me, dec('CQ W9XYZ EN37')), { dx: 'W9XYZ', grid: 'EN37', next: 0 });
  assert.deepEqual(callFor(me, dec('CQ DX K1ABC FN42')), { dx: 'K1ABC', grid: 'FN42', next: 0 });
  // Tx1 sent, they send our report → we send R+report
  assert.deepEqual(sequence(me, 'W9XYZ', 0, dec('NA7KR W9XYZ -09', -14)), { kind: 'send', next: 2, report: -14, rstRcvd: '-09' });
  // R-report sent, they send RR73 → 73, done
  assert.deepEqual(sequence(me, 'W9XYZ', 2, dec('NA7KR W9XYZ RR73')), { kind: 'done', send: 4 });
  // other stations' traffic is ignored
  assert.deepEqual(sequence(me, 'W9XYZ', 2, dec('NA7KR G4ABC -05')), { kind: 'none' });
  assert.deepEqual(sequence(me, 'W9XYZ', 2, dec('K1ABC W9XYZ RR73')), { kind: 'none' });
});

test('sequence: someone answers our CQ', () => {
  const me = 'NA7KR';
  assert.deepEqual(sequence(me, '', 5, dec('NA7KR G4ABC IO91', -17)), { kind: 'send', next: 1, dx: 'G4ABC', grid: 'IO91', report: -17 });
  assert.deepEqual(sequence(me, 'G4ABC', 1, dec('NA7KR G4ABC R-03')), { kind: 'done', send: 3, rstRcvd: '-03' });
  assert.deepEqual(sequence(me, 'G4ABC', 3, dec('NA7KR G4ABC 73')), { kind: 'done' });
  assert.deepEqual(callFor(me, dec('NA7KR G4ABC IO91')), { dx: 'G4ABC', grid: 'IO91', next: 1 });
});

const jt9 = findJt9();
const ft8code = findFt8code(jt9);

test('transmit audio decodes as the message we meant (ft8code tones → our GFSK → jt9)', { skip: (!jt9 || !ft8code) && 'WSJT-X not installed' }, async () => {
  const msgs = ['CQ NA7KR CN84', 'W9XYZ NA7KR R-12', 'G4ABC NA7KR RR73'];
  const slot = new Int16Array(15 * 12000);
  for (let i = 0; i < msgs.length; i++) {
    const enc = await encodeFt8(ft8code!, msgs[i]);
    assert.equal(enc.tones.length, 79);
    assert.equal(enc.decoded, msgs[i]);
    const w = ft8Wave(enc.tones, 900 + i * 600, 12000, 0.25);
    for (let k = 0; k < w.length; k++) slot[6000 + k] += Math.round(w[k] * 32767 * 0.9);
  }
  for (let k = 0; k < slot.length; k++) slot[k] += ((k * 7919) % 601) - 300; // a little noise
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-tx-'));
  fs.writeFileSync(path.join(dir, '261117_120000.wav'), wavBytes(slot));
  const out = (await runJt9(jt9!, path.join(dir, '261117_120000.wav'), 'FT8', dir)).map(parseJt9Line).filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });
  const got = out.map(d => [d!.msg, d!.freq, Math.abs(d!.dt) < 0.2]);
  assert.deepEqual(got.sort(), [['CQ NA7KR CN84', 900, true], ['G4ABC NA7KR RR73', 2100, true], ['W9XYZ NA7KR R-12', 1500, true]]);
});

class FakeRig extends EventEmitter implements Rig {
  readonly kind = 'fake';
  keyed: boolean[] = [];
  async open() { /* */ }
  close() { /* */ }
  async getFreq() { return 14_074_000; }
  async setFreq() { /* */ }
  async setDataMode() { /* */ }
  async ptt(on: boolean) { this.keyed.push(on); }
}

test('controller: answers a CQ in the right slots, follows the QSO, logs it', { skip: !ft8code && 'WSJT-X not installed' }, async () => {
  const t0 = Date.UTC(2026, 10, 17, 12, 0, 0);
  let now = t0 + 14_000;
  const rig = new FakeRig();
  const sent: { msg: string; at: number }[] = [];
  const logged: Ft8Qso[] = [];
  let lastMsg = '';
  const tx = new Ft8Tx({
    me: () => 'NA7KR', myGrid: () => 'CN84', ft8code: () => ft8code, rig: () => rig, rigLabel: () => 'fake',
    play: async (_s, _r, at) => { sent.push({ msg: lastMsg, at }); },
    stopPlay: () => undefined, level: () => 0.3, watchdogMin: () => 6, autoLog: () => true, dialHz: () => 14_074_000,
    log: async q => { logged.push(q); return 'test log'; }, now: () => now,
  });
  tx.on('state', s => { if (s.lastSent) lastMsg = s.lastSent; });
  const step = async (ms: number) => { now += ms; await new Promise(r => setTimeout(r, 120)); };
  tx.start();
  try {
  // W9XYZ calls CQ in an even slot (12:00:00); we double-click it
  tx.callStation(dec('CQ W9XYZ EN37', -11, t0));
  assert.equal(tx.state().parity, 1);
  await step(1050); // 12:00:15.05 — just into our odd slot
  for (let i = 0; i < 20 && !sent.length; i++) await step(0);
  assert.equal(sent.length, 1);
  assert.equal(tx.state().lastSent, 'W9XYZ NA7KR CN84');
  assert.equal(sent[0].at, t0 + 15_000 + 500, 'audio starts 0.5 s into the slot');
  // 12:00:30 they answer with a report
  now = t0 + 44_000;
  tx.onDecodes([dec('NA7KR W9XYZ -08', -13, t0 + 30_000)]);
  assert.equal(tx.state().next, 2);
  assert.equal(tx.state().msgs[2], 'W9XYZ NA7KR R-13');
  await step(1500);
  for (let i = 0; i < 20 && sent.length < 2; i++) await step(0);
  assert.equal(sent[1].msg, 'W9XYZ NA7KR R-13');
  // 12:01:00 RR73 → we send 73 and the QSO is logged
  now = t0 + 74_000;
  tx.onDecodes([dec('NA7KR W9XYZ RR73', -12, t0 + 60_000)]);
  await step(1500);
  for (let i = 0; i < 20 && sent.length < 3; i++) await step(0);
  assert.equal(sent[2].msg, 'W9XYZ NA7KR 73');
  for (let i = 0; i < 20 && !logged.length; i++) await step(0);
  assert.equal(logged.length, 1);
  assert.deepEqual([logged[0].call, logged[0].grid, logged[0].rstRcvd, logged[0].freqHz], ['W9XYZ', 'EN37', '-08', 14_074_000 + 1500]);
  assert.equal(tx.state().enabled, false, 'disarmed after 73');
  assert.deepEqual(rig.keyed, [true, false, true, false, true, false]);
  } finally {
    tx.stop();
  }
});

test('HRD protocol: framing and the commands WSJT-X uses', async () => {
  assert.equal(hrdUnframe(hrdFrame('get frequency'))!.text, 'get frequency');
  const seen: string[] = [];
  let freq = 7_074_000, tx = 0;
  const srv = net.createServer(sock => {
    let buf: Buffer = Buffer.alloc(0);
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (let m = hrdUnframe(buf); m; m = hrdUnframe(buf)) {
        buf = m.rest;
        const c = m.text;
        seen.push(c);
        const cmd = c.replace(/^\[\d+\] /, '');
        const reply = cmd === 'get context' ? '7'
          : cmd === 'get radios' ? '1:IC-7300' : cmd === 'get radio' ? 'IC-7300'
            : cmd === 'get buttons' ? 'ATT,NB,TX,TX~Data,Tune' : cmd === 'get dropdowns' ? 'AGC,Mode,Filter'
              : cmd === 'get frequency' ? String(freq)
                : cmd.startsWith('set frequency-hz ') ? ((freq = Number(cmd.split(' ')[2])), 'OK')
                  : cmd.startsWith('set button-select TX ') ? ((tx = Number(cmd.split(' ')[3])), 'OK')
                    : cmd === 'get dropdown-list {Mode}' ? 'LSB,USB,AM,CW,RTTY,FM,LSB-D,USB-D' : cmd.startsWith('set dropdown Mode ') ? 'OK' : 'ERROR';
        sock.write(hrdFrame(reply));
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  const rig = new HrdRig('127.0.0.1', (srv.address() as net.AddressInfo).port);
  await rig.open();
  assert.equal(rig.radioName, 'IC-7300');
  assert.equal(await rig.getFreq(), 7_074_000);
  await rig.setFreq(14_074_000);
  assert.equal(freq, 14_074_000);
  await rig.setDataMode();
  await rig.ptt(true);
  assert.equal(tx, 1);
  await rig.ptt(false);
  assert.equal(tx, 0);
  rig.close();
  srv.close();
  assert.ok(seen.includes('[7] set dropdown Mode USB-D 7'), seen.join(' | '));
  assert.ok(seen.includes('[7] set button-select TX 1'));
});

test('Hamlib rigctld protocol', async () => {
  let freq = 14_074_000, ptt = 0, mode = '';
  const srv = net.createServer(sock => {
    let buf = '';
    sock.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const c = buf.slice(0, i); buf = buf.slice(i + 1);
        if (c === 'f') sock.write(`${freq}\n`);
        else if (c.startsWith('F ')) { freq = Number(c.slice(2)); sock.write('RPRT 0\n'); }
        else if (c.startsWith('T ')) { ptt = Number(c.slice(2)); sock.write('RPRT 0\n'); }
        else if (c.startsWith('M ')) { mode = c.split(' ')[1]; sock.write(mode === 'PKTUSB' ? 'RPRT 0\n' : 'RPRT -1\n'); }
        else sock.write('RPRT -11\n');
      }
    });
  }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  const rig = new HamlibRig({ host: '127.0.0.1', port: (srv.address() as net.AddressInfo).port });
  await rig.open();
  assert.equal(await rig.getFreq(), 14_074_000);
  await rig.setFreq(7_074_000);
  await rig.setDataMode();
  await rig.ptt(true);
  assert.deepEqual([freq, mode, ptt], [7_074_000, 'PKTUSB', 1]);
  await rig.ptt(false);
  assert.equal(ptt, 0);
  rig.close();
  srv.close();
});
