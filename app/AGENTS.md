# Notes for coding agents

- Read `../README.md` and `README.md` first. The Sully docs this app follows are in `docs-sully/`.
- Every Sully request is billable. Never retry one automatically. Text to JSON's read is cached by the hash of the schema and the chart's lines (`readKey` in `lib/extract.ts`).
- Plain code decides what is still true (`lib/facts.ts`), not a model: the newest entry wins, a task closes only when a later line says it was done and the words match. When in doubt a task stays on the list and is flagged. Never change that to dropping it. Never merge two entries when each names something the other lacks (`mayMerge`, `apart` in `lib/terms.ts`), and doses, cut-offs and medicines must match (`sameTask`, `sameFigures`). "Again tonight" is its own task, and "CBC now" never merges into the CBC for tomorrow (`otherRound` in `lib/facts.ts`). Only a line that states the code status outright may change what was read (`plainCode` in `lib/terms.ts`); anything less is a flag.
- Run `npm test` after any change to `lib/` or `config/`. It is free. Add a case to `tests/rules.ts` for every new way you find to get a handoff wrong.
- Severity is plain code (`lib/severity.ts`, `config/severity.json`). M1 may raise it (the highest level across the draft and its rewrite counts); it can never lower it.
- Due times, owners, allergies and code status are copied from the chart by plain code. M1 does not write them. An if/then plan that is not in the chart is never written: the app adds the fixed line from `config/unit.json` instead.
- Plain code checks every draft both ways (`checkDraft` in `lib/draft.ts`, `missingFacts` in `lib/carry.ts`). A failed draft gets one rewrite; one that still fails is kept and marked, never hidden.
- Signing and accepting are checked on the server (`signHandoff`, `acceptHandoff` in `lib/pipeline.ts`), not only in the browser. The clinician who signed can never accept.
- Code the browser imports (`lib/format.ts`, `lib/types.ts`, `lib/carry.ts`, `lib/readback.ts`, `lib/facts.ts`, `lib/parse.ts`, `lib/terms.ts`, `lib/severity.ts`) must not import Node modules.
- Changing the schema, M1's prompt or which facts a sample gives changes the demo replay keys. Run `python3 scripts/eval.py --record-demo` with live keys afterwards.
- In development, restart the dev server after editing files under `lib/` or `config/`: it can keep old code cached.
