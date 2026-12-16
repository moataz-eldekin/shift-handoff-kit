# Shift Handoff Kit

An open-source app that writes the end-of-shift handoff for a hospital unit. Give it each patient's chart for the day. Plain code works out what is still true: the newest code status wins, finished tasks drop off, a line copied from this morning's note does not come back as news. It scores how sick each patient is from the vital signs. Then a short I-PASS handoff is written, and plain code checks it both ways: that nothing open it read is missing, and that the numbers, medicines and plans are in the chart. The clinician going home edits and signs. The one taking over reads it back, and anything they did not say is highlighted before they can accept. Built on the [Sully API](https://sully.ai/api): [Sully Text to JSON](https://docs.sully.ai/text-to-json.md) reads every problem, task, pending result, if/then plan and code status with its exact words, and [Sully M1](https://docs.sully.ai/sully-m1.md) writes the handoff.

**Try it:** [live demo](https://sullybuild.vercel.app/shift-handoff) (log in as the day or the night clinician; capped at about 60 live Sully requests a day, after that the sample patients replay a recorded run), [video walkthrough](https://youtu.be/gfPYhxPU1Fw).

<p>
  <img src="docs/screenshots/handoff.png" alt="One patient's handoff: a code status that changed at midday flagged to check before signing, the I-PASS card with severity, summary and actions, and the day's chart on the right with line numbers" width="820">
</p>

**Why it matters.** When nine hospitals moved to a structured handoff (I-PASS), medical errors fell 23% and preventable adverse events fell 30% ([NEJM, 2014](https://www.nejm.org/doi/full/10.1056/NEJMsa1405556)). When an AI model wrote emergency department handoffs, the risky mistakes were mostly things left out and faulty logic, not made-up facts ([JAMA Network Open, 2024](https://pmc.ncbi.nlm.nih.gov/articles/PMC11615705/)). So this app spends most of its checks on what is missing.

## What it does

1. **Load the unit.** Paste one day of a patient's chart (allergies, orders, vital signs, labs, notes, each with its time), or pick one of 8 sample patients. Plain code numbers every line (C1, C2 ...) and marks sentences copied word for word from an earlier note.
2. **Read the chart.** One Text to JSON request per patient ($0.05) returns every problem, task, pending result, if/then plan, held or stopped medicine, diet, allergy and code status, each with its line and the exact words. The answer is cached, so writing again pays only for M1.
3. **Work out what is still true.** Plain code, no model:
   - The newest entry wins for code status, diet and each medicine. If an old order still says something else, it is flagged: "The order still says Full code: fix it before you leave."
   - A later restart does not end tonight's hold: "restart it tomorrow", "on Thursday" or "once creatinine is back to normal" keeps both on the list.
   - A task drops off only when a later line says it was done, the words match, and it was not done hours too early (the 14:00 potassium does not close the 22:00 one). "Ordered, not done yet" does not count, and "they called back, they will come tonight" or "reviewed by phone" is not a visit. A culture with "no growth to date", only a Gram stain or only the name of an organism is still pending. If plain code cannot confirm it, the task stays and is flagged.
   - "Again tonight" is its own round. The furosemide given at midday does not close the one for tonight. When one line orders two rounds ("now, repeat in 8 hours") and only one was read, it stays and is flagged.
   - Giving potassium and checking potassium are never the same task. Two entries become one only when neither names anything the other lacks, and every number, cut-off and medicine matches: CT chest and CT abdomen stay two, and so do the left and the right leg, drain 1 and drain 2, and a blood count tonight and one at 06:00. A test ordered "now", "stat", or with no time at all never disappears into one for tomorrow.
   - The code status line is read a second time in plain code. If its words say something else ("would not want a breathing tube or CPR" read as DNI), or Text to JSON skipped a newer line that plainly gives one ("Code status is now DNR/DNI"), the line wins and it is flagged. "No CPR given by bystanders" and "her husband is DNR" never change it.
   - A line about another patient is left out and flagged.
   - A line that nobody read and that looks like a task, order, plan, pending result, allergy or code status is flagged too. This works on wording, so it will miss some.
4. **Score how sick they are.** The NEWS2 early-warning bands in [`config/severity.json`](app/config/severity.json), how much the score rose since the morning, and words such as "rapid response was called" suggest **Stable**, **Watcher** or **Unstable**. Each vital sign counts at its newest value from the last 6 hours, so a blood pressure taken alone at 18:30 does not hide the fever and the fast heart rate of 17:00. A chart with an oxygen target of 88 to 92% is scored on NEWS2's second oxygen scale. M1 takes a second look and can raise the level, never lower it.
5. **Write the handoff.** M1 gets the open facts and the chart, and writes a short summary, one action per open item and the if/then plans. Due times, owners, allergies and code status are not M1's to write: plain code copies them from the chart. If a Watcher or Unstable patient has no if/then plan, the handoff says so: "No plan is written for this patient: Ask the day team." The app never makes one up.
6. **Check it both ways.** 15 checks in plain code. **Nothing missing:** every open task, pending result, plan (with every number and medicine in it), held medicine and new problem. **Nothing extra:** every number, time, medicine and dose with its unit is in the chart, no diagnosis or care step the lines behind it do not name ("and transfer to the ICU"), no "do not", "hold" or "cancel" the chart does not say (in actions and plans), nothing already done or replaced. A handoff that fails gets one rewrite with the exact problems. One that still fails is kept, marked, and shows why, also to the clinician taking over.
7. **Two people sign.** The clinician going home ticks each flag, edits anything and signs. If an edit drops an open item, it must be added back or left out on purpose, and that is logged. If an edit adds a number, a unit or a cut-off the chart does not have ("400" for "40", "above" for "below"), or turns the left leg into the right one, the app points it out. Then the clinician taking over reads the handoff back in their own words. Key points they did not say are highlighted. Saying the opposite does not count: "above 3.5" for "below 3.5", "give" for "hold", "restart tonight" for tomorrow, the wrong dose or unit, a result for a test that is still pending, or "already done" for something still to do. So does the wrong side, body part, medicine or doctor. It matches words, not meaning: a wrong answer in unusual words can still count, and a right one can be missed (tick that one). It supports listening to each other and does not replace it. They say the missing ones or tick them, then take over. Nobody can accept their own handoff.
8. **One page for the unit.** The unit sheet prints every patient, sickest first, with boxes to tick. An audit CSV exports who signed, who accepted and what was left out.

<p>
  <img src="docs/screenshots/readback.png" alt="The read-back: the night clinician's own words on top, the key points they said ticked, and the three they did not say highlighted before they can take over" width="820">
</p>

<p>
  <img src="docs/screenshots/unit.png" alt="The unit, sickest first, with everything coming up across all patients on the right" width="820">
</p>

<p>
  <img src="docs/screenshots/sheet.png" alt="The unit sheet: 8 patients on one page with summary, to-do boxes and if/then plans" width="820">
</p>

**Built for developers.** Every Sully request is logged with latency, status, request ID, cost and a copyable curl. Demo mode runs without keys.

## Two ways to use it

**1. Run this app**

```bash
git clone https://github.com/moataz-eldekin/shift-handoff-kit
cd shift-handoff-kit/app
cp .env.example .env.local   # add your Sully keys, or leave empty for demo mode
npm install
npm run dev
```

Open http://localhost:3000 and log in as `dr.rivera@example.com` / `change-me` (the day clinician). Click **Add a patient**, then **Add all 8**, open a patient and click **Write the handoff**. To read one back, log in as `dr.hale@example.com` / `change-me` (the night clinician). Change the default passwords first.

**2. Build it yourself with one prompt**

[`BUILD_PROMPT.md`](BUILD_PROMPT.md) is a single prompt for an AI coding agent (Claude Code, Cursor, Codex) that rebuilds this app from an empty folder, including the sample patients, their answer keys and the eval it must pass.

## How one patient runs

| Step | What runs | Where |
|---|---|---|
| Parse | Plain code: the chart into lines C1, C2 ... with the time of each; copied-forward sentences marked | [`app/lib/parse.ts`](app/lib/parse.ts) |
| Read | **Sully Text to JSON** (`POST /v1/utils/text-to-json`): every item with its line and exact words. Cached. | [`app/lib/extract.ts`](app/lib/extract.ts) |
| Sort | Plain code: newest wins, done drops off, duplicates merge, conflicts are flagged | [`app/lib/facts.ts`](app/lib/facts.ts) |
| Severity | Plain code: NEWS2 bands, the rise since morning, words in the notes | [`app/lib/severity.ts`](app/lib/severity.ts), [`app/config/severity.json`](app/config/severity.json) |
| Write | **Sully M1** (`POST /openai/v1/chat/completions`, JSON output): a second look at the severity (raise only), the summary, actions and plans | [`app/lib/draft.ts`](app/lib/draft.ts) |
| Check | Plain code: 15 checks, nothing missing and nothing extra | [`app/lib/draft.ts`](app/lib/draft.ts), [`app/lib/carry.ts`](app/lib/carry.ts) |
| Rewrite | **Sully M1** once more with the exact problems, only if a check fails | [`app/lib/pipeline.ts`](app/lib/pipeline.ts) |
| Sign, read back | Plain code: flags ticked, dropped items caught, key points matched, the audit log | [`app/lib/pipeline.ts`](app/lib/pipeline.ts), [`app/lib/readback.ts`](app/lib/readback.ts) |

A patient costs about $0.055: one Text to JSON request and about half a cent of M1. It takes about 6 to 12 seconds.

## How well it works

Eight synthetic patients in [`app/test-data/patients/`](app/test-data/patients/), each with an answer key:

| Patient | The trap | Expected |
|---|---|---|
| Harold Bennett, heart failure | Code status changed at 12:40; the order and a copied line still say Full code | Stable, DNR/DNI, old order flagged |
| Priya Nair, sepsis | Vital signs getting worse, cultures still pending | Unstable; both cultures and the 20:00 lactate on the list |
| Walter Kim, COPD | Most tasks already done; oxygen target 88 to 92% | Stable; only the call to the daughter is left |
| Maria Santos, GI bleed | "NPO" copied into a later note after the patient was allowed to eat | Stable; NPO left out and flagged |
| James O'Connor, low potassium | A dose already given and a recheck still to come | Potassium at 22:00 with its plan; the given dose gone |
| Dorothy Evans, hip fracture | New confusion and no if/then plan | Watcher, with "No plan is written" |
| Luis Ortega, after surgery | A line about another patient, and nothing to do | Stable, an empty list, the line left out and flagged |
| George Papadakis, heart attack | Two notes disagree on tonight's blood thinner | Hold it, flagged, with the 21:00 and 03:00 prednisone |

M1 may raise a Stable patient to Watcher. The answer key accepts that for every Stable patient except the one with another patient's line.

[`app/scripts/eval.py`](app/scripts/eval.py) runs them through the app against the live API. A patient passes when the severity and code status are right, every open item is on the list with its time, nothing extra is, every plan is there, the problems in the chart were flagged, every check passed, and a second check in the script finds no number that is not in the chart.

Results on December 16, 2026. The right column is the last run of each set, every patient added fresh and run twice:

| Set | Very first run | After fixes |
|---|---|---|
| The 8 sample patients (the rules were tuned on these) | | **16 of 16** |
| 4 fresh charts, written with their keys before the app had seen them | **6 of 8** | 8 of 8 |
| 6 harder charts, written the same way after two independent reviews broke the rules | **3 of 6** | 12 of 12 |

The first runs are the more honest numbers for a chart the app has never seen. They missed a call to the family, a code status written in plain words, the line between two plans, and a consult that had not come yet. Text to JSON also reads the same chart a little differently each time: in the full runs before the last one, 16 of 288 handoffs had something wrong, 8 of them on the harder charts. Each cause is fixed, but a new chart can still surprise the rules, which is why the clinician signs with the chart next to the handoff.

Three small rule fixes came after these runs. They are covered by `npm test`, not by a new live run.

Full output: [`RESULTS.md`](app/eval/RESULTS.md), [`RESULTS-FRESH.md`](app/eval/RESULTS-FRESH.md), [`RESULTS-HARD.md`](app/eval/RESULTS-HARD.md). `npm test` runs about 700 checks of the plain-code rules with no network call and no cost: wrong drafts that must fail, read-backs that say the opposite, doses and holds that must not vanish. The same team wrote every chart and answer key, so this is a smoke test, not validation.

What testing fixed along the way:

- **A dose vanished.** "Potassium chloride 40 mEq tonight" was treated as covered by the metabolic panel, because both are about potassium. Giving and checking are now separate.
- **Two plans became one.** "Below 3.5, give 40 mEq" and "below 3.0, give 60 mEq" merged. Plans now merge only when every figure matches, and one line never holds two plans.
- **"Again tonight" was closed by this morning's dose.** "Furosemide now, and again tonight" lost tonight's once the first was given. A second round is now its own task.
- **Two scans became one.** "CT chest" and "CT abdomen" share half their words, and that used to be enough to merge them. Now one different word keeps two entries apart.
- **Tonight's hold was lost** when a later note said to restart the medicine tomorrow, or on Thursday.
- **A sick patient scored 0** because the last vital signs line held only a blood pressure.
- **A code status was read too narrowly.** "Would not want a breathing tube or CPR" came back as DNI. It is DNR/DNI. On a later run the same line was skipped, and the handoff kept the old DNR with only a flag. Now a newer line that plainly gives a code status counts even when it was skipped.
- **The read-back was too easy.** "If potassium is under 3.5, do nothing" counted as said. Later a reviewer wrote 102 wrong answers and 62 counted: the right leg for the left one, "no DNR" for DNR, platelets for red cells. All but one of them are now caught, and they are in the tests.
- **A blood test became a dose.** The order "Magnesium and potassium at 21:00" came out as "Give magnesium and potassium", and the eval passed it: reading the handoffs by hand found it. A check now refuses it, and the answer key does too.
- **A dose still to come was written as given.** On the hosted demo, the summary said "prednisone given tonight" at 19:00, with the doses due at 21:00 and 03:00. The check only knew "was given". It now knows "given", "received" and "administered" too.
- **A copied NPO line was not flagged.** On the hosted demo, Text to JSON skipped the copied line. The handoff was right, but nobody was told about the old line. Plain code now finds it without the model.
- **An old NPO came back.** Text to JSON once read "NPO for upper endoscopy this morning" as a task as well as a diet, so the newer "she may eat" closed only one of them. The check caught it and marked the draft. Now both close.
- **A blood count ordered now became tomorrow's.** "CBC now" had no clock time, so it merged into the 06:00 one and nobody would have drawn it tonight. Both now stay.
- **A first result closed a culture.** "No growth to date" and a Gram stain counted as the result. The culture now stays on the list until a line says final, 5 days, or what the organism is sensitive to.
- **"Neurologically intact" for a stroke patient with a weak arm.** M1 wrote it, no line of the chart says it, and the eval passed it. Reading by hand found it. An all-clear like that now fails unless the chart gives it.
- **The rescue went too far.** The rule for a skipped code status line turned "Found down, no CPR given by bystanders" into DNR. Now only a line that plainly gives a code status can change it, and anything less is flagged.
- **The second dose was lost in other words.** "Again tonight" was covered, but "repeat in 8 hours", "at bedtime" and "twice today" were not.
- **A call to the family disappeared.** "Her daughter wants a call tonight after the blood count" was merged into the blood count. A call now never merges into a test.
- **An old order won.** A code status flag quoted the first order of the day instead of the newest one, and "DNR, but a breathing tube for a short trial is OK" was read as limited code. The newest order now counts, and the handoff shows the chart's exact words when they say more than the label.
- **"Hold it if" became "hold it".** "Hold tonight's metoprolol if systolic is under 100" was read as a plain hold. A condition in the same sentence now makes it an if/then plan.
- **Finished things came back.** "Foley removed at 10:00" and "Passed the swallow screen" stayed on the list. More ways of saying "done" now count.
- **"Tomorrow" got lost.** A task for tomorrow with no time showed as one for tonight. It now keeps its day and sorts last.
- **History read as an order.** "Admitted on daily aspirin" failed a check because aspirin is now held. It passes; "continue aspirin" still fails.
- **"Call me" in the day doctor's note.** The night team would read it as themselves. It now names the doctor who wrote it.
- **The missing plan was easy to skip.** For a Watcher with no plan, the night clinician must now say or tick that they know there is none.

## Repo layout

| Path | What it is |
|---|---|
| [`app/`](app/) | The Next.js app (the unit, the handoff, the read-back, the unit sheet, API routes) |
| [`app/config/severity.json`](app/config/severity.json) | The early-warning bands, the cut-offs and the words that raise the severity |
| [`app/config/unit.json`](app/config/unit.json) | Hospital, unit, handoff time, rapid response number, the fixed "no plan" line |
| [`app/config/medicines.json`](app/config/medicines.json) | Generic and brand medicine names the checks know |
| [`app/config/terms.json`](app/config/terms.json) | Words that mean the same thing on a ward ("BMP" is the basic metabolic panel), and words that keep two entries apart (left and right) |
| [`app/lib/`](app/lib/) | Parsing, the Sully client, the sorting rules, severity, M1's prompt and its checks, the read-back, the store |
| [`app/test-data/patients/`](app/test-data/patients/) | Eight synthetic patients with answer keys and recorded demo runs |
| [`app/test-data/fresh/`](app/test-data/fresh/) | Four more charts, written before the app had seen them |
| [`app/test-data/hard/`](app/test-data/hard/) | Six harder charts, written after two independent reviews broke the rules |
| [`app/tests/rules.ts`](app/tests/rules.ts) | `npm test`: the plain-code rules, no network |
| [`app/scripts/eval.py`](app/scripts/eval.py) | The live eval |
| [`BUILD_PROMPT.md`](BUILD_PROMPT.md) | One prompt to rebuild it, plus the checklist before real patient data |

## Before real patient data

This is a working starting point, not a finished clinical product. Sign a BAA with Sully (self-serve in the [dashboard](https://dashboard.api.sully.ai)) and with every other vendor that touches patient data. Have your clinical leads own `config/severity.json`, pull charts from your EHR instead of pasting them, and use a real database. The full checklist is in [Part 2 of BUILD_PROMPT.md](BUILD_PROMPT.md#before-real-patients-use-it).

The checks cover what Text to JSON read. A line it misses is flagged when it looks like a task, a plan, a pending result, an allergy or a code status, but a missed problem may not be, so read the chart next to the handoff. The score reads the vital signs section in the usual form ("BP 112/68, HR 88, RR 18, SpO2 94% on 2 L, T 98.2 F, alert"); a blood pressure inside a nursing note does not count. It can only hand over what the chart says. Something the day team knows but did not write down is not in it. It supports the conversation between two clinicians and does not replace it. It is not medical advice.

## Related

- [Patient Messages Kit](https://github.com/moataz-eldekin/patient-messages-kit): patient portal messages sorted by urgency, with a checked draft reply
- [Discharge Summary Kit](https://www.sully.ai/build/discharge-summary): a hospital stay turned into a discharge summary
- [Order and Follow-up Extraction Kit](https://github.com/moataz-eldekin/order-followup-kit): every order and follow-up in a visit on one worklist
- More kits: [sully.ai/build](https://www.sully.ai/build)

## License

MIT. See [LICENSE](LICENSE). The sample patients are synthetic and written for this kit.
