/**
 * File Name stopfile.ts
 * NA7KR Packet Suite - Common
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
 * Part of : Shared code
 * Purpose : Asks an app on Windows to stop by itself, before force is used.
 *
 * Windows has no stop signal: ending a task ends the program at once, and a radio that the node had keyed stays on
 * transmit. So whoever wants to stop an app first puts a file with the name of its process number in the folder the app
 * was started with (--stop-dir). The app looks for it twice a second.
 *
 * Safety: the folder must be one that only an administrator can write to, because that is the only lock on this door.
 * It is next to the program itself: whoever can write there could replace the program anyway. Never put it in
 * C:\ProgramData, where every user can make files, and never open a port for it.
 *
 * installer/windows/services.ps1 has the same steps for the installed suite.
 */
import fs from 'node:fs';
import path from 'node:path';

/** How long an app gets to end by itself. The node needs up to 11.5 s when its radio does not answer. */
export const STOP_WAIT_S = 15;

/**
 * Call `stop` once when this program is asked to stop. Does nothing without --stop-dir on the command line.
 * A file from before this program started was meant for an earlier one with the same process number.
 */
export function onStopRequest(stop: () => void, argv: string[] = process.argv) {
  const i = argv.indexOf('--stop-dir'), dir = i >= 0 ? argv[i + 1] : undefined;
  if (!dir) return;
  const file = path.join(dir, String(process.pid));
  const t = setInterval(() => {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    // when it started, by the clock of now: the clock may have been set since
    if (!st || st.mtimeMs < Date.now() - process.uptime() * 1000) return;
    clearInterval(t);
    stop();
  }, 500);
  t.unref();
}

/** The folder for a desktop program that also runs as a service: next to the program. */
export const stopDirOf = (exe: string) => path.join(path.dirname(exe), 'stop');

/** PowerShell, run as administrator, that ends the service of a desktop program: ask, wait, take the task away, use force. */
export function removeServiceScript(o: { task: string; mainJs: string; stopDir: string; notPid: number }): string {
  const q = (s: string) => s.replace(/'/g, "''");
  return `
$dir = '${q(o.stopDir)}'
function Get-Running { Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${q(o.mainJs)}*' -and $_.ProcessId -notin ${o.notPid}, $PID } }
$run = @(Get-Running)
$ids = @($run | ForEach-Object { $_.ProcessId })
if (@($run | Where-Object { $_.CommandLine -like '*--stop-dir*' }).Count) {
  try {
    New-Item -ItemType Directory -Force $dir | Out-Null
    foreach ($i in $ids) { Set-Content -Path (Join-Path $dir $i) -Value stop }
    $end = (Get-Date).AddSeconds(${STOP_WAIT_S})
    while ((Get-Date) -lt $end -and (Get-Process -Id $ids -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 250 }
  } catch { }
}
Stop-ScheduledTask -TaskName '${q(o.task)}' -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName '${q(o.task)}' -Confirm:$false
Get-Running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue`;
}
