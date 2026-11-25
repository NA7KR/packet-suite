# URONode-NG

A packet radio node for **Windows and Linux**, written in Node.js/TypeScript with no native modules.
It works like N1URO's **URONode**: users connect by AX.25, NET/ROM or telnet, get the same commands, and
can go on from the node to other stations, nodes and telnet hosts. URONode needs the Linux kernel's AX.25
stack, so it can't run on Windows. URONode-NG has its own **AX.25** and **NET/ROM**, so it runs anywhere
Node.js runs. A **web sysop console** replaces editing `/etc/ax25/*.conf` by hand.

## What it does

| URONode | URONode-NG |
|---|---|
| Ports | **AXUDP** links to other nodes over the internet: BPQ32/LinBPQ, Xrouter, JNOS, ax25ipd in UDP mode (BPQ's default port 10093). Peers by host name or IP, or "dynamic", where the address is learned from their frames. **KISS over TCP** for radios: Direwolf (8001), SoundModem / QtSoundModem, LinBPQ's KISS server. **Telnet** for users (port 3694, as URONode). |
| AX.25 | Its own layer 2 (v2.0, modulo 8): SABM/UA, I frames with a window, RR/RNR/REJ, T1 polling and retries, T3 keep-alive, DISC/DM, digipeater paths, and digipeating for the node call. PACLEN, MAXFRAME, FRACK and RETRIES are set per port. |
| NET/ROM | NODES broadcasts (send and receive, 11 entries a frame, obsolescence counts, split horizon), up to 3 routes per node, neighbours with fixed quality, layer 3 forwarding with TTL, and layer 4 circuits (connect, window, acks, retries, disconnect). Neighbour links come up when needed and drop when idle. |
| Commands | `?` `Help` `Announce` `Bye`/`Quit`/`EXit` `Connect` `Telnet` `Escape` `Finger` `HOst` `Info` `INTerfaces` (`Ports`) `Jheard` (`MHeard`) `JLong` `Links` `MSg` `Nodes [<node>\|*]` `Ping` `Routes` `Sessions` `STatus` `Users` `Version` `Who`. The capital letters are what must be typed, as in URONode. |
| Connect | `C <port> <call> [via <digis>]` (AX.25), `C <node or alias>` (NET/ROM), `C <name>` (a fixed link), `C <call>` (a station heard), `T <host> [port]`. `s` / `d` choose whether you come back to the node when the far end disconnects. Ctrl-T alone on a line drops the connection. AX.25 connects go out as your call with SSID 15-n, as the Linux node does (or as the node's call). |
| Aliases | `Alias` commands from `uronode.conf`: e.g. `BBS` → `telnet 127.0.0.1 6300`. They can answer the far end's callsign prompt with your call, so FBB-NG and DXCluster-NG log you straight in. `%u` / `%U` / `%1` work as in URONode. |
| Permissions | `uronode.perms` becomes per-user switches: AX.25 out, NET/ROM out, telnet to local / AMPRNet hosts, telnet to the internet. Telnet logins need a password; RF and NET/ROM logins go by callsign. Sysop rights only come with a password (telnet or the web console). |
| NET/ROM users | Get `ALIAS:CALL}` in front of node replies and no prompt, like other nodes. |

The web console has a dashboard, a terminal (a real node session), NET/ROM nodes and routes, the heard list, sessions
(users, AX.25 links with V(S)/V(R)/V(A), circuits; message or drop any of them), a live frame monitor, ports and AXUDP
peers, users and permissions, settings, and the log.

**Not done:** AXIP over raw IP (protocol 93; Node.js has no raw sockets, so use AXUDP), ROSE and FlexNet, INP3,
serial KISS TNCs (put a KISS-TCP bridge or Direwolf in front), AX.25 v2.2 (SABME / modulo 128), IP over AX.25,
and the `ExtCmd` external programs.

**Testing so far:** two URONode-NG nodes linked over AXUDP on one computer (NODES exchange, AX.25 user connects, NET/ROM
circuits there and back, a telnet alias with auto-login, the Ctrl-T escape), and AX.25 over a link that loses one frame
in five. **It hasn't been tried against BPQ, Xrouter or JNOS yet, or on RF.**

## Run it

Node.js 22.13 or newer.

```
npm ci
npm run build
node dist/main.js --data data
```

On the first run it writes `data/uronode.json` and `data/INITIAL-SYSOP-PASSWORD.txt`. Open http://localhost:8076/,
sign in as the sysop, then set the node call, alias and ports under **Settings** and **Ports**.

- Set a password from the command line: `node dist/main.js --data data --passwd N0CALL secret [--sysop]`
- **Windows service:** `scripts/install-windows-task.ps1` (a scheduled task at boot), or the desktop app (`npm run dist:win`), which has a tray icon and a switch to run as a service.
- **Linux:** `scripts/uronode-ng.service` (systemd).
- Exit code 75 means "restart" (Settings → Restart node).

## Linking with BPQ32 / LinBPQ

On the BPQ side, an AXIP port with UDP:

```
PORT
 ID=AXUDP to URONode-NG
 DRIVER=BPQAXIP
 QUALITY=192
 CONFIG
 UDP 10093
 MAP N0CALL-3 your.host.name UDP 10093 B
ENDPORT
```

On this side: **Ports → udp → Add peer**, with their node call, host and UDP port, and *Send NODES* on. Both ends then
learn each other from the NODES broadcasts. To see them at once, use Nodes → *Broadcast NODES now*.

## Files

| File | What |
|---|---|
| `uronode.json` | All settings (the web console edits it) |
| `users.json` | Accounts, passwords (scrypt), permissions |
| `lastlog.json` | Logins (`Who`) |
| `heard.json` | Stations heard (`Jheard`) |
| `logs/uronode.log` | The log |

The reference source (URONode 2.15, from Debian) is in `Cloud-Drive\Apps\Packet & BBS\uronode-src`. No code was copied
from it; this is a reimplementation of its behaviour.

## With FBB-NG and DXCluster-NG on the same host

The `BBS` and `DXCluster` aliases telnet to 127.0.0.1:6300 and 127.0.0.1:7300 and answer the login prompt with the
user's call. FBB-NG normally asks telnet users for a password; put `127.0.0.1` in its **Settings → Telnet → trusted
packet nodes** (`telnet.trustedHosts` in fbb.json) so users coming through the node log in by callsign, as on RF
(never with sysop rights).
