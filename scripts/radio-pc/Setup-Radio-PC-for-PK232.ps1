# File Name Setup-Radio-PC-for-PK232.ps1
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
# Purpose : Passes a PK-232 on its COM port to the node.

# Let the packet node (URONode-NG) use a PK-232MBX on this PC's serial port (a USB-serial adapter is fine)
# for Pactor I, and nobody else.
#
# The node is on another computer, so this puts a small relay on this PC: the node connects to TCP port 8232
# here and the relay passes everything to and from the PK-232's COM port. It runs as a Windows task at start-up
# (no logon needed) and opens the COM port only while the node is connected, so a terminal program can still
# use the PK-232 when the node isn't.
#
# The PK-232 keys the radio itself: its radio cable goes to the FTDX10's rear DATA jack (audio and PTT).
#
# Run in PowerShell AS ADMINISTRATOR (right-click PowerShell, Run as administrator):
#   powershell -ExecutionPolicy Bypass -File .\Setup-Radio-PC-for-PK232.ps1 -NodeIP 192.168.10.237 -Com COM4
# -Com is the USB-serial adapter's port: run the script without -Com to list them.
# -Baud is the PK-232's serial speed (default 9600; the node turns AUTOBAUD off so it stays there).
#
# To undo:
#   Unregister-ScheduledTask -TaskName "PK-232 relay for packet node" -Confirm:$false
#   Remove-NetFirewallRule -DisplayName "PK-232 relay from packet node*"
#   Remove-Item -Recurse C:\pk232

param(
  [Parameter(Mandatory = $true)] [string] $NodeIP,
  [string] $Com = '',
  [int] $Baud = 9600,
  [int] $Port = 8232,
  [string] $Folder = 'C:\pk232'
)
$ErrorActionPreference = 'Stop'

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Run this in PowerShell as administrator (right-click, Run as administrator). Nothing was changed.' -ForegroundColor Red; exit 1
}

# the serial ports on this PC, with what Windows calls them
$ports = Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\(COM\d+\)' } |
  ForEach-Object { [pscustomobject]@{ Com = ([regex]::Match($_.Name, 'COM\d+')).Value; Name = $_.Name } } | Sort-Object Com
if (-not $Com) {
  Write-Host 'Serial ports on this PC (the USB-serial adapter is usually "USB Serial Port", "Prolific" or "CH340"):' -ForegroundColor Green
  $ports | ForEach-Object { '  {0}  {1}' -f $_.Com, $_.Name }
  Write-Host "`nRun again with -Com and the PK-232's port, e.g. -Com COM4." -ForegroundColor Yellow
  exit 0
}
if (-not $ports) {
  Write-Host 'Windows shows no serial ports: is the USB-serial adapter plugged in, with its driver installed? Going on anyway.' -ForegroundColor Yellow
} elseif (-not ($ports.Com -contains $Com.ToUpper())) {
  Write-Host "$Com is not a serial port on this PC. These are:" -ForegroundColor Red
  $ports | ForEach-Object { '  {0}  {1}' -f $_.Com, $_.Name }
  exit 1
}

# 1. the relay itself
New-Item -ItemType Directory -Force $Folder | Out-Null
$relay = Join-Path $Folder 'PK232-Relay.ps1'
@'
# TCP <-> serial relay for the PK-232 (written by Setup-Radio-PC-for-PK232.ps1). One client at a time, only from the node.
param([string]$Com, [int]$Baud, [int]$Port, [string]$NodeIP)
$log = Join-Path $PSScriptRoot 'PK232-Relay.log'
function Write-RelayLog($m) {
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 1MB) { Move-Item $log "$log.1" -Force }
  "$(Get-Date -Format s) $m" | Add-Content $log
}
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Any, $Port)
$listener.Start()
Write-RelayLog "listening on TCP $Port for $NodeIP; PK-232 on $Com at $Baud"
while ($true) {
  $client = $listener.AcceptTcpClient()
  $from = $client.Client.RemoteEndPoint.Address.ToString()
  if ($NodeIP -and $from -ne $NodeIP) { Write-RelayLog "refused $from"; $client.Close(); continue }
  Write-RelayLog "node connected from $from"
  $sp = New-Object IO.Ports.SerialPort $Com, $Baud, ([IO.Ports.Parity]::None), 8, ([IO.Ports.StopBits]::One)
  $sp.Handshake = [IO.Ports.Handshake]::None
  $sp.DtrEnable = $true; $sp.RtsEnable = $true
  try {
    $sp.Open()
    $net = $client.GetStream()
    $up = $sp.BaseStream.CopyToAsync($net)
    $down = $net.CopyToAsync($sp.BaseStream)
    [Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($up, $down)) | Out-Null
  } catch { Write-RelayLog "error: $($_.Exception.Message)" }
  finally {
    try { $sp.Close() } catch {}
    $client.Close()
    Write-RelayLog 'node disconnected'
  }
}
'@ | Set-Content -Path $relay -Encoding UTF8

# 2. firewall: only the node, on any network profile
$rule = "PK-232 relay from packet node ($Port)"
Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $Port -RemoteAddress $NodeIP -Profile Any -Action Allow | Out-Null

# 3. run it at start-up as a background task (serial ports need no logged-in user)
$name = 'PK-232 relay for packet node'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arg = "-NoProfile -ExecutionPolicy Bypass -File `"$relay`" -Com $Com -Baud $Baud -Port $Port -NodeIP $NodeIP"
Register-ScheduledTask -TaskName $name -Force `
  -Action (New-ScheduledTaskAction -Execute $ps -Argument $arg -WorkingDirectory $Folder) `
  -Trigger (New-ScheduledTaskTrigger -AtStartup) `
  -Principal (New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest) `
  -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries) | Out-Null
Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName $name
Start-Sleep 3

# 4. show the result
Write-Host 'Listening:' -ForegroundColor Green
$up = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
$up | ForEach-Object { '  {0}:{1}' -f $_.LocalAddress, $_.LocalPort }
Write-Host 'Firewall rule:' -ForegroundColor Green
Get-NetFirewallRule -DisplayName $rule | ForEach-Object { '  {0} ({1})' -f $_.DisplayName, $_.Profile }
if ($up) {
  Write-Host "`nDone: the node at $NodeIP reaches the PK-232 on $Com ($Baud baud) through TCP port $Port." -ForegroundColor Green
  Write-Host "In the node's web console: Ports -> + Pactor (PK-232) port, host = this PC, port $Port. Relay log: $Folder\PK232-Relay.log"
} else {
  Write-Host "`nThe relay is not listening on $Port. Look at $Folder\PK232-Relay.log and Task Scheduler ($name)." -ForegroundColor Red
}
