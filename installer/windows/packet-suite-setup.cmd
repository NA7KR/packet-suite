@echo off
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
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0services.ps1" install
echo.
if not "%PACKET_SUITE_NOPAUSE%"=="1" pause
