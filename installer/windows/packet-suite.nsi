; File Name packet-suite.nsi
; NA7KR Packet Suite - Installer
; Copyright (c) 2026 NA7KR
;
; This program is free software: you can redistribute it and/or modify
; it under the terms of the GNU General Public License as published by
; the Free Software Foundation, either version 3 of the License, or
; (at your option) any later version.
;
; This program is distributed in the hope that it will be useful,
; but WITHOUT ANY WARRANTY; without even the implied warranty of
; MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
; GNU General Public License for more details.
;
; You should have received a copy of the GNU General Public License
; along with this program.  If not, see <https://www.gnu.org/licenses/>.
; Packet suite for Windows: FBB-NG, URONode-NG, DXCluster-NG, Chat-NG and the landing page, with their own Node.js.
; Built by installer/windows/build-win.js (makensis /DVERSION=x.y.z /DSTAGE=<folder> /DOUT=<exe>).
; A signed build runs it twice: /DWRITE_UNINSTALLER=<exe> makes a small program that only writes the uninstaller there,
; build-win.js signs that, and /DUNINSTALLER=<exe> packs it into the real installer.
Unicode true
!include "MUI2.nsh"

Name "Packet Suite ${VERSION}"
OutFile "${OUT}"
InstallDir "$PROGRAMFILES64\PacketSuite"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "Packet Suite ${VERSION} - packet.na7kr.radio"

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_TEXT "The suite is installed and the apps you chose are running.$\r$\n$\r$\nStart menu > Packet Suite has the landing page, the setup (to change your call, apps or ports) and a restart."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open the landing page"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenPortal
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function OpenPortal
  ExecShell "open" "http://localhost:8070/"
FunctionEnd

!ifdef WRITE_UNINSTALLER
Function .onInit
  SetSilent silent
  WriteUninstaller "${WRITE_UNINSTALLER}"
  ; without this, Quit here counts as a failure
  SetErrorLevel 0
  Quit
FunctionEnd
!endif

Section "Install"
  SetShellVarContext all
  ; an update: stop what runs from here before replacing the files
  IfFileExists "$INSTDIR\services.ps1" 0 +2
    nsExec::Exec 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\services.ps1" stop'
  SetOutPath "$INSTDIR"
!ifndef WRITE_UNINSTALLER
  File /r "${STAGE}\*"
!endif
!ifdef UNINSTALLER
  File "/oname=Uninstall.exe" "${UNINSTALLER}"
!else
  WriteUninstaller "$INSTDIR\Uninstall.exe"
!endif

  CreateDirectory "$SMPROGRAMS\Packet Suite"
  WriteINIStr "$SMPROGRAMS\Packet Suite\Packet Suite landing page.url" "InternetShortcut" "URL" "http://localhost:8070/"
  CreateShortcut "$SMPROGRAMS\Packet Suite\Packet Suite setup.lnk" "$INSTDIR\packet-suite-setup.cmd" "" "$SYSDIR\shell32.dll" 21
  CreateShortcut "$SMPROGRAMS\Packet Suite\Reset sysop password.lnk" "$INSTDIR\packet-suite-setup.cmd" "--new-password" "$SYSDIR\shell32.dll" 47
  CreateShortcut "$SMPROGRAMS\Packet Suite\Restart the packet apps.lnk" "powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\services.ps1" restart' "$SYSDIR\shell32.dll" 238
  CreateShortcut "$SMPROGRAMS\Packet Suite\Uninstall Packet Suite.lnk" "$INSTDIR\Uninstall.exe"

  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\PacketSuite" "DisplayName" "Packet Suite"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\PacketSuite" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\PacketSuite" "Publisher" "NA7KR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\PacketSuite" "URLInfoAbout" "https://packet.na7kr.radio/"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\PacketSuite" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\PacketSuite" "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\PacketSuite" "NoRepair" 1

  ; first install: the setup questions in a console window; an update keeps the answers and restarts the apps
  ReadEnvStr $1 "ProgramData"
  IfFileExists "$1\PacketSuite\packet-suite\setup.json" update
    ; silent first install (/S, scripted): files only; then run packet-suite-setup.cmd --answers FILE
    IfSilent done
    ExecWait '"$SYSDIR\cmd.exe" /c ""$INSTDIR\packet-suite-setup.cmd""'
    Goto done
  update:
    ; from a suite without the Settings screen: back up every settings file, complete the station file (no app file changes)
    nsExec::Exec '"$INSTDIR\node\node.exe" "$INSTDIR\app\packages\setup\dist\apply.js" --migrate'
    nsExec::Exec 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\services.ps1" install'
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext all
  nsExec::Exec 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\services.ps1" uninstall'
  RMDir /r "$INSTDIR"
  RMDir /r "$SMPROGRAMS\Packet Suite"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\PacketSuite"
  ReadEnvStr $1 "ProgramData"
  MessageBox MB_OK "Packet Suite removed. Your mail, spots and passwords are still in $1\PacketSuite (delete that folder yourself if you really want them gone)." /SD IDOK
SectionEnd
