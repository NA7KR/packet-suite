# Bugs for Claude to fix

Faults found while reading the code. **None of them is fixed yet**, and none was reproduced: they were found by reading only.
Write a test that shows the fault first, then fix it, then take the entry out (or move it to the changelog).

Line numbers are those of the commit that added this file. How the parts fit together: [TECHNICAL.md](TECHNICAL.md).

| # | Where | Fault | Weight |
|---|---|---|---|
| 1 | `hamlibbridge.ts` | The radio can stay on transmit when HRD is lost | **High: transmitter stays on** |
| 2 | `hamlibbridge.ts`, `core.ts` | The bridge stays dead after `rigctld` was lost, but says it is on | Medium |
| 3 | `hamlibbridge.ts` | A late answer from `rigctld` can be given to the wrong question | Medium |
| 4 | `hamlibbridge.ts` | An answer for the old HRD connection can go to the new one | Low |
| 5 | `session.ts` | UTF-8 letters can be broken in the terminal | Low |
| 6 | `core.ts` | The high-SWR stop stays off after the radio is lost during Tune | **High: no SWR protection** |
| 7 | `tunepopup.ts` | Closing the Tune window at once after Start may leave the carrier on, up to 30 s | Medium |

## 1. The radio can stay on transmit when HRD is lost

- **Where:** `src/main/hamlibbridge.ts:182` `accept()` and `src/main/hamlibbridge.ts:232` `handle()`
- **What happens:** HRD keys the radio through the bridge (`TX1;` becomes `T 1`). If HRD then crashes, closes or loses its
  connection, nothing sends `T 0`. The `close` handler only forgets the client. The same goes for a new HRD connection
  that replaces a keyed one, and for an HRD that hangs with its connection open.
- **Compare:** radio sharing (`catshare.ts`, `toReceive`) handles this.
- **Fix:** remember that HRD keyed the radio. Send `T 0` when its connection closes, is replaced or is silent for too long,
  and in `stop()` before the `rigctld` connection is closed.
- **Test:** in `hamlibbridge.test.ts`: send `TX1;`, drop the connection, expect `T 0` at the pretend `rigctld`.

## 2. The bridge stays dead after `rigctld` was lost

- **Where:** `src/main/hamlibbridge.ts:119` `connectRigctld()`; `src/main/core.ts:564` `rig.on('close')`
- **What happens:** when the connection to `rigctld` closes, `rc` becomes null and is never opened again. HRD stays connected
  and gets no answers, while `status()` still says `on` with no error. It lasts until radio control is opened again.
- **Fix:** connect again after a pause, or stop the bridge and show the error. Use `status().error` for it.

## 3. A late answer can be given to the wrong question

- **Where:** `src/main/hamlibbridge.ts:133` `rcPump()`, `rcDone()` and `onRcData()`
- **What happens:** after 1.5 s without an answer the next command is sent on the same connection. If the first answer
  still comes, it is taken for the second command's, and every later answer can be one off. HRD may then show a wrong
  frequency or mode.
- **Compare:** `HrdRig.cmd` and `HamlibRig.cmd` in `rig.ts` drop the connection in this case.
- **Fix:** close and reopen the `rigctld` connection after a missing answer (goes well with 2).

## 4. An answer for the old HRD connection can go to the new one

- **Where:** `src/main/hamlibbridge.ts:215` `drainHrd()`
- **What happens:** it writes to `this.client` as it is *after* waiting for the radio. If another HRD connected meanwhile, that
  one gets an answer it did not ask for.
- **Fix:** keep the client from before the wait, and write only if it is still the same.

## 5. UTF-8 letters can be broken in the terminal

- **Where:** `src/main/session.ts:125` `decodeText()`
- **What happens:** with the character set UTF-8, each piece of data is decoded by itself. A letter of two or more bytes that is split
  between two packets shows as `�`.
- **Fix:** keep the unfinished bytes for the next piece (Node's `StringDecoder`), one for each connection, and start afresh
  on reconnect. The log file gets the same text, so check it too.
- **Test:** `é` sent as two pieces of one byte each.

## 6. The high-SWR stop stays off after the radio is lost during Tune

- **Where:** `src/main/core.ts:662` `tuneCarrier()`, its `finally` block
- **What happens:** the block calls `this.rig.ptt(false)`. If the radio connection was lost or closed during Tune, `this.rig` is
  null and this throws, so the lines after it never run: `tuning` stays true and `swr.setTuning(false)` is not called.
  From then on the SWR meter only warns, in every mode, and Tune does not start again, until DigiStation is restarted. The
  tone also plays on to its end, which matters to a radio on VOX.
- **Fix:** keep the radio in a variable at the start and unkey that one. Reset `tuning` and the SWR meter first, or in a
  `finally` of their own, so that nothing can skip them. Stop the tone when the radio closes. The check at the start should
  also refuse while a keyboard mode or voice is transmitting, as `rigToTune()` does.
- **Test:** close the pretend radio during Tune; expect that the SWR stop works in the next transmission.

## 7. Closing the Tune window at once after Start may leave the carrier on

- **Where:** `src/renderer/tunepopup.ts:97`
- **What happens:** closing stops the carrier only if the window already knows that it is on, which it learns from an event of the
  main process. Closed before that event comes, nothing is stopped, and the carrier goes on for up to 30 seconds.
- **Fix:** always send `api.tune(false)` on close. In `tuneCarrier()` a stop must also count when it comes before the radio is keyed.
