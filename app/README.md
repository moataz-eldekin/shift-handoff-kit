# Shift handoff app

The Next.js app for the [Shift Handoff Kit](../README.md).

## Setup

```bash
cp .env.example .env.local
npm install
npm run dev
```

Open http://localhost:3000. Without a Sully key the app runs in **demo mode**: the 8 sample patients replay a recorded live run (Text to JSON's read and M1's handoff), and no Sully request is sent. Your own charts need keys.

| Variable | What it does |
|---|---|
| `SULLY_ACCOUNT_ID`, `SULLY_API_KEY` | Your Sully API credentials from [dashboard.api.sully.ai](https://dashboard.api.sully.ai). Leave the key empty for demo mode. |
| `SULLY_API_BASE_URL` | `https://api.sully.ai` |
| `SESSION_SECRET` | Signs the session cookie. Use `openssl rand -hex 32`. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The admin account created on first run. |

Edit these for your unit:

| File | What it holds |
|---|---|
| [`config/unit.json`](config/unit.json) | Hospital, unit, handoff time, rapid response number, the fixed "no plan" line |
| [`config/severity.json`](config/severity.json) | The early-warning bands and cut-offs. Have your clinical leads own this file. |
| [`config/medicines.json`](config/medicines.json) | Medicine names the checks know |
| [`config/terms.json`](config/terms.json) | Words that mean the same thing ("BMP" is the basic metabolic panel) |

## The chart format

Plain text or Markdown. A time at the start of a line, or on a note's heading, is when it was written.

```text
## Orders
- 07:15 Code status: Full code
- 14:00 Basic metabolic panel at 22:00

## Vitals
- 16:00 BP 112/68, HR 88, RR 18, SpO2 94% on 2 L, T 98.2 F, alert

## Notes
### 16:30 Progress note, Dr. Rivera
Breathing easier. If potassium is below 3.5, give 40 mEq by mouth.
```

## Logins

| Role | Default login | Can do |
|---|---|---|
| Admin | `admin@example.com` / `change-me` | Manage provider accounts, view every handoff (read only) |
| Provider, going home | `dr.rivera@example.com` / `change-me` | Add patients, write, edit and sign their handoffs |
| Provider, taking over | `dr.hale@example.com` / `change-me` | Read back and accept handoffs other providers signed |

Both providers are the same role: anyone can hand over their own patients and take over someone else's. Change all three passwords before anyone else can reach the app.

## Where things are

| Path | What it is |
|---|---|
| `lib/parse.ts` | The chart into lines C1, C2 ... with their times; vital signs; copied-forward sentences |
| `lib/extract.ts` | The Text to JSON schema |
| `lib/facts.ts` | What is still true: newest wins, done drops off, duplicates merge, and every flag |
| `lib/severity.ts` | The early-warning score and the severity |
| `lib/draft.ts` | M1's prompt and the 15 checks on what it wrote |
| `lib/carry.ts` | What a handoff or an edit leaves out or adds |
| `lib/readback.ts` | The key points of the read-back |
| `lib/pipeline.ts` | The run, the one rewrite, signing, accepting and the audit log |
| `app/api/handoffs/export` | The audit CSV |
| `tests/rules.ts` | `npm test`: the plain-code rules, no network and no cost |
| `scripts/eval.py` | The live eval against `test-data/*/*/expected.json` |

Records are stored as JSON under `data/` (gitignored). Use a real database before real patient data.
