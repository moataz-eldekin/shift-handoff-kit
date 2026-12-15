# Eval results: 4 harder charts

Run 2026-12-16 00:33 against http://localhost:3200. 8 of 8 passed. Cost $0.438 (Text to JSON $0.40, M1 $0.038).

| Patient | Run | Result | Severity | Rules alone | M1 attempts | Calls (T2J / M1) | Time | Notes |
|---|---|---|---|---|---|---|---|---|
| k-hold-restart | 1 | Pass | watcher | stable | 1 | 1 / 1 | 8.8 s |  |
| l-two-plans | 1 | Pass | watcher | stable | 1 | 1 / 1 | 10.1 s |  |
| m-partial-vitals | 1 | Pass | unstable | unstable | 1 | 1 / 1 | 8.1 s |  |
| n-doses-in-a-day | 1 | Pass | watcher | stable | 1 | 1 / 1 | 6.1 s |  |
| k-hold-restart | 2 | Pass | watcher | stable | 1 | 1 / 1 | 8.1 s |  |
| l-two-plans | 2 | Pass | watcher | stable | 1 | 1 / 1 | 8.1 s |  |
| m-partial-vitals | 2 | Pass | unstable | unstable | 1 | 1 / 1 | 6.1 s |  |
| n-doses-in-a-day | 2 | Pass | stable | stable | 2 | 1 / 2 | 12.1 s |  |

The same team wrote these charts and their answer keys, so this is a smoke test, not validation.

How to read this: these 4 charts and their answer keys were written after an independent review broke the rules, and before the app had seen them. The very first run (one time each) passed 3 of 4 by the script. "Would not want a breathing tube or CPR" was read as DNI instead of DNR/DNI. Reading the handoffs by hand showed a second problem the script had missed: two potassium plans squeezed into one line. So 2 of 4 is the fairer number for that first run. The second run passed 7 of 8 (one extra line, about a medicine stopped at home before the stay). The rules and the script were fixed, and the table above is the run after that.
