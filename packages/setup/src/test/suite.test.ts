/**
 * File Name suite.test.ts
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
 * Purpose : The station: writing only what changed, and upgrades.
 *
 * The Settings screen's station: writing only what changed, the node's connections to the other apps on both
 * sides, apps switched off, and upgrades (a station file made from the apps' own files, everything backed up).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyStation, buildConfigs, check, defaultAnswers, deriveAnswers, differences, normalize, mergeInto, Answers } from '../configs';
import { apply, migrate } from '../apply';

const station = (): Answers => normalize({ ...defaultAnswers('N0CALL'), name: 'Pat', qth: 'Salem, OR', locator: 'CN84lv', zip: '97302',
  hierarchy: 'N0CALL.#WOR.OR.USA.NOAM', nodeAlias: 'SALEM', bbsAlias: 'SALBBS', clusterAlias: 'SALDX', chatAlias: 'SALCHT', hostName: 'node.example.org' });
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
/** the four files as setup wrote them, plus things the sysop added since */
function files(a: Answers) {
  const c = buildConfigs(a);
  c.bbs.bbs.qth = 'Salem, Oregon (the BBS)';                          // made different in the BBS only
  c.bbs.telnet.trustedHosts.push('44.26.1.42');                        // another node of the sysop's
  c.bbs.forwarding = { partners: [{ call: 'W1AW' }] };
  c.node.applications.push({ call: 'N0CALL-7', alias: 'WX', command: 'telnet 10.0.0.5 23', sendCall: false, quality: 200 });
  c.node.aliases.push({ name: 'WEATHER', minLen: 2, command: 'telnet 10.0.0.5 23', sendCall: false, description: 'weather' });
  return c;
}

test('nothing changed on the station: no app file is touched', () => {
  const a = station();
  const f = files(a);
  for (const k of ['bbs', 'node', 'cluster', 'chat'] as const) assert.deepEqual(applyStation(clone(f[k]), a, a, k).changed, [], k);
});

test('a changed station value is written to every app; a value one app holds differently stays until it is changed', () => {
  const old = station();
  const f = files(old);
  const next = { ...clone(old), locator: 'CN85ab' };
  const bbs = applyStation(clone(f.bbs), old, next, 'bbs');
  assert.deepEqual(bbs.changed, ['bbs.locator']);
  assert.equal(bbs.cfg.bbs.locator, 'CN85ab');
  assert.equal(bbs.cfg.bbs.qth, 'Salem, Oregon (the BBS)', 'the BBS keeps its own QTH');
  assert.deepEqual(bbs.cfg.forwarding, { partners: [{ call: 'W1AW' }] });
  assert.equal(applyStation(clone(f.cluster), old, next, 'cluster').cfg.node.locator, 'CN85ab');
  // now the QTH is changed on Station: the BBS gets it too
  const q = applyStation(clone(f.bbs), old, { ...clone(old), qth: 'Keizer, OR' }, 'bbs');
  assert.equal(q.cfg.bbs.qth, 'Keizer, OR');
  assert.deepEqual(differences(f.bbs, old, 'bbs').map(d => d.path), ['bbs.qth'], 'the screen shows the BBS QTH as different');
});

test('connections: switching the BBS off in the node changes both the node and the BBS, and keeps the sysop’s own entries', () => {
  const old = station();
  const f = files(old);
  const next = clone(old); next.connect!.bbs = { ...next.connect!.bbs!, on: false };
  const node = applyStation(clone(f.node), old, next, 'node');
  assert.deepEqual(node.changed.sort(), ['aliases', 'applications']);
  assert.deepEqual(node.cfg.applications.map((x: any) => x.alias), ['SALCHT', 'SALDX', 'WX'], 'BBS gone, the sysop’s WX application kept');
  assert.deepEqual(node.cfg.aliases.map((x: any) => x.name), ['DXCluster', 'CHAT', 'WEATHER']);
  const bbs = applyStation(clone(f.bbs), old, next, 'bbs');
  assert.deepEqual(bbs.cfg.telnet.trustedHosts, ['44.26.1.42'], 'the BBS no longer trusts this computer’s node; the other host stays');
  // and back on, with a new node command and a new BBS telnet port: both sides follow
  const again = clone(next); again.connect!.bbs = { on: true, command: 'MAIL', minLen: 1, trust: true }; again.ports.bbs = 6301;
  const node2 = applyStation(clone(node.cfg), next, again, 'node');
  const app = node2.cfg.applications.find((x: any) => x.alias === 'SALBBS');
  assert.equal(app.command, 'telnet 127.0.0.1 6301');
  assert.deepEqual(node2.cfg.aliases.find((x: any) => x.name === 'MAIL'), { name: 'MAIL', minLen: 1, command: 'telnet 127.0.0.1 6301', sendCall: true, description: 'Mailbox (FBB-NG)' });
  const bbs2 = applyStation(clone(bbs.cfg), next, again, 'bbs');
  assert.equal(bbs2.cfg.telnet.port, 6301);
  assert.deepEqual(bbs2.cfg.telnet.trustedHosts, ['127.0.0.1', '44.26.1.42']);
});

test('an app switched off: the node stops offering it, its own file is left alone', () => {
  const old = station();
  const f = files(old);
  const next = { ...clone(old), apps: ['bbs', 'node', 'cluster'] as Answers['apps'] };
  const node = applyStation(clone(f.node), old, next, 'node');
  assert.ok(!node.cfg.applications.some((x: any) => x.alias === 'SALCHT'));
  assert.ok(!node.cfg.aliases.some((x: any) => x.name === 'CHAT'));
  assert.deepEqual(applyStation(clone(f.chat), old, next, 'chat'), { cfg: f.chat, changed: [] }, 'chat is off: not written');
  assert.ok(check({ ...next, ports: { ...next.ports, chat: next.ports.bbs } }).length === 0, 'an app that is off may keep a port another uses');
  assert.ok(check({ ...next, apps: [] }).some(e => /at least one/.test(e)));
});

test('setup (all answers) keeps the node’s own applications and other trusted hosts instead of replacing the lists', () => {
  const a = station();
  const f = files(a);
  const m = mergeInto(clone(f.node), buildConfigs(a).node, 'node', a);
  assert.deepEqual(m.applications.map((x: any) => x.alias), ['SALCHT', 'SALBBS', 'SALDX', 'WX'], 'same places as before');
  assert.deepEqual(mergeInto(clone(f.bbs), buildConfigs(a).bbs, 'bbs', a).telnet.trustedHosts, ['127.0.0.1', '44.26.1.42']);
});

test('a station made from the apps’ files (set up by hand): calls, SSIDs, aliases, ports and connections', () => {
  const a = station();
  a.ssid.bbs = 8; a.ports.cluster = 7373; a.connect!.cluster = { on: true, command: 'DX', minLen: 2, trust: false };
  const f = files(a);
  const d = deriveAnswers(f);
  assert.equal(d.call, 'N0CALL');
  assert.equal(d.ssid.bbs, 8);
  assert.equal(d.ports.cluster, 7373);
  assert.deepEqual([d.nodeAlias, d.bbsAlias, d.clusterAlias, d.chatAlias], ['SALEM', 'SALBBS', 'SALDX', 'SALCHT']);
  assert.deepEqual(d.connect!.cluster, { on: true, command: 'DX', minLen: 2, trust: false });
  assert.deepEqual(d.connect!.bbs, { on: true, command: 'BBS', minLen: 3, trust: true });
  assert.equal(d.qth, 'Salem, OR', 'the node’s QTH is the station’s');
  assert.deepEqual(d.apps, ['bbs', 'node', 'cluster', 'chat']);
  // applying it straight away changes nothing in any file
  for (const k of ['bbs', 'node', 'cluster', 'chat'] as const) assert.deepEqual(applyStation(clone(f[k]), d, d, k).changed, [], k);
});

/** A data folder as an installed suite has it. */
function root(withSetup: boolean) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-apply-'));
  const a = station();
  const f = files(a);
  const names = { bbs: ['fbb-ng', 'fbb.json'], node: ['uronode-ng', 'uronode.json'], cluster: ['dxcluster-ng', 'dxcluster.json'], chat: ['chat-ng', 'chat.json'] } as const;
  for (const [k, [dir, file]] of Object.entries(names)) {
    fs.mkdirSync(path.join(r, dir));
    fs.writeFileSync(path.join(r, dir, file), JSON.stringify((f as any)[k], null, 2));
  }
  if (withSetup) {
    fs.mkdirSync(path.join(r, 'packet-suite'));
    const { connect: _c, ...old } = a; // a setup.json from before the Settings screen: no connect, no applied
    fs.writeFileSync(path.join(r, 'packet-suite', 'setup.json'), JSON.stringify({ ...old, updateCheck: false }));
  }
  return r;
}
const read = (r: string, f: string) => JSON.parse(fs.readFileSync(path.join(r, f), 'utf8'));

test('upgrade: every settings file is backed up, the station file made from them, and no app file changes', () => {
  for (const withSetup of [false, true]) {
    const r = root(withSetup);
    const before = Object.fromEntries(['fbb-ng/fbb.json', 'uronode-ng/uronode.json', 'dxcluster-ng/dxcluster.json', 'chat-ng/chat.json'].map(f => [f, fs.readFileSync(path.join(r, f), 'utf8')]));
    const out = migrate({ dataRoot: r, dryRun: false, services: false }).join('\n');
    assert.match(out, /Backed up/);
    const bak = fs.readdirSync(path.join(r, 'packet-suite')).find(x => x.startsWith('backup-'))!;
    assert.deepEqual(fs.readdirSync(path.join(r, 'packet-suite', bak)).sort(), [...(withSetup ? ['setup.json'] : []), 'chat.json', 'dxcluster.json', 'fbb.json', 'uronode.json'].sort());
    for (const [f, text] of Object.entries(before)) assert.equal(fs.readFileSync(path.join(r, f), 'utf8'), text, `${f} unchanged`);
    const st = read(r, 'packet-suite/setup.json');
    assert.equal(st.call, 'N0CALL');
    assert.ok(st.applied && st.connect.bbs.on);
    if (withSetup) assert.equal(st.updateCheck, false, 'answers only setup.json had are kept');
    assert.ok(fs.readFileSync(path.join(r, 'packet-suite', 'suite.key'), 'utf8').trim().length >= 64, 'suite key made');
    assert.match(migrate({ dataRoot: r, dryRun: false, services: false }).join(''), /already up to date/);
    fs.rmSync(r, { recursive: true, force: true });
  }
});

test('apply: writes only what changed (with a backup), remembers it, and says so', () => {
  const r = root(true);
  migrate({ dataRoot: r, dryRun: false, services: false });
  const st = read(r, 'packet-suite/setup.json');
  st.locator = 'CN85ab';
  st.connect.chat.command = 'TALK';
  fs.writeFileSync(path.join(r, 'packet-suite', 'setup.json'), JSON.stringify(st));
  fs.writeFileSync(path.join(r, 'packet-suite', 'apply.request'), '{}');
  const res = apply({ dataRoot: r, dryRun: false, services: false }, 'N0CALL');
  assert.ok(res.ok);
  assert.deepEqual(res.written.sort(), ['bbs', 'cluster', 'node']);
  assert.equal(read(r, 'fbb-ng/fbb.json').bbs.locator, 'CN85ab');
  assert.equal(read(r, 'fbb-ng/fbb.json').bbs.qth, 'Salem, Oregon (the BBS)');
  assert.ok(read(r, 'uronode-ng/uronode.json').aliases.some((x: any) => x.name === 'TALK'));
  assert.ok(fs.readdirSync(path.join(r, 'fbb-ng')).some(f => f.startsWith('fbb.json.bak-')), 'backup made');
  assert.ok(!fs.readdirSync(path.join(r, 'chat-ng')).some(f => f.includes('.bak-')), 'chat not written: nothing of its changed');
  assert.equal(read(r, 'packet-suite/setup.json').applied.locator, 'CN85ab');
  assert.ok(!fs.existsSync(path.join(r, 'packet-suite', 'apply.request')), 'request taken');
  const result = read(r, 'packet-suite/apply-result.json');
  assert.equal(result.by, 'N0CALL');
  assert.ok(result.lines.some((l: string) => l.startsWith('BBS (FBB-NG): bbs.locator')));
  assert.deepEqual(apply({ dataRoot: r, dryRun: false, services: false }).lines, ['Nothing to change.']);
  fs.rmSync(r, { recursive: true, force: true });
});
