# File Name Setup-Radio-PC-for-Mercury.ps1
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
# Purpose : Installs Mercury for the node.

# Put Mercury (Rhizomatica's free HF modem, https://github.com/Rhizomatica/mercury) on this PC for the packet
# node (URONode-NG), next to VARA HF and ARDOP on the same radio.
#
# Mercury talks to programs exactly like VARA (same commands), so the node uses an ordinary VARA port with
# "VARA program" = Mercury. On the air it only talks to other Mercury stations (1.9.25 and newer).
#
# What it does:
#   1. downloads Mercury 1.9.26 for Windows from GitHub to C:\mercury
#   2. starts it at your logon (Windows gives programs started without a logged-in user no sound) on the radio's
#      sound card (the FTDX10's is "USB Audio CODEC"), on TCP 8400/8401 so it doesn't clash with VARA's 8300
#   3. lets only the node's address in on 8400 and 8401
#   4. starts it now and shows which sound devices it found
# Who keys the radio: by default Mercury says PTT ON / OFF and the node keys the radio through HRD (port 7810) or
# rigctld, as for VARA HF. Without HRD, Mercury can key it itself:
#   -HamlibModel 1042 -PttDevice COM5      Hamlib CAT (1042 = Yaesu FTDX10; close HRD first, one program per COM port)
#   -PttDevice COM6 -SerialPtt             RTS on a serial port (DigiRig and similar)
#
# Run in PowerShell AS ADMINISTRATOR (right-click PowerShell, Run as administrator), logged in as yourself:
#   powershell -ExecutionPolicy Bypass -File .\Setup-Radio-PC-for-Mercury.ps1 -NodeIP 192.168.10.237
#
# To undo:
#   Unregister-ScheduledTask -TaskName "Mercury for packet node" -Confirm:$false
#   Remove-NetFirewallRule -DisplayName "Mercury from packet node*"
#   Stop-Process -Name mercury; Remove-Item -Recurse C:\mercury

param(
  [Parameter(Mandatory = $true)] [string] $NodeIP,
  [string] $Audio = 'USB Audio CODEC',
  [int] $Port = 8400,
  [string] $Folder = 'C:\mercury',
  [string] $Version = '1.9.26',
  [string] $Zip = 'mercury-1.9.26-w64-834d91bb.zip',
  [int] $HamlibModel = 0,
  [string] $PttDevice = '',
  [switch] $SerialPtt
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Run this in PowerShell as administrator (right-click, Run as administrator). Nothing was changed.' -ForegroundColor Red; exit 1
}

# 1. Mercury
New-Item -ItemType Directory -Force $Folder, "$Folder\logs" | Out-Null
$exe = Get-ChildItem $Folder -Recurse -Filter mercury.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
if (-not $exe) {
  $url = "https://github.com/Rhizomatica/mercury/releases/download/v$Version/$Zip"
  Write-Host "Downloading $url"
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $z = Join-Path $Folder $Zip
  Invoke-WebRequest $url -OutFile $z -UseBasicParsing
  Expand-Archive $z (Join-Path $Folder 'app') -Force
  Remove-Item $z
  $exe = Get-ChildItem $Folder -Recurse -Filter mercury.exe | Select-Object -First 1 -ExpandProperty FullName
  Get-ChildItem (Split-Path $exe) -Recurse | Unblock-File
}

# the sound devices, by name: Mercury wants their ids
$list = & cmd /c "`"$exe`" -z 2>&1"
$section = ''; $cap = $null; $play = $null; $seen = @()
foreach ($l in $list) {
  if ($l -match '^playback devices') { $section = 'play'; continue }
  if ($l -match '^capture devices') { $section = 'cap'; continue }
  if ($l -match "name: '([^']*)'\s+id: '([^']*)'") {
    $seen += "  $section  $($Matches[1])"
    if ($Matches[1] -like "*$Audio*") { if ($section -eq 'cap' -and -not $cap) { $cap = $Matches[2] } elseif ($section -eq 'play' -and -not $play) { $play = $Matches[2] } }
  }
}
Write-Host "Sound devices Mercury sees (it uses the ones whose name contains `"$Audio`"):" -ForegroundColor Green
$seen | ForEach-Object { $_ }
if (-not $cap -or -not $play) {
  Write-Host "`nNo capture and playback device with `"$Audio`" in the name. Run again with -Audio and part of the right name. Nothing else was changed." -ForegroundColor Red
  exit 1
}

# 2. firewall: only the node, on any network profile. Naming mercury.exe stops Windows asking about it; if it asked
# before and nobody answered, Windows added Block rules for it (they beat any Allow rule): remove those.
Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule |
  Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule
$rule = "Mercury from packet node ($Port/$($Port + 1))"
Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $rule -Direction Inbound -Program $exe -Protocol TCP -LocalPort $Port, ($Port + 1) -RemoteAddress $NodeIP -Profile Any -Action Allow | Out-Null

# 3. start at logon, in your own session
$args_ = "-p $Port -b $($Port + 50) -i `"$cap`" -o `"$play`" -L `"$Folder\logs\mercury.log`""
if ($HamlibModel -and $PttDevice) { $args_ += " -P hamlib -R $HamlibModel -A $PttDevice" }
elseif ($SerialPtt -and $PttDevice) { $args_ += " -P serial -A $PttDevice" }
$name = 'Mercury for packet node'
Register-ScheduledTask -TaskName $name -Force `
  -Action (New-ScheduledTaskAction -Execute $exe -Argument $args_ -WorkingDirectory (Split-Path $exe)) `
  -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $me.Name) `
  -Principal (New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive) `
  -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries) | Out-Null

# 4. start it now
Get-Process mercury -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 1
Start-ScheduledTask -TaskName $name
Start-Sleep 6
Write-Host 'Listening:' -ForegroundColor Green
$up = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in $Port, ($Port + 1)
$up | ForEach-Object { '  {0}:{1}' -f $_.LocalAddress, $_.LocalPort }
Write-Host 'Firewall rule:' -ForegroundColor Green
Get-NetFirewallRule -DisplayName $rule | ForEach-Object { '  {0} ({1})' -f $_.DisplayName, $_.Profile }
if (@($up).Count -ge 2) {
  Write-Host "`nDone: Mercury runs on $Port/$($Port + 1) for the node at $NodeIP, and starts at each logon." -ForegroundColor Green
  if ($HamlibModel -or $SerialPtt) { Write-Host 'Mercury keys the radio itself: set the node port''s "Who keys the radio" to none.' }
  else { Write-Host 'Mercury does not key the radio: set the node port''s "Who keys the radio" to HRD (port 7810) or rigctld (4532).' }
  Write-Host "Node: Ports -> + VARA port, VARA program = Mercury, host = this PC, command port $Port."
} else {
  Write-Host "`nMercury is not listening. Look at $Folder\logs\mercury.log." -ForegroundColor Red
}
