# File Name Check-Radio-PC.ps1
# NA7KR Packet Suite - Radio PC setup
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
# Part of : Radio PC
# Purpose : Finds out why the node cannot reach the radio programs. Changes nothing.

# Why can't the packet node (URONode-NG) reach VARA, ARDOP, HRD or the PK-232 on this PC? Run in PowerShell as administrator:
#   powershell -ExecutionPolicy Bypass -File .\Check-Radio-PC.ps1
# It changes nothing; it writes what it finds to Check-Radio-PC.txt next to this script.

$ports = 8300, 8301, 8515, 8516, 7809, 7810, 4532, 8232
$out = Join-Path $PSScriptRoot 'Check-Radio-PC.txt'
& {
  "=== $(Get-Date) on $env:COMPUTERNAME"
  "`n=== Programs listening on the VARA / ARDOP / HRD / rigctld / PK-232 ports ($($ports -join ', '))"
  Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in $ports |
    ForEach-Object { "{0}:{1}  {2}" -f $_.LocalAddress, $_.LocalPort, (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).Path }
  "`n=== HRD relay (netsh portproxy; HRD itself only listens on 127.0.0.1)"
  netsh interface portproxy show v4tov4
  "IP Helper service (needed by the relay): $((Get-Service iphlpsvc -ErrorAction SilentlyContinue).Status)"
  "`n=== Network profile (Public / Private)"
  Get-NetConnectionProfile | ForEach-Object { "{0}: {1}" -f $_.InterfaceAlias, $_.NetworkCategory }
  "`n=== Inbound firewall rules for VARA, ARDOP, HRD or the packet node"
  Get-NetFirewallRule -Direction Inbound -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -match 'VARA|ARDOP|HRD|Ham Radio|Rig Control|rigctld|PK-232|packet node' } | ForEach-Object {
      $app = ($_ | Get-NetFirewallApplicationFilter).Program
      $port = ($_ | Get-NetFirewallPortFilter)
      $addr = ($_ | Get-NetFirewallAddressFilter).RemoteAddress
      "{0} | {1} | enabled={2} | profile={3} | ports={4} {5} | from={6} | program={7}" -f $_.Action, $_.DisplayName, $_.Enabled, $_.Profile, $port.Protocol, ($port.LocalPort -join ','), ($addr -join ','), $app
    }
  "`n=== All enabled inbound BLOCK rules (these win over Allow rules)"
  Get-NetFirewallRule -Direction Inbound -Action Block -Enabled True -ErrorAction SilentlyContinue | ForEach-Object { "{0} | profile={1} | program={2}" -f $_.DisplayName, $_.Profile, ($_ | Get-NetFirewallApplicationFilter).Program }
  "`n=== PK-232 relay task and its log"
  Get-ScheduledTask -TaskName 'PK-232 relay for packet node' -ErrorAction SilentlyContinue | ForEach-Object { "task: {0}" -f $_.State }
  Get-Content C:\pk232\PK232-Relay.log -Tail 10 -ErrorAction SilentlyContinue
  "`n=== ARDOP start-up task and its last log lines"
  Get-ScheduledTask -TaskName 'ARDOP for packet node' -ErrorAction SilentlyContinue | ForEach-Object { "task: {0}" -f $_.State }
  Get-ChildItem C:\ardop\logs -Filter 'ARDOPDebug*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1 | ForEach-Object { Get-Content $_.FullName -Tail 15 }
} *>&1 | Out-File -FilePath $out -Encoding utf8
Write-Host "Written to $out"
