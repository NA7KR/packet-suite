/**
 * File Name county.ts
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
 * Part of : Main process – Logging and reporting
 * Purpose : Finds the US county of a call.
 *
 * US county of a station, for the decode list's C column. FT8 gives no county, so it is that of the licence address:
 * the FCC's public licence list (EN.dat, HD.dat in l_amat.zip) gives each call's ZIP code, and a table made from Census
 * Bureau files (data/counties.dat) the ZIP code's county. What is kept is only call → county, 6 bytes a call: no names
 * or addresses. A lookup is a binary search, so a slot with 50 decodes costs nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';

export const FCC_URL = process.env.DIGISTATION_FCC_LIST || 'https://data.fcc.gov/download/pub/uls/complete/l_amat.zip';

/** A US county with its state's two letters. */
export interface County { state: string; name: string }

// ---- county names and ZIP codes

/** The counties, and their numbers by name and by ZIP code. */
interface Tables { list: County[]; byName: Map<string, number>; byZip: Map<string, number> }
let tables: Tables | null = null;

/** "St. Mary's County" → "STMARYS": one spelling for what the logs and the Census Bureau write */
const plain = (s: string) => s.toUpperCase().normalize('NFD').replace(/-/g, ' ').replace(/[^A-Z0-9 ]/g, '')
  .replace(/\bSAINT\b/g, 'ST').replace(/\bSAINTE\b/g, 'STE')
  .replace(/ (COUNTY|PARISH|CITY AND BOROUGH|BOROUGH|CENSUS AREA|MUNICIPALITY)$/, '').replace(/ /g, '');

/** Reads counties.dat (state|name|ZIP codes, made by scripts/make-counties.js). */
export function parseCounties(text: string): Tables {
  const t: Tables = { list: [], byName: new Map(), byZip: new Map() };
  for (const line of text.split(/\r?\n/)) {
    const [state, name, zips] = line.split('|');
    if (!name) continue;
    const i = t.list.push({ state, name }) - 1;
    t.byName.set(`${state}|${plain(name)}`, i);
    for (const z of (zips ?? '').split(' ')) if (z) t.byZip.set(z + state, i);
  }
  return t;
}

/** The county tables, read once. Without the file no county is shown. */
function loadTables(): Tables {
  if (!tables) {
    try { tables = parseCounties(fs.readFileSync(path.join(__dirname, 'data', 'counties.dat'), 'utf8')); }
    catch { tables = { list: [], byName: new Map(), byZip: new Map() }; }
  }
  return tables;
}

/** A county as a log has it ("CT,Hartford", or "Hartford" with the state beside it), or undefined if there is none such. */
export function countyNamed(text: string | undefined, state?: string): County | undefined {
  if (!text) return undefined;
  const m = /^\s*([A-Za-z]{2})\s*,\s*(.+)$/.exec(text);
  const st = (m?.[1] ?? state ?? '').toUpperCase(), name = plain((m?.[2] ?? text).trim());
  if (!st || !name) return undefined;
  const t = loadTables();
  const i = t.byName.get(`${st}|${name}`) ?? t.byName.get(`${st}|${name.replace(/CITY$/, '')}`);
  return i === undefined ? undefined : t.list[i];
}

// ---- the call list

/** A US call (up to 6 letters and digits) as a number that fits 32 bits, or 0 */
function callKey(call: string): number {
  if (!/^[A-Z0-9]{3,6}$/.test(call)) return 0;
  let n = 0;
  for (let i = 0; i < 6; i++) {
    const c = i < call.length ? call.charCodeAt(i) : 0;
    n = n * 37 + (!c ? 0 : c < 58 ? c - 47 : c - 54);
  }
  return n;
}

const MAGIC = 'DigiStation call to county 1';

/** Call to county, sorted for a binary search. */
export class CountyList {
  private constructor(readonly date: string, private names: County[], private keys: Uint32Array, private idx: Uint16Array) {}

  /** Number of calls in the list. */
  get size() { return this.keys.length; }

  /** The county of a call's licence address; nothing for a portable call, which is somewhere else. */
  of(call: string): County | undefined {
    const k = callKey(call.toUpperCase());
    if (!k) return undefined;
    let lo = 0, hi = this.keys.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, v = this.keys[mid];
      if (v === k) return this.names[this.idx[mid]];
      if (v < k) lo = mid + 1; else hi = mid - 1;
    }
    return undefined;
  }

  /** The file: a line of JSON (with the county names, so another version's table can't mix them up), the keys, the counties. */
  static write(file: string, date: string, names: County[], calls: Map<string, number>) {
    const rows = [...calls].map(([c, i]) => [callKey(c), i]).filter(r => r[0]).sort((a, b) => a[0] - b[0]);
    const body = Buffer.alloc(rows.length * 6);
    rows.forEach(([k, i], n) => { body.writeUInt32LE(k, n * 4); body.writeUInt16LE(i, rows.length * 4 + n * 2); });
    const head = JSON.stringify({ magic: MAGIC, date, count: rows.length, names: names.map(c => `${c.state}|${c.name}`) }) + '\n';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', Buffer.concat([Buffer.from(head, 'utf8'), body]));
    fs.renameSync(file + '.tmp', file);
  }

  /**
   * Reads a list this program made: a JSON line, then 4-byte keys and 2-byte county numbers. Throws when it is
   * damaged.
   */
  static read(file: string): CountyList {
    const b = fs.readFileSync(file);
    const nl = b.indexOf(10);
    const h = JSON.parse(b.toString('utf8', 0, nl)) as { magic: string; date: string; count: number; names: string[] };
    if (h.magic !== MAGIC || b.length !== nl + 1 + h.count * 6) throw new Error('not a county list');
    const body = new Uint8Array(b.subarray(nl + 1)).buffer;   // copied, so it starts on a 4-byte boundary
    return new CountyList(h.date, h.names.map(n => ({ state: n.slice(0, 2), name: n.slice(3) })),
      new Uint32Array(body, 0, h.count), new Uint16Array(body, h.count * 4, h.count));
  }
}

// ---- made from the FCC's list

/** One file in the FCC's ZIP archive. */
interface Entry { name: string; method: number; crc: number; packed: number; size: number; at: number }

/** The files in a ZIP, from its last part (which starts at `from` in the whole file). */
export function zipEntries(tail: Buffer, from: number): Entry[] {
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0) throw new Error('that is not a ZIP file');
  let p = tail.readUInt32LE(end + 16) - from;
  if (p < 0) throw new Error('the ZIP file has an unexpected layout');
  const out: Entry[] = [];
  for (let n = tail.readUInt16LE(end + 10); n > 0; n--) {
    if (tail.readUInt32LE(p) !== 0x02014b50) throw new Error('the ZIP file has an unexpected layout');
    const nameLen = tail.readUInt16LE(p + 28);
    out.push({
      name: tail.toString('latin1', p + 46, p + 46 + nameLen), method: tail.readUInt16LE(p + 10), crc: tail.readUInt32LE(p + 16),
      packed: tail.readUInt32LE(p + 20), size: tail.readUInt32LE(p + 24), at: tail.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + tail.readUInt16LE(p + 30) + tail.readUInt16LE(p + 32);
  }
  return out;
}

const TAIL = 65_536;
/** room for the local header before a file's data: 30 bytes, its name and an extra field */
const HEAD = 1024;

/**
 * Download the FCC's list and write the call list to `file`. Only the two files needed are fetched, not the whole ZIP
 * (138 of 193 MB), and nothing but call → county is written. Returns the number of calls.
 */
export async function buildCountyList(file: string, progress: (pct: number) => void = () => {}, agent = 'DigiStation',
                                      url = FCC_URL, atLeast = 100_000): Promise<number> {
  const host = new URL(url).host;
  let total = 0, date = '';
  /** Fetches a byte range of the archive, and makes sure it is still the same file as for the range before. */
  const part = async (range: string) => {
    const r = await fetch(url, { headers: { 'user-agent': agent, range: `bytes=${range}` }, signal: AbortSignal.timeout(3600_000) });
    if (r.status !== 206 || !r.body) { void r.body?.cancel(); throw new Error(`${host} answered ${r.status} ${r.statusText}`.trim()); }
    const size = Number(/\/(\d+)$/.exec(r.headers.get('content-range') ?? '')?.[1]);
    const day = r.headers.get('last-modified') ?? '';
    if (!size || (total && (size !== total || day !== date))) { void r.body.cancel(); throw new Error('the list changed while it was downloading: try again'); }
    total = size; date = day;
    return r;
  };
  const tail = Buffer.from(await (await part(`-${TAIL}`)).arrayBuffer());
  const files = zipEntries(tail, total - tail.length);
  const hd = files.find(f => /^HD\.dat$/i.test(f.name)), en = files.find(f => /^EN\.dat$/i.test(f.name));
  if (!hd || !en) throw new Error('that does not look like the FCC licence list');
  const all = hd.packed + en.packed;
  let got = 0;

  /** one file of the ZIP, line by line, unpacked as it arrives */
  const lines = async (e: Entry, line: (f: string[]) => void) => {
    if (e.method !== 8) throw new Error('the ZIP file has an unexpected layout');
    const body = (await part(`${e.at}-${Math.min(total, e.at + HEAD + e.packed) - 1}`)).body!;
    async function* packed() {
      let head: Buffer | null = Buffer.alloc(0), left = e.packed;
      for await (const c of body as unknown as AsyncIterable<Uint8Array>) {
        let b = Buffer.from(c.buffer, c.byteOffset, c.byteLength);
        if (head) {
          head = Buffer.concat([head, b]);
          const from = head.length < 30 ? Infinity : 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
          if (head.length < from) continue;
          if (head.readUInt32LE(0) !== 0x04034b50 || from > HEAD) throw new Error('the ZIP file has an unexpected layout');
          b = head.subarray(from);
          head = null;
        }
        b = b.subarray(0, left);
        if (b.length) { left -= b.length; got += b.length; progress(Math.floor((got / all) * 100)); yield b; }
        if (!left) return;
      }
    }
    const inflate = zlib.createInflateRaw({ chunkSize: 262_144 });
    const src = Readable.from(packed());
    src.on('error', err => inflate.destroy(err));
    let rest = '', crc = 0, size = 0;
    for await (const c of src.pipe(inflate) as AsyncIterable<Buffer>) {
      crc = zlib.crc32(c, crc); size += c.length;
      const ls = (rest + c.toString('latin1')).split('\n');
      rest = ls.pop()!;
      for (const l of ls) line(l.split('|'));
    }
    if (rest) line(rest.split('|'));
    if (size !== e.size || crc !== e.crc) throw new Error('the download was damaged: try again');
  };

  // licences in force, by the FCC's own number: the list also has the cancelled and expired ones of the same calls
  const active = new Set<string>();
  await lines(hd, f => { if (f[0] === 'HD' && f[5] === 'A') active.add(f[1]); });

  const t = loadTables();
  const calls = new Map<string, number>();
  /** a PO box ZIP code has no area, so it is not in the table: the county of most licences in that town */
  const towns = new Map<string, Map<number, number>>(), later: [string, string][] = [];
  await lines(en, f => {
    if (f[0] !== 'EN' || f[5] !== 'L' || f.length < 19 || !active.has(f[1])) return;
    const town = `${f[17]}|${f[16].toUpperCase().trim()}`;
    const i = t.byZip.get(f[18].slice(0, 5) + f[17]);
    if (i === undefined) { later.push([f[4], town]); return; }
    calls.set(f[4], i);
    let m = towns.get(town);
    if (!m) towns.set(town, m = new Map());
    m.set(i, (m.get(i) ?? 0) + 1);
  });
  for (const [call, town] of later) {
    const m = towns.get(town);
    if (m) calls.set(call, [...m].reduce((a, b) => (b[1] > a[1] ? b : a))[0]);
  }
  if (calls.size < atLeast) throw new Error(`that does not look like the FCC licence list (${calls.size} calls)`);
  CountyList.write(file, new Date(date || Date.now()).toISOString().slice(0, 10), t.list, calls);
  return calls.size;
}
