# URONode-NG

A packet radio node for **Windows and Linux**, written in Node.js/TypeScript with no native modules.
It works like N1URO's **URONode**: users connect by AX.25, NET/ROM or telnet, get the same commands, and
can go on from the node to other stations, nodes and telnet hosts. URONode needs the Linux kernel's AX.25
stack, so it can't run on Windows. URONode-NG has its own **AX.25** and **NET/ROM**, so it runs anywhere
Node.js runs. A **web sysop console** replaces editing `/etc/ax25/*.conf` by hand.

## What it does

| URONode | URONode-NG |
|---|---|
| Ports | **AXUDP** links to other nodes over the internet: BPQ32/LinBPQ, Xrouter, JNOS, ax25ipd in UDP mode (BPQ's default port 10093). Peers by host name or IP, or "dynamic", where the address is learned from their frames. **KISS over TCP** for radios: Direwolf (8001), SoundModem / QtSoundModem, LinBPQ's KISS server. **6PACK** TNCs through a serial-to-TCP bridge. **VARA** HF and FM through the VARA program's TCP ports (8300/8301), with PTT through HRD Rig Control or Hamlib rigctld for VARA HF. **ARDOP** through ardopcf (8515/8516). HF modem and packet ports can share one radio, tuned on a channel schedule. **Telnet** for users (port 3694, as URONode). |
| AX.25 | Its own layer 2 (v2.0, modulo 8): SABM/UA, I frames with a window, RR/RNR/REJ, T1 polling and retries, T3 keep-alive, DISC/DM, digipeater paths, and digipeating for the node call. PACLEN, MAXFRAME, FRACK and RETRIES are set per port. |
| NET/ROM | NODES broadcasts (send and receive, 11 entries a frame, obsolescence counts, split horizon), up to 3 routes per node, neighbours with fixed quality, layer 3 forwarding with TTL, and layer 4 circuits (connect, window, acks, retries, disconnect). Neighbour links come up when needed and drop when idle. INP3 (L3RTT link times, RIF routing by time) per port, see below. |
| Commands | `?` `Help` `Announce` `Bye`/`Quit`/`EXit` `Connect` `Telnet` `Escape` `Finger` `HOst` `Info` `INTerfaces` (`Ports`) `Jheard` (`MHeard`) `JLong` `Links` `MSg` `Nodes [<node>\|*]` `Ping` `Routes` `Sessions` `STatus` `Users` `Version` `Who`. The capital letters are what must be typed, as in URONode. |
| Connect | `C <port> <call> [via <digis>]` (AX.25), `C <node or alias>` (NET/ROM), `C <name>` (a fixed link), `C <call>` (a station heard), `T <host> [port]`. `s` / `d` choose whether you come back to the node when the far end disconnects. Ctrl-T alone on a line drops the connection. AX.25 connects go out as your call with SSID 15-n, as the Linux node does (or as the node's call). |
| Aliases | `Alias` commands from `uronode.conf`: e.g. `BBS` → `telnet 127.0.0.1 6300`. They can answer the far end's callsign prompt with your call, so FBB-NG and DXCluster-NG log you straight in. `%u` / `%U` / `%1` work as in URONode. |
| Permissions | `uronode.perms` becomes per-user switches: AX.25 out, NET/ROM out, telnet to local / AMPRNet hosts, telnet to the internet. Telnet logins need a password; RF and NET/ROM logins go by callsign. Sysop rights only come with a password (telnet or the web console). |
| NET/ROM users | Get `ALIAS:CALL}` in front of node replies and no prompt, like other nodes. |

The web console has a dashboard, a terminal (a real node session), NET/ROM nodes and routes, the heard list, sessions
(users, AX.25 links with V(S)/V(R)/V(A), circuits; message or drop any of them), a live frame monitor, ports and AXUDP
peers, VARA activity (channel clear / signal heard / transmitting, S/N, speed, CQs and calls), users and permissions,
settings, and the log.

**Not done:** AXIP over raw IP (protocol 93; Node.js has no raw sockets, so use AXUDP), relaying ROSE calls for other
nodes, FlexNet, serial KISS TNCs (put a KISS-TCP bridge or Direwolf in front), AX.25 v2.2 (SABME / modulo 128), IP over AX.25,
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

**Send NODES broadcasts** is set for each port: **Off** (neighbours there never list this node), **Only my own nodes**
(this node and its application calls such as the BBS, cluster and chat: one short packet, best on a 1200 baud radio port)
or **Full list** (every node known here, for internet links). A neighbour that gets only your own nodes can still send its
users to this node, and they go on from here. Incoming NODES are used whatever is chosen.

### INP3

INP3 replaces "quality" with measured time. Turn it on per port (**Ports → the port → NET/ROM → INP3**); the
neighbour has to have it on too (in BPQ, the INP3 flag on that neighbour's `ROUTES:` line; in XRouter, INP3 on
the neighbour or port; see their own documentation). Then:

- Every 60 seconds (`netrom.l3rttSec` in uronode.json) the node sends each neighbour on that port an **L3RTT**
  frame, which comes straight back; the round trip is the link's time. L3RTT frames from neighbours are sent
  back the same way. A neighbour whose L3RTT says `$N` speaks INP3.
- INP3 neighbours swap **routing information frames** (RIF): node call, alias, hops and transport time
  (10 ms units). A node's time here is what the neighbour said plus the link's time. Changes go out a couple
  of seconds after they happen, the whole table when a link comes up; nodes that went away are sent at the
  horizon (600 s), so they disappear everywhere at once instead of hours later. Split horizon: a neighbour
  isn't told about routes through itself.
- Routes with a time are used before quality-only routes. **N <node>** and the Nodes page show the time and
  hops, **R** and the Neighbours table the link time.
- Three unanswered L3RTTs (or a lost link) and that neighbour's INP3 routes go.
- On a port set to *Only my own nodes*, INP3 neighbours are told only about this node and its application calls too.
- NODES broadcasts carry on as before for neighbours without INP3; INP3 routes go in them with a quality
  of the neighbour's quality less 10 % a hop.

Not done: the IP address option in RIFs (read and skipped), and quality-only routes aren't turned into times
for INP3 neighbours (they still have them from NODES).

A BPQ BBS can forward to FBB-NG here either straight to the BBS's NET/ROM call (`C SALBBS`) or by connecting to
the node first and then typing the BBS call (`C NA7KR-3`, then `C NA7KR-1`). In the second case the node answers
`*** Connected to SALBBS:NA7KR-1` before the BBS's SID, because a BPQ forward script waits for "Connected" after
each `C` line.

## VARA (HF and FM)

URONode-NG drives the VARA program (by EA5HVK) over its TCP ports; VARA itself runs on a Windows PC with the radio's
sound card. **Ports → + VARA port**:

| Setting | What |
|---|---|
| Mode | VARA HF, VARA FM or VARA SAT |
| Host, command port | The PC running VARA and its TCP command port (8300); the data port is the next one (8301) |
| Bandwidth | VARA HF only: 500, 2300 or 2750 Hz |
| Stations may connect in | `LISTEN ON`. Off = the node only calls out (`C <port> <call>`) |
| PTT | VARA HF has no CAT PTT of its own, so the node keys the radio when VARA says `PTT ON/OFF`: **HRD Rig Control** (TCP 7809) or **Hamlib rigctld** (4532). VARA FM keys the radio itself: leave this at *None*. A safety timer (60 s) unkeys a stuck transmitter. If HRD or rigctld is lost while the radio is keyed, the node unkeys it as soon as it answers again; set the radio’s own time-out timer (TOT) as well. |

The node's call and its application calls (BBS, chat …, up to 5) are given to VARA as `MYCALL`, so a caller can
connect straight to the BBS. One VARA session at a time; `C <port> <call> [via d1 d2]` (digipeaters on FM only).

**HRD on another PC.** HRD Rig Control only listens on 127.0.0.1. On the radio PC, as administrator:

```
netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=7810 connectaddress=127.0.0.1 connectport=7809
```

(it needs the IP Helper service) and allow only the node's address in on 8300, 8301 and 7810 in Windows Firewall.
Then set the PTT port to 7810. `scripts/radio-pc/Setup-Radio-PC-for-node.ps1` does all of this.

**Without HRD.** Hamlib's rigctld does the same job: `rigctld -m 1042 -r COM5 -s 38400 -T 0.0.0.0` (1042 = Yaesu FTDX10,
`rigctld -l` lists the rest) and PTT = rigctld, port 4532; the script's `-Ptt rigctld -RigModel 1042 -RigCom COM5`
starts it at logon. VARA FM, VOX and SignaLink-style interfaces need no PTT at all (`-Ptt none`).

**Listening on HF.** In the US an automatically controlled HF station that answers calls must be in the
§97.221(b) sub-bands (e.g. 20 m 14.0950–14.0995 / 14.1005–14.112, 40 m 7.100–7.105, 80 m 3.585–3.600) or
use 500 Hz bandwidth. Turn *Stations may connect in* on only there.

**Tested:** against real VARA FM (two copies on one PC through VB-Cable, both directions), and with real VARA HF on an
FTDX10 and HRD (VARA and HRD reached, keying set up; an on-air connect is still to be tried). Unregistered VARA runs
at its slowest speed.

## ARDOP

**Ports → + ARDOP port** drives ardopcf (free, Windows and Linux, https://github.com/pflarue/ardop) over its command
port (8515) and data port (8516). Settings: host and command port, the widest bandwidth (200/500/1000/2000 Hz),
call attempts and the idle time-out, whether stations may connect in, and PTT. ardopcf can key the radio itself
(`ardopcf 8515 <capture> <playback> -c COM5 -k <hex> -u <hex>`, or `-p COM5` for RTS); if HRD already has the
radio's COM port, leave ardopcf's PTT off and set the port's PTT to HRD, as for VARA HF. One session at a time,
no digipeaters. The node's call is `MYCALL`, the application calls are `MYAUX`.

## Mercury

Mercury (Rhizomatica's free HF modem, https://github.com/Rhizomatica/mercury) has VARA's TCP interface, so it is a
VARA port with *VARA program* = Mercury (sends `BW` like VARA HF). Start it on other ports than VARA
(`mercury.exe -p 8400`); `scripts/radio-pc/Setup-Radio-PC-for-Mercury.ps1` does that at logon. It keys the radio
itself (`-P hamlib -R 1042 -A COM5`, or `-P serial`) or sends PTT ON/OFF for the node to key through HRD/rigctld.
On the air it only talks to Mercury 1.9.25+. Tested with two real Mercury 1.9.26 copies (calls both ways, ~3.7 kbps).

## Data2G

Data2G (free open-source HF modem, https://github.com/arodland/Data2G; Windows, Linux, macOS, Raspberry Pi 4/5
64-bit) also has VARA's TCP interface: a VARA port with *VARA program* = Data2G (sends `BW` like VARA HF; 500 Hz
keeps it inside a narrow segment, centred about 1500 Hz). Its default ports are VARA's 8300/8301, so give it its own
(`data2g-host --command-port 8500`) if VARA runs on the same computer. It keys the radio itself (Hamlib CAT, RTS/DTR,
CM108 GPIO or VOX) or sends PTT ON/OFF for the node to key through HRD/rigctld. On the air it only talks to other
Data2G stations. Tested with two real Data2G 0.6.0 hosts joined by named pipes (`--audio-io pipe:IN,OUT`): calls both
ways at 2300 and 500 Hz.

## FreeDATA

FreeDATA (free open-source HF modem by DJ2LS, https://github.com/DJ2LS/FreeDATA; Windows, Linux, macOS) has a
**socket interface** modelled on VARA's: turn it on in FreeDATA's settings (*Socket interface*, command port 9000,
data port 9001) and add a **FreeDATA port** in the node (*+ FreeDATA port*, or a VARA port with *VARA program* =
FreeDATA). The node uses the same commands as for VARA (`MYCALL`, `LISTEN`, `CONNECT`, `DISCONNECT`, `ABORT`;
no `BW`, FreeDATA's sessions use their own bandwidth) and reads `CONNECTED`, `DISCONNECTED`, `BUFFER` and
`PTT ON/OFF`. FreeDATA keys the radio itself (its own rig control), or the node keys it through HRD/rigctld on
`PTT`. One session at a time, no digipeaters; on the air it only talks to other FreeDATA stations.

FreeDATA calls its socket interface work in progress: it passes text a piece at a time (each piece trimmed, a CR
added), so it suits the node prompt, chat and reading mail, not binary transfers (B1F/B2F compressed forwarding,
YAPP). Tested against a stand-in that behaves like FreeDATA 0.18.2's interface; not yet with FreeDATA itself.

## 6PACK TNCs

A TNC2 (or clone) with 6PACK firmware, as the Linux kernel's `6pack` driver uses: **Ports → + 6PACK port**.
The TNC sits on a serial port, usually 9600 baud 8N1; the node reaches it through a serial-to-TCP bridge in raw
mode, for example ser2net on Linux:

```
4001:raw:0:/dev/ttyS0:9600 8DATABITS NONE 1STOPBIT
```

(or a COM-port-to-TCP program on Windows), then host and TCP port on the port page. The node looks for the TNC
(0xE8 → 0xE9), answers its status bytes (and looks again if they stop for 3 s), packs frames six bits a byte
with the checksum, and does the channel access itself as 6PACK expects: it waits for a clear channel (the TNC's
DCD), then sends with the port's persistence and slot time. TX delay goes to the TNC with each frame.
Everything else (AX.25, NET/ROM, NODES, digipeating, beacons) is as on a KISS port.

Not done: more than one channel on a TNC (6PACK's ring of TNCs), and full duplex.

## Pactor I (PK-232MBX)

**Ports → + Pactor (PK-232) port** drives an AEA / Timewave PK-232MBX (firmware 7.x) in AEA host mode, the way
BPQ's AEA driver does: `OMf<call>` sets the Pactor call, `OPt` is Pactor standby (answers calls), `@PG<call>` calls
out, `ODI` disconnects, `OAG` asks for the link, Ctrl-Z in CONV mode hands it back. The PK-232 is on a serial port
of the radio's computer; `scripts/radio-pc/Setup-Radio-PC-for-PK232.ps1 -NodeIP <node> -Com COM4` installs a relay
there (TCP 8232 ↔ the COM port, node only). The PK-232 keys the radio itself. Settings: relay host and port, the
Pactor call (empty = node call), whether stations may connect in, and the Radio name. Not yet tried with a real
PK-232.

## One radio, several modems

VARA HF, ARDOP, FreeDATA, a PK-232 and **HF packet** (300 baud through Direwolf / SoundModem on a KISS port, or a
6PACK TNC) can all share one radio and its sound card. Give their ports the same **Radio** name. They all listen at
once; the first one a station connects to gets the radio, so **the station that calls picks the mode**. While one
port has a session or is calling out, the modem ports send `LISTEN OFF` and refuse `C` ("the radio is in use by port
hf"), and the packet ports send nothing at all (no answer to a connect request, no beacons, no NODES); all listen
again when it ends. A station that gets in on another modem in the moment before that is dropped. Any AX.25 link on
the packet port holds the radio, NET/ROM neighbour links too, so on HF set NET/ROM quality 0 there or keep the link
idle time short. For two modems really at the same time, use a second radio with its own sound card.

**Sound card.** Every modem must hear the same radio audio. On Windows open Sound settings → the radio's sound card
(input and output) → Properties → Advanced and untick *Allow applications to take exclusive control of this device*,
or the first program to open it locks out the others. On Linux use ALSA `dsnoop` / `dmix`, PulseAudio or PipeWire.

### Radios page: tuning and channel schedule

**Radios** lists each shared radio: which port has it, the channel it is on and the frequency set. It can tune the
radio through **HRD Rig Control** (7809) or **Hamlib rigctld** (4532; rigctld can also set the mode, e.g. `PKTUSB`)
on a schedule of **channels**: a dial frequency in kHz, the ports that listen there (empty = all), UTC hours (empty =
all day; `22:00`–`06:00` runs over midnight) and days. Ports not listed for the channel the radio is on don't listen
or send. When more than one channel is on at the same time the radio **scans** them, *dwell* seconds each (default
60). It never moves while a port has a session or a station is calling (VARA/ARDOP `PENDING`), and stays a full dwell
after a session ends. `C <port> <call>` first tunes the radio to that port's channel (the one on now, else its first);
if the radio can't be tuned there (rig control not connected, or it reports an error) the call is refused.
With *Tune with: nothing* the schedule still decides which ports listen, for a radio set by hand.

## ROSE (FPAC)

The **ROSE** page (side menu) lets the node make and answer calls on the ROSE network, the one FPAC nodes and RATS
switches use. It is off until the sysop turns it on. It follows F6BVP's *ROSE packet layer: a descriptive
specification* (https://github.com/f6bvp/rose-spec).

| Setting | What |
|---|---|
| ROSE call | The callsign of the node's ROSE links, with an SSID nothing else here uses (e.g. `N0CALL-9`) |
| ROSE address | 10 digits: the country (`3100` = USA, `2080` = France) and six more. Agree on it with the other sysops; it must be the only one |
| Neighbours | The ROSE callsign of each neighbour and the port it is on. Only these may open a ROSE link here. Over AXUDP the neighbour must be a peer on that port too |
| Routes | Addresses that start with these digits go to these neighbours, best first. The longest match wins; empty = everything else |

- **Calling out:** `C <call> <address>`, e.g. `C F6KKR-8 2080 178520`; six digits are enough in the node's own country.
  The call carries the user's callsign. It needs the same permission as NET/ROM connects. `ROSE` shows neighbours
  and routes.
- **Calling in:** the node call (or alias, or ROSE call) at this address gives a node session, and an application call
  goes straight to the program (BBS, cluster, chat). Callers are known by callsign only, so never as sysop.
- On an FPAC neighbour, add this node to `fpac.nodes` and a route to its address in `fpac.routes`.

Not done: relaying calls for other nodes (they are cleared as *not obtainable*), learning routes (FPAC's `fpacrtd`),
FPAC's White Pages, and reaching ROSE by typing an address as a digipeater. **Tested between two URONode-NG nodes and
against the example packet in the specification, and both ways with the ROSE in the Linux kernel, not yet with an FPAC node.**

## APRS

The **APRS** page (side menu) turns on APRS on the node's KISS and AXUDP ports. Everything is off until the sysop
switches it on there.

- **Digipeater, per port.** *Fill-in* repeats `WIDE1-1` and the node's own call; *Wide* also repeats `WIDEn-N` up
  to the largest n set for the port (2 is usual; a packet asking for more is not repeated). New-N rules, traced:
  the node's call goes into the path (`W1AW-9>APRS,T1BOX-3*,WIDE1*,WIDE2-1`). The same packet is not repeated twice
  within the duplicate time (30 s), nor a packet the node already repeated.
- **iGate to APRS-IS.** Connects to `rotate.aprs2.net:14580` (or a regional rotate) with the APRS call and its
  **passcode** (kept in `uronode.json` like the MySQL password, never shown in the web console). Per port: send
  what is heard there to APRS-IS (`qAR`; not packets with TCPIP, TCPXX, NOGATE or RFONLY in the path, not
  generic queries), and optionally send APRS-IS **messages** for stations heard on that port lately back out on RF
  (third-party, at most 6 a minute, never when the sender is on RF too). With no or a wrong passcode the node
  logs in receive only and sends nothing.
- **Beacons.** The station itself or objects (a repeater, a net), every so many minutes, on chosen ports with a
  path (e.g. `WIDE2-1`) and/or to APRS-IS. No position given = the middle of the node's locator.
- **Positions heard.** Plain, compressed and Mic-E positions, objects and items, with locator, distance and
  bearing from the node, on a small plot around the node and in a table (everyone signed in can see them).
  Optionally also what an APRS-IS filter (e.g. `r/45.5/-123/50`) sends.

The node's APRS destination is `APZURN` (APZ = experimental software).

## Winlink RMS gateway

The **Winlink** page (side menu) makes the node a Winlink RMS gateway. Stations running Winlink Express, Pat or
another Winlink client connect to the **gateway call** (its own SSID, e.g. `N0CALL-10`) over a packet port, or
over a VARA, ARDOP or Pactor port (for Pactor, set the port's Pactor call to the gateway call). The node sends a
greeting, connects to the CMS (`cms.winlink.org:8772`), does the **secure gateway login** for the user
(`<user> <gateway>`, then the answer to the CMS's `;SQ:` challenge, made with the gateway call's Winlink
password), and from then on passes every byte both ways unchanged: the user's own B2F login and messages go
end to end with the CMS. Telnet and node-prompt users are not gated.

**What the sysop must do first (Winlink's rules for gateway stations):**

1. Have a Winlink account for the gateway call (be an active Winlink user first; every call used as a gateway
   needs its own account and password).
2. Ask Winlink for gateway authorisation: log in on winlink.org as that call → *Join the Gateway Sysop Team* →
   *Request RMS Authorization*, and agree to the sysop guidelines (24/7 operation where possible, current
   software, answering Winlink mail for the gateway account, the Winlink_Programs_Group list).
3. Enter the channel truthfully on the Winlink page (frequency, mode code, locator, power, antenna, hours,
   service code `PUBLIC` or your group's). Winlink asks gateways to report their channel, software and version
   to its servers; the node does that hourly once a **Winlink web-service key** is entered. Winlink issues those
   keys to gateway software; without one the gateway still works but does not appear on Winlink's channel lists.

Winlink lets third-party gateway software connect as long as it follows Winlink Express / RMS conventions (login,
busy-channel / transmit inhibit, addressing). The node only answers calls; it never calls out or beacons on the
gateway's behalf. For Winlink's HF Hybrid network Winlink requires its own RMS Trimode, so use this for VHF/UHF
packet and VARA FM first.

## Files

| File | What |
|---|---|
| `uronode.json` | All settings (the web console edits it) |
| `users.json` | Accounts, passwords (scrypt), permissions |
| `lastlog.json` | Logins (`Who`) |
| `heard.json` | Stations heard (`Jheard`) |
| `stats.db` | The Stats page's history: logins, NET/ROM circuits, frames per port, stations heard (about a year; Settings → MySQL archive keeps it for good, see [docs/stats-mysql-grafana.md](../../docs/stats-mysql-grafana.md)) |
| `aprs-positions.json` | APRS positions heard (kept for the hours set on the APRS page) |
| `logs/uronode.log` | The log |

The reference source (URONode 2.15, from Debian) is in `Cloud-Drive\Apps\Packet & BBS\uronode-src`. No code was copied
from it; this is a reimplementation of its behaviour.

## With FBB-NG and DXCluster-NG on the same host

The `BBS` and `DXCluster` aliases telnet to 127.0.0.1:6300 and 127.0.0.1:7300 and answer the login prompt with the
user's call. FBB-NG normally asks telnet users for a password; put `127.0.0.1` in its **Settings → Telnet → trusted
packet nodes** (`telnet.trustedHosts` in fbb.json) so users coming through the node log in by callsign, as on RF
(never with sysop rights).
