# Credits

The NA7KR Packet Suite is written by NA7KR and released under the GNU General Public License,
version 3 or (at your option) any later version (see `LICENSE`). It owes a great deal to the
programs and people below.

## Code from other projects

- **LZHUF compression** (`apps/fbb-ng/src/lzhuf.ts`, used for FBB B1F compressed forwarding) is
  adapted from FBB's `lzhuf.c`, Copyright (C) 1986-2000 F6FBB - Jean-Paul Roubelat, GNU GPL
  version 3 or later. `lzhuf.c` was written by Haruyasu Yoshizaki (1988), with comments translated
  by Haruhiko Okumura (1989), and adapted for FBB by Jean-Paul Roubelat F6FBB (1990).

- **Country flags** (`apps/dxcluster-ng/web/flags/`) are from flag-icons 7.6.0 by Panayiotis
  Lipiridis and contributors, MIT licence (`apps/dxcluster-ng/web/flags/LICENSE`).

## Formats and protocols

- **7PLUS** file format by Axel Bauda, DG1BBQ. FBB-NG's 7PLUS code (`apps/fbb-ng/src/sevenplus/`)
  is our own implementation, written from the format description in
  `apps/fbb-ng/docs/7plus-format.md`; it contains no 7PLUS source code.
- **FBB forwarding protocol** (B, B1, B1F) and BBS conventions from F6FBB's FBB.
- **VARA** (VARA HF, FM and SAT) by José Alberto Nieto Ros, EA5HVK: URONode-NG talks to VARA over its
  TCP interface as described in VARA's "TNC commands" document. VARA itself is EA5HVK's program and is
  not included.
- **ARDOP**: ardopcf by Peter LaRue, from ardopc by John Wiseman G8BPQ and the ARDOP protocol by Rick
  Muething KN6KB. URONode-NG uses ardopcf's TCP host interface (from its documentation and
  `TCPHostInterface.c`); ardopcf is not included.
- **Mercury** HF modem by Rhizomatica (HERMES project), GPL 3: used through its VARA-compatible TCP
  interface; not included.
- **AEA / Timewave PK-232MBX host mode**: the PK-232 Pactor port follows the protocol as used by
  G8BPQ's `AEAPactor.c` in LinBPQ (GPL); it is our own code, written from that description.
- **Hamlib** rigctld protocol (Hamlib project) and **Ham Radio Deluxe** Rig Control's TCP interface
  (HRD Software LLC), used for keying the radio; neither is included.
- **NET/ROM**, AX.25, AXUDP/AXIP and the PC92 DX cluster protocol, as used by BPQ32/LinBPQ,
  JNOS, Xrouter, the Linux kernel, DXSpider and AR-Cluster.

## The programs these apps recreate

- **FBB-NG**: F6FBB's FBB BBS, by Jean-Paul Roubelat F6FBB.
- **DXCluster-NG**: DXSpider, by Dirk Koopman G1TLH.
- **URONode-NG**: URONode, by Brian Rogers N1URO.
- **Chat-NG**: BPQ Chat, by John Wiseman G8BPQ.

The NG apps are new programs in TypeScript, modelled on these. Code taken from other projects is
listed under "Code from other projects" above.
