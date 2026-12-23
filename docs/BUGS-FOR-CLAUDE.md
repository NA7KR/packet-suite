# Bugs for Claude to fix

Faults of the Packet Suite that are known and not fixed. For each one: write a test that shows it first, then fix it, then
take the entry out and tell it in the [changelog](../CHANGELOG.md). Numbers are not used again: 1 to 25 are fixed, most with a
test in `faults.test.ts` of the app (13 and 15 have none: a line that did nothing, and a list in the settings page).

How the parts fit together: [TECHNICAL.md](TECHNICAL.md).
DigiStation has [its own list](../apps/digistation/docs/BUGS-FOR-CLAUDE.md).
**A fault that lets a stranger in does not belong here:** this file is public. Tell NA7KR about it instead.

**There are none open now.** The next one is number 26, in this form:

| # | App | Fault | Weight |
|---|---|---|---|

and below it a part with **Where**, **What happens**, **Fix** and **Test**.
