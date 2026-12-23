@echo off
rem File Name packet-suite-setup.cmd
rem NA7KR Packet Suite - Installer
rem Copyright (c) 2026 NA7KR
rem
rem This program is free software: you can redistribute it and/or modify
rem it under the terms of the GNU General Public License as published by
rem the Free Software Foundation, either version 3 of the License, or
rem (at your option) any later version.
rem
rem This program is distributed in the hope that it will be useful,
rem but WITHOUT ANY WARRANTY; without even the implied warranty of
rem MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
rem GNU General Public License for more details.
rem
rem You should have received a copy of the GNU General Public License
rem along with this program.  If not, see <https://www.gnu.org/licenses/>.
rem
rem Part of : Installing
rem Purpose : Starts the setup on Windows as administrator.
rem
rem Packet suite setup on Windows: the same questions as on Linux, then the apps are (re)started as SYSTEM tasks.
rem Not elevated? Ask Windows for admin rights (UAC) and run again; scripts (PACKET_SUITE_NOPAUSE=1) just get an error.
powershell -NoProfile -Command "exit [int](-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
if errorlevel 1 (
  if "%PACKET_SUITE_NOPAUSE%"=="1" (echo Run this as administrator. & exit /b 1)
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList '%*' -Verb RunAs"
  exit /b 0
)
"%~dp0node\node.exe" "%~dp0app\packages\setup\dist\cli.js" %*
if errorlevel 1 (
  if not "%PACKET_SUITE_NOPAUSE%"=="1" pause
  exit /b 1
)
rem a new sysop password changes no settings: the apps keep running
if /i "%~1"=="--new-password" goto done
rem --apply has started, stopped and restarted the apps itself
if /i "%~1"=="--apply" goto done
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0services.ps1" install
:done
echo.
if not "%PACKET_SUITE_NOPAUSE%"=="1" pause
