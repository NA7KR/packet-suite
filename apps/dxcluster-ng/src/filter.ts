/**
 * File Name filter.ts
 * NA7KR Packet Suite - DXCluster-NG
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
 * Part of : Spots
 * Purpose : The user's filters: what they accept and reject.
 *
 * DXSpider-style filters:
 *
 *   accept/spots [0-9] [input] <expression>
 *   reject/spots [0-9] [input] <expression>
 *   clear/spots [0-9|all] [input]
 *
 * (and the same for /announce, /wwv, /wcy). An expression is terms joined with
 * and / or / not and brackets:
 *
 *   on <band[/mode],…|freq/freq>    freq   call <pfx*,…>   by <pfx*,…>   origin <node,…>
 *   info <text>   call_dxcc / by_dxcc <prefix or country,…>   call_itu / by_itu <n,…>
 *   call_zone / by_zone <n,…>   call_cont / by_cont <EU,NA,…>   wx 1|0   dest <to>
 *
 * Slots are checked 0 → 9, reject before accept in each slot. If nothing
 * matched the item passes, unless there is at least one accept filter.
 */
import { bandRanges, freqIn } from './bands';
import { cty } from './prefix';

/** What a filter works on. */
export type FilterKind = 'spots' | 'ann' | 'wwv' | 'wcy';
export const FILTER_KINDS: Record<string, FilterKind> = {
  spots: 'spots', spot: 'spots', ann: 'ann', announce: 'ann', wwv: 'wwv', wcy: 'wcy',
};

/** What a filter looks at. A field that is not there matches nothing. */
export interface FilterItem {
  freq?: number;
  call?: string;
  info?: string;
  by?: string;
  origin?: string;
  wx?: boolean;
  dest?: string;
}

/** A test on one item, made from a filter text. */
type Pred = (x: FilterItem) => boolean;
/** One of the ten numbered places a user has for filters. */
interface Slot { accept?: string; reject?: string }
/** stored form: kind (+ "_in" for input filters) → slot number → texts */
export type FilterSet = Record<string, Record<string, Slot>>;

const listOf = (s: string) => s.split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
const globRe = (p: string) => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + (p.includes('*') ? '$' : ''), 'i');

/** "G,DL*,K1ABC" → test: plain entries match as a prefix, * as a wildcard. */
function callMatcher(spec: string) {
  const res = listOf(spec).map(globRe);
  return (call?: string) => !!call && res.some(r => r.test(call.toUpperCase()));
}

/** A test on the country, zone or continent of a call. */
function entityMatcher(spec: string, field: 'dxcc' | 'itu' | 'zone' | 'cont') {
  const items = listOf(spec);
  return (call?: string) => {
    if (!call) return false;
    const e = cty.lookup(call);
    if (!e) return false;
    if (field === 'itu') return items.includes(String(e.itu));
    if (field === 'zone') return items.includes(String(e.cq));
    if (field === 'cont') return items.includes(e.cont.toUpperCase());
    return items.some(i => i === e.prefix.toUpperCase() || i === e.name.toUpperCase() || (cty.lookup(i)?.name === e.name && /\d|^[A-Z]{1,2}$/.test(i)));
  };
}

/** One word of a filter with its value, as a test. Throws with a text for the user. */
function term(key: string, val: string): Pred {
  switch (key) {
    case 'on': case 'freq': {
      const r = bandRanges(val);
      if (!r) throw new Error(`unknown band or frequency '${val}'`);
      return x => x.freq !== undefined && freqIn(x.freq, r);
    }
    case 'call': { const m = callMatcher(val); return x => m(x.call); }
    case 'by': case 'spotter': { const m = callMatcher(val); return x => m(x.by); }
    case 'origin': { const m = callMatcher(val); return x => m(x.origin); }
    case 'info': { const t = val.toUpperCase(); return x => (x.info ?? '').toUpperCase().includes(t); }
    case 'dest': { const m = callMatcher(val); return x => m(x.dest); }
    case 'wx': { const on = val === '1' || /^y/i.test(val); return x => !!x.wx === on; }
    case 'call_dxcc': { const m = entityMatcher(val, 'dxcc'); return x => m(x.call); }
    case 'by_dxcc': { const m = entityMatcher(val, 'dxcc'); return x => m(x.by); }
    case 'call_itu': { const m = entityMatcher(val, 'itu'); return x => m(x.call); }
    case 'by_itu': { const m = entityMatcher(val, 'itu'); return x => m(x.by); }
    case 'call_zone': { const m = entityMatcher(val, 'zone'); return x => m(x.call); }
    case 'by_zone': { const m = entityMatcher(val, 'zone'); return x => m(x.by); }
    case 'call_cont': { const m = entityMatcher(val, 'cont'); return x => m(x.call); }
    case 'by_cont': { const m = entityMatcher(val, 'cont'); return x => m(x.by); }
    default: throw new Error(`unknown filter word '${key}'`);
  }
}

const KEYS = new Set(['on', 'freq', 'call', 'by', 'spotter', 'origin', 'info', 'dest', 'wx', 'call_dxcc', 'by_dxcc', 'call_itu', 'by_itu', 'call_zone', 'by_zone', 'call_cont', 'by_cont']);

/** Compile an expression ("on hf/cw and not call_dxcc G") into a predicate. Throws with a readable message. */
export function compile(expr: string): Pred {
  const toks = expr.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').split(/\s+/).filter(Boolean);
  let i = 0;
  const peek = () => toks[i]?.toLowerCase();
  /** Terms joined with "or"; the weakest of the three. */
  const or = (): Pred => {
    let l = and();
    while (peek() === 'or') { i++; const a = l, b = and(); l = x => a(x) || b(x); }
    return l;
  };
  /** Terms joined with "and", or just written after each other. */
  const and = (): Pred => {
    let l = not();
    for (;;) {
      if (peek() === 'and') { i++; const a = l, b = not(); l = x => a(x) && b(x); continue; }
      // DXSpider allows "on hf call G" meaning and
      if (peek() && KEYS.has(peek()!)) { const a = l, b = not(); l = x => a(x) && b(x); continue; }
      return l;
    }
  };
  /** A term with "not" in front. */
  const not = (): Pred => {
    if (peek() === 'not') { i++; const p = not(); return x => !p(x); }
    return atom();
  };
  /** Brackets, or one word with its value. */
  const atom = (): Pred => {
    const t = peek();
    if (t === '(') {
      i++;
      const p = or();
      if (peek() !== ')') throw new Error('missing )');
      i++;
      return p;
    }
    if (!t || !KEYS.has(t)) throw new Error(t ? `unknown filter word '${toks[i]}'` : 'filter expression is incomplete');
    i++;
    // value runs until the next keyword / operator / bracket
    const vals: string[] = [];
    while (i < toks.length && !KEYS.has(peek()!) && !['and', 'or', 'not', '(', ')'].includes(peek()!)) vals.push(toks[i++]);
    if (!vals.length) throw new Error(`'${t}' needs a value`);
    return term(t, vals.join(t === 'info' ? ' ' : ','));
  };
  const p = or();
  if (i < toks.length) throw new Error(`unexpected '${toks[i]}'`);
  return p;
}

const cache = new Map<string, Pred>();
/** The test for a filter text, worked out once. A text that no longer compiles matches nothing. */
function cached(expr: string): Pred {
  let p = cache.get(expr);
  if (!p) {
    try { p = compile(expr); } catch { p = () => false; }
    cache.set(expr, p);
    if (cache.size > 5000) cache.clear();
  }
  return p;
}

/** Does this item pass the filter set for kind? */
export function passes(set: FilterSet | undefined, kind: string, x: FilterItem): boolean {
  const slots = set?.[kind];
  if (!slots) return true;
  let anyAccept = false;
  for (let n = 0; n <= 9; n++) {
    const s = slots[String(n)];
    if (!s) continue;
    if (s.reject && cached(s.reject)(x)) return false;
    if (s.accept) {
      anyAccept = true;
      if (cached(s.accept)(x)) return true;
    }
  }
  return !anyAccept;
}

/** A user's filters from the database; a damaged text gives none. */
export function parseFilters(json: string): FilterSet {
  try { return JSON.parse(json || '{}'); } catch { return {}; }
}

/** SH/FILTER text */
export function describe(set: FilterSet): string[] {
  const out: string[] = [];
  for (const [kind, slots] of Object.entries(set)) {
    for (const [n, s] of Object.entries(slots).sort()) {
      const label = kind.endsWith('_in') ? `${kind.slice(0, -3)} input` : kind;
      if (s.reject) out.push(`${label} ${n} reject: ${s.reject}`);
      if (s.accept) out.push(`${label} ${n} accept: ${s.accept}`);
    }
  }
  return out;
}
