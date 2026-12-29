/**
 * File Name apinames.test.ts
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
 * Purpose : The window, the web page and the main process know the same calls.
 *
 * The compiler checks that the window's and the web page's API have every function. It can't check the names they send to
 * the main process: a wrong or forgotten one is a button that does nothing. So the names are read from the source here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const src = path.join(__dirname, '..', '..', 'src');
const read = (f: string) => fs.readFileSync(path.join(src, f), 'utf8');
const names = (text: string, re: RegExp) => [...new Set([...text.matchAll(re)].map(m => m[1]))].sort();
/** Those in a that are not in b. */
const without = (a: string[], b: string[]) => a.filter(x => !b.includes(x));

/** main/web.ts's list of calls */
const server = names(read('main/web.ts').split('async call(')[1].split('default: throw')[0], /case '(\w+)':/g);

test('every call of the web page is answered, and none is left over', () => {
  const page = names(read('renderer/web-api.ts'), /\bcall(?:<[^>]*>)?\('(\w+)'/g);
  assert.ok(page.length > 80 && server.length > 80, 'the names were found');
  assert.deepEqual(without(page, [...server, 'sstvPart']), [], 'asked for by the page, unknown to web.ts');   // sstvPart: only from a phone, remote.ts takes it
  assert.deepEqual(without(server, page), [], 'in web.ts, asked for by nobody');
});

test('every call of the window is answered, and none is left over', () => {
  const window = names(read('preload/preload.ts'), /ipcRenderer\.invoke\('([^']+)'/g), main = names(read('main/main.ts'), /ipcMain\.handle\('([^']+)'/g);
  assert.ok(window.length > 80, 'the names were found');
  assert.deepEqual(without(window, main), [], 'asked for by the window, unknown to main.ts');
  assert.deepEqual(without(main, window), [], 'in main.ts, asked for by nobody');
});

test('what a phone may ask for exists', () => {
  const remote = read('main/remote.ts');
  const looks = names(remote.split('LOOK_ONLY: ReadonlySet<string> = new Set([')[1].split(']);')[0], /'(\w+)'/g);
  const does = ['CONTROL', 'STOP', 'TRANSMIT_OTHER'].flatMap(n => names(remote.split(new RegExp(`const ${n}: [^=]*\\(a: unknown\\[\\]\\) => boolean>> = \\{`))[1].split('\n};')[0], /(?:^|, | {2})(\w+): a =>/gm));
  assert.ok(looks.length > 15 && does.length > 14, `the names were found: ${looks.length}, ${does.length}`);
  assert.deepEqual(without([...looks, ...does], [...server, 'sstvPart']), []);
});
