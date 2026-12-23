# File Name Setup-Radio-PC-for-node.ps1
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
# Purpose : Opens VARA and the keying of the radio to the node, and to nobody else.

# Let the packet node (URONode-NG) use VARA on this PC, and key the radio, and nobody else.
#
# VARA HF can't key a radio itself (only through an RA-Board), so the node keys it when VARA says PTT ON.
# Choose how with -Ptt:
#   hrd      Ham Radio Deluxe Rig Control (default). HRD only listens for programs on this PC
#            (127.0.0.1:7809), so this sets up Windows' port relay: the node connects to port 7810 here
#            and is passed on to HRD. Node port setting: Who keys the radio = HRD, port 7810.
#   rigctld  Hamlib's rigctld (free, https://hamlib.github.io, no HRD needed). With -RigModel and -RigCom
#            this starts rigctld at your logon on the radio's CAT port. Node: rigctld, port 4532.
#   none     VARA FM (it keys the radio itself), VOX, or a SignaLink-style interface. Only VARA's ports.
#
# Run in PowerShell AS ADMINISTRATOR (right-click PowerShell, Run as administrator):
#   HRD:      powershell -ExecutionPolicy Bypass -File .\Setup-Radio-PC-for-node.ps1 -NodeIP 192.168.10.237
#   rigctld:  ... -NodeIP 192.168.10.237 -Ptt rigctld -RigModel 1042 -RigCom COM5 -RigBaud 38400
#             (1042 = Yaesu FTDX10; "rigctld -l" lists every model number. Close HRD first: one program per COM port.)
#   no PTT:   ... -NodeIP 192.168.10.237 -Ptt none
#
# To undo:
#   netsh interface portproxy delete v4tov4 listenaddress=0.0.0.0 listenport=7810
#   Unregister-ScheduledTask -TaskName "rigctld for packet node" -Confirm:$false
#   Remove-NetFirewallRule -DisplayName "*from packet node*"

param(
  [Parameter(Mandatory = $true)] [string] $NodeIP,
  [ValidateSet('hrd', 'rigctld', 'none')] [string] $Ptt = 'hrd',
  [int] $VaraPort = 8300,
  [int] $HrdPort = 7809,
  [int] $RelayPort = 7810,
  [int] $RigctldPort = 4532,
  [int] $RigModel = 0,
  [string] $RigCom = '',
  [int] $RigBaud = 0,
  [string] $Rigctld = ''
)
$ErrorActionPreference = 'Stop'

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Run this in PowerShell as administrator (right-click, Run as administrator). Nothing was changed.' -ForegroundColor Red; exit 1
}

function Set-Rule($name, $ports) {
  Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  # any network profile: a home PC's network is often "Public"
  New-NetFirewallRule -DisplayName $name -Direction Inbound -Protocol TCP -LocalPort $ports -RemoteAddress $NodeIP -Profile Any -Action Allow | Out-Null
}

# VARA's command and data ports, whatever keys the radio
Set-Rule "VARA from packet node ($VaraPort/$($VaraPort + 1))" @($VaraPort, ($VaraPort + 1))

if ($Ptt -eq 'hrd') {
  # the relay needs the IP Helper service
  Set-Service iphlpsvc -StartupType Automatic
  Start-Service iphlpsvc
  # 0.0.0.0:7810 -> HRD on 127.0.0.1:7809 (kept across reboots)
  netsh interface portproxy delete v4tov4 listenaddress=0.0.0.0 listenport=$RelayPort 2>$null | Out-Null
  netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=$RelayPort connectaddress=127.0.0.1 connectport=$HrdPort | Out-Null
  Set-Rule "HRD relay from packet node ($RelayPort)" @($RelayPort)
}

if ($Ptt -eq 'rigctld') {
  Set-Rule "rigctld from packet node ($RigctldPort)" @($RigctldPort)
  if (-not $Rigctld) {
    $Rigctld = Get-ChildItem 'C:\Program Files\hamlib*\bin\rigctld.exe', 'C:\Program Files (x86)\hamlib*\bin\rigctld.exe' -ErrorAction SilentlyContinue |
      Sort-Object FullName | Select-Object -Last 1 -ExpandProperty FullName
  }
  if ($Rigctld) {
    # name rigctld.exe too, so Windows doesn't ask about it (and drop its Block rules if nobody answered before)
    Get-NetFirewallApplicationFilter -Program $Rigctld -ErrorAction SilentlyContinue | Get-NetFirewallRule |
      Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule
    $r = "rigctld from packet node ($RigctldPort)"
    Get-NetFirewallRule -DisplayName $r -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -DisplayName $r -Direction Inbound -Program $Rigctld -Protocol TCP -LocalPort $RigctldPort -RemoteAddress $NodeIP -Profile Any -Action Allow | Out-Null
  }
  if ($RigModel -and $RigCom -and $Rigctld) {
    $a = "-m $RigModel -r $RigCom -t $RigctldPort -T 0.0.0.0" + $(if ($RigBaud) { " -s $RigBaud" } else { '' })
    $name = 'rigctld for packet node'
    Register-ScheduledTask -TaskName $name -Force `
      -Action (New-ScheduledTaskAction -Execute $Rigctld -Argument $a) `
      -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $me.Name) `
      -Principal (New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive) `
      -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)) | Out-Null
    Get-Process rigctld -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-ScheduledTask -TaskName $name
    Start-Sleep 3
    Write-Host "rigctld starts at logon: $Rigctld $a" -ForegroundColor Green
  } elseif (-not $Rigctld) {
    Write-Host 'Hamlib is not installed: get the Windows installer from https://github.com/Hamlib/Hamlib/releases, then run this again with -RigModel and -RigCom.' -ForegroundColor Yellow
  } else {
    Write-Host "Start rigctld yourself, listening for the node:  `"$Rigctld`" -m <model> -r <COM port> -s <baud> -T 0.0.0.0" -ForegroundColor Yellow
    Write-Host '(or run this again with -RigModel and -RigCom to have it start at logon)' -ForegroundColor Yellow
  }
}

# show the result
if ($Ptt -eq 'hrd') { Write-Host "`nRelay:" -ForegroundColor Green; netsh interface portproxy show v4tov4 }
Write-Host 'Listening:' -ForegroundColor Green
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in $VaraPort, ($VaraPort + 1), $RelayPort, $HrdPort, $RigctldPort |
  ForEach-Object { "  {0}:{1}  {2}" -f $_.LocalAddress, $_.LocalPort, (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).Name }
Write-Host 'Firewall rules:' -ForegroundColor Green
Get-NetFirewallRule -DisplayName '*from packet node*' | ForEach-Object { "  {0} ({1})" -f $_.DisplayName, $_.Profile }
$how = @{ hrd = "Who keys the radio = HRD, port $RelayPort"; rigctld = "Who keys the radio = rigctld, port $RigctldPort"; none = 'Who keys the radio = VARA itself or VOX' }[$Ptt]
Write-Host "`nDone. In the node's VARA port: host = this PC, $how." -ForegroundColor Green
