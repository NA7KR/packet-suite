# Runs FBB-NG at Windows startup as a scheduled task (no extra software needed).
# Run from an elevated PowerShell in the fbb-bbs folder:
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows-task.ps1 -DataDir C:\FBB-NG\data
param(
  [string]$DataDir = "$env:ProgramData\FBB-NG",
  [string]$TaskName = 'FBB-NG BBS'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
if (-not (Test-Path "$root\dist\main.js")) { throw "Build first: npm ci; npm run build" }
New-Item -ItemType Directory -Force $DataDir | Out-Null

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$root\dist\main.js`" --data `"$DataDir`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "Installed and started '$TaskName'. Data and logs: $DataDir"
Write-Host "First run writes the sysop password to $DataDir\INITIAL-SYSOP-PASSWORD.txt"
