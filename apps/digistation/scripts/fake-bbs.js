/**
 * File Name fake-bbs.js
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
 * Part of : Scripts – Demos and stand-ins
 * Purpose : A pretend BBS, for tests without a radio.
 *
 * Fake BBS for testing without a radio.
 *
 *   node scripts/fake-bbs.js            telnet on 2323, AGW on 18000
 *
 * Telnet: asks user/password, then commands: L (list), R 1 (read a message
 * carrying a 3-part 7PLUS file), B (bye). AGW: answers like Direwolf would and
 * offers the same BBS over a "connected" AX.25 session.
 */
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { encode7plus, parseAllParts, decode7plus, parseErrReport, makeCorrection } = require(path.join(__dirname, '..', 'dist', 'main', 'sevenplus.js'));

/** A file that is the same at every run. */
function makeFile() {
  const seed = crypto.createHash('sha256').update('packet-terminal').digest();
  const data = Buffer.alloc(24_000);
  for (let i = 0; i < data.length; i++) data[i] = seed[i % 32] ^ (i * 13 & 255);
  return data;
}
const FILE = makeFile();
const FILE_NAME = 'Station Photo 2026.jpg';
const FILE2 = Buffer.from(FILE.map((b, i) => b ^ (i & 0x55)));
const FILE2_NAME = 'Antenna Farm.jpg';

/** One caller of the BBS: login, 7PLUS and YAPP. Takes data in, answers through `write`. */
function bbs(write, close) {
  const prompt = () => write('de N0BBS>\r');
  let state = 'user';
  let upload = null;
  let report = null;
  write('\rWelcome to N0BBS test system\r\ruser: ');
  return raw => {
    // A 7PLUS error report sent to us: answer with the correction file.
    if (raw.startsWith('7PLUS error report:')) report = [];
    if (report) {
      report.push(raw);
      if (raw.startsWith('CRC ')) {
        const r = parseErrReport(report.join('\n') + '\n');
        report = null;
        if (r) {
          write('Correction for ' + r.hdrName + ' follows:\r' + makeCorrection(r, FILE2).replace(/\n/g, '\r'));
          prompt();
        }
      }
      return;
    }
    if (raw.startsWith(' go_7+.')) upload = upload ?? [];
    if (upload) {
      upload.push(raw);
      if (raw.startsWith(' stop_7+.')) {
        const parts = parseAllParts(upload.join('\n'));
        const res = decode7plus(parts);
        if (res.ok) {
          const sha = crypto.createHash('sha256').update(res.data).digest('hex').slice(0, 16);
          write(`Upload OK: ${res.name} ${res.data.length} bytes sha ${sha}\r`);
          upload = null;
          prompt();
        }
      }
      return;
    }
    const line = raw.trim();
    if (state === 'user') { state = 'pass'; write('password: '); return; }
    if (state === 'pass') { state = 'cmd'; write('\rHello! 1 new message.\r'); prompt(); return; }
    const cmd = line.toUpperCase();
    if (cmd === 'L') {
      write('Msg#  TSLD  Size To     From   Date  Subject\r');
      write('1     BN  33000 WW     N0BBS  1116  Station Photo 2026.jpg 7PLUS\r');
      prompt();
    } else if (cmd === 'R 1') {
      const enc = encode7plus(FILE_NAME, FILE, 100, new Date(2026, 10, 16, 12, 0, 0));
      let out = 'From: N0BBS\rTo: WW\rSubject: Station Photo 2026.jpg 7PLUS\r\r';
      for (const p of enc.parts) out += p.lines.join('\r') + '\r\r';
      write(out);
      prompt();
    } else if (cmd === 'R 2') {
      // a 2-part file whose part 2 arrives with two lines damaged beyond repair
      const enc = encode7plus(FILE2_NAME, FILE2, 200, new Date(2026, 10, 17, 9, 0, 0));
      let out = 'From: N0BBS\rSubject: Antenna Farm 7PLUS\r\r';
      for (const p of enc.parts) {
        const lines = [...p.lines];
        if (p.part === 2) { lines[5] = lines[5].slice(0, 20); lines[9] = 'line noise'; }
        out += lines.join('\r') + '\r\r';
      }
      write(out);
      prompt();
    } else if (cmd === 'B' || cmd === 'BYE') {
      write('73!\r');
      setTimeout(close, 200);
    } else if (cmd) {
      write(`Unknown command: ${line}\r`);
      prompt();
    } else prompt();
  };
}

/** Cuts data into lines. */
function lineSplitter(onLine) {
  let buf = '';
  return chunk => {
    buf += chunk.toString('latin1');
    let m;
    while ((m = /\r\n|\r|\n/.exec(buf))) {
      onLine(buf.slice(0, m.index));
      buf = buf.slice(m.index + m[0].length);
    }
  };
}

/** The BBS on a telnet port. */
function startTelnet(port = 2323) {
  const srv = net.createServer(sock => {
    // Send data in odd-sized chunks with small gaps, like a slow link would.
    const q = [];
    let busy = false;
    const pump = () => {
      if (busy || !q.length) return;
      busy = true;
      const b = q.shift();
      sock.write(b, () => setTimeout(() => { busy = false; pump(); }, 2));
    };
    const write = s => {
      const b = Buffer.from(s, 'latin1');
      for (let i = 0; i < b.length; i += 97) q.push(b.subarray(i, i + 97));
      pump();
    };
    sock.write(Buffer.from([255, 251, 1, 255, 251, 3])); // IAC WILL ECHO, IAC WILL SGA
    const onLine = bbs(write, () => sock.end());
    sock.on('data', d => {
      const clean = [];
      for (let i = 0; i < d.length; i++) { if (d[i] === 255) { i += 2; continue; } clean.push(d[i]); }
      split(Buffer.from(clean));
    });
    const split = lineSplitter(onLine);
    sock.on('error', () => {});
  });
  srv.listen(port, '127.0.0.1');
  return srv;
}

/** An AGW message. */
function agwFrame(kind, { port = 0, from = '', to = '', data = Buffer.alloc(0) } = {}) {
  const h = Buffer.alloc(36);
  h[0] = port; h[4] = kind.charCodeAt(0);
  h.write(from, 8, 'ascii'); h.write(to, 18, 'ascii');
  h.writeUInt32LE(data.length, 28);
  return Buffer.concat([h, data]);
}

/** The BBS behind an AGW engine. */
function startAgw(port = 18000) {
  const srv = net.createServer(sock => {
    let rx = Buffer.alloc(0);
    let mycall = '', remote = '';
    let onLine = null;
    const sendD = s => {
      const b = Buffer.from(s, 'latin1');
      for (let i = 0; i < b.length; i += 236) sock.write(agwFrame('D', { from: remote, to: mycall, data: b.subarray(i, i + 236) }));
    };
    const split = lineSplitter(l => onLine && onLine(l));
    sock.on('data', d => {
      rx = Buffer.concat([rx, d]);
      while (rx.length >= 36) {
        const len = rx.readUInt32LE(28);
        if (rx.length < 36 + len) break;
        const kind = String.fromCharCode(rx[4]);
        const from = rx.subarray(8, 18).toString('ascii').replace(/\0.*$/, '');
        const to = rx.subarray(18, 28).toString('ascii').replace(/\0.*$/, '');
        const data = rx.subarray(36, 36 + len);
        rx = rx.subarray(36 + len);
        if (kind === 'R') { const v = Buffer.alloc(8); v.writeUInt32LE(2005, 0); v.writeUInt32LE(127, 4); sock.write(agwFrame('R', { data: v })); }
        if (kind === 'G') sock.write(agwFrame('G', { data: Buffer.from('2;Port1 Fake 1200 baud;Port2 Fake 9600 baud;\0') }));
        if (kind === 'X') { mycall = from; sock.write(agwFrame('X', { from, data: Buffer.from([1]) })); }
        if (kind === 'C' || kind === 'v') {
          remote = to;
          setTimeout(() => {
            sock.write(agwFrame('C', { from: remote, to: mycall, data: Buffer.from(`*** CONNECTED With Station ${remote}\r\0`) }));
            onLine = bbs(sendD, () => sock.write(agwFrame('d', { from: remote, to: mycall, data: Buffer.from(`*** DISCONNECTED From Station ${remote}\r\0`) })));
            onLine('N0CALL'); onLine('');
          }, 300);
        }
        if (kind === 'D') split(data);
        if (kind === 'Y') { const n = Buffer.alloc(4); sock.write(agwFrame('Y', { from, to, data: n })); }
        if (kind === 'd') sock.write(agwFrame('d', { from: remote, to: mycall, data: Buffer.from(`*** DISCONNECTED From Station ${remote}\r\0`) }));
      }
    });
    sock.on('error', () => {});
  });
  srv.listen(port, '127.0.0.1');
  return srv;
}

/**
 * KISS TCP port (like Direwolf's) with a BBS station N0BBS-1 behind it, using
 * the app's own AX.25 code on the far side. Frames get their digipeater
 * "has-been-repeated" bits set, as if a digipeater had passed them on.
 */
function startKiss(port = 18001) {
  const ax = require(path.join(__dirname, '..', 'dist', 'main', 'ax25.js'));
  /** The frame as a digipeater sends it on: its path marked as used. */
  const markRepeated = buf => {
    const b = Buffer.from(buf);
    let off = 7;
    while (!(b[off + 6] & 1) && off + 13 < b.length) { off += 7; b[off + 6] |= 0x80; }
    return b;
  };
  const srv = net.createServer(sock => {
    const dec = new ax.KissDecoder();
    const links = new Map();
    sock.on('data', d => {
      for (const { frame } of dec.push(d)) {
        const f = ax.decodeFrame(markRepeated(frame));
        if (!f || f.dest.call !== 'N0BBS' || f.dest.ssid !== 1) continue;
        const who = ax.callText(f.src);
        let l = links.get(who);
        if (!l) {
          l = new ax.Ax25Link({ mycall: 'N0BBS-1', remote: who, digis: f.digis.map(ax.callText).reverse(), listen: true });
          links.set(who, l);
          let onLine = null;
          const split = lineSplitter(x => onLine && onLine(x));
          l.on('frame', b => sock.write(ax.kissEncode(markRepeated(b))));
          l.on('connected', () => {
            onLine = bbs(s => l.write(Buffer.from(s, 'latin1')), () => l.disconnect());
            onLine('N0CALL'); onLine('');
          });
          l.on('data', d => split(d));
          l.on('disconnected', () => links.delete(who));
        }
        l.receive(f);
      }
    });
    sock.on('error', () => {});
    // Some traffic for a monitor to see.
    const beacon = setInterval(() => sock.write(ax.kissEncode(ax.encodeFrame({
      dest: { call: 'BEACON', ssid: 0 }, src: { call: 'N0BBS', ssid: 1 }, command: true, control: ax.U.UI, pid: 0xf0,
      info: Buffer.from('N0BBS-1 test BBS on KISS'),
    }))), 1500);
    sock.on('close', () => clearInterval(beacon));
  });
  srv.listen(port, '127.0.0.1');
  return srv;
}

module.exports = { startTelnet, startAgw, startKiss, FILE, FILE_NAME, FILE2, FILE2_NAME };

if (require.main === module) {
  startTelnet();
  startAgw();
  startKiss();
  console.log('Fake BBS: telnet 127.0.0.1:2323, AGW 127.0.0.1:18000 (any call), KISS 127.0.0.1:18001 (N0BBS-1). Ctrl+C to stop.');
}
