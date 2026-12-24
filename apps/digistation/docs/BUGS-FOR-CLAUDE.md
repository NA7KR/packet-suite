# Bugs for Claude to fix

Faults found while reading the code or testing. **Two are open now, both small (Low).** The first seven, and three more found
while checking them, were fixed after 0.1.44; see [CHANGELOG.md](../CHANGELOG.md).

For a new one, write down where it is, what happens, how to fix it and how to test it. To fix one: write a test that shows
the fault first, then fix it, then take the entry out (or move it to the changelog).

How the parts fit together: [TECHNICAL.md](TECHNICAL.md).

## 1. A mode chosen right after a band goes back to the old band (Low)

- **Where:** `src/renderer/ft8view.ts`, `modeSel.onchange`. It takes the band from `status.dialHz`, which is only renewed when the
  answer to the last `ft8Set` is back.
- **What happens:** choose 40 m, then FT4 before that answer has come (well under a second at the station, longer on a phone over a
  slow connection): FT4 is set on the old band. The radio and the screen agree with each other. Seen once in
  `scripts/remote-screens-test.js` on a busy computer, 2026-12-24; it was there before 0.1.46 too.
- **Fix:** remember the frequency just asked for (as `tx.dialFromRig` in the frequency bar's `onchange` does), or wait for the
  pending `ft8Set`, and work out the band from that.
- **Test:** in the real app, call the band's `onchange` and then the mode's without waiting, with an `ft8Set` that answers after a
  second; the radio must end on 7.0475 MHz.

## 2. "Radio: rigctld not connected" stays on a keyboard screen though the radio is connected (Low)

- **Where:** `src/main/core.ts`, `setSideband` (given to the `RttyEngine`) and `openRig`; the text is kept in `this.error` in
  `src/main/rttyengine.ts`.
- **What happens:** at Start the mode is set twice, shortly after each other, and each time `openRig` opens the radio connection
  again. The second closes the connection the first is still setting the mode on, and that error stays on the screen. The radio
  is connected and gets its mode, frequency and PTT. Seen every time with MT63 and Hamlib in `scripts/mt63-test.js`; 0.1.45 does
  the same (3 of 3 runs of both versions, 2026-12-24). Stop and Start clears it.
- **Fix:** in `setSideband`, don't open the radio again when it is open and its settings are the same; or clear the error when a
  later `setSideband` succeeds.
- **Test:** in `scripts/mt63-test.js`, after Start the status line must say "Listening", and the pretend rigctld must get one
  connection only.
