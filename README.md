# NA7KR Packet Suite and DigiStation

Free, open-source amateur-radio software for **Windows and Linux**: a full packet-radio station
(BBS, node, DX cluster and chat) plus **DigiStation**, an all-in-one digital-mode station.
Written in Node.js / TypeScript, released under the **GNU GPL v3 or later**.

- Website: <https://packet.na7kr.radio/>
- Packet Suite downloads: <https://packet.na7kr.radio/downloads.html>
- DigiStation downloads: <https://packet.na7kr.radio/digistation/>

The programs are pre-release beta and under active development.

## What is in this repository

| App | What it does |
|---|---|
| [DigiStation](apps/digistation/) | All-in-one digital-mode station: packet with automatic 7PLUS, the WSJT-X modes (FT8, FT4, JT65, JT9, Q65, MSK144, WSPR and more) with rig control and logging, RTTY, PSK, Olivia, Contestia, CW, THOR, MFSK and Feld Hell, with an optional web interface. |
| [FBB-NG](apps/fbb-ng/) | A modern rebuild of F6FBB's FBB packet BBS with a web sysop console. Forwards with FBB, LinFBB, BPQ/LinBPQ, JNOS and other BBSs. |
| [URONode-NG](apps/uronode-ng/) | A packet node in the style of N1URO's URONode, with its own AX.25 and NET/ROM so it also runs on Windows. Users connect by radio, NET/ROM or telnet. |
| [DXCluster-NG](apps/dxcluster-ng/) | A DX cluster node that works like DXSpider and links with DXSpider, AR-Cluster and CC Cluster nodes. |
| [Chat-NG](apps/chat-ng/) | A packet chat server in the style of BPQ Chat that links with LinBPQ / BPQ32 chat nodes. |

Shared code lives in [`packages/`](packages/) (common code and the one-time station setup), and the
Windows and Linux installers are built from [`installer/`](installer/). Each app's own README
explains its features and settings.

![The four web sysop consoles side by side](docs/web-consoles/menus-side-by-side.png)

## Building from source

You need Node.js 22.13 or newer.

```sh
npm ci
npm run build      # the four servers and the shared packages
npm test

npm run digistation:install
npm run digistation:build
npm run digistation:test
```

The Debian package is built with `installer/linux/build-deb.sh` and the Windows installer with
`installer/windows/build-win.js` (NSIS). DigiStation's Windows installer: `npm run digistation:dist:win`.
Both can be code signed: see `installer/windows/SIGNING.md`.

## License and credits

Copyright NA7KR. This program is free software: you can redistribute it and/or modify it under the
terms of the GNU General Public License as published by the Free Software Foundation, either
version 3 of the License, or (at your option) any later version. See [LICENSE](LICENSE).

The suite builds on the work of many people and projects (FBB, URONode, DXSpider, BPQ, 7PLUS,
VARA, ARDOP and others); see [CREDITS.md](CREDITS.md). Release notes are in
[CHANGELOG.md](CHANGELOG.md).
