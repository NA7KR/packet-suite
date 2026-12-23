/**
 * File Name scanworker.ts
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
 * Part of : Main process – Mode scanner
 * Purpose : Runs the scanner in a process of its own.
 *
 * The mode scanner's own process (Electron's utilityProcess, started by main.ts): a scan takes up to about a
 * second of CPU, which must not hold up the app's audio and radio. It gets 6 s of audio and answers with what
 * scanAudio found.
 */
import { scanAudio } from './scanner';

/** The line to the main process. */
interface Port { on(ev: 'message', fn: (e: { data: { id: number; x: Float32Array; endMs?: number } }) => void): void; postMessage(m: unknown): void }
const port = (process as unknown as { parentPort: Port }).parentPort;
port.on('message', ({ data }) => {
  let found: ReturnType<typeof scanAudio> = [];
  try { found = scanAudio(data.x, data.endMs); } catch { /* nothing, this time */ }
  port.postMessage({ id: data.id, found });
});
