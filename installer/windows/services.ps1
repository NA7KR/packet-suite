# File Name services.ps1
# NA7KR Packet Suite - Installer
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
# Purpose : The tasks and firewall rules on Windows.
#
# Packet suite on Windows: each chosen app (and the landing page) runs as a SYSTEM task started at boot and
# restarted if it stops; firewall rules open the telnet ports (and the web ports when setup said "LAN").
#   services.ps1 install     register / update the tasks and rules from the setup answers, then start them
#   services.ps1 stop        stop the apps (the installer, before replacing files)
#   services.ps1 restart     restart the running apps (after changing settings)
#   services.ps1 uninstall   stop and remove the tasks and rules (data stays in C:\ProgramData\PacketSuite)
#   services.ps1 sync -Restart a,b   Settings' apply step: start the apps switched on, stop and remove the ones
#                            switched off, restart the named ones; the others keep running
param([Parameter(Mandatory = $true)][ValidateSet('install', 'restart', 'stop', 'uninstall', 'sync')][string]$Action,
  [string]$Restart = '')
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = Join-Path $here 'node\node.exe'
$data = Join-Path $env:ProgramData 'PacketSuite'
$folder = '\PacketSuite\'
$fwGroup = 'Packet Suite'

$apps = @(
  @{ key = 'bbs';     name = 'fbb-ng';       main = 'apps\fbb-ng\dist\main.js';       telnet = 'bbs';     web = 'bbsWeb' },
  @{ key = 'node';    name = 'uronode-ng';   main = 'apps\uronode-ng\dist\main.js';   telnet = 'node';    web = 'nodeWeb' },
  @{ key = 'cluster'; name = 'dxcluster-ng'; main = 'apps\dxcluster-ng\dist\main.js'; telnet = 'cluster'; web = 'clusterWeb' },
  @{ key = 'chat';    name = 'chat-ng';      main = 'apps\chat-ng\dist\main.js';      telnet = 'chat';    web = 'chatWeb' }
)

function Get-Tasks { Get-ScheduledTask -TaskPath $folder -ErrorAction SilentlyContinue }
# the apps and the landing page (not the on-demand apply task)
function Get-AppTasks { Get-Tasks | Where-Object { $_.TaskName -ne 'packet-suite-apply' } }

# one app's node.exe (a task's node.exe can outlive Stop-ScheduledTask)
function Stop-App([string]$name) {
  Stop-ScheduledTask -TaskPath $folder -TaskName $name -ErrorAction SilentlyContinue
  $main = Join-Path $here ('app\apps\' + $name + '\dist\main.js')
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.ExecutablePath -eq $node -and $_.CommandLine -like "*$main*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

# Settings → Save on Station: the consoles run this task (SYSTEM, its own job, so stopping an app doesn't stop it)
function Add-ApplyTask {
  $action = New-ScheduledTaskAction -Execute $node -Argument ('"' + (Join-Path $here 'app\packages\setup\dist\apply.js') + '" --data-root "' + $data + '"') -WorkingDirectory (Join-Path $here 'app')
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -MultipleInstances Queue
  Register-ScheduledTask -TaskPath $folder -TaskName 'packet-suite-apply' -Action $action -Principal $principal -Settings $settings `
    -Description 'Packet suite: apply Settings (run by the web consoles)' -Force | Out-Null
}

function Remove-All {
  foreach ($t in Get-Tasks) {
    Stop-ScheduledTask -TaskPath $folder -TaskName $t.TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskPath $folder -TaskName $t.TaskName -Confirm:$false
  }
  # a task's node.exe can outlive Stop-ScheduledTask; end ours by path
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.ExecutablePath -eq $node } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Get-NetFirewallRule -Group $fwGroup -ErrorAction SilentlyContinue | Remove-NetFirewallRule
}

function Add-Task([string]$name, [string]$arguments) {
  $action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory (Join-Path $here 'app')
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskPath $folder -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description "Packet suite: $name (data in $data)" -Force | Out-Null
  Start-ScheduledTask -TaskPath $folder -TaskName $name
}

function Open-Port([string]$what, [int]$port, [string]$proto = 'TCP') {
  New-NetFirewallRule -Group $fwGroup -DisplayName "Packet suite $what ($proto $port)" -Direction Inbound -Protocol $proto -LocalPort $port -Action Allow -Profile Any | Out-Null
}

switch ($Action) {
  'stop' {
    foreach ($t in Get-AppTasks) { Stop-ScheduledTask -TaskPath $folder -TaskName $t.TaskName -ErrorAction SilentlyContinue }
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.ExecutablePath -eq $node } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    break
  }
  'uninstall' { Remove-All; Write-Host 'Packet suite tasks and firewall rules removed. Your data is still in' $data; break }
  'restart' {
    foreach ($t in Get-AppTasks) { Stop-ScheduledTask -TaskPath $folder -TaskName $t.TaskName -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.ExecutablePath -eq $node } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    foreach ($t in Get-AppTasks) { Start-ScheduledTask -TaskPath $folder -TaskName $t.TaskName }
    Write-Host 'Packet suite apps restarted.'
    break
  }
  'install' {
    $setup = Join-Path $data 'packet-suite\setup.json'
    if (-not (Test-Path $setup)) { Write-Host 'Run the setup first (Start menu: Packet Suite setup).'; exit 1 }
    $a = Get-Content $setup -Raw | ConvertFrom-Json
    Remove-All
    foreach ($app in $apps) {
      if ($a.apps -notcontains $app.key) { continue }
      Add-Task $app.name ('"' + (Join-Path $here ('app\' + $app.main)) + '" --data "' + (Join-Path $data $app.name) + '"')
      Open-Port "$($app.name) telnet" $a.ports.($app.telnet)
      if ($a.webOnLan) { Open-Port "$($app.name) web" $a.ports.($app.web) }
    }
    if ($a.apps -contains 'node') { Open-Port 'uronode-ng AXUDP' $a.ports.axudp 'UDP' }
    Add-Task 'packet-portal' ('"' + (Join-Path $here 'app\packages\setup\dist\portal.js') + '" --data-root "' + $data + '" --port 8070')
    Add-ApplyTask
    Open-Port 'landing page' 8070
    Write-Host ''
    Write-Host 'Packet suite running. Landing page: http://localhost:8070/'
    break
  }
  'sync' {
    $setup = Join-Path $data 'packet-suite\setup.json'
    if (-not (Test-Path $setup)) { Write-Host 'No setup answers yet.'; exit 1 }
    $a = Get-Content $setup -Raw | ConvertFrom-Json
    $names = @(Get-AppTasks | ForEach-Object { $_.TaskName })
    $again = @($Restart -split ',' | Where-Object { $_ -and $_ -ne '-' })
    foreach ($app in $apps) {
      $want = $a.apps -contains $app.key
      Get-NetFirewallRule -Group $fwGroup -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like "Packet suite $($app.name) *" } | Remove-NetFirewallRule
      if ($want) {
        if ($names -notcontains $app.name) { Add-Task $app.name ('"' + (Join-Path $here ('app\' + $app.main)) + '" --data "' + (Join-Path $data $app.name) + '"') }
        elseif ($again -contains $app.name) { Stop-App $app.name; Start-Sleep -Seconds 1; Start-ScheduledTask -TaskPath $folder -TaskName $app.name }
        Open-Port "$($app.name) telnet" $a.ports.($app.telnet)
        if ($a.webOnLan) { Open-Port "$($app.name) web" $a.ports.($app.web) }
        if ($app.key -eq 'node') { Open-Port 'uronode-ng AXUDP' $a.ports.axudp 'UDP' }
      } elseif ($names -contains $app.name) {
        Stop-App $app.name
        Unregister-ScheduledTask -TaskPath $folder -TaskName $app.name -Confirm:$false
      }
    }
    break
  }
}
