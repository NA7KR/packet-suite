/**
 * File Name scanclip.test.ts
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
 * Purpose : Tests the scanner's recordings.
 *
 * Scan clips: the band-pass keeps only the signal, the picture shows it where it
 * is, the files are saved and found again, and the AI request has the right shape.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bandPass, clipBand, listClips, readClip, saveClip, spectrogram, askText, CLIP_RATE } from '../main/scanclip';
import { askAi, askOpenAi, CLAUDE_DEFAULT_MODEL } from '../main/scanai';

const tones = (...hz: number[]) => Float32Array.from({ length: 6 * CLIP_RATE }, (_, i) => hz.reduce((s, f) => s + Math.sin((2 * Math.PI * f * i) / CLIP_RATE), 0) / hz.length);
/** The power at one frequency. */
const power = (x: Float32Array, hz: number) => {
  let re = 0, im = 0;
  for (let i = 0; i < x.length; i++) { re += x[i] * Math.cos((2 * Math.PI * hz * i) / CLIP_RATE); im += x[i] * Math.sin((2 * Math.PI * hz * i) / CLIP_RATE); }
  return (re * re + im * im) / x.length;
};

test('the band-pass keeps the signal and drops the rest', () => {
  const x = tones(1000, 1600);
  const { lo, hi } = clipBand(1000, 100);
  assert.deepEqual([lo, hi], [900, 1100]);
  const y = bandPass(x, lo, hi);
  const keep = power(y, 1000) / power(x, 1000), gone = power(y, 1600) / power(x, 1600);
  assert.ok(keep > 0.8, `kept ${keep}`);
  assert.ok(gone < 1e-4, `left ${gone}`);
});

test('the picture shows the signal where it is', () => {
  const sp = spectrogram(tones(1500), 1500, 50);
  assert.ok(sp.loHz <= 1400 && sp.hiHz >= 1600);
  assert.ok(sp.rows.length >= 250);
  const row = sp.rows[100];
  const at = row.indexOf(Math.max(...row));
  assert.ok(Math.abs(sp.loHz + at * sp.binHz - 1500) <= sp.binHz, `brightest at ${sp.loHz + at * sp.binHz}`);
});

test('a clip is saved (WAV, PNG, JSON) and found again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'));
  try {
    const c = saveClip(dir, tones(1200), { source: 'scan', label: 'Unknown, 40 Hz wide', hz: 1200.4, width: 40, at: 0, measured: 'a steady tone', snrDb: 21.6 }, new Date(Date.UTC(2026, 11, 14, 3, 4, 5)));
    assert.equal(c.id, '20261214_030405Z_1200Hz');
    for (const ext of ['wav', 'png', 'json']) assert.ok(fs.existsSync(path.join(dir, `${c.id}.${ext}`)), ext);
    assert.equal(fs.readFileSync(path.join(dir, `${c.id}.wav`)).toString('ascii', 0, 4), 'RIFF');
    assert.deepEqual(fs.readFileSync(path.join(dir, `${c.id}.png`)).subarray(1, 4).toString('ascii'), 'PNG');
    assert.deepEqual(listClips(dir).map(q => q.id), [c.id]);
    assert.equal(readClip(dir, c.id)?.snrDb, 22);
    assert.equal(readClip(dir, '../x'), null);
    const q = askText(c);
    assert.match(q, /1200 Hz/);
    assert.match(q, /a steady tone/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('OpenAI-style request: the picture, the question, the key; errors say why', async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const ok = (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(JSON.stringify({ choices: [{ message: { content: ' PSK31\ntwo tones ' } }] }), { status: 200 }); }) as unknown as typeof fetch;
  assert.equal(await askOpenAi('http://localhost:11434/v1/', 'k1', 'm1', Buffer.from('png'), 'what?', ok), 'PSK31\ntwo tones');
  assert.equal(seen?.url, 'http://localhost:11434/v1/chat/completions');
  assert.equal((seen?.init.headers as Record<string, string>).authorization, 'Bearer k1');
  const body = JSON.parse(String(seen?.init.body));
  assert.equal(body.model, 'm1');
  assert.equal(body.messages[0].content[0].image_url.url, `data:image/png;base64,${Buffer.from('png').toString('base64')}`);
  assert.equal(body.messages[0].content[1].text, 'what?');
  const bad = (async () => new Response('no key', { status: 401, statusText: 'Unauthorized' })) as unknown as typeof fetch;
  await assert.rejects(askOpenAi('https://x.example/v1', undefined, 'm', Buffer.from(''), 'q', bad), /401 Unauthorized: no key/);
});

test('askAi: off, no model, and Claude with its default model', async () => {
  const never = async () => { throw new Error('not called'); };
  await assert.rejects(askAi(undefined, undefined, Buffer.from(''), 'q', never), /Set up an AI first/);
  await assert.rejects(askAi({ provider: 'openai' }, 'k', Buffer.from(''), 'q', never), /Set the model/);
  await assert.rejects(askAi({ provider: 'openai', model: 'm', endpoint: 'ftp://x' }, 'k', Buffer.from(''), 'q', never), /http/);
  const a = await askAi({ provider: 'claude' }, 'k', Buffer.from(''), 'q', async (key, model) => `${key} ${model}`);
  assert.deepEqual(a, { by: `Claude (${CLAUDE_DEFAULT_MODEL})`, text: `k ${CLAUDE_DEFAULT_MODEL}` });
});

test('Claude: the picture, the question, the key and the fallback reach the API; errors say why', async () => {
  const http = await import('node:http');
  const { askClaudeAt } = await import('../main/scanclaude');
  let seen: { headers: Record<string, unknown>; body: any; url?: string } | undefined;
  let status = 200;
  const srv = http.createServer((q, r) => {
    let b = ''; q.on('data', d => { b += d; }); q.on('end', () => {
      seen = { headers: q.headers, body: JSON.parse(b), url: q.url };
      r.writeHead(status, { 'content-type': 'application/json' });
      r.end(JSON.stringify(status === 200
        ? { id: 'msg_1', type: 'message', role: 'assistant', model: seen.body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Olivia 8/250\neight tones' }], usage: { input_tokens: 1, output_tokens: 1 } }
        : { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
    });
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const ask = askClaudeAt(base);
    assert.equal(await ask('sk-test', 'claude-opus-5-5', Buffer.from('png'), 'what?'), 'Olivia 8/250\neight tones');
    assert.match(String(seen?.url), /\/v1\/messages/);
    assert.equal(seen?.headers.authorization, 'Bearer sk-test');
    assert.match(String(seen?.headers['anthropic-beta']), /server-side-fallback-2026-07-01/);
    assert.equal(seen?.body.fallbacks, 'default');
    assert.equal(seen?.body.messages[0].content[0].source.data, Buffer.from('png').toString('base64'));
    assert.equal(seen?.body.messages[0].content[1].text, 'what?');
    // an older model: no fallback
    await ask('sk-test', 'claude-opus-4-8', Buffer.from('png'), 'what?');
    assert.equal(seen?.body.fallbacks, undefined);
    status = 401;
    await assert.rejects(ask('sk-bad', 'claude-opus-5-5', Buffer.from('png'), 'q'), /API key was not accepted/);
    await assert.rejects(ask(undefined, 'claude-opus-5-5', Buffer.from('png'), 'q'), /Paste your Claude API key/);
  } finally { srv.close(); }
});
