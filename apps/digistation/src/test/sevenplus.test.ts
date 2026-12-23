/**
 * File Name sevenplus.test.ts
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
 * Purpose : Tests 7PLUS files.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { encode7plus, parsePart, parseAllParts, decode7plus, mcrcOk, parseErrReport, makeCorrection, parseCorrection } from '../main/sevenplus';
import { SevenPlusStream, SevenPlusStore } from '../main/collector';

const FIX = path.join(__dirname, '..', '..', 'test-fixtures');
const latin1 = (f: string) => fs.readFileSync(path.join(FIX, f)).toString('latin1');

for (const [sevenpl, png, longName] of [
  ['connectb.7pl', 'ConnectBBS.png', 'ConnectBBS.png'],
  ['readmail.7pl', 'ReadMail.png', 'ReadMail.png'],
] as const) {
  test(`decodes ${sevenpl} made by the original 7PLUS`, () => {
    const part = parsePart(latin1(sevenpl));
    assert.ok(part);
    assert.equal(part.headerCrcOk, true);
    assert.equal(part.badLines, 0);
    const res = decode7plus([part]);
    assert.ok(res.ok, res.ok ? '' : res.error);
    assert.equal(res.name, longName);
    assert.deepEqual(res.data, fs.readFileSync(path.join(FIX, png)));
  });

  test(`encodes ${png} identically to the original 7PLUS`, () => {
    const orig = latin1(sevenpl).split('\n').filter(Boolean);
    const enc = encode7plus(longName, fs.readFileSync(path.join(FIX, png)));
    assert.equal(enc.parts.length, 1);
    const ours = enc.parts[0].lines;
    assert.equal(ours.length, orig.length);
    // every line but the footer (which carries the file timestamp) must match exactly
    for (let i = 0; i < ours.length - 1; i++) assert.equal(ours[i], orig[i], `line ${i}`);
    assert.ok(mcrcOk(ours[ours.length - 1]));
  });
}

test('multi-part round trip, parts out of order, with junk around them', () => {
  const data = Buffer.alloc(50_000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7919 + (i >> 3)) & 255;
  const enc = encode7plus('Some Long File Name.tar.gz', data, 100);
  assert.equal(enc.parts.length, Math.ceil(50_000 / 6200));
  const texts = enc.parts.map(p => 'Msg# 123 header\r' + p.lines.join('\r') + '\r/EX\r');
  const parsed = parseAllParts(texts.reverse().join(''));
  const res = decode7plus(parsed);
  assert.ok(res.ok, res.ok ? '' : res.error);
  assert.equal(res.name, 'Some Long File Name.tar.gz');
  assert.deepEqual(res.data, data);
});

test('reports a corrupted line', () => {
  const data = Buffer.from('hello 7plus world '.repeat(40));
  const enc = encode7plus('hello.txt', data);
  const lines = [...enc.parts[0].lines];
  lines[4] = lines[4].slice(0, 10) + 'XY' + lines[4].slice(12); // two bad chars: beyond repair
  const res = decode7plus([parsePart(lines.join('\n'))!]);
  assert.equal(res.ok, false);
  if (!res.ok) assert.deepEqual(res.badLines, [{ part: 1, lines: [2] }]);
});

test('one wrong, missing or extra character in a line is repaired, like 7PLUS rebuild', () => {
  const data = Buffer.alloc(3000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 29 + 3) & 255;
  const lines = [...encode7plus('fixme.dat', data).parts[0].lines];
  const swap = (s: string, at: number) => s.slice(0, at) + (s[at] === '!' ? '"' : '!') + s.slice(at + 1);
  lines[3] = swap(lines[3], 20);                          // wrong char in data
  lines[5] = lines[5].slice(0, 40) + lines[5].slice(41);  // missing char
  lines[7] = lines[7].slice(0, 12) + 'q' + lines[7].slice(12); // extra char
  lines[9] = swap(lines[9], 65);                          // wrong char in line number/CRC
  lines[0] = swap(lines[0], 30);                          // damaged header
  lines[lines.length - 1] = swap(lines[lines.length - 1], 12); // damaged stop line (timestamp)
  const p = parsePart(lines.join('\n'))!;
  assert.equal(p.headerCrcOk, true);
  assert.ok(p.timestamp);
  const res = decode7plus([p]);
  assert.ok(res.ok, res.ok ? '' : res.error);
  assert.deepEqual(res.data, data);
});

test('a BBS paging prompt in the middle of a part is shown, and the part still decodes', () => {
  const data = Buffer.alloc(8000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 151) & 255;
  const enc = encode7plus('FIRSTS_1.JPG', data);
  const lines = enc.parts[0].lines;
  const prompt = 'ENTER = continue, A = Abort, N = Next, C = remove paging -->> ';
  const s = new SevenPlusStream();
  const shown: string[] = [];
  const parts: string[] = [];
  s.on('text', (t: string) => shown.push(t));
  s.on('part', (p: { text: string }) => parts.push(p.text));
  s.push(Buffer.from(lines.slice(0, 24).join('\r') + '\r' + prompt, 'latin1'));
  s.flush();
  assert.ok(shown.join('').includes(prompt), 'prompt visible while waiting');
  // user answers C; the BBS carries on with no line break after its prompt,
  // and half a code line then sits idle — that must not be shown
  s.push(Buffer.from(lines[24].slice(0, 30), 'latin1'));
  s.flush();
  assert.ok(!shown.join('').includes(lines[24].slice(0, 30)));
  s.push(Buffer.from(lines[24].slice(30) + '\r' + lines.slice(25).join('\r') + '\r', 'latin1'));
  assert.equal(parts.length, 1);
  const res = decode7plus([parsePart(parts[0])!]);
  assert.ok(res.ok, res.ok ? '' : res.error);
  assert.deepEqual(res.data, data);
});

test('two different files with the same 7PLUS name, read interleaved, both decode; a re-read repairs a damaged part', () => {
  const os = require('node:os') as typeof import('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-store-'));
  const store = new SevenPlusStore(() => path.join(tmp, 'in'), () => path.join(tmp, 'dl'));
  const mk = (n: number, seed: number) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * seed + 7) & 255; return b; };
  const a = mk(20_000, 31), b = mk(30_000, 57);
  const ea = encode7plus('FIRSTS_1.JPG', a, 54);   // 6 parts
  const eb = encode7plus('FIRSTS_1.JPG', b, 54);   // 9 parts
  assert.equal(ea.parts.length, 6);
  assert.equal(eb.parts.length, 9);
  const text = (p: { lines: string[] }) => p.lines.join('\n');
  // part 1 of A arrives with two lines damaged (a paging prompt glued on)
  const bad = [...ea.parts[0].lines];
  bad[5] = 'ENTER = continue -->> C' + bad[5];
  bad[6] = bad[6].slice(0, 20);
  store.addPartText(bad.join('\n'));
  for (let i = 0; i < 9; i++) {
    store.addPartText(text(eb.parts[i]));
    if (i > 0 && i < 6) store.addPartText(text(ea.parts[i]));
  }
  const list = store.list();
  const tb = list.find(t => t.parts === 9)!;
  const ta = list.find(t => t.parts === 6)!;
  assert.equal(tb.state, 'decoded');
  assert.deepEqual(fs.readFileSync(tb.savedPath!), b);
  assert.equal(ta.state, 'error');
  // read part 1 again, cleanly
  store.addPartText(text(ea.parts[0]));
  const ta2 = store.list().find(t => t.parts === 6)!;
  assert.equal(ta2.state, 'decoded');
  assert.deepEqual(fs.readFileSync(ta2.savedPath!), a);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('error report and correction file: damaged lines are repaired from a .cor sent over the link', () => {
  const os = require('node:os') as typeof import('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-cor-'));
  const store = new SevenPlusStore(() => path.join(tmp, 'in'), () => path.join(tmp, 'dl'));
  const data = Buffer.alloc(25_000);
  for (let i = 0; i < data.length; i++) data[i] = (i * 73 + (i >> 5)) & 255;
  const enc = encode7plus('Repair Me.bin', data, 60, new Date(2026, 10, 17, 10, 30, 0));
  // part 2 loses two lines for good (code lines start at index 1); a third has one
  // bad char, which is repaired on the spot, as the original 7PLUS does
  for (const p of enc.parts) {
    const lines = [...p.lines];
    if (p.part === 2) { lines[3] = lines[3].slice(0, 30); lines[10] = 'junk'; lines[40] = lines[40].replace(/^./, 'Z'); }
    store.addPartText(lines.join('\n'));
  }
  const t = store.list()[0];
  assert.equal(t.state, 'error');
  assert.ok(t.errPath && fs.existsSync(t.errPath), 'error report written');
  const errText = fs.readFileSync(t.errPath!, 'latin1');
  assert.match(errText, /^ go_text\. REPAIR_M\.ERR\n7PLUS error report: REPAIR_M\.BIN 03C \/Repair Me\.bin\/ 25000\n02\n002 009 FFF\n\[[0-9A-F]+\]\n00\nCRC [0-9A-F]{4}\n stop_text\.\n$/);

  // the sender reads the report and makes a correction from the original file
  const report = parseErrReport(errText)!;
  assert.deepEqual(report.missing, [{ part: 2, lines: [2, 9] }]);
  const cor = makeCorrection(report, data);
  assert.ok(parseCorrection(cor)!.lines.length === 2);
  // a tampered report fails its CRC
  assert.equal(parseErrReport(errText.replace('009', '00A')), null);

  // the correction arrives in a session, between BBS text
  const s = new SevenPlusStream();
  const shown: string[] = [];
  const cors: string[] = [];
  s.on('text', (x: string) => shown.push(x));
  s.on('correction', (x: string) => cors.push(x));
  s.push(Buffer.from('Msg 99 from N0CALL\r' + cor.replace(/\n/g, '\r') + 'de BBS>', 'latin1'));
  s.flush();
  assert.equal(cors.length, 1);
  assert.ok(!shown.join('').includes('7PLUS correction'), 'correction kept out of the terminal');
  assert.ok(shown.join('').includes('Msg 99') && shown.join('').endsWith('de BBS>'));
  const after = store.addCorrectionText(cors[0])!;
  assert.equal(after.state, 'decoded');
  assert.deepEqual(fs.readFileSync(after.savedPath!), data);

  // an ordinary go_text block that is not a correction stays visible
  const s2 = new SevenPlusStream();
  const shown2: string[] = [];
  s2.on('text', (x: string) => shown2.push(x));
  s2.push(Buffer.from(errText.replace(/\n/g, '\r'), 'latin1'));
  assert.ok(shown2.join('').includes('7PLUS error report'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('stream collector picks parts out of terminal traffic in odd chunks', () => {
  const data = Buffer.alloc(20_000, 0);
  for (let i = 0; i < data.length; i++) data[i] = (i * 31) & 255;
  const enc = encode7plus('pic.jpg', data, 60);
  const wire = 'de N0CALL> R 42\r' + enc.parts.map(p => p.lines.join('\r') + '\r').join('W7XX-BBS>\r') + 'N0CALL de BBS>';
  const s = new SevenPlusStream();
  const shown: string[] = [];
  const done: string[] = [];
  s.on('text', (t: string) => shown.push(t));
  s.on('part', (p: { text: string }) => done.push(p.text));
  const buf = Buffer.from(wire, 'latin1');
  for (let i = 0; i < buf.length; i += 37) s.push(buf.subarray(i, i + 37));
  s.flush();
  assert.equal(done.length, enc.parts.length);
  const shownText = shown.join('');
  assert.ok(!shownText.includes('go_7+'), 'code lines are kept out of the terminal');
  assert.ok(shownText.includes('W7XX-BBS>'));
  assert.ok(shownText.endsWith('N0CALL de BBS>'));
  const res = decode7plus(done.map(t => parsePart(t)!));
  assert.ok(res.ok);
  assert.deepEqual(res.data, data);
});

test('a file decoded earlier and sent again is ignored, not a new "6 of 9"; removing an unfinished transfer keeps its parts', () => {
  const os = require('node:os') as typeof import('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-repeat-'));
  const inDir = path.join(tmp, 'in');
  let store = new SevenPlusStore(() => inDir, () => path.join(tmp, 'dl'));
  const data = Buffer.alloc(27_219);
  for (let i = 0; i < data.length; i++) data[i] = (i * 31 + (i >> 4)) & 255;
  const enc = encode7plus('wx-rep_2.jpg', data, 50);
  for (const p of enc.parts) store.addPartText(p.lines.join('\n'));
  assert.equal(store.list()[0].state, 'decoded');

  // after a restart, the BBS sends 6 of the parts again
  store = new SevenPlusStore(() => inDir, () => path.join(tmp, 'dl'));
  store.rescan();
  const again = enc.parts.slice(0, 6).map(p => store.addPartText(p.lines.join('\n'))[0]);
  assert.ok(again.every(t => t.repeat), 'parts flagged as repeats');
  assert.equal(store.list().length, 0, 'nothing new on the list');
  assert.equal(fs.readdirSync(path.join(tmp, 'dl')).length, 1, 'no duplicate download');

  // a leftover repeat folder from an older version is tidied away on rescan
  const leftover = path.join(inDir, fs.readdirSync(path.join(inDir, 'done'))[0]);
  fs.mkdirSync(leftover);
  fs.writeFileSync(path.join(leftover, 'wx-rep_2.p01'), enc.parts[0].lines.join('\n'));
  store = new SevenPlusStore(() => inDir, () => path.join(tmp, 'dl'));
  store.rescan();
  assert.equal(store.list().length, 0);
  assert.ok(!fs.existsSync(leftover));

  // an unfinished transfer: missing parts are named, and it can be removed
  const other = encode7plus('norths_1.jpg', data.subarray(0, 18_922), 50);
  for (const p of other.parts.slice(1)) store.addPartText(p.lines.join('\n'));
  const t = store.list()[0];
  assert.equal(t.state, 'waiting');
  assert.match(t.message!, /^\d+ of \d+ parts, missing 1$/);
  const removed: boolean[] = [];
  store.on('update', u => removed.push(!!u.removed));
  store.remove(t.key);
  assert.deepEqual(removed, [true]);
  assert.equal(store.list().length, 0);
  assert.equal(fs.readdirSync(path.join(inDir, 'removed')).length, 1, 'parts kept in removed/');
  store = new SevenPlusStore(() => inDir, () => path.join(tmp, 'dl'));
  store.rescan();
  assert.equal(store.list().length, 0, 'does not come back on restart');
  fs.rmSync(tmp, { recursive: true, force: true });
});
