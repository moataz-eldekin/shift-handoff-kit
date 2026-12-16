# Eval results: 6 harder charts

Run 2026-12-16 15:11 against http://localhost:3200. 12 of 12 passed. Cost $0.655 (Text to JSON $0.60, M1 $0.055).

| Patient | Run | Result | Severity | Rules alone | M1 attempts | Calls (T2J / M1) | Time | Notes |
|---|---|---|---|---|---|---|---|---|
| k-hold-restart | 1 | Pass | watcher | stable | 1 | 1 / 1 | 6.8 s |  |
| l-two-plans | 1 | Pass | watcher | stable | 1 | 1 / 1 | 8.1 s |  |
| m-partial-vitals | 1 | Pass | unstable | unstable | 1 | 1 / 1 | 6.1 s |  |
| n-doses-in-a-day | 1 | Pass | watcher | stable | 1 | 1 / 1 | 6.1 s |  |
| o-now-and-tonight | 1 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |
| p-one-word-apart | 1 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |
| k-hold-restart | 2 | Pass | watcher | stable | 1 | 1 / 1 | 6.1 s |  |
| l-two-plans | 2 | Pass | watcher | stable | 1 | 1 / 1 | 8.1 s |  |
| m-partial-vitals | 2 | Pass | unstable | unstable | 1 | 1 / 1 | 8.1 s |  |
| n-doses-in-a-day | 2 | Pass | watcher | stable | 2 | 1 / 2 | 10.1 s |  |
| o-now-and-tonight | 2 | Pass | stable | stable | 1 | 1 / 1 | 6.1 s |  |
| p-one-word-apart | 2 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |

The same team wrote these charts and their answer keys, so this is a smoke test, not validation.

How to read this: these charts and their answer keys were written after two independent reviews broke the rules, and before the app had seen them.

- First four charts (k to n), very first run, one time each: 3 of 4 by the script. "Would not want a breathing tube or CPR" was read as DNI instead of DNR/DNI. Reading the handoffs by hand showed a second problem the script had missed: two potassium plans squeezed into one line. So 2 of 4 is the fairer number.
- Last two charts (o and p), very first run: 1 of 2. A consult that had called back but not come was dropped. The key of chart o was also wrong in one place and was changed after that run: "Restart warfarin on Thursday if the stomach doctors agree" is an if/then plan, not a task.
- All six, twice each, while the rules were being fixed: 8, 11, 11, 11 and 11 of 12. The misses: a given potassium dose still on the list (flagged), a blood count listed twice, a drip already off listed as something to stop, the DNR/DNI line skipped by Text to JSON (flagged, but the handoff kept DNR), a due time lost, and a dose that got the due time of the recheck next to it.
- Later full runs, after more fixes: 12 of 12 each time, six runs in a row. The table above is the last of them.

So Text to JSON does not read a chart the same way every time, and a chart that passed can fail on the next run. The flags and the two signatures are there for that.
