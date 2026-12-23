# File Name Setup-Radio-PC-for-Direwolf.ps1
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
# Purpose : Installs Direwolf for the node, for packet with a sound card.

# Put Direwolf (free sound-card packet modem, a "software TNC") on this PC for the packet node (URONode-NG), so a
# radio with a USB sound card (FT-991/991A, FTDX10, IC-7300 ...) or a SignaLink can do AX.25 packet without a TNC.
#
# What it does:
#   1. puts Direwolf in C:\direwolf: from the zip next to this script if it is there
#      (direwolf-1.8.1-a231971_x86_64.zip, or give -ZipPath), else downloads it from GitHub (github.com/wb2osz/direwolf)
#   2. writes direwolf.conf: the radio's sound card, the modem (1200 bd VHF/UHF FM, 300 bd HF, or 9600 bd),
#      PTT by RTS on the radio's COM port, KISS TCP on 8001 and AGW on 8000
#   3. starts it at your logon, in your own session (Windows gives programs started without a logged-in user no sound),
#      in its own window, where you can watch what it hears and sends (closing the window stops it)
#   4. lets only the node's address (and any others you list) in on 8001/8000: Direwolf has no password and keys the radio
#   5. starts it now and shows the sound devices it found
# The node then gets a KISS-over-TCP port: host = this PC, port 8001.
# DigiStation on another PC can use the same Direwolf: AGW, host = this PC, port 8000 (list its address in -NodeIP).
#
# FT-991 / FT-991A (one USB cable: sound card "USB Audio CODEC" plus two COM ports):
#   menu DATA PORT SELECT = USB, DATA PTT SELECT = RTS; receive level: the radio's DATA OUT LEVEL and the
#   Windows recording level; transmit level: the Windows playback level, so the ALC barely moves;
#   mode DATA-FM on 2 m (1200 bd), DATA-USB on HF (300 bd). PTT is RTS on the "Standard" COM port
#   (the "Enhanced" one is CAT, for HRD / WSJT-X). Run without -PttCom to list the COM ports.
#
# Run in PowerShell AS ADMINISTRATOR (right-click PowerShell, Run as administrator), logged in as yourself:
#   powershell -ExecutionPolicy Bypass -File .\Setup-Radio-PC-for-Direwolf.ps1 -NodeIP 192.168.10.237 -PttCom COM7
# HF 300 bd:                 ... -Baud 300
# Two radios with the same sound card name: rename them under Windows Sound settings (e.g. FT991 and FTDX10)
#   and give the name with -Audio FT991 (Direwolf uses the first device whose name contains it).
# VOX or a SignaLink: -PttCom none
#
# To undo:
#   Unregister-ScheduledTask -TaskName "Direwolf for packet node" -Confirm:$false
#   Remove-NetFirewallRule -DisplayName "Direwolf from packet node*"
#   Stop-Process -Name direwolf; Remove-Item -Recurse C:\direwolf

param(
  [Parameter(Mandatory = $true)] [string] $NodeIP,
  [string] $PttCom = '',
  [ValidateSet(300, 1200, 9600)] [int] $Baud = 1200,
  [string] $Audio = 'USB Audio CODEC',
  [string] $MyCall = 'NA7KR-3',
  [int] $KissPort = 8001,
  [int] $AgwPort = 8000,
  [string] $Folder = 'C:\direwolf',
  [string] $Version = '1.8.1',
  [string] $Zip = 'direwolf-1.8.1-a231971_x86_64.zip',
  [string] $ZipPath = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Run this in PowerShell as administrator (right-click, Run as administrator). Nothing was changed.' -ForegroundColor Red; exit 1
}

# the COM ports, for PTT
$ports = Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\(COM\d+\)' } |
  ForEach-Object { [pscustomobject]@{ Com = ([regex]::Match($_.Name, 'COM\d+')).Value; Name = $_.Name } } | Sort-Object Com
if (-not $PttCom) {
  Write-Host 'COM ports on this PC (an FT-991 shows two "Silicon Labs Dual CP2105" ports: PTT is the Standard one):' -ForegroundColor Green
  $ports | ForEach-Object { '  {0}  {1}' -f $_.Com, $_.Name }
  Write-Host "`nRun again with -PttCom and that port, e.g. -PttCom COM7, or -PttCom none for VOX / a SignaLink." -ForegroundColor Yellow
  exit 0
}
$ptt = $PttCom.ToUpper()
if ($ptt -ne 'NONE' -and -not ($ports.Com -contains $ptt)) {
  Write-Host "$PttCom is not a COM port on this PC. These are:" -ForegroundColor Red
  $ports | ForEach-Object { '  {0}  {1}' -f $_.Com, $_.Name }
  exit 1
}

# 1. Direwolf
New-Item -ItemType Directory -Force $Folder | Out-Null
$exe = Join-Path $Folder 'direwolf.exe'
if (-not (Test-Path $exe)) {
  if (-not $ZipPath -and $PSScriptRoot) { $ZipPath = Join-Path $PSScriptRoot $Zip }
  $tmp = Join-Path $env:TEMP $Zip
  if ($ZipPath -and (Test-Path $ZipPath)) {
    Write-Host "Using $ZipPath"
    Copy-Item $ZipPath $tmp -Force
  } else {
    $url = "https://github.com/wb2osz/direwolf/releases/download/$Version/$Zip"
    Write-Host "Downloading $url"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest $url -OutFile $tmp -UseBasicParsing
  }
  $x = Join-Path $env:TEMP "direwolf-$Version"
  if (Test-Path $x) { Remove-Item -Recurse -Force $x }
  Expand-Archive $tmp -DestinationPath $x
  $found = Get-ChildItem $x -Recurse -Filter 'direwolf.exe' | Select-Object -First 1
  if (-not $found) { Write-Host "No direwolf.exe in $Zip." -ForegroundColor Red; exit 1 }
  Copy-Item (Join-Path $found.DirectoryName '*') $Folder -Recurse -Force
  Remove-Item -Recurse -Force $x, $tmp
  Get-ChildItem $Folder -Recurse -File | Unblock-File
}

# 2. direwolf.conf (the old one is kept as direwolf.conf.bak)
$conf = Join-Path $Folder 'direwolf.conf'
if (Test-Path $conf) { Copy-Item $conf "$conf.bak" -Force }
$lines = @(
  '# Written by Setup-Radio-PC-for-Direwolf.ps1: run the script again to change it.',
  "ADEVICE `"$Audio`" `"$Audio`"",
  'ACHANNELS 1',
  'CHANNEL 0',
  "MYCALL $MyCall",
  "MODEM $Baud"
)
if ($ptt -ne 'NONE') { $lines += "PTT $ptt RTS" }
$lines += @(
  '# 300 ms key-up before data, 100 ms after; the node sets its own when it connects (KISS)',
  'TXDELAY 30',
  'TXTAIL 10',
  "AGWPORT $AgwPort",
  "KISSPORT $KissPort"
)
$lines | Set-Content -Path $conf -Encoding ASCII

# 3. firewall: only the node (and the others listed), on any network profile.
# The rule names direwolf.exe, so Windows doesn't ask about it. If it asked before and nobody answered, Windows
# added Block rules for direwolf.exe, and a Block rule beats any Allow rule: remove those.
Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule |
  Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | ForEach-Object {
    Write-Host "Removing Windows' block rule for direwolf.exe ($($_.DisplayName), $($_.Profile))" -ForegroundColor Yellow
    $_ | Remove-NetFirewallRule
  }
$allow = $NodeIP -split '[,; ]+' | Where-Object { $_ }
$rule = "Direwolf from packet node ($KissPort/$AgwPort)"
Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $rule -Direction Inbound -Program $exe -Protocol TCP -LocalPort $KissPort, $AgwPort -RemoteAddress $allow -Profile Any -Action Allow | Out-Null

# 4. start at logon, in your own session, in its own window (its output can't go to a file: Direwolf holds it back)
$name = 'Direwolf for packet node'
$action = New-ScheduledTaskAction -Execute $exe -Argument "-c `"$conf`" -t 0" -WorkingDirectory $Folder
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $me.Name
$principal = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

# 5. start it now and show what it found
Get-Process direwolf -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 1
Start-ScheduledTask -TaskName $name
Start-Sleep 6
Write-Host "`nSound devices whose name contains `"$Audio`" (Direwolf takes the first of each kind):" -ForegroundColor Green
$ends = Get-PnpDevice -Class AudioEndpoint -PresentOnly -ErrorAction SilentlyContinue | Where-Object FriendlyName -like "*$Audio*"
if ($ends) { $ends | ForEach-Object { '  ' + $_.FriendlyName } }
else {
  Write-Host "  none. These are the sound devices:" -ForegroundColor Red
  Get-PnpDevice -Class AudioEndpoint -PresentOnly -ErrorAction SilentlyContinue | ForEach-Object { '  ' + $_.FriendlyName }
}
Write-Host 'Listening:' -ForegroundColor Green
$up = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in $KissPort, $AgwPort
$up | ForEach-Object { '  {0}:{1}' -f $_.LocalAddress, $_.LocalPort }
Write-Host 'Firewall rule:' -ForegroundColor Green
Get-NetFirewallRule -DisplayName $rule | ForEach-Object { '  {0} ({1}) from {2}' -f $_.DisplayName, $_.Profile, ($allow -join ', ') }

if (@($up | Where-Object LocalPort -eq $KissPort).Count -ge 1) {
  Write-Host "`nDone: Direwolf runs $Baud bd on `"$Audio`"$(if ($ptt -ne 'NONE') { ", PTT RTS on $ptt" } else { ', no PTT (VOX)' }), and starts at each logon." -ForegroundColor Green
  Write-Host "In the node's web console: Ports -> + KISS over TCP, host = this PC, port $KissPort$(if ($Baud -eq 1200) { ', paclen 128, maxframe 2' })."
  Write-Host "Levels: receive so Direwolf's 'audio level' reads about 50 on a strong signal (the radio's DATA OUT LEVEL, then the Windows recording level);"
  Write-Host "transmit with the Windows playback level for the radio's sound card, so the ALC barely moves."
} else {
  Write-Host "`nDirewolf is not listening on $KissPort. Look at its window (it says which sound device failed) and use -Audio with part of the right name." -ForegroundColor Red
}
