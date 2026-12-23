/**
 * File Name admin.js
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
 * Part of : Introduction server – Remote access
 * Purpose : Shows and changes that list.
 *
 * The list of stations: node admin.js list | waiting | approve CALL | remove CALL. The server sees a change within 3 seconds.
 */
const path = require('path');
const { Stations } = require('./stations.js');

const [what, call = ''] = process.argv.slice(2), C = call.toUpperCase();
const s = new Stations(path.join(process.env.STATE_DIRECTORY ?? '/var/lib/digistation-remote', 'stations.json'));
const show = only => { const l = Object.entries(s.all).filter(([, x]) => !only || x.state === only); for (const [c, x] of l) console.log(`${c.padEnd(10)} ${x.state.padEnd(8)} since ${x.since.slice(0, 16)}`); if (!l.length) console.log('none'); };
if (what === 'list') show();
else if (what === 'waiting') show('waiting');
else if ((what === 'approve' || what === 'remove') && s[what](C)) console.log(`${C}: ${what === 'approve' ? 'approved' : 'removed'}`);
else { console.error(what === 'approve' || what === 'remove' ? `${C || 'No callsign'}: not on the list` : 'node admin.js list | waiting | approve CALL | remove CALL'); process.exit(1); }
