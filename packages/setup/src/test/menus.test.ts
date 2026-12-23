/**
 * File Name menus.test.ts
 * NA7KR Packet Suite - Setup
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
 * Part of : Tests
 * Purpose : The side menus of the four web consoles.
 *
 * The four web consoles look alike: the same side menu layout, each with a Terminal, the home page first,
 * My account last, and everything in between A–Z.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const APPS = { 'fbb-ng': 'dashboard', 'uronode-ng': 'dashboard', 'dxcluster-ng': 'dashboard', 'chat-ng': 'chat' } as const;

/** The side menu of an app, from its index.html. */
function menu(app: string) {
  const html = fs.readFileSync(path.join(ROOT, 'apps', app, 'web', 'index.html'), 'utf8');
  const nav = /<nav id="nav">([\s\S]*?)<\/nav>/.exec(html)![1];
  return [...nav.matchAll(/<a data-view="([^"]+)"><span class="ico">[^<]*<\/span>([^<]*)/g)]
    .map(m => ({ view: m[1], label: m[2].replace(/&amp;/g, '&').trim() }));
}

for (const [app, home] of Object.entries(APPS)) {
  test(`${app}: side menu is home first, My account last, the rest A–Z, with a Terminal`, () => {
    const items = menu(app);
    assert.equal(items[0].view, home);
    assert.equal(items[items.length - 1].view, 'account');
    assert.equal(items[items.length - 1].label, 'My account');
    const mid = items.slice(1, -1).map(i => i.label);
    assert.deepEqual(mid, [...mid].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })), `${app} menu is A–Z: ${mid.join(', ')}`);
    assert.ok(items.some(i => i.view === 'terminal' && i.label === 'Terminal'), `${app} has a Terminal`);
  });
}

test('items the apps share have the same icon and name everywhere', () => {
  const icons = new Map<string, string>();
  for (const app of Object.keys(APPS)) {
    const html = fs.readFileSync(path.join(ROOT, 'apps', app, 'web', 'index.html'), 'utf8');
    for (const m of html.matchAll(/<a data-view="(dashboard|terminal|stats|users|log|settings|account|monitor)"><span class="ico">([^<]*)<\/span>/g)) {
      const was = icons.get(m[1]);
      if (was) assert.equal(m[2], was, `${app} ${m[1]} icon`);
      else icons.set(m[1], m[2]);
    }
  }
});
