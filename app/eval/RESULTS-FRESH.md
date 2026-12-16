# Eval results: 4 fresh charts

Run 2026-12-16 15:12 against http://localhost:3200. 8 of 8 passed. Cost $0.456 (Text to JSON $0.40, M1 $0.056).

| Patient | Run | Result | Severity | Rules alone | M1 attempts | Calls (T2J / M1) | Time | Notes |
|---|---|---|---|---|---|---|---|---|
| g-stroke | 1 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |
| h-withdrawal | 1 | Pass | unstable | unstable | 2 | 1 / 2 | 10.1 s |  |
| i-neutropenic | 1 | Pass | watcher | stable | 2 | 1 / 2 | 12.1 s |  |
| j-potassium | 1 | Pass | watcher | stable | 1 | 1 / 1 | 8.1 s |  |
| g-stroke | 2 | Pass | watcher | stable | 1 | 1 / 1 | 8.1 s |  |
| h-withdrawal | 2 | Pass | unstable | unstable | 1 | 1 / 1 | 8.1 s |  |
| i-neutropenic | 2 | Pass | watcher | stable | 2 | 1 / 2 | 10.1 s |  |
| j-potassium | 2 | Pass | watcher | stable | 1 | 1 / 1 | 10.1 s |  |

The same team wrote these charts and their answer keys, so this is a smoke test, not validation.

How to read this: these 4 charts and their answer keys were written before the app had seen them. The very first run passed 6 of 8. Both failures were the same miss: a call to a patient's daughter was merged into a blood count and left the list. Later runs passed 7 of 8 (a draft left a tremor out of the summary; the app caught it and marked it as failed), 7 of 8 (a finished ultrasound came back on the list) and 8 of 8. Then, by the script, 8, 8, 8, 7 and 8 of 8. The 7 was a finished kidney ultrasound that stayed on the list. Reading the handoffs by hand found two more that the script had passed: "Give magnesium and potassium" for an order that was a blood test, and "neurologically intact" for a stroke patient with a weak arm. Both now fail a check. The table above is the last run.
