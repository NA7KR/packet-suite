/**
 * File Name scanai.ts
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
 * Part of : Main process – Mode scanner
 * Purpose : Asks an AI what a recording is, when the user clicks Ask.
 *
 * Asking an AI what a clip's signal is: only when the user clicks Ask, with the
 * clip's picture (PNG) and what the scanner measured, to the AI the user set up
 * in Settings, with their own key. Claude goes through Anthropic's API; any
 * service with an OpenAI-style chat API (ChatGPT, Gemini's OpenAI endpoint, a
 * local model such as Ollama or LM Studio) goes through its /chat/completions.
 */
import type { AiSettings } from '../shared/types';

/** The answer, and which model gave it. */
export interface AiAnswer { by: string; text: string }
/** Asks Claude; passed in so tests need no network. */
export type AskClaude = (key: string | undefined, model: string, png: Buffer, text: string) => Promise<string>;

/** OpenAI-style chat: the picture as a data URL, the question as text */
export async function askOpenAi(endpoint: string, key: string | undefined, model: string, png: Buffer, text: string, fetcher: typeof fetch = fetch): Promise<string> {
  const url = `${endpoint.replace(/\/+$/, '')}/chat/completions`;
  const res = await fetcher(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
        { type: 'text', text },
      ] }],
    }),
    signal: AbortSignal.timeout(180_000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${body.slice(0, 300)}`);
  let j: { choices?: { message?: { content?: unknown } }[] };
  try { j = JSON.parse(body); } catch { throw new Error('the answer was not JSON'); }
  const c = j.choices?.[0]?.message?.content;
  const out = typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => (p && typeof p === 'object' && 'text' in p ? String((p as { text: unknown }).text) : '')).join('') : '';
  if (!out.trim()) throw new Error('the answer was empty');
  return out.trim();
}

/** ask the AI set in Settings; throws with a reason people can act on */
export async function askAi(ai: AiSettings | undefined, key: string | undefined, png: Buffer, text: string, claude: AskClaude, fetcher: typeof fetch = fetch): Promise<AiAnswer> {
  if (!ai || ai.provider === 'off') throw new Error('Set up an AI first: Settings → Mode scanner AI');
  const model = (ai.model ?? '').trim();
  if (ai.provider === 'claude') {
    const m = model || CLAUDE_DEFAULT_MODEL;
    return { by: `Claude (${m})`, text: await claude(key, m, png, text) };
  }
  if (!model) throw new Error('Set the model in Settings → Mode scanner AI (for example the one your service or local model server lists)');
  const endpoint = (ai.endpoint ?? '').trim() || 'https://api.openai.com/v1';
  if (!/^https?:\/\//i.test(endpoint)) throw new Error('The API address must start with http:// or https://');
  return { by: `${model} (${new URL(endpoint).host})`, text: await askOpenAi(endpoint, key, model, png, text, fetcher) };
}

export const CLAUDE_DEFAULT_MODEL = 'claude-opus-5-5';
