# Runs DXCluster-NG all the time on Windows: a scheduled task that starts at boot
# (before anyone logs in) and restarts it if it stops with an error or a restart request.
# Run from an elevated PowerShell in the dxcluster-ng folder:
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows-task.ps1 -DataDir C:\DXCluster-NG
param(
  [string]$DataDir = "$env:ProgramData\DXCluster-NG",
  [string]$TaskName = 'DXCluster-NG'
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
Write-Host "Web console: http://localhost:8074/   Telnet: port 7300"
Write-Host "Allow telnet in from other computers:  New-NetFirewallRule -DisplayName 'DXCluster-NG telnet' -Direction Inbound -Protocol TCP -LocalPort 7300 -Action Allow"
