# Radio PC scripts (Windows)

For a Windows PC that has the radio, VARA, ARDOP and HRD on it, with the packet node (URONode-NG) on another
computer. Run each in PowerShell **as administrator**. Also on https://packet.na7kr.radio/setup.html#radiopc.

| Script | What it does |
|---|---|
| `Setup-Radio-PC-for-node.ps1 -NodeIP <node>` | VARA (8300/8301) and HRD Rig Control for PTT: relays port 7810 to HRD (which only listens on 127.0.0.1) and lets only the node in on 8300, 8301 and 7810. |
| `Setup-Radio-PC-for-ARDOP.ps1 -NodeIP <node> [-Audio "<sound card>"]` | Downloads ardopcf, starts it at logon on the radio's sound card (8515/8516, level page on 8514) and lets only the node in on 8515 and 8516. |
| `Check-Radio-PC.ps1` | Changes nothing: writes what listens on those ports, the relay, firewall rules and ardopcf's log to Check-Radio-PC.txt. |
