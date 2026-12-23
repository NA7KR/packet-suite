# File Name Setup-Radio-PC-for-ARDOP.ps1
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
# Purpose : Installs ARDOP for the node.

# Put ARDOP (ardopcf, free) on this PC for the packet node (URONode-NG), next to VARA HF on the same radio.
#
# What it does:
#   1. downloads ardopcf 1.0.4.1.3 from GitHub (github.com/pflarue/ardop) to C:\ardop
#   2. starts it at your logon with the radio's sound card (the FTDX10's is "USB Audio CODEC"),
#      command port 8515, data port 8516, and its level page on http://localhost:8514
#   3. lets only the node's address in on 8515 and 8516 (ardopcf has no password and keys the radio)
#   4. starts it now and shows which sound devices it found
# Who keys the radio:
#   - With HRD (or Hamlib rigctld) running, they own the radio's COM port, so ardopcf leaves keying to the node,
#     which keys through HRD / rigctld (Setup-Radio-PC-for-node.ps1), as for VARA HF. This is the default.
#   - Without HRD, ardopcf can key the radio itself:
#       -CatCom COM5:38400   CAT on that port; sends -KeyHex / -UnkeyHex (default TX1; / TX0;, Yaesu FTDX10 and
#                            other newer Yaesu; Kenwood / Elecraft: -KeyHex 54583B -UnkeyHex 52583B = TX; RX;)
#       -PttCom COM6         RTS on that port (a simple PTT interface)
#     Then set the node's ARDOP port to "ardopcf itself". VOX or a SignaLink needs neither.
#
# Run in PowerShell AS ADMINISTRATOR (right-click PowerShell, Run as administrator), logged in as yourself:
#   powershell -ExecutionPolicy Bypass -File .\Setup-Radio-PC-for-ARDOP.ps1 -NodeIP 192.168.10.237
# Without HRD, ardopcf keying an FTDX10 over CAT (its "Enhanced COM Port", CAT RATE set on the radio):
#   ... -NodeIP 192.168.10.237 -CatCom COM5:38400
# Another sound card (part of its name, as Windows shows it under Sound):
#   ... -NodeIP 192.168.10.237 -Audio "USB PnP Sound Device"
#
# To undo:
#   Unregister-ScheduledTask -TaskName "ARDOP for packet node" -Confirm:$false
#   Remove-NetFirewallRule -DisplayName "ARDOP from packet node*"
#   Stop-Process -Name ardopcf; Remove-Item -Recurse C:\ardop

param(
  [Parameter(Mandatory = $true)] [string] $NodeIP,
  [string] $Audio = 'USB Audio CODEC',
  [int] $Port = 8515,
  [string] $Folder = 'C:\ardop',
  [string] $Version = '1.0.4.1.3',
  [string] $CatCom = '',
  [string] $KeyHex = '5458313B',
  [string] $UnkeyHex = '5458303B',
  [string] $PttCom = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Run this in PowerShell as administrator (right-click, Run as administrator). Nothing was changed.' -ForegroundColor Red; exit 1
}

# 1. ardopcf
New-Item -ItemType Directory -Force $Folder, "$Folder\logs" | Out-Null
$exe = Join-Path $Folder 'ardopcf.exe'
if (-not (Test-Path $exe)) {
  $url = "https://github.com/pflarue/ardop/releases/download/$Version/ardopcf_amd64_Windows_64.exe"
  Write-Host "Downloading $url"
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest $url -OutFile $exe -UseBasicParsing
  Unblock-File $exe
}

# 2. firewall: only the node, on any network profile (this PC's network is "Public").
# The rule names ardopcf.exe, so Windows doesn't ask about it. If it asked before and nobody answered, Windows
# added Block rules for ardopcf.exe, and a Block rule beats any Allow rule: remove those.
Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule |
  Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | ForEach-Object {
    Write-Host "Removing Windows' block rule for ardopcf.exe ($($_.DisplayName), $($_.Profile))" -ForegroundColor Yellow
    $_ | Remove-NetFirewallRule
  }
$rule = "ARDOP from packet node ($Port/$($Port + 1))"
Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $rule -Direction Inbound -Program $exe -Protocol TCP -LocalPort $Port, ($Port + 1) -RemoteAddress $NodeIP -Profile Any -Action Allow | Out-Null

# 3. start at logon, in your own session (Windows gives programs started without a logged-in user no sound)
$name = 'ARDOP for packet node'
$args_ = "$Port `"$Audio`" `"$Audio`" -l $Folder\logs -G $($Port - 1)"
if ($CatCom) { $args_ += " -c $CatCom -k $KeyHex -u $UnkeyHex" }
if ($PttCom) { $args_ += " -p $PttCom" }
$action = New-ScheduledTaskAction -Execute $exe -Argument $args_ -WorkingDirectory $Folder
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $me.Name
$principal = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

# 4. start it now and show what it found
Get-Process ardopcf -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 1
Start-ScheduledTask -TaskName $name
Start-Sleep 5
$log = Get-ChildItem "$Folder\logs" -Filter 'ARDOPDebug*.log' | Sort-Object LastWriteTime | Select-Object -Last 1
Write-Host "`nSound devices ardopcf sees (it uses the ones whose name contains `"$Audio`"):" -ForegroundColor Green
if ($log) {
  # this start only: the log keeps every start of the day
  $lines = Get-Content $log.FullName
  $from = ($lines | Select-String 'ardopcf Version' | Select-Object -Last 1).LineNumber
  if ($from) { $lines = $lines[($from - 1)..($lines.Count - 1)] }
  $lines | Select-String 'Capture Devices|Playback Devices|^\S+ I \d+ |rror|not found|fail' | Select-Object -Last 20 | ForEach-Object { '  ' + $_.Line } }
Write-Host 'Listening:' -ForegroundColor Green
$up = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in $Port, ($Port + 1)
$up | ForEach-Object { '  {0}:{1}' -f $_.LocalAddress, $_.LocalPort }
Write-Host 'Firewall rule:' -ForegroundColor Green
Get-NetFirewallRule -DisplayName $rule | ForEach-Object { '  {0} ({1})' -f $_.DisplayName, $_.Profile }

if (@($up).Count -ge 2) {
  Write-Host "`nDone: ardopcf runs on $Port/$($Port + 1) for the node at $NodeIP, and starts at each logon." -ForegroundColor Green
  if ($CatCom -or $PttCom) { Write-Host "ardopcf keys the radio itself ($((@($CatCom, $PttCom) -ne '') -join ', ')): set the node's ARDOP port to `"ardopcf itself`"." }
  else { Write-Host "ardopcf does not key the radio: set the node's ARDOP port to HRD (port 7810) or rigctld (4532), or use VOX." }
  Write-Host "Set its audio levels at http://localhost:$($Port - 1) (receive in the green, drive level so the radio's ALC barely moves)."
} else {
  Write-Host "`nardopcf is not listening. Check the device names above (use -Audio with part of the right name) and the log in $Folder\logs." -ForegroundColor Red
}
