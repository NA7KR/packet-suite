import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { encode7plus, parsePart, parseAllParts, decode7plus, mcrcOk } from '../main/sevenplus';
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
  lines[4] = lines[4].slice(0, 10) + 'X' + lines[4].slice(11);
  const res = decode7plus([parsePart(lines.join('\n'))!]);
  assert.equal(res.ok, false);
  if (!res.ok) assert.deepEqual(res.badLines, [{ part: 1, lines: [2] }]);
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
