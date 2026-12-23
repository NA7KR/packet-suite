/**
 * File Name scanclaude.ts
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
 * Purpose : Sends that question to Claude.
 *
 * Asking Claude (Anthropic's API, through Anthropic's own SDK) what a scan clip's
 * signal is: the picture and the question in one message, the answer as text.
 * The current models get the server-side fallback, so a request one model turns
 * down can still be answered by another.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { AskClaude } from './scanai';

/** the models that take fallbacks: 'default' */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

/** baseURL: only for tests (a stand-in server) */
export const askClaudeAt = (baseURL?: string): AskClaude => async (key, model, png, text) => {
  if (!key) throw new Error('Paste your Claude API key in Settings → Mode scanner AI first');
  const client = new Anthropic({
    // only the key from Settings, and Anthropic's own address: not ANTHROPIC_* settings meant for other programs
    apiKey: key, authToken: null, baseURL: baseURL ?? 'https://api.anthropic.com', timeout: 180_000, maxRetries: baseURL ? 0 : 2,
  });
  const fallback = FALLBACK_MODELS.has(model);
  try {
    const res = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
        { type: 'text', text },
      ] }],
    });
    if (res.stop_reason === 'refusal') throw new Error('Claude would not answer this one');
    const out = res.content.map(b => (b.type === 'text' ? b.text : '')).join('').trim();
    if (!out) throw new Error('Claude gave no answer');
    return out;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Claude: the API key was not accepted');
    if (e instanceof Anthropic.NotFoundError) throw new Error(`Claude: no model "${model}"`);
    if (e instanceof Anthropic.RateLimitError) throw new Error('Claude: too many requests just now, try again in a minute');
    if (e instanceof Anthropic.APIError) throw new Error(`Claude: ${e.status ?? ''} ${e.message}`.trim());
    throw e;
  }
};

export const askClaude = askClaudeAt();
