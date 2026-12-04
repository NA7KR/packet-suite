# Radio PC scripts (Windows)

For a Windows PC that has the radio, VARA, ARDOP and HRD on it, with the packet node (URONode-NG) on another
computer. Run each in PowerShell **as administrator**. Also on https://packet.na7kr.radio/setup.html#radiopc.

| Script | What it does |
|---|---|
| `Setup-Radio-PC-for-node.ps1 -NodeIP <node> [-Ptt hrd\|rigctld\|none]` | VARA (8300/8301) and what keys the radio: `hrd` (default) relays port 7810 to HRD Rig Control, which only listens on 127.0.0.1; `rigctld` opens 4532 and, with `-RigModel 1042 -RigCom COM5 [-RigBaud 38400]`, starts Hamlib rigctld at logon (no HRD needed); `none` for VARA FM, VOX or a SignaLink. Only the node's address gets in. |
| `Setup-Radio-PC-for-ARDOP.ps1 -NodeIP <node> [-Audio "<sound card>"] [-CatCom COM5:38400 \| -PttCom COM6]` | Downloads ardopcf, starts it at logon on the radio's sound card (8515/8516, level page on 8514), lets only the node in. With `-CatCom` ardopcf keys the radio over CAT (TX1;/TX0;, change with `-KeyHex`/`-UnkeyHex`), with `-PttCom` by RTS; otherwise the node keys it through HRD or rigctld. |
| `Setup-Radio-PC-for-Mercury.ps1 -NodeIP <node> [-Audio "<sound card>"] [-HamlibModel 1042 -PttDevice COM5 \| -SerialPtt -PttDevice COM6]` | Downloads Mercury (free HF modem with VARA's interface), starts it at logon on the radio's sound card on TCP 8400/8401 (not to clash with VARA), lets only the node in. By default the node keys the radio (HRD/rigctld); with the options Mercury does. Node: a VARA port, program Mercury, port 8400. |
| `Setup-Radio-PC-for-PK232.ps1 -NodeIP <node> -Com COM4 [-Baud 9600]` | PK-232MBX for Pactor I: a relay (scheduled task at start-up, as SYSTEM) passes TCP 8232 to the PK-232's serial port, for the node only; it opens the COM port only while the node is connected. Without `-Com` it lists the serial ports. |
| `Setup-Radio-PC-for-Direwolf.ps1 -NodeIP <node> -PttCom COM7 [-Baud 1200\|300\|9600] [-Audio FT991]` | Direwolf (sound-card packet, no TNC): uses the Direwolf zip next to the script or downloads it, writes direwolf.conf (sound card, modem, PTT by RTS), starts it at logon in its own window, lets only the node in on KISS 8001 / AGW 8000. Without `-PttCom` it lists the COM ports. Node: a KISS-over-TCP port, host = this PC, port 8001. |
| `Check-Radio-PC.ps1` | Changes nothing: writes what listens on those ports, the relay, firewall rules and ardopcf's log to Check-Radio-PC.txt. |

Only one program can use the radio's CAT COM port: HRD, rigctld or ardopcf. VARA HF can't key the radio itself, so
it needs HRD, rigctld or VOX.
