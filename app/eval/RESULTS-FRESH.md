# Eval results: 4 fresh charts

Run 2026-12-15 23:55 against http://localhost:3200. 8 of 8 passed. Cost $0.449 (Text to JSON $0.40, M1 $0.049).

| Patient | Run | Result | Severity | Rules alone | M1 attempts | Calls (T2J / M1) | Time | Notes |
|---|---|---|---|---|---|---|---|---|
| g-stroke | 1 | Pass | watcher | stable | 1 | 1 / 1 | 10.1 s |  |
| h-withdrawal | 1 | Pass | unstable | unstable | 2 | 1 / 2 | 10.1 s |  |
| i-neutropenic | 1 | Pass | watcher | stable | 2 | 1 / 2 | 12.1 s |  |
| j-potassium | 1 | Pass | watcher | stable | 1 | 1 / 1 | 10.1 s |  |
| g-stroke | 2 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |
| h-withdrawal | 2 | Pass | unstable | unstable | 1 | 1 / 1 | 10.1 s |  |
| i-neutropenic | 2 | Pass | watcher | stable | 1 | 1 / 1 | 8.1 s |  |
| j-potassium | 2 | Pass | watcher | stable | 1 | 1 / 1 | 10.1 s |  |

The same team wrote these charts and their answer keys, so this is a smoke test, not validation.

How to read this: these 4 charts and their answer keys were written before the app had seen them. The very first run passed 6 of 8. Both failures were the same miss, on the neutropenic fever chart: "her daughter wants a call tonight after the blood count" was merged into the blood count and left the list. A later run listed a swallow screen already passed and a regular thiamine order as things to do. Those rules were then fixed, and the table above is the run after the fixes. So 6 of 8 is the fairer guess for a chart the app has never seen.
