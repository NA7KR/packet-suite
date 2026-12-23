/**
 * File Name sevenplus.test.ts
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
 * Purpose : 7PLUS against files made by the real program, the collector and the mail servers.
 *
 * 7PLUS: codec against files made by the real 7PLUS v2.25, the collector, automatic error
 * reports, correction files, and the REQDIR / REQFIL / 7PLSRV servers.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { boot } from '../main';
import { defaultConfig } from '../config';
import * as c7 from '../sevenplus/codec';

process.env.FBB_QUIET = '1';
const FX = path.join(__dirname, '..', '..', 'test-fixtures', '7plus');
const fx = (n: string) => fs.readFileSync(path.join(FX, n));
const fxt = (n: string) => fs.readFileSync(path.join(FX, n), 'latin1');

// ------------------------------------------------------------------ codec vs real 7PLUS

test('decodes parts made by the real 7PLUS', () => {
  const parts = ['p01', 'p02', 'p03', 'p04'].map(e => c7.parsePart(fxt(`longfile.${e}`))!);
  assert.deepEqual(parts.map(p => [p.part, p.parts, p.damaged]), [[1, 4, 0], [2, 4, 0], [3, 4, 0], [4, 4, 0]]);
  const r = c7.assemble(parts)!;
  assert.equal(r.missing.length, 0);
  assert.equal(r.fullName, 'longfilename.dat');
  assert.ok(r.data.equals(fx('longfilename.dat')));
});

test('encodes exactly like the real 7PLUS (apart from the timestamp)', () => {
  const ours = c7.encode(fx('longfilename.dat'), 'longfilename.dat', { linesPerPart: 100 });
  const strip = (t: string) => t.replace(/\r/g, '').split('\n').filter(l => !l.startsWith(' stop_7+.')).join('\n');
  ours.forEach((p, i) => assert.equal(strip(p.text), strip(fxt(`longfile.p0${i + 1}`)), p.name));
});

test('8.3 names match the real 7PLUS 2.25', () => {
  // each checked against the original program: anything but A-Z a-z 0-9 - _ becomes _, then 8 + 3
  const cases: [string, string][] = [
    ['Repair Me.bin', 'REPAIR_M.BIN'],
    ['a b c d e f g h.x y', 'A_B_C_D_.X_Y'],
    ['dots.in.name.tar.gz', 'DOTS_IN_.GZ'],
    ['x  y.b n', 'X__Y.B_N'],
    ['a+b(c).png', 'A_B_C_.PNG'],
    ['x-y_z~1.p-g', 'X-Y_Z_1.P-G'],
    ['café.txt', 'CAF_.TXT'],
    ['noext file', 'NOEXT_FI'],
  ];
  for (const [file, want] of cases) {
    const d = c7.dosName(file);
    assert.equal((d.ext ? `${d.base}.${d.ext}` : d.base).toUpperCase(), want, file);
  }
  const parts = c7.encode(Buffer.alloc(200, 7), 'Repair Me.bin', { linesPerPart: 2 });
  assert.equal(parts[0].name, 'repair_m.p01');
  assert.ok(parts[0].text.includes(' REPAIR_M.BIN '));
});

test('real 7PLUS correction file completes our parts; our COR answers its error report', () => {
  const orig = fx('ourfile.bin');
  const parts = ['p01', 'p02', 'p04'].map(e => c7.parsePart(fxt(`ourfile.${e}`))!);
  let r = c7.assemble(parts)!;
  assert.equal(r.missing.length, 80); // part 3 missing
  const cor = c7.parseCor(fxt('ourfile-real.cor'))!;
  r = c7.assemble(parts, [cor])!;
  assert.equal(r.missing.length, 0);
  assert.ok(r.data.equals(orig));

  const err = c7.parseErr(fxt('ourfile-real.err'))!;
  assert.deepEqual([...err.missing], [[2, [0x1d]]]);
  const myCor = c7.parseCor(c7.makeCor(orig, err))!;
  assert.equal(myCor.lines.size, 1);
});

test('error report round trip and damaged lines', () => {
  const data = crypto.randomBytes(9000);
  const parts = c7.encode(data, 'x.bin', { linesPerPart: 50 });
  const lines = parts[1].text.split('\n');
  lines[7] = lines[7].slice(0, 30) + '!' + lines[7].slice(31);
  const pp = [c7.parsePart(parts[0].text)!, c7.parsePart(lines.join('\n'))!, ...parts.slice(2).map(p => c7.parsePart(p.text)!)];
  const r = c7.assemble(pp)!;
  assert.equal(pp[1].damaged, 1);
  assert.equal(r.missing.length, 1);
  const err = c7.parseErr(c7.makeErr(r, r.missing))!;
  const fixed = c7.assemble(pp, [c7.parseCor(c7.makeCor(data, err))!])!;
  assert.equal(fixed.missing.length, 0);
  assert.ok(fixed.data.equals(data));
});

/** One data-less part as another station could send it, with a valid header check. */
function falsePart(length: string, parts = '001', block = '200') {
  const { DIGIT_CHARS, crcOf, tailCheck, RADIX } = c7.internals;
  /** The check at the end of a 7PLUS header line. */
  const marker = (text: string, x: string) => {
    const head = text + '\xb0\xb1\xb2' + x, all = head + DIGIT_CHARS[crcOf(head) % RADIX];
    return all + tailCheck(all.slice(0, 67));
  };
  return marker(` go_7+. 001 of ${parts} FALSE.BIN ${length} 0040 ${block} (7PLUS v2.2) `, '*') + '\n' + marker(' stop_7+. (FALSE.7PL) [0]', '\xdb') + '\n';
}

test('sizes 7PLUS could not have made are refused, the largest real one is taken', () => {
  assert.equal(c7.parsePart(falsePart('0031744'))!.length, 31744, '512 lines in one part');
  assert.equal(c7.parsePart(falsePart('8094720', '255'))!.parts, 255, 'the largest 7PLUS file');
  for (const bad of [falsePart('0031745'), falsePart('8094721', '255'), falsePart('4000000000'), falsePart('9'.repeat(400)), falsePart('0031744', '256'), falsePart('0031744', '001', 'FFF')]) {
    assert.equal(c7.parsePart(bad), null, bad.slice(0, 60));
    assert.equal(c7.scanMessage(bad).length, 0);
  }
  const cor = (size: string, block = '200') => c7.parseCor(`7PLUS correction: A.BIN ${size} ${block}\n P00:\n`);
  const err = (size: string, block = '200') => c7.parseErr(`7PLUS error report: A.BIN ${block} ${size}\n01\n000 FFF\n[0]\n00\n`);
  for (const f of [cor, err]) {
    assert.equal(f('8094720')!.length, 8094720);
    for (const [size, block] of [['8094721'], ['999999999999', '001'], ['9'.repeat(400)], ['100', '201'], ['100', '000']]) assert.equal(f(size, block), null, `${size} ${block}`);
  }
  assert.equal(c7.assemble([{ part: 1, parts: 1, hdrName: 'a', fullName: 'a', length: 4e9, blockLines: 512, timestamp: 0, lines: new Map(), damaged: 0 }]), null);
});

// ------------------------------------------------------------------ the BBS side

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbng-7p-'));
const cfg: any = defaultConfig();
cfg.bbs.call = 'NA7KR'; cfg.bbs.hierarchy = 'NA7KR.#WOR.OR.USA.NOAM'; cfg.bbs.sysopCall = 'NA7KR';
cfg.telnet.enabled = false; cfg.web.enabled = false; cfg.agw = [];
cfg.forwarding.enabled = false;
cfg.forwarding.partners = [{ call: 'K7BBS', enabled: true, intervalMin: 0, protocol: 'auto', connect: { via: 'telnet', host: '127.0.0.1', port: 1 }, routes: ['*'], bulletins: ['WW'] }];
fs.writeFileSync(path.join(dir, 'fbb.json'), JSON.stringify(cfg));
const S = boot(dir);
const sp = S.bbs.sevenPlus!;
after(() => { S.forwarder.stop(); setTimeout(() => process.exit(0), 100).unref(); });

const remote = 'R:261117/1200Z @:K7BBS.#WOR.OR.USA.NOAM #:12 FBB7.00\nR:261117/1100Z @:W7XYZ.#WWA.WA.USA.NOAM #:5 FBB7.00';
const incoming = (subject: string, body: string, type: 'B' | 'P' = 'B', to = 'ALL', at = 'WW') =>
  S.bbs.post({ type, from: 'W7XYZ', to, at, subject, body, headers: remote, source: 'K7BBS' });
const all = () => S.bbs.store.listMessages({}).map(m => S.bbs.store.getMessage(m.num)!);
const mailFor = (call: string) => all().filter(m => m.to_call === call && m.from_call === 'NA7KR');

test('collects a 7PLUS bulletin series, asks for the missing part after 24h, decodes after the COR', () => {
  const data = crypto.randomBytes(12000);
  const parts = c7.encode(data, 'Antenna Model.nec', { linesPerPart: 60 });
  assert.equal(parts.length, 4);
  for (const p of parts) if (p.part !== 3) incoming(`${p.name.toUpperCase()} Antenna Model.nec`, `Here is part ${p.part}\n\n${p.text}\n73 de W7XYZ`);
  const row = sp.get('antenna_')!;
  assert.equal(row.status, 'collecting');
  assert.equal(row.parts_seen, '1,2,4');
  assert.equal(row.reply_at, 'W7XYZ.#WWA.WA.USA.NOAM');
  assert.ok(fs.existsSync(path.join(sp.partsDir, 'antenna_.p01')));

  sp.tick(Date.now() + 2 * 3600_000);
  assert.equal(mailFor('W7XYZ').length, 0, 'no request before 24 hours');
  sp.tick(Date.now() + 25 * 3600_000);
  const req = mailFor('W7XYZ');
  assert.equal(req.length, 1);
  assert.equal(req[0].at_bbs, 'W7XYZ.#WWA.WA.USA.NOAM');
  assert.equal(req[0].subject, 'ANTENNA_.ERR');
  const err = c7.parseErr(req[0].body)!;
  assert.deepEqual([...err.missing.keys()], [3]);
  sp.tick(Date.now() + 26 * 3600_000);
  assert.equal(mailFor('W7XYZ').length, 1, 'not asked again within the waiting time');

  // the sender answers with a correction file, as private mail to us
  incoming('ANTENNA_.COR', c7.makeCor(data, err), 'P', 'NA7KR', 'NA7KR');
  const done = sp.get('antenna_')!;
  assert.equal(done.status, 'done');
  assert.equal(done.file, 'public/7plus/Antenna Model.nec');
  assert.ok(fs.readFileSync(path.join(sp.root, done.file)).equals(data));
});

test('a complete single-part file decodes at once; an error report for it gets a COR back', () => {
  const data = Buffer.from('Some binary\x00\x01\x02 data '.repeat(200), 'latin1');
  const [p] = c7.encode(data, 'tool.zip');
  incoming('TOOL.7PL', p.text);
  assert.equal(sp.get('tool')!.status, 'done');
  // someone else lost a line and mails us their error report
  const r = c7.assemble([c7.parsePart(p.text)!])!;
  const err = c7.makeErr(r, [3, 4]);
  S.bbs.post({ type: 'P', from: 'KB7ZZZ', to: 'NA7KR', at: 'NA7KR', subject: 'TOOL.ERR', body: err, headers: remote, source: 'K7BBS' });
  const cor = all().find(m => m.to_call === 'KB7ZZZ' && m.subject === 'TOOL.COR')!;
  assert.ok(cor);
  assert.equal(c7.parseCor(cor.body)!.lines.size, 2);
});

test('REQDIR, REQFIL (text and binary) and 7PLSRV', async () => {
  const pub = path.join(sp.root, 'public');
  fs.writeFileSync(path.join(pub, 'readme.txt'), 'Hello from the file server\r\nLine 2\r\n');
  const req = (to: string, subject: string) => S.bbs.post({ type: 'P', from: 'KB7ZZZ', to, at: 'NA7KR', subject, body: 'x', headers: remote, source: 'K7BBS' });
  const tick = () => new Promise(r => setImmediate(r));

  const r1 = req('REQDIR', '/public');
  await tick();
  const dirMail = all().find(m => m.to_call === 'KB7ZZZ' && m.subject.startsWith('REQDIR'))!;
  assert.match(dirMail.body, /readme\.txt/);
  assert.match(dirMail.body, /7plus\//);
  assert.equal(dirMail.at_bbs, 'W7XYZ.#WWA.WA.USA.NOAM');
  assert.equal(S.bbs.store.getMessage(r1.num)!.status, 'K');

  req('REQFIL', '/public/readme.txt @ KB7ZZZ.#WOR.OR.USA.NOAM');
  await tick();
  const txt = all().find(m => m.to_call === 'KB7ZZZ' && m.subject === 'readme.txt')!;
  assert.equal(txt.body, 'Hello from the file server\nLine 2');
  assert.equal(txt.at_bbs, 'KB7ZZZ.#WOR.OR.USA.NOAM');

  req('REQFIL', 'public/7plus/tool.zip');
  await tick();
  const bin = all().filter(m => m.to_call === 'KB7ZZZ' && /^TOOL\.7PL/.test(m.subject));
  assert.equal(bin.length, 1);
  assert.equal(sp.list().filter(r => r.key === 'tool').length, 1, 'our own reply is not collected again');

  req('7PLSRV', '/public/readme.txt');
  await tick();
  const sp7 = all().find(m => m.to_call === 'KB7ZZZ' && /^README\.7PL/.test(m.subject))!;
  const back = c7.assemble([c7.parsePart(sp7.body)!])!;
  assert.equal(back.data.toString('latin1'), 'Hello from the file server\r\nLine 2\r\n');

  req('REQFIL', '../fbb.json');
  await tick();
  assert.ok(all().find(m => m.to_call === 'KB7ZZZ' && /not found/.test(m.subject)));
});

test('a message with a false 7PLUS size is only a message, and one bad file does not stop the others', () => {
  const t0 = Date.now();
  const num = incoming('FALSE.7PL', falsePart('4000000000')).num;
  assert.ok(S.bbs.store.getMessage(num), 'kept as mail');
  assert.equal(sp.get('false'), undefined, 'not collected');
  assert.ok(Date.now() - t0 < 1000);

  const parts = c7.encode(crypto.randomBytes(9000), 'second.bin', { linesPerPart: 50 });
  incoming('SECOND.P01', parts[0].text);
  incoming('AFIRST.P01', c7.encode(crypto.randomBytes(9000), 'afirst.bin', { linesPerPart: 50 })[0].text);
  const real = sp.request.bind(sp), asked: string[] = [];
  sp.request = (key, ...a) => { asked.push(key); if (asked.length === 1) throw new Error('cannot handle this one'); return real(key, ...a); };
  try { sp.tick(Date.now() + 25 * 3600_000); } finally { sp.request = real; }
  assert.deepEqual([...asked].sort(), ['afirst', 'second']);
});
