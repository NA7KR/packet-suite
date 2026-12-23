# File Name install-windows-task.ps1
# NA7KR Packet Suite - URONode-NG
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
# Part of : Installing
# Purpose : Runs the node all the time on Windows, without the desktop app.
#
# Runs URONode-NG all the time on Windows: a scheduled task that starts at boot
# (before anyone logs in) and restarts it if it stops with an error or a restart request.
# Run from an elevated PowerShell in the uronode-ng folder:
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows-task.ps1 -DataDir C:\URONode-NG
param(
  [string]$DataDir = "$env:ProgramData\URONode-NG",
  [string]$TaskName = 'URONode-NG'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
if (-not (Test-Path "$root\dist\main.js")) { throw "Build first: npm ci; npm run build" }
New-Item -ItemType Directory -Force $DataDir | Out-Null

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$root\dist\main.js`" --data `"$DataDir`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "Installed and started '$TaskName'. Data and logs: $DataDir"
Write-Host "First run writes the sysop password to $DataDir\INITIAL-SYSOP-PASSWORD.txt"
Write-Host "Web console: http://localhost:8076/   telnet: port 3694"
Write-Host "Allow telnet in from other computers:  New-NetFirewallRule -DisplayName 'URONode-NG telnet' -Direction Inbound -Protocol TCP -LocalPort 3694 -Action Allow"
Write-Host "AXUDP links from other nodes:          New-NetFirewallRule -DisplayName 'URONode-NG AXUDP' -Direction Inbound -Protocol UDP -LocalPort 10093 -Action Allow"
