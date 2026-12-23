#!/usr/bin/env node
/**
 * File Name cli.ts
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
 * Part of : Setup
 * Purpose : packet-suite-setup: the questions, and the first settings of every app.
 *
 * packet-suite-setup: ask once (call, name, locator, which apps, SSIDs, aliases), write all the apps' settings.
 *
 *   packet-suite-setup                     ask, then write to /var/lib/<app>/<file>
 *   packet-suite-setup --data-root DIR     write under DIR instead (Windows, tests)
 *   packet-suite-setup --answers FILE      no questions: take the answers from a JSON file
 *   packet-suite-setup --dry-run           show what would be written, write nothing
 *   packet-suite-setup --new-password      locked out: give the sysop a new starting password (nothing else changes)
 *
 * The answers are kept in <data-root>/packet-suite/setup.json and offered as defaults next time.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { SharedAccounts } from '@na7kr/packet-common/dist/accounts';
import { APPS, AppKey, Answers, buildConfigs, check, defaultAnswers, mergeInto, aliasStem, normalize } from './configs';
import { apply, ensureSuiteDir } from './apply';

const HELP = `packet-suite-setup: ask once (call, name, locator, which apps, SSIDs, aliases), write all the apps' settings.

  packet-suite-setup                     ask, then write to /var/lib/<app>/<file>
  packet-suite-setup --data-root DIR     write under DIR instead (Windows, tests)
  packet-suite-setup --answers FILE      no questions: take the answers from a JSON file
  packet-suite-setup --dry-run           show what would be written, write nothing
  packet-suite-setup --new-password      locked out: give the sysop a new starting password
                                         (written to a file; nothing else changes)
  packet-suite-setup --apply             do now what Settings asked for (if it seems stuck): write the
                                         station into the apps' files, switch apps on/off, restart

The answers are kept in <data-root>/packet-suite/setup.json and offered as defaults next time.`;

/** The options of the command line. */
interface Opts { dataRoot: string; answersFile: string; dryRun: boolean; newPassword: boolean; apply: boolean }

/** Read the options; an unknown one ends the program. */
function parseArgs(argv: string[]): Opts {
  const o: Opts = { dataRoot: process.platform === 'win32' ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'PacketSuite') : '/var/lib', answersFile: '', dryRun: false, newPassword: false, apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-root') o.dataRoot = argv[++i];
    else if (a === '--answers') o.answersFile = argv[++i];
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--new-password') o.newPassword = true;
    else if (a === '--apply') o.apply = true;
    else if (a === '-h' || a === '--help') { console.log(HELP); process.exit(0); }
    else { console.error(`unknown option ${a} (try --help)`); process.exit(2); }
  }
  return o;
}

/** Ask the questions. What was answered before is the default. */
async function ask(o: Opts, prev: Answers | null): Promise<Answers> {
  // Lines are queued as they arrive: answers piped in (scripts, tests) can come before the question is asked,
  // which rl.question() would drop. At the end of the input every remaining question takes its default.
  // At a keyboard readline must be given the screen (output), or it takes the terminal over and shows nothing typed.
  const tty = !!process.stdin.isTTY;
  const rl = tty
    ? readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    : readline.createInterface({ input: process.stdin, terminal: false });
  const lines: string[] = [];
  let waiting: ((l: string | null) => void) | null = null;
  let ended = false;
  rl.on('line', l => { if (waiting) { const w = waiting; waiting = null; w(l); } else lines.push(l); });
  rl.on('SIGINT', () => { process.stdout.write('\nSetup cancelled; nothing was changed.\n'); process.exit(130); });
  rl.on('close', () => { ended = true; if (waiting) { const w = waiting; waiting = null; w(null); } });
  const nextLine = () => new Promise<string | null>(r => { if (lines.length) r(lines.shift()!); else if (ended) r(null); else waiting = r; });
  /** One question; Enter gives the default. */
  const q = async (text: string, def: string) => {
    const prompt = `${text}${def ? ` [${def}]` : ''}: `;
    // at a keyboard the question goes through readline, so redrawing the line while typing keeps it
    if (tty && !ended) { const nl = prompt.lastIndexOf('\n'); if (nl >= 0) process.stdout.write(prompt.slice(0, nl + 1)); rl.setPrompt(prompt.slice(nl + 1)); rl.prompt(); }
    else process.stdout.write(prompt);
    const l = await nextLine();
    if (!tty) process.stdout.write(`${l ?? ''}\n`);
    return (l ?? '').trim() || def;
  };
  const yes = async (text: string, def: boolean) => /^y/i.test(await q(`${text} (y/n)`, def ? 'y' : 'n'));
  console.log('\nPacket suite setup. Press Enter to keep the value in [brackets].\n');
  const call = (await q('Your callsign, without SSID', prev?.call ?? '')).toUpperCase();
  const d = prev && prev.call === call ? prev : defaultAnswers(call);
  const a: Answers = { ...d, ssid: { ...d.ssid }, ports: { ...d.ports }, call, connect: prev?.connect, applied: undefined };
  a.name = await q('Your first name', d.name);
  a.qth = await q('Town / QTH', d.qth);
  a.locator = await q('Maidenhead locator (6 characters, like CN84lv)', d.locator);
  console.log('\nWhich apps does this station run?');
  const picked: AppKey[] = [];
  for (const app of APPS) if (await yes(`  ${app.label}`, d.apps.includes(app.key))) picked.push(app.key);
  a.apps = picked;
  console.log('\nSSIDs (each app answers on its own call):');
  for (const app of APPS.filter(x => picked.includes(x.key))) a.ssid[app.key] = Number(await q(`  ${app.label} ${call}-`, String(d.ssid[app.key])));
  if (picked.includes('node')) {
    a.nodeAlias = (await q('\nNode alias (up to 6 letters, like SALEM)', d.nodeAlias)).toUpperCase();
    a.hostName = await q('Host name people telnet to (for the login banner)', d.hostName);
  }
  const stem = aliasStem(a.nodeAlias);
  const fresh = !prev || prev.nodeAlias !== a.nodeAlias;
  if (picked.includes('bbs')) a.bbsAlias = (await q('BBS NET/ROM alias', fresh ? stem + 'BBS' : d.bbsAlias)).toUpperCase();
  if (picked.includes('cluster')) a.clusterAlias = (await q('DX cluster NET/ROM alias', fresh ? stem + 'DX' : d.clusterAlias)).toUpperCase();
  if (picked.includes('chat')) a.chatAlias = (await q('Chat NET/ROM alias', fresh ? stem + 'CHT' : d.chatAlias)).toUpperCase();
  if (picked.includes('bbs')) {
    a.hierarchy = (await q('BBS hierarchical address', d.hierarchy.startsWith(call) ? d.hierarchy : `${call}.#XX.XX.USA.NOAM`)).toUpperCase();
    a.zip = await q('Postcode for the BBS (may be empty)', d.zip);
  }
  a.webOnLan = await yes('\nOpen the web consoles to your whole LAN (no = this computer only)', d.webOnLan);
  if (picked.length > 1) {
    const def = d.accountsFile || path.join(o.dataRoot, 'packet-accounts', 'accounts.db');
    a.accountsFile = (await yes('One password per user for all the apps (shared accounts)', true)) ? def : '';
  }
  if (await yes('Change the port numbers', false)) {
    for (const k of Object.keys(a.ports) as (keyof Answers['ports'])[]) a.ports[k] = Number(await q(`  ${k}`, String(d.ports[k])));
  }
  rl.close();
  return a;
}

/** Write the settings file of every chosen app. What a sysop added to an old file stays. */
function writeAll(o: Opts, a: Answers) {
  const cfgs = buildConfigs(a);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const written: string[] = [];
  for (const app of APPS) {
    const cfg = cfgs[app.key];
    if (!cfg) continue;
    const dir = path.join(o.dataRoot, app.name);
    const file = path.join(dir, app.file);
    let existing: any = null;
    if (fs.existsSync(file)) {
      try { existing = JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (e) { throw new Error(`${file} is not valid JSON (${(e as Error).message}); fix or move it first`); }
    }
    const out = JSON.stringify(mergeInto(existing, cfg, app.key, a), null, 2) + '\n';
    if (o.dryRun) { console.log(`\n--- ${file}${existing ? ' (merged into the existing file)' : ''}\n${out}`); continue; }
    fs.mkdirSync(dir, { recursive: true });
    if (existing) fs.copyFileSync(file, `${file}.bak-${stamp}`);
    fs.writeFileSync(file, out, { mode: 0o640 });
    // the app runs as the data folder's owner (installer users fbb, uro, dxc, chat): keep files theirs
    if (process.platform !== 'win32' && process.getuid?.() === 0) {
      const st = fs.statSync(dir);
      fs.chownSync(file, st.uid, st.gid);
    }
    written.push(`${file}${existing ? ` (old one kept as ${path.basename(file)}.bak-${stamp})` : ''}`);
  }
  if (!o.dryRun) {
    const keep = path.join(o.dataRoot, 'packet-suite');
    fs.mkdirSync(keep, { recursive: true });
    // everything asked was just written: the Settings screen's apply step compares against this next time
    const { applied: _old, ...station } = normalize(a);
    void _old;
    fs.writeFileSync(path.join(keep, 'setup.json'), JSON.stringify({ ...station, applied: station }, null, 2) + '\n', { mode: 0o660 });
    ensureSuiteDir({ dataRoot: o.dataRoot, dryRun: false, services: false });
  }
  return written;
}

/**
 * Shared accounts: create the sysop's account before any app starts, so all the apps share one
 * starting password (otherwise each app would invent its own on first start) and they don't race
 * to create the database. Returns the file the starting password was written to, or '' if the
 * sysop already had a password.
 */
function sysopAccount(o: Opts, a: Answers, fresh = false): string {
  if (!a.accountsFile || o.dryRun) return '';
  const sa = new SharedAccounts(a.accountsFile, 'node');
  let pwFile = '';
  try {
    const acct = sa.get(a.call);
    // fresh: --new-password, a sysop who can't sign in any more gets a new starting password
    if (!acct?.password || fresh) {
      const pw = crypto.randomBytes(9).toString('base64url');
      const salt = crypto.randomBytes(16);
      const hash = `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
      sa.setPassword(a.call, hash, true, 'setup', false);
      pwFile = path.join(o.dataRoot, 'packet-suite', 'INITIAL-SYSOP-PASSWORD.txt');
      fs.writeFileSync(pwFile, `Sysop sign-in for every app's web console and telnet:\n  callsign: ${a.call}\n  password: ${pw}\nYou'll be asked to choose your own at the first sign-in. Then delete this file.\n`, { mode: 0o600 });
    }
    sa.setApps(a.call, [...new Set([...(acct?.apps ?? []), ...a.apps])] as AppKey[], 'setup');
  } finally {
    sa.close();
  }
  // the apps run as their own users in group packet: the database must be theirs to write
  if (process.platform !== 'win32' && process.getuid?.() === 0) {
    const dir = path.dirname(a.accountsFile);
    const gid = fs.statSync(dir).gid;
    for (const f of fs.readdirSync(dir).filter(x => x.startsWith(path.basename(a.accountsFile)))) {
      fs.chownSync(path.join(dir, f), 0, gid);
      fs.chmodSync(path.join(dir, f), 0o660);
    }
  }
  return pwFile;
}

/** The order: --apply or --new-password alone, else ask, check, write, and tell what to do next. */
async function main() {
  const o = parseArgs(process.argv.slice(2));
  const keep = path.join(o.dataRoot, 'packet-suite', 'setup.json');
  const prev: Answers | null = fs.existsSync(keep) ? JSON.parse(fs.readFileSync(keep, 'utf8')) : null;
  if (o.apply) {
    const r = apply({ dataRoot: o.dataRoot, dryRun: o.dryRun, services: true }, 'packet-suite-setup --apply');
    console.log(r.lines.join('\n'));
    process.exit(r.ok ? 0 : 1);
  }
  if (o.newPassword) {
    if (!prev) { console.error(`setup: no ${keep} yet; run the setup first.`); process.exit(1); }
    if (!prev.accountsFile) {
      console.error(`setup: this station doesn't use one shared password for the apps. Run the setup again, answer "y" to ` +
        `"One password per user for all the apps", then run this again.`);
      process.exit(1);
    }
    const f = sysopAccount(o, prev, true);
    console.log(`\nA new starting password for ${prev.call} (the same in every app) is in\n  ${f}\n` +
      `${process.platform === 'win32' ? 'Open it with Notepad run as administrator' : 'Read it with sudo'}. Sign in to any web console as ${prev.call} (no SSID) with it; ` +
      `you'll be asked to choose your own. Then delete the file.\nYour messages, settings and other users are unchanged. No restart is needed.\n`);
    return;
  }
  let a: Answers;
  if (o.answersFile) {
    const given = JSON.parse(fs.readFileSync(o.answersFile, 'utf8'));
    const base = defaultAnswers(String(given.call ?? ''));
    a = { ...base, ...given, ssid: { ...base.ssid, ...given.ssid }, ports: { ...base.ports, ...given.ports }, connect: given.connect ?? prev?.connect };
    // aliases not given follow the node alias (SALEM → SALBBS, SALDX, SALCHT)
    const stem = aliasStem(a.nodeAlias);
    if (!given.bbsAlias) a.bbsAlias = stem + 'BBS';
    if (!given.clusterAlias) a.clusterAlias = stem + 'DX';
    if (!given.chatAlias) a.chatAlias = stem + 'CHT';
    a.call = a.call.toUpperCase();
  } else {
    a = await ask(o, prev);
  }
  a = normalize(a);
  const problems = check(a);
  if (problems.length) {
    console.error('\nPlease fix:\n' + problems.map(p => `  - ${p}`).join('\n'));
    process.exit(1);
  }
  const written = writeAll(o, a);
  if (o.dryRun) return;
  const pwFile = sysopAccount(o, a);
  console.log('\nWritten:\n' + written.map(w => `  ${w}`).join('\n'));
  const names = APPS.filter(x => a.apps.includes(x.key)).map(x => x.name);
  if (process.platform !== 'win32') {
    console.log(`\nStart them, with the landing page (and at every boot):\n  sudo systemctl enable --now ${names.join(' ')} packet-portal`);
    console.log(`Landing page: http://${a.hostName === 'localhost' ? '<this-computer>' : a.hostName}:8070/`);
    console.log('Later: change anything, and switch apps on or off, in any web console under Settings.');
  }
  const urls = APPS.filter(x => a.apps.includes(x.key)).map(x => {
    const p = { bbs: a.ports.bbsWeb, node: a.ports.nodeWeb, cluster: a.ports.clusterWeb, chat: a.ports.chatWeb }[x.key];
    return `  ${x.label.padEnd(26)} http://${a.webOnLan ? '<this-computer>' : 'localhost'}:${p}/`;
  });
  console.log('\nWeb consoles:\n' + urls.join('\n'));
  if (pwFile) {
    console.log(`\nYour starting password (${a.call}, the same in every app) is in ${pwFile}. ${process.platform === 'win32' ? 'Open it as administrator' : 'Read it with sudo'}, sign in, choose your own, then delete the file.`);
  } else if (a.accountsFile) {
    console.log(`\nSign in as ${a.call} with your existing password (shared by the apps).`);
  } else {
    const pwFiles = APPS.filter(x => a.apps.includes(x.key)).map(x => `  ${path.join(o.dataRoot, x.name, 'INITIAL-SYSOP-PASSWORD.txt')}`);
    console.log(`\nOn first start each app writes the sysop password for ${a.call} to (read with sudo, then delete):\n${pwFiles.join('\n')}`);
  }
  console.log('Then add your partners (links, forwarding) in the consoles.\n');
}

main().catch(e => { console.error(`setup: ${(e as Error).message}`); process.exit(1); });
