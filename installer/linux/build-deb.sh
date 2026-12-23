#!/bin/bash
# File Name build-deb.sh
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
# Purpose : Makes the Linux package.
#
# Build packet-suite_<version>_all.deb on Linux (Debian/Ubuntu/Raspberry Pi OS build host with Node 22.13+ and dpkg-deb).
#   installer/linux/build-deb.sh              from the suite's top folder
# Output: release/packet-suite_<version>_all.deb   (MAINTAINER="Name <email>" sets the package maintainer)
#
# The package holds the four apps, the shared code and the setup in /opt/packet-suite (pure JavaScript, so
# "all" architectures: amd64 PCs and arm64 / armhf Raspberry Pis alike), a systemd unit per app (installed
# but not started), and /usr/bin/packet-suite-setup. Data lives in /var/lib/<app> and is never removed.
set -euo pipefail
top=$(cd "$(dirname "$0")/../.." && pwd)
cd "$top"
# VERSION=0.1.19~dev.1 overrides it for a test-box build ("~" so the release later sorts above it)
version=${VERSION:-$(node -p 'require("./package.json").version')}
stage=$(mktemp -d "${TMPDIR:-/tmp}/packet-suite-deb.XXXXXX")
trap 'rm -rf "$stage"' EXIT
root="$stage/root"
opt="$root/opt/packet-suite"

echo "== build (all workspaces)"
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund
npm run build

echo "== stage /opt/packet-suite"
mkdir -p "$opt"
cp package.json package-lock.json "$opt/"
for d in packages/common packages/setup apps/fbb-ng apps/uronode-ng apps/dxcluster-ng apps/chat-ng; do
  mkdir -p "$opt/$d"
  cp "$d/package.json" "$opt/$d/"
  cp -r "$d/dist" "$opt/$d/"
  [ -d "$d/web" ] && cp -r "$d/web" "$opt/$d/"
  [ -d "$d/data-default" ] && cp -r "$d/data-default" "$opt/$d/"
  [ -f "$d/README.md" ] && cp "$d/README.md" "$opt/$d/"
done
rm -rf "$opt"/apps/*/dist/test "$opt"/packages/*/dist/test "$opt"/apps/*/dist/desktop
# runtime modules only (no Electron, no TypeScript)
(cd "$opt" && ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --omit=dev --no-audit --no-fund --ignore-scripts)
rm -f "$opt/package-lock.json"
# the license travels with the files (Debian keeps it in /usr/share/doc/<package>/copyright)
cp LICENSE CREDITS.md "$opt/"
mkdir -p "$root/usr/share/doc/packet-suite"
cp CREDITS.md "$root/usr/share/doc/packet-suite/"
{ echo "Packet Suite (FBB-NG, URONode-NG, DXCluster-NG, Chat-NG) - Copyright (c) 2026 NA7KR"; echo "License: GPL-3.0-or-later"; echo; cat LICENSE; } > "$root/usr/share/doc/packet-suite/copyright"

echo "== systemd units, setup command"
mkdir -p "$root/lib/systemd/system" "$root/usr/bin"
unit() { # name user description ports
  cat > "$root/lib/systemd/system/$1.service" <<EOF
# $3 — $4. Installed by the packet-suite package; settings: sudo packet-suite-setup
[Unit]
Description=$3
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$2
WorkingDirectory=/opt/packet-suite/apps/$1
ExecStart=/usr/bin/node /opt/packet-suite/apps/$1/dist/main.js --data /var/lib/$1
Restart=always
RestartSec=10
Environment=NODE_ENV=production
SyslogIdentifier=$1
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
# packet-suite: the station file the Settings screen saves (all apps on this computer share it)
ReadWritePaths=/var/lib/$1 /var/lib/packet-accounts -/var/lib/packet-suite
SupplementaryGroups=packet
UMask=0007
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
}
unit fbb-ng fbb "FBB-NG packet radio BBS" "telnet 6300, web 8088"
# on stop the BBS waits up to 5 min (limits.shutdownWaitMin) for users and forwarding to finish
sed -i '/^RestartSec=10$/a TimeoutStopSec=6min' "$root/lib/systemd/system/fbb-ng.service"
unit uronode-ng uro "URONode-NG packet node" "telnet 3694, AXUDP udp 10093, web 8076"
unit dxcluster-ng dxc "DXCluster-NG DX cluster node" "telnet 7300, web 8074"
unit chat-ng chat "Chat-NG packet chat server" "telnet 3600, web 8078"
cat > "$root/lib/systemd/system/packet-portal.service" <<'EOF2'
# The suite's landing page (port 8070): each app, whether it runs, how to connect. Installed by the packet-suite package.
[Unit]
Description=Packet suite landing page
After=network-online.target

[Service]
Type=simple
DynamicUser=yes
# reads /var/lib/packet-suite/setup.json (root:packet 2770)
SupplementaryGroups=packet
ExecStart=/usr/bin/node /opt/packet-suite/packages/setup/dist/portal.js --data-root /var/lib --port 8070
Restart=always
RestartSec=10
SyslogIdentifier=packet-portal
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF2
# Settings screen → apply: the consoles (not root) leave /var/lib/packet-suite/apply.request; this writes the
# station into the apps' files and switches apps on/off as root (packages/setup apply.js)
cat > "$root/lib/systemd/system/packet-suite-apply.path" <<'EOF3'
# Runs packet-suite-apply.service when a console's Settings asks for it. Installed by the packet-suite package.
[Unit]
Description=Packet suite: apply Settings when asked

[Path]
PathExists=/var/lib/packet-suite/apply.request
Unit=packet-suite-apply.service

[Install]
WantedBy=multi-user.target
EOF3
cat > "$root/lib/systemd/system/packet-suite-apply.service" <<'EOF3'
# Writes the station (Settings → Station) into the apps' settings and starts / stops / restarts the apps.
[Unit]
Description=Packet suite: apply Settings

[Service]
Type=oneshot
ExecStart=/usr/bin/node /opt/packet-suite/packages/setup/dist/apply.js --data-root /var/lib
TimeoutStartSec=15min
SyslogIdentifier=packet-suite-apply
EOF3
cat > "$root/usr/bin/packet-suite-setup" <<'EOF'
#!/bin/sh
# One-step setup for the packet suite (call, locator, apps, SSIDs): writes /var/lib/<app>/<settings>.json
[ "$(id -u)" = 0 ] || { echo "Run it as root: sudo packet-suite-setup" >&2; exit 1; }
exec /usr/bin/node /opt/packet-suite/packages/setup/dist/cli.js "$@"
EOF
chmod 755 "$root/usr/bin/packet-suite-setup"

echo "== DEBIAN"
mkdir -p "$root/DEBIAN"
size=$(du -sk "$root" | cut -f1)
cat > "$root/DEBIAN/control" <<EOF
Package: packet-suite
Version: $version
Architecture: all
Maintainer: ${MAINTAINER:-NA7KR <packet@na7kr.radio>}
Depends: nodejs (>= 22.13)
Installed-Size: $size
Section: hamradio
Priority: optional
Homepage: https://packet.na7kr.radio/
Description: Packet radio BBS, node, DX cluster and chat
 FBB-NG (FBB-compatible BBS with B1F forwarding), URONode-NG (node with
 AXUDP, AXIP via ax25ipd, KISS and NET/ROM), DXCluster-NG (PC92 DX cluster)
 and Chat-NG (BPQ-compatible chat), with one shared password per user and a
 web console each. After installing run: sudo packet-suite-setup
EOF
cp installer/linux/postinst installer/linux/prerm installer/linux/postrm "$root/DEBIAN/"
chmod 755 "$root/DEBIAN/postinst" "$root/DEBIAN/prerm" "$root/DEBIAN/postrm"

mkdir -p release
out="release/packet-suite_${version}_all.deb"
fakeroot dpkg-deb --build -Zxz "$root" "$out" >/dev/null
echo "== built $out ($(du -h "$out" | cut -f1))"
