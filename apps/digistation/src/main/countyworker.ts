/**
 * File Name countyworker.ts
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
 * Part of : Main process – Logging and reporting
 * Purpose : Makes the county list in a thread of its own.
 *
 * Makes the county list in a thread of its own: reading the FCC's 460 MB of text must not hold up audio and radio.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { buildCountyList } from './county';

const { file, agent } = workerData as { file: string; agent: string };
let last = -1;
buildCountyList(file, pct => { if (pct !== last) { last = pct; parentPort!.postMessage({ pct }); } }, agent)
  .then(calls => parentPort!.postMessage({ calls }), (e: Error) => {
    const why = (e.cause as Error | undefined)?.message;
    parentPort!.postMessage({ error: why ? `${e.message}: ${why}` : e.message });
  });
