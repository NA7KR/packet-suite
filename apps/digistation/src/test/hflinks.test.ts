/**
 * File Name hflinks.test.ts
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
 * Purpose : Tests ARDOP and VARA connections.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { HfLinkTransport, ArdopBlocks, ardopBlock, callCommands, type HfModem } from '../main/hflinks';

test('call commands: ARDOP (ARQ, bandwidth, ARQCALL) and VARA (bandwidth, CONNECT with digipeaters)', () => {
  assert.deepEqual(callCommands({ modem: 'ardop', host: '', port: 0, mycall: 'n0call', target: 'n1call', bandwidth: '1000' }),
    ['INITIALIZE', 'PROTOCOLMODE ARQ', 'MYCALL N0CALL', 'ARQBW 1000MAX', 'LISTEN FALSE', 'ARQCALL N1CALL 10']);
  assert.deepEqual(callCommands({ modem: 'vara', host: '', port: 0, mycall: 'N0CALL', target: 'N1CALL-10', bandwidth: '2300' }),
    ['MYCALL N0CALL', 'LISTEN OFF', 'BW2300', 'CONNECT N0CALL N1CALL-10']);
  assert.deepEqual(callCommands({ modem: 'vara', host: '', port: 0, mycall: 'N0CALL', target: 'N1CALL', via: ['k1abc'] }).at(-1), 'CONNECT N0CALL N1CALL VIA K1ABC');
});

test('ARDOP data blocks: split and joined across reads; a block out has its length', () => {
  const b = new ArdopBlocks();
  const one = Buffer.concat([Buffer.from([0, 8]), Buffer.from('ARQhello'), Buffer.from([0, 6]), Buffer.from('FECabc')]);
  assert.deepEqual(b.push(one.subarray(0, 5)), []);
  assert.deepEqual(b.push(one.subarray(5)).map(x => [x.type, x.data.toString()]), [['ARQ', 'hello'], ['FEC', 'abc']]);
  assert.deepEqual([...ardopBlock(Buffer.from('hi'))], [0, 2, 104, 105]);
});

/** a stand-in modem: answers the call, echoes data back in upper case, disconnects when asked */
async function standIn(modem: HfModem, answer: boolean, tries = 20): Promise<{ port: number; cmds: string[]; dataIn: Buffer[]; close(): void }> {
  const cmds: string[] = [], dataIn: Buffer[] = [];
  let dataSock: net.Socket | null = null, cmdSock: net.Socket | null = null;
  const cmd = net.createServer(c => {
    cmdSock = c;
    let b = '';
    c.on('data', d => {
      b += d.toString('latin1');
      let i: number;
      while ((i = b.indexOf('\r')) >= 0) {
        const l = b.slice(0, i); b = b.slice(i + 1); cmds.push(l);
        if (/^(ARQCALL|CONNECT) /.test(l) && answer) {
          setTimeout(() => c.write(modem === 'ardop' ? 'NEWSTATE ISS\rCONNECTED N1CALL 500\r' : 'PTT ON\rCONNECTED N0CALL N1CALL 2300\r'), 20);
        }
        if (l === 'DISCONNECT') setTimeout(() => c.write('DISCONNECTED\r'), 20);
      }
    });
  });
  await new Promise<void>(r => cmd.listen(0, '127.0.0.1', r));
  const port = (cmd.address() as net.AddressInfo).port;
  const data = net.createServer(d => {
    dataSock = d;
    const blocks = new ArdopBlocks();
    d.on('data', (x: Buffer) => {
      if (modem === 'vara') { dataIn.push(x); d.write(Buffer.from(x.toString().toUpperCase())); return; }
      // a stand-in ARDOP: blocks in carry only their length
      let buf = x;
      while (buf.length >= 2) {
        const n = buf.readUInt16BE(0), body = buf.subarray(2, 2 + n);
        dataIn.push(Buffer.from(body));
        const reply = Buffer.from('ARQ' + body.toString().toUpperCase()), h = Buffer.alloc(2);
        h.writeUInt16BE(reply.length);
        d.write(Buffer.concat([h, reply]));
        buf = buf.subarray(2 + n);
      }
      void blocks;
    });
  });
  // the data port must be the next one; when another program has it, start again with another pair
  const free = await new Promise<boolean>(r => { data.once('error', () => r(false)); data.listen(port + 1, '127.0.0.1', () => r(true)); });
  if (!free) {
    cmd.close();
    if (!tries) throw new Error('no two free ports next to each other');
    return standIn(modem, answer, tries - 1);
  }
  return {
    port, cmds, dataIn,
    close: () => { (cmdSock as net.Socket | null)?.destroy(); (dataSock as net.Socket | null)?.destroy(); cmd.close(); data.close(); },
  };
}

for (const modem of ['ardop', 'vara'] as HfModem[]) {
  test(`${modem}: calls, connects, carries text both ways, disconnects (a stand-in modem)`, async t => {
    let m: Awaited<ReturnType<typeof standIn>>;
    try { m = await standIn(modem, true); } catch { t.skip('the next port is taken'); return; }
    const link = new HfLinkTransport({ modem, host: '127.0.0.1', port: m.port, mycall: 'N0CALL', target: 'N1CALL', bandwidth: modem === 'ardop' ? '500' : '2300' });
    const sys: string[] = [], got: string[] = [];
    link.on('system', (s: string) => sys.push(s));
    link.on('data', (d: Buffer) => got.push(d.toString()));
    const opened = new Promise(r => link.once('open', r));
    link.open();
    await opened;
    assert.match(sys.join('\n'), /\*\*\* CONNECTED to N1CALL/);
    link.write(Buffer.from('hello bbs\r'));
    await new Promise(r => setTimeout(r, 100));
    assert.equal(m.dataIn.map(b => b.toString()).join(''), 'hello bbs\r');
    assert.equal(got.join(''), 'HELLO BBS\r');
    const closed = new Promise(r => link.once('close', r));
    link.close();
    await closed;
    assert.ok(m.cmds.includes('DISCONNECT'));
    assert.match(sys.join('\n'), /\*\*\* DISCONNECTED/);
    m.close();
  });
}

test('no answer: gives up after the timeout and aborts', async t => {
  let m: Awaited<ReturnType<typeof standIn>>;
  try { m = await standIn('vara', false); } catch { t.skip('the next port is taken'); return; }
  const link = new HfLinkTransport({ modem: 'vara', host: '127.0.0.1', port: m.port, mycall: 'N0CALL', target: 'N1CALL', connectTimeoutS: 0.2 });
  const sys: string[] = [];
  link.on('system', (s: string) => sys.push(s));
  const closed = new Promise(r => link.once('close', r));
  link.open();
  await closed;
  await new Promise(r => setTimeout(r, 50));
  assert.match(sys.join('\n'), /No answer from N1CALL/);
  assert.ok(m.cmds.includes('ABORT'));
  m.close();
});

test('nothing listening: says to start the modem', async () => {
  const s = net.createServer();
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>(r => s.close(() => r()));
  const link = new HfLinkTransport({ modem: 'ardop', host: '127.0.0.1', port, mycall: 'N0CALL', target: 'N1CALL' }), sys: string[] = [];
  link.on('system', (x: string) => sys.push(x));
  const closed = new Promise(r => link.once('close', r));
  link.open();
  await closed;
  assert.match(sys.join(' '), /is ARDOP running/);
});
