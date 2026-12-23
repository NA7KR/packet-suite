# Bugs for Claude to fix

Faults found while reading the code of the Packet Suite. **None of these is fixed yet.** Write a test that shows the fault
first, then fix it, then take the entry out and tell it in the [changelog](../CHANGELOG.md). Numbers are not used again:
1 to 23 and 25 are fixed, most with a test in `faults.test.ts` of the app (13 and 15 have none: a line that did nothing, and a
list in the settings page).

Line numbers are those of the commit that added this file. How the parts fit together: [TECHNICAL.md](TECHNICAL.md).
DigiStation has [its own list](../apps/digistation/docs/BUGS-FOR-CLAUDE.md).
**A fault that lets a stranger in does not belong here:** this file is public. Tell NA7KR about it instead.

| # | App | Fault | Weight |
|---|---|---|---|
| 24 | Installer (Windows), URONode-NG | Stopping the suite on Windows can leave the radio on transmit | Medium |

## 24. Stopping the suite on Windows can leave the radio on transmit

- **Where:** `installer/windows/services.ps1:50` `Stop-App`, and the actions `stop`, `restart` and `uninstall`
- **What happens:** The node is ended with `Stop-Process -Force`. It gets no chance to unkey the radio or to say goodbye to
  the users. If it was transmitting for VARA, ARDOP or FreeDATA through HRD or `rigctld`, the radio stays keyed. A crash of
  the node does the same. Linux is not affected by a normal stop: systemd asks first and waits.
- **Fix:** Ask the node to stop, wait about 15 s, and only then use force. For a crash: write down that the radio is keyed,
  and send "PTT off" first at the next start.
- **Test:** Start the node with a pretend `rigctld`, key it, run the stop action; expect `T 0`.
