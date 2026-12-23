/**
 * File Name prefix.ts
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
 * Part of : Main process – DX cluster
 * Purpose : Looks up a call in cty.dat.
 *
 * Country lookup from cty.dat (AD1C's country file, the same data DXSpider
 * ships). Gives DXCC entity, continent, CQ and ITU zones and a position for
 * any callsign, used by SH/PREFIX, SH/DXCC, the filters and the spot extras.
 */
import fs from 'node:fs';

/** A DXCC entity from cty.dat. */
export interface Entity {
  name: string;
  prefix: string;     // primary prefix, e.g. "K", "G", "VE"
  cq: number;
  itu: number;
  cont: string;
  lat: number;        // north positive
  lon: number;        // east positive (cty.dat stores west positive)
  utc: number;
  /** '*' entities in cty.dat count for WAE / CQ only, not DXCC */
  waeOnly: boolean;
}

/** The entity of a call, and the prefix or call in cty.dat that matched. */
export interface Lookup extends Entity { matched: string }

/** What a prefix or an exact call means: its entity, and where it differs from it. */
interface Rule { entity: Entity; cq?: number; itu?: number; cont?: string; lat?: number; lon?: number }

/** cty.dat in memory. spots.ts holds the one everybody uses. */
export class CountryFile {
  readonly entities: Entity[] = [];
  private prefixes = new Map<string, Rule>();
  private exact = new Map<string, Rule>();
  private maxLen = 0;
  loadedFrom = '';
  version = '';

  /** Reads a cty.dat file; throws when it cannot be read. */
  load(file: string) {
    this.parse(fs.readFileSync(file, 'latin1'));
    this.loadedFrom = file;
  }

  /** Replaces everything with the contents of a cty.dat. */
  parse(text: string) {
    this.entities.length = 0;
    this.prefixes.clear();
    this.exact.clear();
    this.maxLen = 0;
    // records end with ';'
    for (const rec of text.split(';')) {
      const lines = rec.replace(/\r/g, '').split('\n').filter(l => l.trim());
      if (!lines.length) continue;
      const head = lines[0].split(':').map(s => s.trim());
      if (head.length < 8) continue;
      let prefix = head[7];
      const waeOnly = prefix.startsWith('*');
      if (waeOnly) prefix = prefix.slice(1);
      const ent: Entity = {
        name: head[0], prefix, cq: Number(head[1]), itu: Number(head[2]), cont: head[3],
        lat: Number(head[4]), lon: -Number(head[5]), utc: Number(head[6]), waeOnly,
      };
      this.entities.push(ent);
      const list = lines.slice(1).join('').split(',').map(s => s.trim()).filter(Boolean);
      for (let p of list) {
        const rule: Rule = { entity: ent };
        p = p.replace(/\((\d+)\)/, (_, n) => { rule.cq = Number(n); return ''; });
        p = p.replace(/\[(\d+)\]/, (_, n) => { rule.itu = Number(n); return ''; });
        p = p.replace(/<([-\d.]+)\/([-\d.]+)>/, (_, a, b) => { rule.lat = Number(a); rule.lon = -Number(b); return ''; });
        p = p.replace(/\{(\w+)\}/, (_, c) => { rule.cont = c; return ''; });
        p = p.replace(/~[-\d.]+~/, '');
        if (p.startsWith('=')) {
          // WAE-only entities must not override real DXCC for exact calls
          if (!waeOnly || !this.exact.has(p.slice(1))) this.exact.set(p.slice(1).toUpperCase(), rule);
        } else {
          const key = p.toUpperCase();
          if (waeOnly && this.prefixes.has(key)) continue;
          this.prefixes.set(key, rule);
          if (key.length > this.maxLen) this.maxLen = key.length;
        }
      }
    }
    // AD1C marks the release with an exact call like =VER20261114
    const v = [...this.exact.keys()].find(k => /^VER\d{8}$/.test(k));
    this.version = v ? `${v.slice(3, 7)}-${v.slice(7, 9)}-${v.slice(9, 11)}` : '';
  }

  /** Which part of a call decides its country: "DL/G4ABC" → DL, "G4ABC/P" → G4ABC, "G4ABC/DL" → DL. */
  static countryPart(call: string): string {
    let c = call.toUpperCase().replace(/-\d+$/, '');
    const parts = c.split('/');
    if (parts.length === 1) return c;
    const drop = new Set(['P', 'M', 'QRP', 'QRPP', 'A', 'B', 'LH', 'AM', 'MM', 'J', 'R', 'BCN']);
    const keep = parts.filter(p => p && !drop.has(p) && !/^\d$/.test(p));
    if (!keep.length) return parts[0];
    if (keep.length === 1) {
      // CALL/7 style: change the call area
      const area = parts.find(p => /^\d$/.test(p));
      if (area) return keep[0].replace(/\d(?=[A-Z]*$)/, area);
      return keep[0];
    }
    // the shorter piece is the prefix (DL/G4ABC, G4ABC/DL); ties go to the first
    return keep[0].length <= keep[1].length ? keep[0] : keep[1];
  }

  /** The country of a call: an exact entry first, otherwise the longest prefix that fits. */
  lookup(call: string): Lookup | null {
    const full = call.toUpperCase().replace(/-\d+$/, '');
    const ex = this.exact.get(full) ?? this.exact.get(full.split('/')[0]);
    if (ex && !full.includes('/')) return this.result(ex, full);
    const part = CountryFile.countryPart(full);
    if (ex && part === full.split('/')[0]) return this.result(ex, full);
    for (let n = Math.min(this.maxLen, part.length); n > 0; n--) {
      const r = this.prefixes.get(part.slice(0, n));
      if (r) return this.result(r, part.slice(0, n));
    }
    return null;
  }

  /** The entity with the rule's exceptions put over it. */
  private result(r: Rule, matched: string): Lookup {
    const e = r.entity;
    return {
      ...e, matched,
      cq: r.cq ?? e.cq, itu: r.itu ?? e.itu, cont: r.cont ?? e.cont,
      lat: r.lat ?? e.lat, lon: r.lon ?? e.lon,
    };
  }

  /** Our entity number (position in cty.dat, from 1). DXSpider likewise uses its own numbers, not ADIF. */
  number(e: Entity): number {
    const i = this.entities.findIndex(x => x.name === e.name && x.prefix === e.prefix);
    return i + 1;
  }

  /** Entities whose name or primary prefix matches (for SH/DXCC, filters given a country name). */
  /** The DXCC entity whose primary prefix is exactly this (not a name search like find()). */
  byPrefix(prefix: string): Entity | undefined {
    const u = prefix.toUpperCase();
    return this.entities.find(e => e.prefix.toUpperCase() === u && !e.waeOnly) ?? this.entities.find(e => e.prefix.toUpperCase() === u);
  }

  /** Entities by prefix or part of the name. */
  find(q: string): Entity[] {
    const u = q.toUpperCase();
    return this.entities.filter(e => e.prefix.toUpperCase() === u || e.name.toUpperCase().includes(u));
  }
}

export const cty = new CountryFile();
