/**
 * File Name check-comments.js
 * NA7KR Packet Suite - Scripts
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
 * Part of : Scripts – Checks
 * Purpose : Checks that every source file of the suite has the banner and its code is commented.
 *
 * Run before each release: node scripts/check-comments.js [folder or file ...]
 * DigiStation has its own copy, apps/digistation/scripts/check-comments.js, which checks its files.
 * It changes nothing. Exit code 0: all good; 1: something is missing, listed as file:line.
 * 1. The banner: the same words, in the same order, with the file's own name, the part of the suite the folder is,
 *    "Part of" and "Purpose".
 * 2. The comments: one at every class, type and method, and at every function of more than three lines.
 *    Shorter functions without one are counted; "--short" lists them too. They do not fail the check.
 * It can only see that a comment is there. Whether it is right and useful needs a reader.
 */
const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
/** The files that need a banner; JSON, data and pictures cannot hold comments. */
const SOURCE = /\.(ts|js|css|html|sh|ps1|cmd|py|nsi|service)$|^installer\/linux\/(prerm|postrm|postinst)$/;
/** The banner's second line, by folder. The first that fits counts. */
const PARTS = [['apps/fbb-ng/', 'FBB-NG'], ['apps/uronode-ng/', 'URONode-NG'], ['apps/dxcluster-ng/', 'DXCluster-NG'], ['apps/chat-ng/', 'Chat-NG'],
  ['packages/common/', 'Common'], ['packages/setup/', 'Setup'], ['installer/', 'Installer'], ['grafana/', 'Grafana'],
  ['scripts/radio-pc/', 'Radio PC setup'], ['scripts/', 'Scripts']];
/** The banner's fixed lines after the first two, taken from this file so that there is one copy. */
const FIXED = plain(fs.readFileSync(__filename, 'utf8')).slice(2, 17);

/** The first lines of a file without comment marks, so that every kind of file compares alike. */
function plain(text) {
  return text.split(/\r?\n/).slice(0, 40)
    .map(l => l.replace(/^\s*(\/\*\*?|\*\/|\*|#(?!!)|;|rem\b|<!--|-->)?\s?/, '').trim())
    .filter((l, i, all) => l || all.slice(0, i).some(Boolean));
}

/** What is wrong with a file's banner, or null. */
function bannerFault(file, text) {
  const name = path.basename(file), suite = `NA7KR Packet Suite - ${PARTS.find(([dir]) => file.startsWith(dir))?.[1]}`;
  const lines = plain(text), at = lines.findIndex(l => l.startsWith('File Name '));
  if (at < 0) return 'no banner';
  // Only a #! line, the doctype or @echo off may come first.
  if (lines.slice(0, at).some(l => l && !/^(#!|<!doctype |@echo off)/i.test(l))) return 'the banner is not at the top';
  if (lines[at] !== `File Name ${name}`) return `the banner says "${lines[at]}"`;
  if (lines[at + 1] !== suite) return `banner line 2 should be "${suite}"`;
  const wrong = FIXED.findIndex((l, i) => lines[at + 2 + i] !== l);
  if (wrong >= 0) return `banner line ${wrong + 3} should be "${FIXED[wrong]}"`;
  const rest = lines.slice(at + 2 + FIXED.length).filter(Boolean);
  if (!/^Part of : \S/.test(rest[0] ?? '')) return 'no "Part of" line';
  if (!/^Purpose : \S/.test(rest[1] ?? '')) return 'no "Purpose" line';
  return null;
}

/** The declarations of a TypeScript or JavaScript file without a comment, as [line, name]: those that need one, and short functions. */
function uncommented(name, text) {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('.js') ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const line = pos => sf.getLineAndCharacterOfPosition(pos).line, missing = [], short = [];
  let count = 0;
  /** A comment right above, or on the declaration's first line. The banner does not count. */
  const has = node => {
    const start = node.getStart(sf), end = text.indexOf('\n', start);
    const above = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
    return above.some(c => !/File Name|Part of :/.test(text.slice(c.pos, c.end)) && line(start) - line(c.end) <= 1)
      || /\/\/ |\/\* /.test(text.slice(start, end < 0 ? undefined : end));
  };
  /** Counts one declaration; functions and constructors of up to three lines go in the list of short ones. */
  const check = (node, label, fn = label.endsWith('.constructor')) => {
    const small = fn && line(node.end) - line(node.getStart(sf)) < 3;
    if (!small) count++;
    if (!has(node)) (small ? short : missing).push([line(node.getStart(sf)) + 1, label]);
  };
  /** Looks through the file and three levels of functions in it. */
  const visit = (node, depth) => {
    if (ts.isFunctionDeclaration(node) && node.name) check(node, node.name.text, true);
    else if (ts.isClassDeclaration(node)) {
      const own = node.name?.text ?? 'class';
      check(node, own);
      for (const m of node.members) {
        if (ts.isMethodDeclaration(m) || ts.isAccessor(m) || ts.isConstructorDeclaration(m)) check(m, `${own}.${m.name?.getText(sf) ?? 'constructor'}`);
      }
    } else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) check(node, node.name.text);
    else if (ts.isVariableStatement(node)) {
      const f = node.declarationList.declarations.find(d => d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)));
      if (f) check(node, f.name.getText(sf), true);
    }
    if (depth < 3 && (ts.isBlock(node) || ts.isSourceFile(node) || ts.isFunctionDeclaration(node))) ts.forEachChild(node, c => visit(c, depth + 1));
  };
  visit(sf, 0);
  return { count, missing, short };
}

/** Folders or files named on the command line; without any, the whole suite. */
const only = process.argv.slice(2).filter(a => !a.startsWith('--'));
const files = cp.execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...(only.length ? only : ['apps', 'packages', 'installer', 'grafana', 'scripts'])], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter(f => SOURCE.test(f) && !f.startsWith('apps/digistation/') && fs.existsSync(path.join(ROOT, f)));
let banners = 0, bare = 0, small = 0, total = 0;
for (const f of files) {
  const text = fs.readFileSync(path.join(ROOT, f), 'utf8'), fault = bannerFault(f, text);
  if (fault) { banners++; console.log(`BANNER   ${f}:1  ${fault}`); }
  if (!/\.(ts|js)$/.test(f)) continue;
  const r = uncommented(f, text);
  total += r.count; bare += r.missing.length; small += r.short.length;
  for (const [line, name] of r.missing) console.log(`COMMENT  ${f}:${line}  ${name}`);
  if (process.argv.includes('--short')) for (const [line, name] of r.short) console.log(`SHORT    ${f}:${line}  ${name}`);
}
console.log(`${files.length} files: ${banners} banner faults; ${bare} of ${total} declarations without a comment (and ${small} functions of up to three lines)`);
process.exitCode = banners || bare ? 1 : 0;
