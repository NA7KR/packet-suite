# Let the packet node (URONode-NG) use VARA and HRD on this PC, and nobody else.
#
# HRD Rig Control listens only for programs on this PC (127.0.0.1:7809), so this sets up
# Windows' built-in port relay: the node connects to port 7810 here and is passed on to HRD.
# Then it allows only the node's address in on VARA's ports and the relay port.
#
# Run in PowerShell AS ADMINISTRATOR (right-click PowerShell, Run as administrator):
#   powershell -ExecutionPolicy Bypass -File .\Setup-Radio-PC-for-node.ps1 -NodeIP 192.168.10.237
#
# To undo:
#   netsh interface portproxy delete v4tov4 listenaddress=0.0.0.0 listenport=7810
#   Remove-NetFirewallRule -DisplayName "*from packet node*"

param(
  [Parameter(Mandatory = $true)] [string] $NodeIP,
  [int] $VaraPort = 8300,
  [int] $HrdPort = 7809,
  [int] $RelayPort = 7810
)
$ErrorActionPreference = 'Stop'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Write-Host 'Run this in PowerShell as administrator (right-click, Run as administrator). Nothing was changed.' -ForegroundColor Red; exit 1 }

# the relay needs the IP Helper service
Set-Service iphlpsvc -StartupType Automatic
Start-Service iphlpsvc

# 1. relay: 0.0.0.0:7810 -> HRD on 127.0.0.1:7809 (kept across reboots)
netsh interface portproxy delete v4tov4 listenaddress=0.0.0.0 listenport=$RelayPort 2>$null | Out-Null
netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=$RelayPort connectaddress=127.0.0.1 connectport=$HrdPort | Out-Null

# 2. firewall: only the node, on any network profile (this PC's network is "Public")
function Set-Rule($name, $ports) {
  Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName $name -Direction Inbound -Protocol TCP -LocalPort $ports -RemoteAddress $NodeIP -Profile Any -Action Allow | Out-Null
}
Set-Rule "VARA from packet node ($VaraPort/$($VaraPort + 1))" @($VaraPort, ($VaraPort + 1))
Set-Rule "HRD relay from packet node ($RelayPort)" @($RelayPort)

# 3. show the result
Write-Host "`nRelay:" -ForegroundColor Green
netsh interface portproxy show v4tov4
Write-Host "Listening:" -ForegroundColor Green
Get-NetTCPConnection -State Listen | Where-Object LocalPort -in $RelayPort, $HrdPort, $VaraPort, ($VaraPort + 1) |
  ForEach-Object { "  {0}:{1}" -f $_.LocalAddress, $_.LocalPort }
Write-Host "Firewall rules:" -ForegroundColor Green
Get-NetFirewallRule -DisplayName '*from packet node*' | ForEach-Object { "  {0} ({1})" -f $_.DisplayName, $_.Profile }
Write-Host "`nDone: the node at $NodeIP can reach VARA on $VaraPort/$($VaraPort + 1) and HRD through port $RelayPort." -ForegroundColor Green
