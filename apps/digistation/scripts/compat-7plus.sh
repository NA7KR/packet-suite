#!/bin/bash
# File Name compat-7plus.sh
# DigiStation
# Copyright (c) 2026 NA7KR
#
# This program is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# This program is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with this program.  If not, see <https://www.gnu.org/licenses/>.
#
# Part of : Scripts – Tests in the real app
# Purpose : Compares our 7PLUS repair files with the original program.
#
# Cross-check our .err/.cor handling against the original 7PLUS 2.25.
#   scripts/compat-7plus.sh /path/to/7plus
# Needs `npm run build` first (uses dist/main/*.js).
set -e
export LC_ALL=C
REF=$(realpath "${1:?path to original 7plus binary}")
APP=${APP:-$(cd "$(dirname "$0")/.." && pwd)}
W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT
mkdir -p "$W/src" "$W/rx" "$W/store"
cd "$W/src"
node -e 'const b=Buffer.alloc(25000);for(let i=0;i<b.length;i++)b[i]=(i*73+(i>>5))&255;require("fs").writeFileSync("Repair Me.bin",b)'
touch -d '2026-11-17 10:30:00' "Repair Me.bin"

# 1. original encodes in 60-line parts
"$REF" "Repair Me.bin" -s 60 -y >/dev/null
ls repair_m.p0* >/dev/null
cp repair_m.p0* ../rx/

# 2. damage three code lines of part 2 (file lines 4, 11, 41 = code lines 2, 9, 39)
cd ../rx
awk 'NR==4{print substr($0,1,30);next} NR==11{print "junk";next} NR==41{$0="Z" substr($0,2)} {print}' repair_m.p02 > x && mv x repair_m.p02

# 3. original decodes: fails and writes repair_m.err
"$REF" repair_m -y >/dev/null || true
test -f repair_m.err

# 4. ours, on the same damaged parts
node - "$APP" "$W" <<'JS'
const [app, w] = process.argv.slice(2);
const fs = require('fs'), path = require('path');
const { SevenPlusStore } = require(app + '/dist/main/collector.js');
const sp = require(app + '/dist/main/sevenplus.js');
const store = new SevenPlusStore(() => w + '/store/in', () => w + '/store/dl');
for (const f of fs.readdirSync(w + '/rx').filter(f => /\.p0\d$/.test(f))) store.addPartText(fs.readFileSync(w + '/rx/' + f, 'latin1'));
const t = store.list()[0];
const ours = fs.readFileSync(t.errPath, 'latin1');
const theirs = fs.readFileSync(w + '/rx/repair_m.err', 'latin1');
if (ours !== theirs) { console.log('ERR DIFFERS\n--- original\n' + theirs + '--- ours\n' + ours); process.exit(1); }
console.log('OK  .err identical to the original 7PLUS');
// our .cor, made from the original's .err
fs.writeFileSync(w + '/ours.cor', sp.makeCorrection(sp.parseErrReport(theirs), fs.readFileSync(w + '/src/Repair Me.bin')), 'latin1');
JS

# 5. original makes a .cor from its .err; we apply it
cp repair_m.err ../src/ && (cd ../src && "$REF" repair_m.err ./ -y >/dev/null) && test -f ../src/repair_m.cor
node - "$APP" "$W" <<'JS'
const [app, w] = process.argv.slice(2);
const fs = require('fs');
const { SevenPlusStore } = require(app + '/dist/main/collector.js');
const store = new SevenPlusStore(() => w + '/store/in', () => w + '/store/dl');
for (const f of fs.readdirSync(w + '/rx').filter(f => /\.p0\d$/.test(f))) store.addPartText(fs.readFileSync(w + '/rx/' + f, 'latin1'));
const t = store.addCorrectionText(fs.readFileSync(w + '/src/repair_m.cor', 'latin1'));
if (t.state !== 'decoded' || !fs.readFileSync(t.savedPath).equals(fs.readFileSync(w + '/src/Repair Me.bin'))) { console.log('FAIL applying original .cor:', t.state, t.message); process.exit(1); }
console.log('OK  original .cor repairs the file in our app');
JS

# 6. original applies OUR .cor. (Our .cor is byte-identical to the one the
#    original makes in step 5.) -f: a 64-bit build of 7PLUS 2.25 garbles the
#    file timestamp (its code assumes 32-bit long) and then refuses even its
#    own .cor over a "timestamp differs" warning.
cmp ../ours.cor ../src/repair_m.cor && echo "OK  our .cor is byte-identical to the original's"
cp ../ours.cor repair_m.cor
"$REF" repair_m -y -f >/dev/null || true
if cmp -s "Repair Me.bin" "../src/Repair Me.bin"; then echo "OK  our .cor repairs the file in the original 7PLUS"; else echo "FAIL original 7PLUS did not accept our .cor"; ls; exit 1; fi
