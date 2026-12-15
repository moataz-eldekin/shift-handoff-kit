# Eval results: 4 fresh charts

Run 2026-12-16 00:34 against http://localhost:3200. 7 of 8 passed. Cost $0.449 (Text to JSON $0.40, M1 $0.049).

| Patient | Run | Result | Severity | Rules alone | M1 attempts | Calls (T2J / M1) | Time | Notes |
|---|---|---|---|---|---|---|---|---|
| g-stroke | 1 | Pass | watcher | stable | 1 | 1 / 1 | 8.1 s |  |
| h-withdrawal | 1 | Pass | unstable | unstable | 1 | 1 / 1 | 8.1 s |  |
| i-neutropenic | 1 | Pass | watcher | stable | 2 | 1 / 2 | 12.1 s |  |
| j-potassium | 1 | Pass | watcher | stable | 1 | 1 / 1 | 10.1 s |  |
| g-stroke | 2 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |
| h-withdrawal | 2 | Fail | unstable | unstable | 2 | 1 / 2 | 10.1 s | draft failed: F4 (problem: Tremor, sweating, anxious) is missing. Add it to "summary" and name F4 in its "facts". |
| i-neutropenic | 2 | Pass | watcher | stable | 1 | 1 / 1 | 10.1 s |  |
| j-potassium | 2 | Pass | watcher | stable | 1 | 1 / 1 | 10.1 s |  |

The same team wrote these charts and their answer keys, so this is a smoke test, not validation.

How to read this: these 4 charts and their answer keys were written before the app had seen them. The very first run passed 6 of 8. Both failures were the same miss: a call to a patient's daughter was merged into a blood count and left the list. The table above is the run after the fixes. Its one failure is a draft that left the patient's tremor out of the summary twice; the app caught it, marked the handoff as failed and showed why.
