# Eval results

Run 2026-12-16 15:14 against http://localhost:3200. 16 of 16 passed. Cost $0.879 (Text to JSON $0.80, M1 $0.079).

| Patient | Run | Result | Severity | Rules alone | M1 attempts | Calls (T2J / M1) | Time | Notes |
|---|---|---|---|---|---|---|---|---|
| 01-code-status-change | 1 | Pass | stable | stable | 2 | 1 / 2 | 10.1 s |  |
| 02-blood-culture-pending | 1 | Pass | unstable | unstable | 1 | 1 / 1 | 8.1 s |  |
| 03-already-done | 1 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |
| 04-copied-npo | 1 | Pass | stable | stable | 1 | 1 / 1 | 10.1 s |  |
| 05-potassium-recheck | 1 | Pass | stable | stable | 1 | 1 / 1 | 6.1 s |  |
| 06-watcher-no-plan | 1 | Pass | watcher | watcher | 1 | 1 / 1 | 6.1 s |  |
| 07-wrong-patient-line | 1 | Pass | stable | stable | 2 | 1 / 2 | 8.1 s |  |
| 08-hold-or-continue | 1 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |
| 01-code-status-change | 2 | Pass | stable | stable | 1 | 1 / 1 | 6.1 s |  |
| 02-blood-culture-pending | 2 | Pass | unstable | unstable | 1 | 1 / 1 | 8.1 s |  |
| 03-already-done | 2 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |
| 04-copied-npo | 2 | Pass | stable | stable | 1 | 1 / 1 | 10.1 s |  |
| 05-potassium-recheck | 2 | Pass | stable | stable | 1 | 1 / 1 | 8.1 s |  |
| 06-watcher-no-plan | 2 | Pass | watcher | watcher | 1 | 1 / 1 | 6.1 s |  |
| 07-wrong-patient-line | 2 | Pass | stable | stable | 2 | 1 / 2 | 6.1 s |  |
| 08-hold-or-continue | 2 | Pass | watcher | stable | 1 | 1 / 1 | 10.1 s |  |

The same team wrote these charts and their answer keys, so this is a smoke test, not validation.

How to read this: two of the full runs before this one were not clean. One passed 14 of 16: two cultures were listed a third time together, and an NPO order that was over came back as a task (the app's own check caught that one and marked the handoff). The other passed 15 of 16: a medicine that had already been switched was still listed as one to stop. All three causes are fixed and in `npm test`.
