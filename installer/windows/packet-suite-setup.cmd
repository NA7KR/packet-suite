@echo off
rem Packet suite setup on Windows: the same questions as on Linux, then the apps are (re)started as SYSTEM tasks.
net session >nul 2>&1 || (echo Please run this as administrator. & pause & exit /b 1)
"%~dp0node\node.exe" "%~dp0app\packages\setup\dist\cli.js" %*
if errorlevel 1 (pause & exit /b 1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0services.ps1" install
echo.
if not "%PACKET_SUITE_NOPAUSE%"=="1" pause
