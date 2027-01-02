# Release notes

The newest release is first. Each release lists what's new, what was fixed, and what is still known not to work.

## 0.1.37 — pre-release beta — 2027-01-01

Nothing changes in how the programs work. If you have 0.1.36, there is no hurry to update.

### For developers
- Two faults in the FBB-NG tests are fixed. They made the automatic tests on GitHub fail now and then: one depended on the
  time of day, the other could reach the BBS of another test.

### Tested with
- All suite tests on Windows and Debian: shared code 8, setup 22, FBB-NG 109, URONode-NG 136 (6 of them only on Windows),
  DXCluster-NG 52, Chat-NG 26.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated from 0.1.36, sign-in on all web pages, node,
  cluster and chat links, mail each way.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.36.

## 0.1.36 — pre-release beta — 2026-12-29

### Fixed
- **Web sign-in, all four apps:** the lock-out after five wrong passwords now also holds for passwords that are sent at the same
  time. Before, any number sent together was checked.
- Checking a password on the web page no longer stops the program for a moment; many tries at once could hold up the links.
- FBB-NG, URONode-NG and Chat-NG over telnet: IPv6 stations with nearly the same address no longer share one lock-out.
- **Changing or setting a password** (web page, telnet, NP, EU, SET/PASSWORD) and signing in over telnet no longer stop the program
  for a moment either.

### Changed
- Passwords are now stored together with how hard they are to guess from a stolen file. That lets a later version make them
  stronger without anybody choosing a new one. Your passwords stay as they are, and version 0.1.35 can still read new ones.

### For developers
- Every test has ports of its own, so all apps can be tested at the same time. GitHub runs all tests on Linux and Windows for each
  pull request. `npm test` now also tests `packages/common`.

### Tested with
- All suite tests on Windows and Debian: shared code 8, setup 22, FBB-NG 109, URONode-NG 136 (6 of them only on Windows),
  DXCluster-NG 52, Chat-NG 26.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated, passwords from before still good, cluster and chat
  links, mail each way, a password changed in one app and used in the others, on the web and over telnet.
- On both: 60 wrong passwords at the same moment on each web page: five are checked, then the address is locked out, and the right
  password works again after 10 minutes. The same with 12 at a time on each telnet port, up to the lock-out.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.35.

### Known issues
- The telnet lock-out for IPv6 was tested on Debian only.

## 0.1.35 — pre-release beta — 2026-12-24

### Added
- **URONode-NG: a port can announce only your own nodes.** *Send NODES broadcasts* on a port is now **Off**, **Only my own
  nodes** (the node, BBS, cluster and chat) or **Full list**. On a 1200 baud radio port the full list takes the better part
  of a minute of transmitting when hundreds of nodes are known; your own nodes fit in one short packet. Choose it under
  Ports → Edit → NET/ROM. Ports keep what they had: on is the full list, off is off.

### Fixed
- URONode-NG: the word "null" no longer shows under the settings of a radio port.

### Tested with
- All suite tests on Windows and Debian: FBB-NG 106, URONode-NG 133 (6 of them only on Windows), DXCluster-NG 49, Chat-NG 23,
  setup 22.
- The installed node on Debian 13 with a stand-in radio (KISS): the full list, then only its own nodes, while the internet
  port kept sending the full list.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated, every app running, sign-in, mail each way.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.34.

### Known issues
- "Only my own nodes" was tested with a stand-in radio, not yet on the air, and not with a real INP3 neighbour.

## 0.1.34 — pre-release beta — 2026-12-23

### Changed
- **FBB-NG: White Pages messages are killed when they are finished with:** read here, and taken or refused by every
  partner. WP bulletins and the BBS's own daily updates no longer pile up in the message list.
- **DXCluster-NG: `input` filters work now.** `reject/spots <node> input on 20m` (sysop) refuses what that partner node sends;
  another partner may still bring it. They were kept and listed before, but never used.
- **A web sign-in ends at once** when the user is locked out or gets a new password, and a sysop who is no longer sysop loses
  those pages at once. It took up to 12 hours before, or longer. After you change your password, your other browsers have to
  sign in again.
- **Five wrong passwords on telnet** lock the address out for 10 minutes, as on the web pages. On the radio and through the
  node on this computer it is the callsign that is locked out. The same goes for the DX cluster's `SYSOP` command.
- **The settings pages no longer get your stored passwords.** They show `••••••••` and some letters; leave that as it is to
  keep the password, or type a new one. This includes passwords in the login steps of partners and links.
- **FBB-NG:** a callsign that was here on the radio, or that has mail waiting, can no longer get its first password by
  choosing one on telnet. Give it one under Users.
- **DXCluster-NG, "users must have a password":** callsigns the cluster does not know are refused on telnet too. Nobody is asked
  for a password on the radio, or through a packet node in the new list `telnet.trustedHosts` (at first: the node on this
  computer).

### Fixed
- **Windows: stopping, restarting, updating or removing the suite no longer leaves the radio on transmit.** The apps were
  ended at once, so the node could not send "PTT off" to HRD or rigctld. They are now asked to stop first and get 15
  seconds; only what still runs after that is ended by force. Saving the Settings screen and "Stop running as a service"
  in the desktop program do the same. Users of the BBS, node, cluster and chat also get their goodbye now.
- **URONode-NG: after a crash while the radio was keyed, the next start sends "PTT off" first,** on Windows and Linux, also
  when the port was switched off in the meantime.

**FBB-NG**
- Editing a partner no longer drops the "send" part of a connect script step that has both "expect" and "send", nor its
  waiting time.
- A message that a partner refuses every time no longer holds up the mail behind it. It goes last and alone, and is given
  up for that partner when the partner keeps taking other mail. The log says so.
- MBL forwarding: "NO" counted as delivered, whatever the reason. Now only when the partner has the message already.
- Two partners with the same call and another SSID no longer keep each other from being called.
- The rest of a message that is too long is no longer read as commands.
- YAPP: a file of another size than announced is refused, and a very long file name no longer breaks the transfer.
- After a failed download of satellite data the next try is half an hour later, not a day.
- The web console refuses a message type or status that does not exist.

**URONode-NG**
- An AXUDP port whose UDP port was in use comes up by itself when it is free.
- A NET/ROM circuit no longer hangs when the "go on" after a "choke" is lost.
- `C <call>` for a station that was heard directly no longer goes through the digipeaters it had asked for.
- After a station connected again on a link that was up, a lost frame is asked for at once.
- APRS: 6PACK ports are in the settings, and timers no longer pile up when the APRS-IS server hangs up.

**DXCluster-NG**
- The hop limit works: a line without hops left is not passed on, and one that is changed to the other kind keeps its hops.
- A second link with the same node closes the first.
- Skimmer spots around midnight get the right day, and a skimmer connection that went silent is made again.
- An announcement that is dropped because you said the same less than 3 hours ago is no longer dropped without a word.

**Chat-NG**
- A partner that stops answering is dropped after about a minute and a half, with the users behind it. It stayed on the list
  until the network gave up.
- A partner whose link broke at its side can link again at once; it was refused "to prevent a loop".

**FBB-NG and DXCluster-NG, radio ports**
- A station can connect again after a disconnect that Direwolf or SoundModem did not confirm, and only one disconnect is sent.

**All apps**
- A damaged web address is answered with "bad request" instead of an error.

### Tested with
- All suite tests on Windows and Debian: FBB-NG 106, URONode-NG 132 (6 of them only on Windows), DXCluster-NG 49, Chat-NG 23,
  setup 22.
- The installed programs on Debian 13 and Windows 11, with stand-ins for VARA and rigctld: the suite stopped while the radio
  was keyed, and the node ended by force while the radio was keyed and started again. The radio was unkeyed each time.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated, every app running, mail each way, a White Pages
  message killed once it was read, five wrong passwords, and the settings pages without passwords.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.33.
- Not tested: a real radio, or the real HRD.

### Known issues
- The update **to** this version still stops the old one the old way. Do it while the radio is not transmitting.
- A desktop program that already runs as a Windows service must be taken out of the service and put back once.
- Shutting Windows down, or a power failure, while the radio transmits still leaves it on transmit until the node starts
  again. After a power failure the node may not know that the radio was keyed. Keep the time-out timer (TOT) of the radio on.

## 0.1.33 — pre-release beta — 2026-12-23

### Fixed
- **FBB-NG: mail is no longer lost when a partner refuses it after it was sent.** After an error such as `*** Erreur checksum`,
  or a line that made no sense, the mail was marked as sent and never offered again. It now stays in the queue until the
  partner has really gone on, and is offered again at the next connection. The log names the messages.
- **URONode-NG: the radio no longer stays on transmit when HRD or rigctld is lost.** If the connection broke while the
  node was keying the radio for VARA, ARDOP, Mercury or FreeDATA, or "PTT off" was not answered, nothing unkeyed the
  radio afterwards. The node now connects again every second and sends "PTT off" before anything else. Until that has
  worked, the log and the Ports page say that the radio may still be transmitting. Stopping the port or the node waits up
  to 10 seconds for it.
- **URONode-NG: a late answer from HRD or rigctld to "PTT on" is no longer taken for the answer to the next command.**

### Tested with
- All suite tests on Windows and Debian: FBB-NG 85, URONode-NG 113, DXCluster-NG 32, Chat-NG 16, setup 22.
- The installed programs on Debian 13 and Windows 11, with stand-ins for VARA, rigctld and a partner BBS: rigctld lost while
  the radio was keyed, the node stopped meanwhile (Debian), and mail refused once and taken the next time.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated, every app running, mail each way, the
  node, cluster and chat links.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.32.
- Not tested: a real radio, or the real HRD. HRD was tested with a stand-in only.

### Known issues
- FBB-NG: a message that a partner refuses every time also holds up the later mail for that partner. The log shows which one.
- When HRD, rigctld or their computer stays away, the node cannot reach the radio at all. Set the time-out timer (TOT) in
  the radio too, a little longer than your longest transmission.
- On Windows, stopping or updating the suite while it transmits ends the node at once, without "PTT off". The time-out timer
  helps here too.

## 0.1.32 — pre-release beta — 2026-12-22

### Fixed
- **FBB-NG: White Pages bulletins (WP @ WW) are read.** Only updates sent as private mail were; the bulletins were
  stored and forwarded without being used.
- **FBB-NG: a guess no longer replaces what a user entered** in the white pages. Only `/U` lines were entered by the
  user; `/G` and `/I` lines were gathered from message headers.
- **FBB-NG: the daily WP update is addressed to the partner's call without the SSID**, the name a BBS knows itself by.

### Tested with
- All suite tests: FBB-NG 81, URONode-NG 104, DXCluster-NG 32, Chat-NG 16, setup 22.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated, every app running, a WP bulletin and
  the timed daily WP update sent from one and read by the other.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.31.

### Known issues
- WP bulletins that were on the BBS before this update are not read afterwards, only new ones.
- As in 0.1.28: ROSE has not been tried with an FPAC node.

## 0.1.31 — pre-release beta — 2026-12-22

Security and stability fixes from a code review. Updating is recommended.

### Fixed
- **All apps: a received line has a length limit.** Text was kept until its end of line came, however long it got, so
  one connection could use up the memory. A line over 64 KB now closes that link; nobody else notices. Mail and file
  transfers are not affected.
- **FBB-NG: 7PLUS sizes that cannot be right are refused** before the file is put together. One bad file also no longer
  stops the hourly check of the others.
- **FBB-NG: the web page has a limit for the size of a message**, like the other three apps.
- **All apps: a damaged web cookie** is treated as "not signed in" instead of causing an error in the log.
- **URONode-NG: `PING` takes a host name only**, never an option for the ping program.
- **mysql2 updated to 3.27.0**, for a known security fault in the old version. It is used only when the MySQL archive
  is turned on.

### Tested with
- All suite tests: FBB-NG 79, URONode-NG 104, DXCluster-NG 32, Chat-NG 16, setup 22.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated, every app running, a line without an
  end closed only its own link, and mail and 7PLUS files forwarded each way over the node link.
- The MySQL archive with MariaDB 11.8.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.30.

### Known issues
- As in 0.1.28: ROSE has not been tried with an FPAC node.

## 0.1.30 — pre-release beta — 2026-12-22

### Fixed
- **URONode-NG: mail from BPQ partners could stop halfway until the 5-minute timeout.** The node answered a group of
  packets with several acknowledgements within a millisecond. When the internet swapped two of them, BPQ lost its place
  and sent nothing more on that link. A group now gets one NET/ROM acknowledgement, and on AXUDP links a new
  acknowledgement number keeps 50 ms away from the previous one. Tested with LinBPQ 6.0.26.1 and packets swapped on
  purpose. It does not help when packets arrive more than 50 ms out of order.

### Tested with
- All suite tests: FBB-NG 70, URONode-NG 97, DXCluster-NG 26, Chat-NG 10, setup 22.
- LinBPQ 6.0.26.1 with packets swapped on purpose: 0.1.29 stalled, 0.1.30 finished every transfer.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated, every app running, and 10 bulletins
  forwarded each way over the node link.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.29.

### Known issues
- As in 0.1.28: ROSE has not been tried with an FPAC node.

## 0.1.29 — pre-release beta — 2026-12-22

### Fixed
- **URONode-NG: a link could stop sending and still look connected.** When an acknowledgement came late and the answer
  to the node's "did you get that?" was then lost, the node never asked again: it still received on that link but sent
  nothing until one end closed it. It now keeps asking until it is answered, and closes the link if the other end is gone.

### Tested with
- All suite tests: FBB-NG 70, URONode-NG 95, DXCluster-NG 26, Chat-NG 10, setup 22. The new one loses the answer on
  purpose and checks that the node asks again.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated, every app running, and mail forwarded
  between them over the node link.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.28.

### Known issues
- As in 0.1.28: ROSE has not been tried with an FPAC node.

## 0.1.28 — pre-release beta — 2026-12-21

### New
- **URONode-NG: ROSE, the network of FPAC nodes and RATS switches (first step).** The node can link to ROSE neighbours,
  call a station with `C <call> <address>`, and answer calls to the node, the BBS, the cluster and chat at its own
  10-digit address. Neighbours and routes are typed in on the new **ROSE** page. Off until you turn it on. It does not
  relay calls for other nodes or learn routes yet. Tested both ways with the ROSE in the Linux kernel, which FPAC uses,
  but not with an FPAC node.

### Fixed
- **URONode-NG: data out of order after a link was reset.** When the other end restarted an AX.25 link (SABM on a link
  that was up), the frames it had not acknowledged were sent again in reverse order. They now go oldest first.
- **URONode-NG: floods of repeated frames with Linux nodes.** When the network between two nodes mixed up the order of
  frames, a frame that came twice was asked for again, and on a fast link the two ends could keep each other busy with
  thousands of copies a second. Frames we already have are no longer asked for again.
- **FBB-NG: satellites with catalogue numbers from 100000 up** were skipped without a word. Space-Track writes these
  numbers with a letter first (Alpha-5: `A0000` is 100000); they are now read from bulletins and CelesTrak, and can be
  looked up either way.
- **FBB-NG: a bulletin with spaces in its distribution was forwarded with the wrong address.** The answer to
  "@ distribution" was stored as typed, and the partner BBS then read the wrong addressee, distribution and BID. A
  distribution or BBS address that can't be used is now explained and asked again (Enter cancels), also for
  `S.. X @ Y`, `SC`, the web console and mail by email. A message already stored with a broken address is not sent:
  the log says so and its forwarding shows *rejected*. Correct the address in the web console and use **Re-route**.
- **URONode-NG: a call out on a shared HF radio could go out on the wrong frequency.** With a channel schedule and
  HRD or rigctld tuning, `C <port> <call>` could start while the radio was still being tuned to another channel, or
  after tuning had failed. The node now waits for the right frequency, and refuses the call with the reason if the
  radio can't be tuned. A late answer from a slow radio is no longer taken for the answer to the next command (it
  made the node think the radio had moved). The schedule also no longer takes the radio back while a call is being set up.

### Tested with
- All suite tests: FBB-NG 70, URONode-NG 94, DXCluster-NG 26, Chat-NG 10, setup 22.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated, every app running and the node link
  between them as before. On both, calls out on a shared radio with stand-ins for Hamlib rigctld and the modems: the
  radio still tuning, slow, refusing, not answering in time and not connected.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.27.

### Known issues
- ROSE has not been tried with an FPAC node. Under heavy load, a network that delivers small packets out of order can
  still lose a few lines of a ROSE call.
- Sharing a radio on HF has not been tried on the air yet, nor the new tuning checks with HRD Rig Control or a real
  radio. Reports welcome.
- When a radio is set to be tuned by HRD or rigctld and that program is not running, calls out on a port with a
  channel are refused. For a radio set by hand choose *Nothing* on the Radios page.
- A NET/ROM link on the HF packet port holds the radio while it is up: set NET/ROM quality 0 on that port.

## 0.1.27 — pre-release beta — 2026-12-11

### New
- **URONode-NG: HF packet on a shared radio, and a channel schedule.** KISS (Direwolf, SoundModem) and 6PACK ports
  now have a **Radio** name too, so 300-baud HF packet can share one HF radio with VARA HF, ARDOP, FreeDATA and
  Pactor. All listen at once and the first one a station connects to gets the radio: the station that calls picks
  the mode. While another port has it, a packet port sends nothing (no answer to a connect, no beacons or NODES).
  A new **Radios** page shows who has each radio and can tune it through HRD Rig Control or Hamlib rigctld (rigctld
  can set the mode too) on a **channel schedule**: dial frequency, the ports that listen there, UTC hours and days.
  Several channels on at once are scanned (dwell time per channel); it never moves during a session or while a
  station is calling, and `C <port> <call>` first tunes to that port's channel. The page also says how to let
  several programs share the radio's sound card on Windows (untick *exclusive control*) and Linux.

### Tested with
- All suite tests: FBB-NG 61, URONode-NG 75, DXCluster-NG 26, Chat-NG 10, setup 22.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe): updated from 0.1.26, every app and the node
  link between them as before. On the Debian one a shared radio with an HF packet (KISS) port and a VARA HF port,
  tuned through a stand-in for Hamlib rigctld: frequency and mode set for each channel, scanning between two
  channels, the port that is not on the channel shown as not listening / not sending.
- Clean Debian 13 and Windows 11 machines: fresh install and update from 0.1.26.
- On the air (2026-12-11): VARA FM and Direwolf (packet) sharing one VHF radio and its sound card worked.

### Known issues
- On HF not yet tried on the air (Direwolf 300 bd, VARA HF and ardopcf taking turns). Reports welcome.
- HRD Rig Control tunes the frequency but the node can't set the mode through it; set the mode on the radio, or use
  rigctld.
- A NET/ROM link on the HF packet port holds the radio while it is up: set NET/ROM quality 0 on that port.

## 0.1.26 — pre-release beta — 2026-12-10

### New
- **URONode-NG: APRS.** A new **APRS** page in the node's side menu (everything off until the sysop switches it
  on). Per KISS or AXUDP port: a **digipeater** (*Fill-in* repeats `WIDE1-1` and the node's call; *Wide* also
  `WIDEn-N` up to the largest n you set), New-N rules, traced, with duplicate checking. An **iGate** to APRS-IS
  (`rotate.aprs2.net` or a regional server, with the APRS call and its passcode; without a passcode it logs in
  receive only), per port: what is heard there goes to APRS-IS, and optionally APRS-IS messages for stations heard
  there lately go back out on RF. **Beacons** for the station or objects (a repeater, a net) on chosen ports and/or
  APRS-IS. **Positions heard** (plain, compressed, Mic-E, objects, items) with locator, distance and bearing, on a
  small plot around the node and in a table.
- **URONode-NG: Winlink RMS gateway.** A new **Winlink** page makes the node a Winlink RMS gateway for packet,
  VARA, ARDOP and Pactor users: a station running Winlink Express, Pat or another client connects to the gateway
  call (e.g. `N0CALL-10`), the node does the CMS's secure gateway login with the gateway call's Winlink password,
  then passes the user's own B2F session through unchanged. Channel details (frequency, mode, power, antenna,
  hours, service code) are on the page; with a Winlink web-service key the node reports the channel hourly. You
  need a Winlink account and gateway authorisation for the gateway call first: the steps are on the page and in
  the node's README. Off until switched on.
- **URONode-NG: FreeDATA ports.** FreeDATA (a free HF modem) has a socket interface modelled on VARA's: add a
  port with **Ports → + FreeDATA port** (or choose FreeDATA as a VARA port's program). One session at a time; text
  only for now (the node prompt, chat, reading mail), not binary forwarding, because FreeDATA's interface passes
  text a piece at a time.
- **URONode-NG: INP3 for NET/ROM.** Tick **INP3** on a port (Ports → Edit → NET/ROM) to swap measured link times
  with BPQ and XRouter neighbours that have INP3 on too: L3RTT every 60 s, routing information (RIF) with transport
  time and hops, changes sent within seconds and lost nodes dropped everywhere at once. Routes with a time are
  used before quality-only routes; **N <node>**, **R**, the Nodes page and the Neighbours table show the times.
  Off by default.
- **URONode-NG: 6PACK TNCs.** **Ports → + 6PACK port** drives a TNC2 (or clone) with 6PACK firmware through a
  serial-to-TCP bridge (e.g. ser2net in raw mode): finds the TNC, packs frames with the checksum, and does the
  channel access itself (DCD, persistence, slot time, TX delay), as the Linux kernel's 6pack driver does.

### Tested with
- All suite tests: FBB-NG 61, URONode-NG 69, DXCluster-NG 26, Chat-NG 10, setup 22.
- Two linked test stations (Debian 13 .deb and Windows 11 setup .exe), each feature on its own and then all five
  together: APRS positions and digipeating between the stations over AXUDP, beacons, iGate sign-in to APRS-IS
  (receive only); Winlink gateway against a stand-in CMS (secure login checked against the published test values of
  an open Winlink client); FreeDATA against a stand-in for FreeDATA 0.18.2's socket interface; INP3 between the two nodes (both
  saw each other speak INP3, routes with times); 6PACK through a stand-in radio between the two nodes (connect,
  commands, NODES heard).

### Known issues
- Not yet tried against the real thing: the Winlink CMS, FreeDATA itself, INP3 with BPQ or XRouter, and a real
  6PACK TNC. Reports welcome.
- APRS: the node's destination is `APZURN` (experimental) until a tocall is registered.

## 0.1.25 — pre-release beta — 2026-12-08

### New
- **One Settings screen for the whole station, the same in all four consoles.** Settings now has tabs: **Station**,
  then **BBS · Chat · Cluster · Node**. Station holds what the apps share, entered once: callsign, name, QTH,
  locator, postcode, BBS address, host name, web consoles on the LAN or this computer only, one password for all
  apps, and a table of the apps with their SSID (→ call), NET/ROM alias, telnet and web ports, running or not.
  Each app's tab has all of that app's own settings (the cards its old Settings page had). Whichever console you
  are in, you can set up every app from there; one Save saves all tabs.
- **Switch apps on and off.** Each app has an on/off switch on Station. An app switched off is stopped and not
  started at boot (Linux service disabled, Windows task removed with its firewall rules); its settings and data
  stay, so switching it back on brings it back as it was. Its tab is greyed, and it disappears from the app
  switcher, the landing page and the node's connections. At least one app stays on.
- **Connections between the node and the other apps, shown on both sides.** How the node reaches the BBS, chat
  and cluster on the same computer (offered or not, the NET/ROM alias:call, the node command such as `BBS` and
  how many letters it needs, whether the app logs users from the node in by callsign) is one setting, shown under
  Node for all three and under each app for its own. Change it on either tab and the other shows the same; Save
  writes the node's applications and aliases and the app's trusted host. Applications and aliases you added that
  point elsewhere are left alone.

### Changed
- **Station values are written only when they change.** Saving on Station writes into each app's settings file
  only the values that changed (a copy of the old file is kept as `<file>.bak-<time>`) and restarts only the apps
  it changed. A value you had made different in one app (say a longer QTH for the BBS) is shown on that app's tab
  as "set differently" and kept until you change it on Station.
- **`packet-suite-setup` keeps the node's own applications and aliases and other trusted hosts** when it is run
  again, instead of replacing those lists. New option `--apply` does now what Settings asked for, if it ever
  seems stuck.

### Upgrading
- Nothing to do. The installer backs up every app's settings file and the setup answers into
  `packet-suite/backup-<time>/` (`/var/lib/packet-suite` on Linux, `C:\ProgramData\PacketSuite\packet-suite` on
  Windows), then makes or completes the station file from what the apps' files hold now. No app's settings
  change until you change something and Save. Stations set up by hand (without `packet-suite-setup`) get a
  station file the same way.

### Tested with
- All suite tests: FBB-NG 61, URONode-NG 50, DXCluster-NG 26, Chat-NG 10, setup 22.
- Upgraded from 0.1.24 on the Debian 13 test VM (.deb) and the Windows 11 Pro test VM (setup .exe, silent): the
  apps' settings files unchanged, the station file completed, a backup of every settings file made.
- On both: each app switched off and on (alone and together, including the app whose console was in use and the
  node), the node's connections changed from the Node tab and from each app's tab, station values (QTH, locator)
  written only where they changed; services, Windows tasks and firewall rules followed.

## 0.1.24 — pre-release beta — 2026-12-08

### New
- **DXCluster-NG: spotter country and DX country filters.** The Spots page and the World map have two searchable
  drop-downs: *Spotter country* shows only spots posted by stations in the chosen countries (e.g. only from the
  USA), *DX country* only spots of stations in the chosen countries (e.g. only Fiji). Pick one or more in each;
  both together narrow further (USA spotters AND Fiji DX); none chosen = no filter. The list is every entity in
  the node's cty.dat, with its flag, so it follows country file updates; WAE-only entries (Sicily, Shetland …) are
  marked WAE. The spotter's country comes from the same lookup as the spotter's flag, so the filter always agrees
  with the flag shown (a skimmer spotter like `DK9IP-#` counts as Germany). Your choice is kept with your other
  web settings, so it follows you to any browser. The spots API takes it too: `/api/spots?spotterDxcc=K&dxcc=3D2`
  (cty.dat primary prefixes). On telnet the same is `ACCEPT/SPOTS by_dxcc K and call_dxcc 3D2`, which now also
  understands skimmer spotters.
- **Chat-NG: Terminal page.** Your own chat session in the browser, the same as telnet: type to chat, `/`
  commands, the welcome and user list as telnet shows them. You are in the chat from either the Terminal or the
  Chat page, not both: opening one closes the other.

### Changed
- **All four web consoles: the side menus look alike.** Each has a Terminal, the home page (Dashboard, or Chat in
  Chat-NG) is first, My account is last, and everything in between is in A–Z order. Before, Terminal was near the
  top in URONode-NG and near the bottom in FBB-NG. FBB-NG's Stats and Files icons now match the other apps.
- **DXCluster-NG: "Console" is now "Terminal"** for everyone (it was already your own cluster session, as on
  telnet), and it shows what you typed like the other Terminals do. Old `#/console` links still open it.

### Tested with
- All suite tests: FBB-NG 61, URONode-NG 50, DXCluster-NG 26, Chat-NG 5, setup 14.
- Debian 13 test VM, in a browser: Spotter country USA and DX country Fiji showed only US-spotted Fiji spots, kept
  after a reload and on the World map; live telnet spots were shown or hidden by the same filters. Chat-NG Terminal
  (`/u`) and DXCluster-NG Terminal (`SH/DX`) answered; all four side menus checked.
- Installed over 0.1.23 on the Debian 13 test VM (.deb) and the Windows 11 Pro test VM (setup .exe, silent).

## 0.1.23 — pre-release beta — 2026-12-08

### Fixed
- **Web consoles: pasting several lines sent them as one long line.** The Terminal input is one line, so the
  browser turned pasted line breaks into spaces: a bulletin pasted after SP/SB in the FBB-NG Terminal was stored
  as one wall of text. Pasting text with line breaks now sends each line on its own, in order, as if Enter was
  pressed after each one; blank lines are kept (paragraph breaks). Text after the last line break stays in the box
  to finish and send with Enter. More than 200 lines asks first. Same for the URONode-NG Terminal, the
  DXCluster-NG Console and Chat-NG (where blank lines are skipped).
- **URONode-NG: "NODES broadcast" log line for a port that doesn't broadcast.** When a port came up the log said
  "NODES broadcast on fm991 (port up)" even with NODES broadcast off for that port, though nothing was sent. The
  line now names the ports the broadcast really went out on, and isn't written when there were none.

### Changed
- **URONode-NG: quieter neighbour link log.** A NET/ROM link closes when it has been idle and opens again when
  there is traffic, so the log said "link to neighbour … is up" dozens of times a day (about 85 a day for one
  neighbour). The node now logs "is up" only the first time and after a link was really lost, and logs the loss
  itself as a warning ("link to neighbour … lost: no answer from …"); a normal close and reopen is not logged.

### Tested with
- All suite tests: FBB-NG 61, URONode-NG 50, DXCluster-NG 20, Chat-NG 4, setup 9.
- Debian 13 test VM, in a browser: FBB-NG Terminal `SP`, then one paste of subject, body with a blank line and
  `/EX`; the message was stored with its line breaks. URONode-NG Terminal: one paste of `N`, `MH`, `P` ran N and MH
  in order and left `P` in the box.
- Installed over 0.1.22 on the Debian 13 test VM (.deb) and the Windows 11 Pro test VM (setup .exe, silent).

## 0.1.22 — pre-release beta — 2026-12-06

### Fixed
- **FBB-NG: a working MBL forward session wasn't logged.** When FBB-NG calls a JNOS (or other MBL/RLI) partner
  and the session works, it now logs `session done (MBL): N sent`, as B/B1/FBB sessions already did. Before,
  only failures were logged, so a partner like N2MH-2 looked as if every call failed. Messages the partner
  refuses with NO are now counted as rejected.
- **FBB-NG: resuming a broken B1 transfer to a BPQ BBS failed.** When a forward session drops mid-message, BPQ
  asks for the rest next time (`!offset`). FBB-NG put the 6-byte restart header inside the first data block and
  skipped 6 bytes too many, so BPQ answered `*** Restart Header Missing.` and hung up, again on every call until it
  gave up on the message (seen with AE7GE). FBB-NG now sends the header as its own 6-byte block, then the data from
  the offset, as LinBPQ and LinFBB do.

### Tested with
- All suite tests: FBB-NG 61 (a new one rebuilds a B1 restart the way LinBPQ does and decodes it; every forward
  protocol is checked for its "session done" line), URONode-NG 47, DXCluster-NG 20, Chat-NG 4, setup 9.
- Installed over 0.1.21 on the Debian 13 test VM (.deb) and the Windows 11 Pro test VM (setup .exe, silent): all
  apps start and answer on their ports.
- Not tried against a live BPQ restart (that needs a transfer to break partway).

## 0.1.21 — pre-release beta — 2026-12-05

### Fixed
- **URONode-NG: BPQ BBSs that forward through the node sat idle.** A BPQ BBS that connects to the node and then
  types the BBS's call (`C NA7KR-1`) was handed straight to FBB-NG without the `*** Connected to` line. A BPQ
  forward script waits for "Connected" after each `C` line before it sends its SID, so it never started: the
  session sat idle until the node's 10-minute timeout, and our own forwarding calls to that BBS meanwhile got
  "Already Connected". The node now sends `*** Connected to SALBBS:NA7KR-1` first, as other nodes do.

### Tested with
- All URONode-NG tests (a new check that "Connected to" comes before the BBS's SID).
- Linux test station: a BPQ-style login to the node, `C` to the BBS, wait for "Connected", BPQ SID → the BBS
  took it as a partner and started a B1F session.

## 0.1.20 — pre-release beta — 2026-12-04

### Fixed
- **FBB-NG web Terminal page:** what you typed did not show — the line was sent, but the page never put it on
  the screen. Each line now appears after its prompt, as on telnet (`Subject : my title`); a password shows
  as dots. Questions such as `Subject :` no longer get an extra line break on the web page.

### Changed
- **FBB-NG waits for connected users before stopping.** When the BBS is stopped or restarted (an update, a
  reboot) while people are connected or a forwarding session is running, it turns new connections away
  ("shutting down, please try again in a few minutes"), tells connected users it will stop when they sign
  off, and waits for them, up to 5 minutes (`limits.shutdownWaitMin` in fbb.json; 0 = don't wait).
  Forwarding and YAPP transfers are left to finish without a message. Stopping it a second time stops at
  once. The systemd unit allows 6 minutes for this (`TimeoutStopSec=6min`).

### New
- `scripts/radio-pc/Setup-Radio-PC-for-Direwolf.ps1`: sets up Direwolf on a Windows PC for sound-card
  packet with a radio's USB audio (KISS on port 8001 for URONode-NG).

### Tested with
- Linux test station: a message typed on the web Terminal page shows every line; a stop with a user
  connected warned the user, turned a new connection away, and stopped as soon as the user signed off.
- All FBB-NG tests.

### Known issues
- An update of the package restarts the BBS, so it can take up to 5 minutes while someone is connected.

## 0.1.19 — pre-release beta — 2026-12-03

### Fixed
- **FBB-NG file server, YAPP (YD / YU):** after sending a file, the BBS started its two-minute wait for the end-of-file answer as soon as the file was queued, not when it had reached the other station. A long file over the radio or a slow Internet link could fail right at the end with "no end-of-file ack". Every wait for an answer now starts once the link has carried what was sent (on AX.25: once every frame is acknowledged).
- **FBB-NG YAPP:** when the other side refused or cancelled a transfer with a reason, the BBS misread the reason's length and hung for two minutes; it now answers at once, and a sender's cancel reason no longer ends up read as a command.

### Changed
- The 7PLUS and LZHUF (compressed forwarding) code is now shared with DigiStation, one copy for both. Nothing changes in use.

### Tested with
- YAPP tests: a file byte for byte both ways, a link slower than the answer timeout, an upload over the size limit refused at once.
- YD of a 98 MB file from FBB-NG to DigiStation 0.1.9 over Telnet: identical, in 7 seconds.
- LZHUF forwarding between the two test stations (Linux and Windows): 7 messages each way in one session, up to 30 KB, random and 7PLUS bodies, all byte-identical.

## 0.1.18 — pre-release beta — 2026-12-03

### New
- **FBB-NG Stats: bulletins by To.** Which categories bulletins are addressed to (ALL, DX, 7PLUS, WX, KEPS …), most used first, plus messages in by type. Grafana gets "Bulletins by To" as a top list and as a chart over time. Messages counted before are filled in once from the messages still on the BBS.
- The MySQL `events` table gets a column `d` (who a message is to); the app adds it to an existing table when it connects.

## 0.1.17 — pre-release beta — 2026-12-03

### New
- **FBB-NG Stats: top senders and subjects.** "Top senders (all messages)" counts who wrote every message received, wherever it was written (next to "Top writers (here)"), and a scrolling "Subjects" list shows every subject in the period, most used first (up to 500). Subjects of messages counted by 0.1.16 are filled in once from the messages still on the BBS.
- **URONode-NG Stats: nodes per NET/ROM partner.** For each partner: how many nodes it gives a route to now, how many it is the best route to, and the average over the period (sampled every 15 minutes), plus a "Nodes known" tile and a chart of the NET/ROM table's size.
- **Grafana:** the NA7KR Packet dashboard gets "Top senders", a "Subjects" table, "Nodes known" and "Nodes per NET/ROM partner".
- The MySQL `events` table gets a text column `c` (the message subject); the app adds it to an existing table when it connects. Schema in docs/stats-mysql-grafana.md.

### Fixed
- The MySQL archive re-sent at most 5,000 changed rows per round and missed the rest; it now sends them all.

### Known issues
- Subjects of messages already deleted from the BBS before this version can't be filled in.
- Nodes per partner start counting when this version starts.

## 0.1.16 — pre-release beta — 2026-12-03

### New
- **Stats page on the node, the BBS and the chat server**, like DXCluster-NG's: Day, Week, Month, Year and All years, in UTC, for everyone signed in; "Logins by user" only for the sysop.
  - **URONode-NG:** logins by how they came in (telnet, web, NET/ROM, RF, AXUDP, VARA, ARDOP, Pactor) and by port, NET/ROM circuits per node, frames in and out per port, most heard stations.
  - **FBB-NG:** messages in (personal, bulletins, NTS traffic; written here or forwarded in, and from which partner), messages forwarded out, forwarding sessions per partner (with failures), logins, top writers. The first start copies the logins and messages fbb.db already has, so the page does not start empty.
  - **Chat-NG:** messages (here and from linked nodes), talkers, topics, logins, link sessions per chat node and how long they were up.
- **Settings → MySQL archive** in all three, as in DXCluster-NG: copies the stats to MySQL / MariaDB (an `events` table; default databases `uronode`, `fbb`, `chat`), where nothing is purged, and the Stats page then reads from it. Off unless switched on; the password is never sent back to the browser. Without it each app keeps about a year (URONode-NG and Chat-NG in a new `stats.db`, FBB-NG in fbb.db).
- The page, the log and the MySQL copy are one shared piece of code (packages/common) for the three apps.
- **Grafana:** `grafana/mkpacket.py` makes one "NA7KR Packet" dashboard for all four apps from their MySQL archives.
- **docs/stats-mysql-grafana.md:** how to make the database and account, switch the archive on, add the Grafana dashboard, and the table schemas.

### Known issues
- The node, BBS and chat start counting when this version starts (FBB-NG excepted, see above): earlier logins, circuits, frames and chat lines were not recorded.
- DXCluster-NG keeps its own Stats page and archive code for now.


### New
- **Node: Data2G.** Data2G, a free open-source HF modem (Windows, Linux, macOS, Raspberry Pi 4/5 on a 64-bit OS, github.com/arodland/Data2G), has a VARA-compatible interface, so a VARA port now offers "Data2G" as its program, with the 500 / 2300 / 2750 Hz bandwidth choice (500 Hz keeps it in a narrow segment). Its ports default to VARA's 8300/8301: give it its own (e.g. 8500) if VARA runs on the same computer. It keys the radio itself (Hamlib CAT, RTS/DTR, CM108 or VOX), or says PTT ON/OFF and the node keys it through HRD or rigctld. On the air it only talks to other Data2G stations.

### Tested with
- Two real Data2G 0.6.0 modems on Linux joined by Data2G's own audio pipes (no sound card): a station called the node (prompt, a command, BYE) and a node user called out (text both ways, far end hung up), at 2300 Hz and at 500 Hz.

### Known issues
- No Radio PC setup script for Data2G yet: set it up in its own settings (see the setup page).
- Not yet tried on the air.

## 0.1.14 — pre-release beta — 2026-12-01

### New (DXCluster-NG)
- **Watch list export and import** on the Watch list page: **Export** saves it as a file, **CSV** for a spreadsheet, and **Import…** adds watches from a file exported here, from another DXCluster-NG, from DigiStation, or a CSV. Watches you already have are updated, not doubled.
- In **DigiStation**'s DX cluster window, a spot's frequency is a button that tunes your radio (through DigiStation's rig control). In a browser nothing changes.

### Fixed
- **BBS: 7PLUS short names.** Files FBB-NG encodes now get the same 8.3 name as the original 7PLUS gives them when the name has spaces or symbols (`Station Photo 2026.jpg` → `STATION_.JPG`, was `STATIONP.JPG`), so other stations' error reports match. Decoding was not affected.

## 0.1.13 — pre-release beta — 2026-12-01

### New
- **Node: Mercury.** Mercury, Rhizomatica's free open-source HF modem (Windows, Linux, macOS, Raspberry Pi), talks to programs exactly like VARA, so a VARA port now offers "Mercury" as its program. Run Mercury on its own ports (e.g. 8400) so it doesn't clash with VARA. It keys the radio itself (Hamlib or RTS), or says PTT ON/OFF and the node keys it through HRD or rigctld. On the air Mercury only talks to other Mercury stations (1.9.25 and newer).
- scripts/radio-pc/Setup-Radio-PC-for-Mercury.ps1 downloads Mercury, starts it at logon on the radio's sound card on port 8400, and lets only the node in.

### Tested with
- Two real Mercury 1.9.26 copies on one PC through a virtual audio cable: a station called the node (prompt, a command, BYE) and a node user called out (text both ways), at about 3.7 kbps in 2300 Hz.

## 0.1.12 — pre-release beta — 2026-12-01

### New
- **Node: Pactor I through a PK-232MBX.** An AEA / Timewave PK-232MBX (firmware 7.x) can now be a node port: Ports → + Pactor (PK-232) port. The node puts it into AEA host mode (as BPQ does), calls out with "C <port> <call>", answers calls while "Stations may connect in" is on (Pactor standby), and hands the link back and forth as Pactor needs. The PK-232 keys the radio itself.
- The PK-232 sits on a serial port (a USB-serial adapter is fine) of the radio's computer. scripts/radio-pc/Setup-Radio-PC-for-PK232.ps1 installs a small relay there that passes that serial port to TCP port 8232, for the node only.
- A Pactor port takes turns on the radio with VARA and ARDOP ports that have the same Radio name.
- Radio PC scripts can now set up Hamlib rigctld (or no PTT) instead of HRD, and let ardopcf key the radio itself over CAT or RTS.

### Known not to work yet
- Not yet tried with a real PK-232: only against a stand-in that follows BPQ's AEA driver. The PK-232MBX manual's host-mode chapter wasn't available, so expect fixes after the first real test.
- One mode at a time: while the node has the PK-232 in host mode for Pactor it isn't a KISS packet TNC.

### Tested with
- A stand-in PK-232 (host mode, polling, changeover, calls in and out). The relay on a Windows test PC (no serial port there, so only the network side).

## 0.1.11 — pre-release beta — 2026-11-30

### New
- **Node: ARDOP ports.** URONode-NG can now use ARDOP through ardopcf, the free sound-card modem used by Winlink RMS stations and BPQ nodes (Windows and Linux). Add it under Ports → + ARDOP port: the computer running ardopcf, its command port (8515), the widest bandwidth (200, 500, 1000 or 2000 Hz), and whether stations may connect in. Users call out with "C <port> <call>"; one session at a time, no digipeaters.
- ardopcf keys the radio itself (its -p / -c options), or the node keys it through HRD or rigctld as for VARA HF.
- An ARDOP port shows the same live activity as a VARA port: channel clear / signal heard / transmitting, ARDOP's state, station IDs and pings heard, calls and connects.
- **Node: VARA and ARDOP on one radio.** Give the ports the same Radio name (e.g. VARA HF and ARDOP on the FTDX10 and its one sound card). Both listen; while one has a session or is calling, the others stop listening and refuse calls ("the radio is in use by port …"), so only one transmits. They listen again when it is over.

### Tested with
- A stand-in ardopcf, and two real ardopcf 1.0.4.1.3 copies on one PC through a virtual audio cable.

## 0.1.10 — pre-release beta — 2026-11-30

### New
- **Node: see what a VARA port hears.** Under Ports, each VARA port now shows live whether the channel is clear, a signal is on the frequency, or the node is transmitting, the S/N and speed during a link, and a list of what VARA reported: signals heard on the frequency (and for how long), VARA CQs it decoded (VarAC, VARA Chat), stations calling the node, calls the node made, and connects and disconnects. CQs, calls and connects also go to the node's log.
- VARA decodes only VARA CQs and calls to the node, not other stations' contacts, so this is not a heard list like on packet.

### Tested with
- A stand-in VARA. The live NA7KR VARA HF port.

## 0.1.9 — pre-release beta — 2026-11-30

### New
- **Node: VARA ports can key the radio through HRD or Hamlib.** VARA HF cannot key a radio over CAT or a COM port itself (its only choice is EA5HVK's RA-Board): it tells the program using it "PTT ON" and "PTT OFF", and that program keys the radio. The node now does this through Ham Radio Deluxe's Rig Control (TCP port 7809) or Hamlib's rigctld (port 4532), normally running on the computer with the radio and VARA. Set it on the VARA port under "Who keys the radio".
- For safety the node unkeys the radio if VARA never says PTT OFF within 60 seconds (adjustable), and at once if VARA goes away or the port is stopped.
- Allow only the node to reach HRD's or rigctld's port: like VARA's, they have no password.

### Fixed
- A VARA port shutting down no longer logs it as "lost VARA".

### Tested with
- A stand-in HRD and rigctld; not yet on the air.

## 0.1.8 — pre-release beta — 2026-11-30

### New
- **Node: VARA ports.** URONode-NG can now use VARA FM, VARA HF or VARA SAT, EA5HVK's sound-card modems, as a port. VARA runs on the computer the radio is connected to (it can be another computer on your network) and keys the radio itself; the node talks to it over VARA's TCP ports (8300 for commands, 8301 for data). Add it in the node's web console under Ports → + VARA port.
- Stations calling the node's call over VARA get the node prompt; calling the BBS, cluster or chat call (an application call) goes straight to that program.
- Users call out with `C <port> <call>`, and on VARA FM also `C <port> <call> via <digi> [<digi>]`.
- VARA carries one session at a time, so a second user is told the port is in use. VARA is not AX.25: no NET/ROM or digipeating over it.
- VARA itself is not included: each station installs it from EA5HVK's site. The free version works at its lowest speed; a VARA licence ($75) unlocks the full speed.

### Tested with
- Two copies of VARA FM 4.4.3 on Windows 11 joined by a virtual audio cable: a station calling the node, a user calling out, text both ways, and hanging up from either end. VARA HF 4.9.3 on another computer answered over the network. Not yet tried on the air.

## 0.1.7 — pre-release beta — 2026-11-30

### New
- **Cluster: country flags.** The cluster web console shows a small flag in front of the DX call and in front of the spotter's call on the Spots and Dashboard pages, in the map's station list and in the call lookup. Point at a flag to see the country name. The country comes from the cty.dat country file. Islands and other DXCC entities without a flag of their own show the flag of the country they belong to, for example Alaska and Hawaii show the US flag and the Canary Islands show the Canaries flag. England, Scotland, Wales and Northern Ireland each have their own flag. A few entities, like Spratly and the Sovereign Military Order of Malta, have no flag.

### Tested with
- Both test stations (Debian 13 and Windows 11) upgraded from 0.1.6, and the live NA7KR-2 cluster.

## 0.1.6 — pre-release beta — 2026-11-30

### Fixed
- **Cluster: a second login to a slow partner node.** Some nodes take a couple of minutes after login before the link starts (AR-Cluster 6.6 on its DX Spider port takes about two). While waiting, the cluster's retry timer opened a second connection to the same node, which the far end dropped; against a DX Spider node a second login can also close the first. The cluster now waits for the first attempt to finish before trying again.

### Tested with
- The live NA7KR-2 cluster linked to W7JD-1 (AR-Cluster 6.6.247.15, DX Spider node port) and PI1ZTM-7 (DXSpider 1.57).

## 0.1.5 — pre-release beta — 2026-11-29

### Fixed
- **Sysop locked out of the BBS:** ticking "Is a BBS" on the sysop's own callsign (easy to do when your BPQ BBS uses the same call) hid the sysop's password from the BBS, so the BBS web page said "Wrong callsign or password" even for the right one, and telnet gave only a bare `>`. A sysop now always signs in as a person, and the console no longer lets you tick "Is a BBS" on a sysop: a BBS with your callsign is added under Forwarding, Add partner instead. Installing 0.1.5 lets a sysop who was locked out this way sign in again.
- **BBS forwarding stuck at `>`:** a BBS (BPQ32, LinBPQ, FBB …) that called in with an FBB forwarding SID but wasn't set up as a forwarding partner got a bare `>` and both sides waited forever. It is now told "… is not a forwarding partner …" and disconnected, and the BBS log says which call to add under Forwarding.
- **A partner BBS with the sysop's own callsign** (your BPQ32 as K7EK, you as K7EK): when you sign in by telnet you get the normal BBS prompt; the session turns into forwarding only when your BBS sends its SID.

### New
- **Reset sysop password**, for when you can't sign in at all: Start menu → Packet Suite → Reset sysop password (Windows), or `sudo packet-suite-setup --new-password` (Linux). It writes a new starting password to `INITIAL-SYSOP-PASSWORD.txt` in the packet-suite data folder; sign in with it and choose your own. Nothing else changes and the apps keep running.

### Tested with
- A fresh Windows 11 install: first sign-in with the starting password, forced change, sign-out, sign-in, app restart, Windows reboot; the BBS flag on the sysop's own call before and after the upgrade; the reset from the Start menu.

## 0.1.4 — pre-release beta — 2026-11-26

### Fixed
- **Setup didn't show what you typed:** at the keyboard, the answers to `packet-suite-setup` (Windows and Linux) were taken but not shown on screen, so a typing slip went unnoticed and could leave a wrong callsign. What you type now shows as normal. Ctrl+C during the questions now stops setup without changing anything.

### If setup took a wrong answer
- Run the setup again (Windows: Start menu → Packet Suite → Packet Suite setup; Linux: `sudo packet-suite-setup`). Your earlier answers are offered in [brackets]; type over the wrong ones.
- The answers are kept in a plain text file you can open in an editor: `C:\ProgramData\PacketSuite\packet-suite\setup.json` on Windows (open Notepad as administrator), `/var/lib/packet-suite/setup.json` on Linux. Run the setup again afterwards to apply them.
- Your first sign-in is your **callsign** with the starting password from `INITIAL-SYSOP-PASSWORD.txt` in that same folder.

## 0.1.3 — pre-release beta — 2026-11-25

### New
- **Landing page tells you when a new version is out:** it checks `packet.na7kr.radio/downloads/latest.json` at most every 6 hours and shows a notice with a link to the release notes and download; the footer shows the installed version. Set `"updateCheck": false` in the setup answers to switch the check off.
- **Message age** (BBS, both off unless you set them): a message-filter condition "older than N days", counted from the message's original date (its oldest R: line), to hold, kill or archive stale mail that arrives late; and a housekeeping option to count bulletin and unread-mail lifetimes from that original date instead of from arrival.

### Fixed
- BBS web console: password boxes (a forwarding partner's passwords, a user's new password, the SYS password) no longer get filled in by the browser's saved login. A saved sysop password could land in a partner's "Password they use to log in here", which then blocked that partner's NET/ROM forwarding.

### Changed
- **Credits:** the LZHUF compression code now carries the copyright of FBB's `lzhuf.c` (F6FBB - Jean-Paul Roubelat, GNU GPL v3 or later) it was adapted from, alongside its original authors Haruyasu Yoshizaki and Haruhiko Okumura. New `CREDITS.md` lists the code, formats and programs the suite builds on.

## 0.1.2 — pre-release beta — 2026-11-25

### Changed
- **Licence:** the suite is now free software under the **GNU GPL v3 or later**. Every source file carries the licence notice, the full text is in `LICENSE`, and both installers include it (the Windows installer also includes Node.js's own licence for its bundled `node.exe`).
- **7PLUS rewritten:** FBB-NG's 7PLUS encoder/decoder is a new implementation written only from a description of the 7PLUS v2.2 file format (by DG1BBQ). The earlier version was a port of the original 7PLUS source, whose terms don't allow GPL use. Nothing changes for users: the files are identical to the original program's, and checked both ways against it, including error reports and correction files.

### Tested with
- 915 comparisons of old against new code on random files, with no differences; files exchanged both ways with the original 7plus program; 7PLUS bulletins forwarded between a Linux and a Windows test station and decoded on both.

## 0.1.1 — pre-release beta — 2026-11-25

The first downloadable release of the packet suite: FBB-NG (BBS), URONode-NG (node), DXCluster-NG (DX cluster) and Chat-NG (chat), with one installer for Linux and one for Windows. It has run NA7KR's live station since 2026-11-21, linked with BPQ32, LinBPQ, JNOS, FBB and DXSpider partners in the USA and Europe.

### New
- **One installer** per system: `packet-suite_0.1.1_all.deb` for Debian, Ubuntu and Raspberry Pi OS, and `PacketSuite-Setup-0.1.1.exe` for Windows 10 and 11. The Windows installer brings its own Node.js.
- **One setup** (`packet-suite-setup`): asks your call, locator, which apps, SSIDs and node alias once, and writes all four apps' settings, including the node's BBS, DX and CHAT commands and NET/ROM aliases (for example SALBBS, SALDX, SALCHT).
- **One password per user** for all four apps. Setup gives the sysop one starting password, which you change at the first sign-in.
- **Landing page** on port 8070: each app's call and alias, whether it's running, how to connect, and a link to its web console.
- Each app runs as its own service (systemd on Linux, a startup task on Windows), restarted if it stops. Removing the suite never deletes your mail, spots or passwords.
- Telnet ports answer on IPv6 as well as IPv4.

### Fixed (found on the air in the last days)
- Node: NET/ROM packets with a full 236 bytes of data were cut, losing 20 bytes each. This broke compressed (B1F) forwarding and long messages through the node.
- Node: compressed forwarding passes through the node unchanged, both when the BBS calls out and when a partner BBS calls in (`C NA7KR-1`, `C SALBBS` or `BBS`).
- Node: callers no longer see the BBS's login prompt; the BBS's own connects leave as its own call, not as an inverted SSID.
- Node: keeps its NET/ROM routes over a restart, and a port that comes up late still sends NODES at once.
- Node: NET/ROM settings follow the N2NOV recommendations (quality 203 on Internet links, NODES every 17 minutes).
- BBS: answers MBL reverse forwarding (`F>`) from JNOS.
- BBS: partner BBSs are told apart by full callsign (K7EK and K7EK-6 are different partners).

### Tested with
- Two fresh installs, Debian 13 and Windows 11, linked node to node: 1,376 messages forwarded in one compressed session, every one checked and identical.
- Live partners: LinBPQ (PI1ZTM, EA4RKC), BPQ32 (K7EK), JNOS 2.0 (N2MH, K7EK-6), FBB 7 (PI8ZTM), DXSpider (PI1ZTM-7), AR-Cluster (W7JD-2).

### Known issues
- **Beta**: expect rough edges, and keep a backup of your data folder.
- Linux needs Node.js 22.13 or newer. Debian's own package is older, so add NodeSource first (see the install steps).
- Windows: the installer is not code-signed, so Windows SmartScreen warns before it runs ("More info" → "Run anyway").
- Windows: the apps' log output is not saved to a file yet.
- Not yet tested: Xrouter, BPQ over KISS radio ports, Raspberry Pi hardware.
