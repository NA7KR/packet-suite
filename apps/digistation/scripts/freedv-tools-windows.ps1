# File Name freedv-tools-windows.ps1
# DigiStation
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
# Part of : Scripts – Build
# Purpose : Builds the digital voice programs for Windows.
#
# Builds the digital-voice tools DigiStation uses, for Windows, in one folder:
#   codec2 1.2.0 (freedv_rx, freedv_tx)        github.com/drowe67/codec2
#   rade_c       (rade_rx_iq, rade_tx_iq, lpcnet_demo)   github.com/freedv/rade_c
#   m17-tools    (m17-mod, m17-demod), with Boost.Program_options 1.93   github.com/M17-Project/m17-tools
# with a portable compiler (w64devkit) and CMake, downloaded here and checked against their SHA-256.
# Nothing is installed; delete the folder to remove it all.
#
# The tools pass audio through stdin and stdout, which Windows opens as text (it would change the
# audio's bytes), so each tool is linked with a small object that makes them binary. The tools'
# own source is not changed.
#
# Run (PowerShell):  powershell -ExecutionPolicy Bypass -File freedv-tools-windows.ps1 [-Dest C:\freedv-tools]
# It takes 15 to 30 minutes. Then on DigiStation's FreeDV and M17 screen:
#   codec2 tools = <Dest>\codec2\build, RADE tools = <Dest>\rade_c\build, M17 tools = <Dest>\m17-tools\build

param([string]$Dest = (Join-Path $HOME 'freedv-tools'))
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$W64 = @{ Url = 'https://github.com/skeeto/w64devkit/releases/download/v2.12.1/w64devkit-x64-2.12.1.7z.exe'; Sha = '4b83a2d99084cd47a63d7845cfcf6cb21423a2b941ef59f7b17d152d82e3333a' }
$CMK = @{ Url = 'https://github.com/Kitware/CMake/releases/download/v4.5.1/cmake-4.5.1-windows-x86_64.zip'; Sha = 'bfe6eadb245dc8213e0d3feea316b520cb2aae92f5667ffd76059ba6b05c430c' }
$CODEC2 = 'https://github.com/drowe67/codec2/archive/refs/tags/1.2.0.zip'
$RADE = 'https://github.com/freedv/rade_c/archive/28d4483acf7e4926a198b55d4efe1727d1b8dec5.zip'
$M17 = 'https://github.com/M17-Project/m17-tools/archive/806ec78e8249a474ab2f37eab9bfb55c9228456a.zip'
$BOOST = @{ Url = 'https://github.com/boostorg/boost/releases/download/boost-1.93.0/boost-1.93.0-b2-nodocs.tar.gz'; Sha = 'cf649f7bb8113fcafbe5741727e70b39101c231247d20155a180de6c8f4ddb1d' }

New-Item -ItemType Directory -Force $Dest | Out-Null
$dl = Join-Path $Dest 'downloads'
New-Item -ItemType Directory -Force $dl | Out-Null

function Get-Checked($u, $sha) {
  $f = Join-Path $dl ([IO.Path]::GetFileName($u))
  if (-not (Test-Path $f)) { Write-Host "Downloading $u"; Invoke-WebRequest -Uri $u -OutFile $f -UseBasicParsing }
  if ($sha) {
    $got = (Get-FileHash -Algorithm SHA256 $f).Hash.ToLower()
    if ($got -ne $sha) { Remove-Item $f; throw "SHA-256 of $f is $got, expected $sha" }
  }
  return $f
}
function Expand-Source($u, $name) {
  $f = Get-Checked $u $null
  $to = Join-Path $Dest $name
  if (Test-Path $to) { return }
  $tmp = Join-Path $Dest "$name-unpack"
  Expand-Archive -Path $f -DestinationPath $tmp -Force
  Move-Item (Get-ChildItem $tmp | Select-Object -First 1).FullName $to
  Remove-Item -Recurse -Force $tmp
}

# the compiler and CMake
if (-not (Test-Path (Join-Path $Dest 'w64devkit\bin\gcc.exe'))) {
  $f = Get-Checked $W64.Url $W64.Sha
  & $f "-o$Dest" -y | Out-Null
}
if (-not (Test-Path (Join-Path $Dest 'cmake-4.5.1-windows-x86_64\bin\cmake.exe'))) {
  $f = Get-Checked $CMK.Url $CMK.Sha
  Expand-Archive -Path $f -DestinationPath $Dest -Force
}

# the sources
Expand-Source $CODEC2 'codec2'
Expand-Source $RADE 'rade_c'
Expand-Source $M17 'm17-tools'
if (-not (Test-Path (Join-Path $Dest 'boost'))) {
  $f = Get-Checked $BOOST.Url $BOOST.Sha
  & "$env:SystemRoot\System32\tar.exe" -xf $f -C $Dest
  Rename-Item (Join-Path $Dest 'boost-1.93.0') 'boost'
}

# stdin and stdout binary; Opus's configure told what it needs (rade_c builds Opus with it)
Set-Content -Encoding ascii (Join-Path $Dest 'binstd.c') @'
#include <fcntl.h>
#include <io.h>
#include <stdio.h>
__attribute__((constructor)) static void binstd(void) {
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
}
'@
Set-Content -Encoding ascii (Join-Path $Dest 'config.site') @'
build_alias=x86_64-w64-mingw32
ac_cv_path_SED=sed
ac_cv_path_GREP=grep
ac_cv_path_EGREP='grep -E'
ac_cv_path_FGREP='grep -F'
ac_cv_path_mkdir=mkdir
'@
Set-Content -Encoding ascii (Join-Path $Dest 'build.sh') @'
T="$1"
export PATH="$T/w64devkit/bin;$T/cmake-4.5.1-windows-x86_64/bin;C:/Windows/System32"
export CONFIG_SITE="$T/config.site" PATH_SEPARATOR=";" AR=ar RANLIB=ranlib STRIP=strip NM=nm OBJDUMP=objdump DLLTOOL=dlltool
set -e
gcc -O2 -c "$T/binstd.c" -o "$T/binstd.o"
L="-DCMAKE_EXE_LINKER_FLAGS=$T/binstd.o"
mkdir -p "$T/codec2/build" && cd "$T/codec2/build"
cmake -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release -DUNITTEST=OFF "$L" .. > "$T/codec2-build.log" 2>&1
make -j4 freedv_rx freedv_tx >> "$T/codec2-build.log" 2>&1
echo "codec2 built"
mkdir -p "$T/rade_c/build" && cd "$T/rade_c/build"
# Opus (a libtool library) first, without the extra object, then the tools with it
cmake -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release .. > "$T/rade-build.log" 2>&1
make -j4 build_opus >> "$T/rade-build.log" 2>&1
cmake "$L" . >> "$T/rade-build.log" 2>&1
make -j4 rade_rx_iq rade_tx_iq lpcnet_demo >> "$T/rade-build.log" 2>&1
echo "rade_c built"
# m17-tools wants Boost.Program_options and a CMake package for codec2 (codec2's own install step fails on Windows)
P="$T/m17prefix"
mkdir -p "$P/include/codec2" "$P/lib/cmake/codec2"
cp "$T/codec2/src/"*.h "$T/codec2/build/codec2/version.h" "$P/include/codec2/"
cp "$T/codec2/build/src/libcodec2.dll" "$T/codec2/build/src/libcodec2.dll.a" "$P/lib/"
printf 'add_library(codec2 SHARED IMPORTED)\nset_target_properties(codec2 PROPERTIES IMPORTED_LOCATION "%s/lib/libcodec2.dll" IMPORTED_IMPLIB "%s/lib/libcodec2.dll.a" INTERFACE_INCLUDE_DIRECTORIES "%s/include")\n' "$P" "$P" "$P" > "$P/lib/cmake/codec2/codec2-config.cmake"
cd "$T/boost"
[ -f project-config.jam ] || ./bootstrap.sh --with-toolset=gcc --with-libraries=program_options > "$T/m17-build.log" 2>&1
./tools/build/src/engine/b2.exe -j4 toolset=gcc address-model=64 link=shared variant=release --prefix="$P" install >> "$T/m17-build.log" 2>&1
mkdir -p "$T/m17-tools/build" && cd "$T/m17-tools/build"
cmake -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release -DBUILD_GUI_APPS=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_PREFIX_PATH="$P" "$L" .. >> "$T/m17-build.log" 2>&1
make -j4 m17-mod m17-demod >> "$T/m17-build.log" 2>&1
# the libraries beside the programs, as codec2's and rade_c's are
cp "$P/lib/libcodec2.dll" "$P"/bin/libboost_program_options*.dll apps/
echo "m17-tools built"
'@

$t = ($Dest -replace '\\', '/')
& (Join-Path $Dest 'w64devkit\bin\sh.exe') "$t/build.sh" $t
if ($LASTEXITCODE -ne 0) { throw "The build stopped: see the logs in $Dest (codec2-build.log, rade-build.log, m17-build.log)" }

$c2 = Join-Path $Dest 'codec2\build'; $rd = Join-Path $Dest 'rade_c\build'; $m = Join-Path $Dest 'm17-tools\build'
foreach ($p in @("$c2\src\freedv_rx.exe", "$c2\src\freedv_tx.exe", "$rd\src\rade_rx_iq.exe", "$rd\src\rade_tx_iq.exe", "$rd\src\lpcnet_demo.exe", "$m\apps\m17-mod.exe", "$m\apps\m17-demod.exe")) {
  if (-not (Test-Path $p)) { throw "Missing after the build: $p" }
}
Write-Host ""
Write-Host "Done. On DigiStation's FreeDV and M17 screen:"
Write-Host "  codec2 tools: $c2"
Write-Host "  RADE tools:   $rd"
Write-Host "  M17 tools:    $m"
