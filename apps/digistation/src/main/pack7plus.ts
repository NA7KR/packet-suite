/**
 * File Name pack7plus.ts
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
 * Part of : Main process – 7PLUS
 * Purpose : Zips a file that is too big for 7PLUS, and splits the zip when it still is.
 *
 * The split files are the zip cut in pieces: name.zip.001, name.zip.002 … 7-Zip opens the first and takes the rest, and
 * "copy /b" or "cat" puts them together. The same file always gives the same pieces, so that parts of one that are sent
 * on another day still fit those sent before; that is why the zip has no date in it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';
import { MAX_LINES, mostBytes } from '../shared/fit7plus';
import type { PickedFile } from '../shared/types';

/** a larger file would take weeks on packet, and all of it is held in memory */
export const PACK_MAX = 100 * 1024 * 1024;
/** 7PLUS carries 60 characters of a name; ".zip.001" has to be among them */
const NAME_MAX = 50;
/** 1 January 1980, the first date a zip knows */
const NO_DATE = 0x21;

/** A zip file with one file in it. */
export async function zipOne(name: string, data: Buffer): Promise<Buffer> {
  const packed = await promisify(deflateRaw)(data, { level: 9 }) as Buffer;
  const smaller = packed.length < data.length, body = smaller ? packed : data;
  const label = Buffer.from(name, 'utf8');
  // the fields that the entry and the directory have in common: version, name in UTF-8, method, time, date, CRC, sizes, name length
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0);
  common.writeUInt16LE(0x800, 2);
  common.writeUInt16LE(smaller ? 8 : 0, 4);
  common.writeUInt16LE(NO_DATE, 8);
  common.writeUInt32LE(crc32(data), 10);
  common.writeUInt32LE(body.length, 14);
  common.writeUInt32LE(data.length, 18);
  common.writeUInt16LE(label.length, 22);
  const entry = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, label]);
  const dir = Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, Buffer.alloc(14), label]);   // 14: nothing special, starts at 0
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(entry.length + body.length, 16);
  return Buffer.concat([entry, body, dir, end]);
}

/** Zips a file into a folder of its own in `outDir`, in as many files as 7PLUS needs with this many lines per part. */
export async function pack7plus(file: string, linesPerPart: number, outDir: string): Promise<PickedFile[]> {
  const lines = Math.min(MAX_LINES, Math.max(1, Math.floor(Number(linesPerPart)) || MAX_LINES));
  const { size } = await fs.promises.stat(file);
  if (!size) throw new Error('The file is empty.');
  if (size > PACK_MAX) throw new Error(`The file is too big to zip here (over ${PACK_MAX / 1024 / 1024} MB).`);
  const name = path.basename(file), zip = await zipOne(name, await fs.promises.readFile(file));
  // 7PLUS names are plain characters
  const base = `${path.parse(name).name.replace(/[^\x20-\x7e]/g, '_').slice(0, NAME_MAX).trim() || 'file'}.zip`;
  const most = mostBytes(lines), count = Math.ceil(zip.length / most);
  if (count > 999) throw new Error('That makes more than 999 files. Use more lines per part.');
  // a folder for this file and this size of pieces: nothing made before is overwritten by something else
  const dir = path.join(outDir, `${base} ${crc32(zip).toString(16).padStart(8, '0')} ${lines}`);
  await fs.promises.mkdir(dir, { recursive: true });
  const out: PickedFile[] = [];
  for (let i = 0; i < count; i++) {
    const piece = zip.subarray(i * most, (i + 1) * most), n = count === 1 ? base : `${base}.${String(i + 1).padStart(3, '0')}`;
    await fs.promises.writeFile(path.join(dir, n), piece);
    out.push({ path: path.join(dir, n), name: n, size: piece.length });
  }
  return out;
}
