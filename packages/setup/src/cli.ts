#!/usr/bin/env node
/*
 * packet-suite-setup: ask once (call, name, locator, which apps, SSIDs, aliases), write all the apps' settings.
 *
 *   packet-suite-setup                     ask, then write to /var/lib/<app>/<file>
 *   packet-suite-setup --data-root DIR     write under DIR instead (Windows, tests)
 *   packet-suite-setup --answers FILE      no questions: take the answers from a JSON file
 *   packet-suite-setup --dry-run           show what would be written, write nothing
 *
 * The answers are kept in <data-root>/packet-suite/setup.json and offered as defaults next time.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { APPS, AppKey, Answers, buildConfigs, check, defaultAnswers, mergeInto, aliasStem } from './configs';

const HELP = `packet-suite-setup: ask once (call, name, locator, which apps, SSIDs, aliases), write all the apps' settings.

  packet-suite-setup                     ask, then write to /var/lib/<app>/<file>
  packet-suite-setup --data-root DIR     write under DIR instead (Windows, tests)
  packet-suite-setup --answers FILE      no questions: take the answers from a JSON file
  packet-suite-setup --dry-run           show what would be written, write nothing

The answers are kept in <data-root>/packet-suite/setup.json and offered as defaults next time.`;

interface Opts { dataRoot: string; answersFile: string; dryRun: boolean }

function parseArgs(argv: string[]): Opts {
  const o: Opts = { dataRoot: process.platform === 'win32' ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'PacketSuite') : '/var/lib', answersFile: '', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-root') o.dataRoot = argv[++i];
    else if (a === '--answers') o.answersFile = argv[++i];
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '-h' || a === '--help') { console.log(HELP); process.exit(0); }
    else { console.error(`unknown option ${a} (try --help)`); process.exit(2); }
  }
  return o;
}

async function ask(o: Opts, prev: Answers | null): Promise<Answers> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const q = async (text: string, def: string) => {
    const r = (await rl.question(`${text}${def ? ` [${def}]` : ''}: `)).trim();
    return r || def;
  };
  const yes = async (text: string, def: boolean) => /^y/i.test(await q(`${text} (y/n)`, def ? 'y' : 'n'));
  console.log('\nPacket suite setup. Press Enter to keep the value in [brackets].\n');
  const call = (await q('Your callsign, without SSID', prev?.call ?? '')).toUpperCase();
  const d = prev && prev.call === call ? prev : defaultAnswers(call);
  const a: Answers = { ...d, ssid: { ...d.ssid }, ports: { ...d.ports }, call };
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
    const out = JSON.stringify(mergeInto(existing, cfg, app.key), null, 2) + '\n';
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
    fs.writeFileSync(path.join(keep, 'setup.json'), JSON.stringify(a, null, 2) + '\n');
  }
  return written;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const keep = path.join(o.dataRoot, 'packet-suite', 'setup.json');
  const prev: Answers | null = fs.existsSync(keep) ? JSON.parse(fs.readFileSync(keep, 'utf8')) : null;
  let a: Answers;
  if (o.answersFile) {
    const given = JSON.parse(fs.readFileSync(o.answersFile, 'utf8'));
    const base = defaultAnswers(String(given.call ?? ''));
    a = { ...base, ...given, ssid: { ...base.ssid, ...given.ssid }, ports: { ...base.ports, ...given.ports } };
    // aliases not given follow the node alias (SALEM → SALBBS, SALDX, SALCHT)
    const stem = aliasStem(a.nodeAlias);
    if (!given.bbsAlias) a.bbsAlias = stem + 'BBS';
    if (!given.clusterAlias) a.clusterAlias = stem + 'DX';
    if (!given.chatAlias) a.chatAlias = stem + 'CHT';
    a.call = a.call.toUpperCase();
  } else {
    a = await ask(o, prev);
  }
  const problems = check(a);
  if (problems.length) {
    console.error('\nPlease fix:\n' + problems.map(p => `  - ${p}`).join('\n'));
    process.exit(1);
  }
  const written = writeAll(o, a);
  if (o.dryRun) return;
  console.log('\nWritten:\n' + written.map(w => `  ${w}`).join('\n'));
  const names = APPS.filter(x => a.apps.includes(x.key)).map(x => x.name);
  if (process.platform !== 'win32') {
    console.log(`\nStart them (and at every boot):\n  sudo systemctl enable --now ${names.join(' ')}`);
    console.log(`After changing settings later:\n  sudo systemctl restart ${names.join(' ')}`);
  }
  const urls = APPS.filter(x => a.apps.includes(x.key)).map(x => {
    const p = { bbs: a.ports.bbsWeb, node: a.ports.nodeWeb, cluster: a.ports.clusterWeb, chat: a.ports.chatWeb }[x.key];
    return `  ${x.label.padEnd(26)} http://${a.webOnLan ? '<this-computer>' : 'localhost'}:${p}/`;
  });
  console.log('\nWeb consoles:\n' + urls.join('\n'));
  const pwFiles = APPS.filter(x => a.apps.includes(x.key)).map(x => `  ${path.join(o.dataRoot, x.name, 'INITIAL-SYSOP-PASSWORD.txt')}`);
  console.log(`\nOn first start each app writes the sysop password for ${a.call} to (read with sudo, then delete):\n${pwFiles.join('\n')}`);
  console.log('Sign in to the console with it, choose your own password, then add your partners (links, forwarding) there.\n');
}

main().catch(e => { console.error(`setup: ${(e as Error).message}`); process.exit(1); });
