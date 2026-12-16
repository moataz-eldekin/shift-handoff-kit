/**
 * npm test: the plain-code rules, without a network call. Each case is a way a handoff can go wrong quietly:
 * a dose that vanishes, a hold that is lost, a score that drops, a wrong draft that passes, a read-back that says
 * the opposite. "read" below is what Text to JSON would answer for the chart.
 */
import fs from "node:fs";
import { newInEdit } from "@/lib/carry";
import { checkDraft } from "@/lib/draft";
import { buildFacts, mustCarry, unreadFlags } from "@/lib/facts";
import { parseChart, parseVitals } from "@/lib/parse";
import { checkReadback } from "@/lib/readback";
import { plainSeverity } from "@/lib/severity";
import { codesIn, keyWords } from "@/lib/terms";
import type { Fact, Flag, Signed } from "@/lib/types";

let count = 0;
let bad = 0;
function ok(name: string, pass: boolean, detail: unknown = ""): void {
  count++;
  if (pass) return;
  bad++;
  console.log(`FAIL  ${name}`, detail ? JSON.stringify(detail) : "");
}

type Row = Record<string, unknown>;
const PATIENT = { name: "Test Patient", room: "401", reason: "Pneumonia", age: 60 };

/** Facts and flags from a small chart. `read` finds its lines by the words in "at". */
function run(md: string, read: Record<string, Row[]>, handoff = "19:00") {
  const chart = parseChart(md, "2026-12-14");
  const raw = Object.fromEntries(
    Object.entries(read).map(([k, list]) => [
      k,
      list.map((r) => ({
        ...r,
        line: chart.find((l) => l.text.includes(String(r.at)))?.id,
        quote: r.at,
        ...(r.doneAt ? { done_line: chart.find((l) => l.text.includes(String(r.doneAt)))?.id } : {}),
      })),
    ]),
  );
  const r = buildFacts(raw, chart, PATIENT, handoff);
  const flags: Flag[] = [...r.flags];
  unreadFlags(flags, r.facts, chart, r.excluded, [], [], handoff);
  const open = mustCarry(r.facts);
  return {
    chart,
    ...r,
    flags,
    open,
    has: (re: RegExp) => open.some((f) => re.test(f.text)),
    find: (re: RegExp) => open.find((f) => re.test(f.text)),
    flagged: (re: RegExp) => flags.some((f) => re.test(f.text)),
  };
}

// ---------- Giving and checking are two things ----------
{
  const md = "## Orders\n- 14:00 Potassium chloride 40 mEq by mouth tonight\n- 14:00 Basic metabolic panel at 22:00";
  const r = run(md, {
    tasks: [
      { what: "potassium chloride 40 mEq by mouth", at: "Potassium chloride 40 mEq" },
      { what: "basic metabolic panel", due: "22:00", due_day: "today", at: "Basic metabolic panel" },
    ],
  });
  ok("a potassium dose is not covered by the metabolic panel", r.has(/potassium chloride/i) && r.has(/panel/i), r.facts);
}
{
  const md = "## Notes\n### 14:00 Progress note, Dr. Osei\nRecheck potassium level after the dose.\n### 15:10 Nursing note\nPotassium chloride 40 mEq given at 15:05.";
  const r = run(md, { tasks: [{ what: "recheck potassium level after the dose", done: true, at: "Recheck potassium", doneAt: "40 mEq given" }] });
  ok("a given dose does not close the recheck", r.has(/recheck/i), r.facts);
}
{
  const md = "## Orders\n- 14:00 Potassium chloride 40 mEq by mouth once\n- 16:00 Potassium chloride 20 mEq by mouth once";
  const r = run(md, {
    tasks: [
      { what: "potassium chloride 40 mEq by mouth", at: "chloride 40 mEq" },
      { what: "potassium chloride 20 mEq by mouth", at: "chloride 20 mEq" },
    ],
  });
  ok("two different doses stay two tasks", r.open.length === 2, r.facts);
}
{
  const md = "## Notes\n### 11:00 Admission note, Dr. Rivera\nMagnesium 2 g IV now.\n### 12:30 Nursing note\nMagnesium 2 g IV finished at 12:20.";
  const r = run(md, { tasks: [{ what: "magnesium 2 g IV", done: true, at: "Magnesium 2 g IV now", doneAt: "finished at 12:20" }] });
  ok("a dose that was given drops off", !r.has(/magnesium/i), r.facts);
}

// ---------- Two plans are two plans ----------
for (const [name, a, b] of [
  ["blood pressure low and high", ["systolic is below 90", "call Dr. Osei"], ["systolic is above 180", "call Dr. Osei"]],
  ["two potassium cut-offs", ["potassium is below 3.5", "give 40 mEq potassium chloride"], ["potassium is below 3.0", "give 60 mEq potassium chloride"]],
  ["two glucose cut-offs", ["glucose is above 200", "give 4 units of insulin"], ["glucose is above 300", "give 8 units of insulin"]],
] as const) {
  const md = `## Notes\n### 15:00 Progress note, Dr. Osei\nIf ${a[0]}, ${a[1]}.\nIf ${b[0]}, ${b[1]}.`;
  const r = run(md, { plans: [a, b].map(([i, t]) => ({ if: i, then: t, at: `If ${i}` })) });
  ok(`plans: ${name}`, r.open.filter((f) => f.kind === "plan").length === 2, r.facts);
}
{
  const md =
    "## Notes\n### 09:00 Progress note, Dr. Osei\nIf potassium is below 3.5, give 40 mEq potassium chloride.\n### 15:00 Progress note, Dr. Osei\nIf the potassium is under 3.5, give potassium chloride 40 mEq.";
  const r = run(md, {
    plans: [
      { if: "potassium is below 3.5", then: "give 40 mEq potassium chloride", at: "below 3.5" },
      { if: "the potassium is under 3.5", then: "give potassium chloride 40 mEq", at: "under 3.5" },
    ],
  });
  ok("the same plan written twice is one", r.open.length === 1, r.facts);
}

// ---------- Hold tonight, restart tomorrow ----------
{
  const md =
    "## Orders\n- 08:00 Apixaban 5 mg by mouth, next dose 21:00\n## Notes\n### 15:30 Cardiology note, Dr. Chen\nHold apixaban tonight.\n### 17:30 Progress note, Dr. Osei\nRestart apixaban tomorrow after the procedure.";
  const r = run(md, {
    medicines: [
      { name: "apixaban", action: "hold", detail: "tonight", at: "Hold apixaban" },
      { name: "apixaban", action: "start", detail: "tomorrow after the procedure", at: "Restart apixaban" },
    ],
  });
  ok("tonight's hold survives a restart tomorrow", r.has(/^hold apixaban/i) && r.has(/^start apixaban/i), r.facts);
  ok("the restart is for tomorrow", r.find(/^start apixaban/i)?.dueDay === "tomorrow", r.facts);
}
for (const order of [0, 1]) {
  const md = "## Notes\n### 15:30 Cardiology note, Dr. Chen\nHold apixaban tonight and restart it tomorrow.";
  const rows = [
    { name: "apixaban", action: "hold", detail: null, at: "Hold apixaban" },
    { name: "apixaban", action: "start", detail: "tomorrow", at: "Hold apixaban" },
  ];
  const r = run(md, { medicines: order ? rows.reverse() : rows });
  ok(`hold and restart in one line, order ${order}`, r.has(/^hold apixaban/i) && r.has(/^start apixaban/i), r.facts);
}
{
  const md = "## Notes\n### 15:30 Cardiology note, Dr. Chen\nHold apixaban until after the procedure tomorrow.\n### 08:00 Progress note, Dr. Osei\nContinue apixaban.";
  const r = run(md, {
    medicines: [
      { name: "apixaban", action: "hold", detail: "until after the procedure tomorrow", at: "Hold apixaban" },
      { name: "apixaban", action: "continue", detail: null, at: "Continue apixaban" },
    ],
  });
  ok("a hold until tomorrow starts now and beats the older continue", r.has(/^hold apixaban/i) && r.open.length === 1 && r.flagged(/an earlier one/), r.facts);
}
{
  const md = "## Notes\n### 09:00 Progress note, Dr. Osei\nHold furosemide.\n### 16:00 Progress note, Dr. Osei\nRestart furosemide.";
  const r = run(md, {
    medicines: [
      { name: "furosemide", action: "hold", at: "Hold furosemide" },
      { name: "furosemide", action: "start", at: "Restart furosemide" },
    ],
  });
  ok("a restart now ends the hold, and is flagged", !r.has(/^hold/i) && r.flagged(/Furosemide/), [r.facts, r.flags]);
  ok("the flag does not claim the handoff says start", !r.flagged(/handoff says start/i), r.flags);
}
{
  const r = run("## Orders\n- 17:00 Start heparin drip at 21:00", { medicines: [{ name: "heparin", action: "start", detail: "at 21:00", at: "Start heparin" }] });
  ok("a medicine that starts tonight is carried with its time", r.find(/heparin/i)?.due === "21:00", r.facts);
}

for (const [text, name, action, kept] of [
  ["Metoprolol was stopped at home 3 days ago.", "metoprolol", "stop", false],
  ["No dialysis today.", "dialysis", "stop", false],
  ["Off the nicardipine drip since 11:00.", "nicardipine", "stop", false],
  ["Stop metoprolol.", "metoprolol", "stop", true],
  ["Metoprolol was stopped this morning.", "metoprolol", "stop", true],
  ["No sedatives.", "sedatives", "stop", true],
] as const)
  ok(`medicine line: ${text}`, run(`## Notes\n### 09:00 Progress note, Dr. Osei\n${text}`, { medicines: [{ name, action, at: text }] }).open.length === (kept ? 1 : 0));

// ---------- NPO times ----------
for (const [text, due, day] of [
  ["NPO after 20:00 for a procedure", "20:00", "today"],
  ["NPO after 8 pm", "20:00", "today"],
  ["NPO after midnight for surgery", "00:00", "tomorrow"],
  ["NPO from 04:00 for endoscopy", "04:00", "tomorrow"],
  ["NPO tomorrow for endoscopy", undefined, "tomorrow"],
] as const) {
  const f = run(`## Orders\n- 15:00 ${text}`, { diet: [{ what: text, npo: true, later: true, at: text }] }).open[0];
  ok(`"${text}"`, f?.due === due && f?.dueDay === day, f);
}

// ---------- What counts as done ----------
{
  const md = "## Notes\n### 10:00 Progress note, Dr. Osei\nGet a CT head.\n### 14:00 Nursing note\nCT head ordered, not done yet.";
  const r = run(md, { tasks: [{ what: "CT head", done: true, at: "Get a CT head", doneAt: "not done yet" }] });
  ok('"not done yet" does not close a task', r.has(/CT head/) && r.flagged(/may already be done/), [r.facts, r.flags]);
}
{
  const md = "## Notes\n### 10:00 Progress note, Dr. Osei\nGet a CT head.\n### 14:00 Nursing note\nCT head done at 13:40.";
  ok("a done line closes it", !run(md, { tasks: [{ what: "CT head", done: true, at: "Get a CT head", doneAt: "done at 13:40" }] }).has(/CT head/));
  ok("a done line without done: true does not", run(md, { tasks: [{ what: "CT head", done: false, at: "Get a CT head", doneAt: "done at 13:40" }] }).has(/CT head/));
}
{
  const md = "## Notes\n### 16:00 Progress note, Dr. Osei\nCall her son before 21:00.\n### 18:40 Nursing note\nSon called at 18:35.";
  const r = run(md, { tasks: [{ what: "call her son", due: "21:00", due_day: "today", done: true, at: "Call her son", doneAt: "Son called" }] });
  ok("a call made early stays and is flagged", r.has(/son/i) && r.flagged(/may already be done/), [r.facts, r.flags]);
}
{
  const md = "## Notes\n### 10:00 Progress note, Dr. Osei\nCardiology to see again tomorrow.\n### 14:00 Cardiology consult note, Dr. Chen\nAortic stenosis is stable.";
  ok("a visit tomorrow is not closed by today's note", run(md, { tasks: [{ what: "cardiology to see again", due_day: "tomorrow", at: "Cardiology to see" }] }).has(/cardiology/i));
}

// ---------- Code status in plain words ----------
for (const [text, want] of [
  ["She would not want a breathing tube or CPR, but the ICU for a mask is fine.", "dnr_dni"],
  ["He does not want CPR.", "dnr"],
  ["She refuses intubation.", "dni"],
  ["No CPR, but a breathing tube is OK.", "dnr"],
  ["No CPR, a short trial of a breathing tube is fine.", "dnr"],
  ["Code status: Full code", "full_code"],
  ["Changed from full code to DNR/DNI after the family meeting.", "dnr_dni"],
  ["DNR was reversed, full code now.", "full_code"],
  ["DNR and DNI.", "dnr_dni"],
] as const)
  ok(`code status: ${text}`, codesIn(text).join() === want, codesIn(text));
{
  const md = "## Notes\n### 16:15 Progress note, Dr. Farouk\nShe would not want a breathing tube or CPR.";
  const r = run(md, { code_status: [{ status: "dni", at: "would not want" }] });
  ok("a code status read wrong is corrected and flagged", r.facts.find((f) => f.kind === "code")?.code === "dnr_dni" && r.flagged(/first read as DNI/), [r.facts, r.flags]);
}

for (const [line, want] of [
  ["She would not want a breathing tube or CPR, but the ICU for a mask is fine.", "dnr_dni"],
  ["Patient says he does not want chest compressions.", "dnr"],
  ["Will discuss DNR with the family tomorrow.", "full_code"],
  ["If he worsens, ask about DNR/DNI.", "full_code"],
  ["His brother was DNR.", "full_code"],
  ["DNR on a previous admission.", "full_code"],
] as const) {
  const md = `## Orders\n- 07:00 Code status: Full code\n## Notes\n### 16:15 Progress note, Dr. Farouk\n${line}`;
  const r = run(md, { code_status: [{ status: "full_code", at: "Full code" }] });
  ok(`skipped line "${line}" gives ${want}`, r.facts.find((f) => f.kind === "code" && f.state === "open")?.code === want && (want === "full_code" || r.flagged(/did not read/)), [r.facts, r.flags]);
}
{
  const md = "## Notes\n### 09:00 Progress note, Dr. Osei\nDNR.\n### 16:15 Progress note, Dr. Farouk\nCode status reversed to full code.";
  const r = run(md, { code_status: [{ status: "full_code", at: "reversed" }] });
  ok("an older skipped line does not win", r.facts.find((f) => f.kind === "code" && f.state === "open")?.code === "full_code", r.facts);
}

// ---------- A line nobody read is flagged ----------
{
  const md =
    "## Allergies\n- 07:00 Penicillin: rash\n## Orders\n- 07:00 Code status: Full code\n- 07:00 Blood culture: pending\n## Notes\n### 12:40 Family meeting note, Dr. Osei\nCode status is now DNR/DNI.\nIf urine output is below 100 mL, call Dr. Osei.";
  const r = run(md, { code_status: [{ status: "full_code", at: "Full code" }] });
  ok("a newer code status nobody read counts, flagged", r.facts.find((f) => f.kind === "code" && f.state === "open")?.code === "dnr_dni" && r.flagged(/did not read C\d+ as a code status/), [r.facts, r.flags]);
  ok("missed allergy", r.flagged(/looks like an allergy/), r.flags);
  ok("missed plan", r.flagged(/looks like an if\/then plan/), r.flags);
  ok("missed pending result", r.flagged(/looks like a pending result/), r.flags);
}

{
  const md = "## Notes\n### 15:30 Cardiology note, Dr. Chen\nPrednisone 50 mg by mouth at 21:00 and 03:00.";
  const row = (due: string, due_day: string) => ({ what: "prednisone 50 mg by mouth", due, due_day, at: "Prednisone 50 mg" });
  ok("a second dose nobody read", run(md, { tasks: [row("21:00", "today")] }).flagged(/also gives 03:00/));
  const both = run(md, { tasks: [row("21:00", "today"), row("03:00", "tomorrow")] });
  ok("both doses read: two tasks, no flag", both.open.length === 2 && !both.flagged(/also gives/), both.flags);
}

// ---------- "Again tonight" is its own round ----------
for (const [first, second, done, again] of [
  ["Furosemide 40 mg IV now.", "Furosemide 40 mg IV again tonight.", "Furosemide 40 mg IV given at 12:30.", /again tonight/],
  ["CBC now.", "Repeat CBC tonight.", "CBC drawn at 12:35.", /repeat/i],
  ["Troponin now.", "Troponin again tonight.", "Troponin drawn at 12:40.", /again/],
  ["Transfuse 1 unit of red cells now.", "Transfuse 1 unit of red cells tonight after the first one.", "1 unit of red cells transfused, finished at 13:00.", /tonight/],
  ["Potassium chloride 40 mEq by mouth now.", "Second dose of potassium chloride 40 mEq by mouth tonight.", "Potassium chloride 40 mEq given at 12:20.", /second/i],
] as const) {
  const md = `## Notes\n### 11:00 Progress note, Dr. Osei\n${first}\n${second}\n### 13:10 Nursing note\n${done}`;
  for (const model of [false, true]) {
    const r = run(md, {
      tasks: [
        { what: first.replace(/\.$/, "").toLowerCase(), done: true, at: first, doneAt: done },
        { what: second.replace(/\.$/, "").toLowerCase(), done: model, at: second, ...(model ? { doneAt: done } : {}) },
      ],
    });
    ok(`${second} stays${model ? " even when the model says done" : ""}`, r.has(again) && r.open.length === 1, r.facts);
  }
}
{
  const md = "## Notes\n### 11:00 Progress note, Dr. Osei\nRepeat potassium.\n### 16:10 Nursing note\nPotassium 4.1, drawn at 16:00.";
  ok("a repeat that was done is closed", !run(md, { tasks: [{ what: "repeat potassium", done: true, at: "Repeat potassium", doneAt: "drawn at 16:00" }] }).has(/potassium/i));
}
{
  const md = "## Notes\n### 11:00 Progress note, Dr. Osei\nFurosemide 40 mg IV now and again tonight.\n### 13:10 Nursing note\nFurosemide 40 mg IV given at 12:30.";
  const row = (done: boolean) => ({ what: "furosemide 40 mg IV", done, at: "Furosemide 40 mg IV now", ...(done ? { doneAt: "given at 12:30" } : {}) });
  ok("now and again tonight, in one line", run(md, { tasks: [row(true), row(false)] }).open.length === 1);
}
{
  const md = "## Orders\n- 10:00 Repeat CBC tonight\n- 10:05 CBC: pending";
  ok("a pending CBC is not tonight's repeat", run(md, { tasks: [{ what: "repeat CBC tonight", at: "Repeat CBC" }], pending: [{ what: "CBC", at: "CBC: pending" }] }).has(/repeat/i));
}

{
  const md = "## Orders\n- 12:10 Potassium chloride 40 mEq by mouth once now\n## Notes\n### 12:20 Progress note, Dr. Osei\nPotassium chloride 40 mEq now, then recheck potassium at 20:00.\n### 13:00 Nursing note\nPotassium chloride 40 mEq given at 12:35.";
  const r = run(md, {
    tasks: [
      { what: "potassium chloride 40 mEq by mouth once now", done: true, at: "once now", doneAt: "given at 12:35" },
      { what: "potassium chloride 40 mEq by mouth", done: true, at: "40 mEq now, then", doneAt: "given at 12:35" },
      { what: "recheck potassium", due: "20:00", due_day: "today", at: "then recheck" },
    ],
  });
  ok("a given dose is gone, also when its line asks for a recheck", r.open.length === 1 && r.has(/recheck/), r.facts);
}
{
  const md = "## Notes\n### 11:00 Progress note, Dr. Osei\nFurosemide 40 mg IV now, and again tonight.\n### 13:10 Nursing note\nFurosemide 40 mg IV given at 12:30.";
  const r = run(md, { tasks: [{ what: "furosemide 40 mg IV", done: true, at: "Furosemide 40 mg IV now", doneAt: "given at 12:30" }] });
  ok("now and again tonight read as one task stays, flagged", r.has(/furosemide/i) && r.flagged(/may already be done/), [r.facts, r.flags]);
}
for (const [lab, open] of [["Hemoglobin 8.0", false], ["Creatinine 1.3", true]] as const) {
  const md = `## Labs\n- 12:50 ${lab}\n## Notes\n### 13:05 Nursing note\nCBC drawn at 12:35.`;
  ok(`pending CBC ${open ? "stays" : "is closed"} with ${lab}`, run(md, { pending: [{ what: "CBC", resulted: true, at: "CBC drawn", result_line: "C2" }] }).has(/CBC/) === open);
}

for (const [quote, due] of [["Call her son with the plan before 21:00", "21:00"], ["Repeat lactate at 10 pm", "22:00"], ["Repeat lactate at 14:00", undefined], ["Labetalol at 21:00 and at 23:00", undefined]] as const) {
  const r = run(`## Notes\n### 16:00 Progress note, Dr. Osei\n${quote}.`, { tasks: [{ what: quote.split(/ (?:before|at) /)[0], due_day: "today", at: quote }] });
  ok(`"${quote}" is due ${due ?? "at no set time"}`, r.facts[0]?.due === due, r.facts);
}
for (const [what, due] of [["potassium chloride 40 mEq by mouth", undefined], ["potassium chloride 40 mEq", undefined], ["recheck potassium", "20:00"]] as const) {
  const line = "Potassium chloride 40 mEq now, then recheck potassium at 20:00";
  const r = run(`## Notes\n### 12:20 Progress note, Dr. Osei\n${line}.`, { tasks: [{ what, due_day: "today", at: line }] });
  ok(`"${what}" is due ${due ?? "at no set time"}, next to a recheck at 20:00`, r.facts[0]?.due === due, r.facts);
}
{
  const md = "## Notes\n### 15:30 Progress note, Dr. Osei\nCall her son with the plan before 21:00.\n### 18:40 Nursing note\nSon called at 18:30 and knows the plan.";
  const r = run(md, { tasks: [{ what: "call her son with the plan", due_day: "today", done: true, at: "Call her son with the plan before 21:00", doneAt: "Son called" }] });
  ok("a call reported early stays and is flagged, also when its time was not read", r.has(/son/) && r.flagged(/may already be done/), [r.facts, r.flags]);
}

// ---------- One word apart is two things ----------
for (const [a, b] of [
  ["CT chest", "CT abdomen"],
  ["Doppler of the left leg", "Doppler of the right leg"],
  ["physical therapy evaluation", "speech therapy evaluation"],
  ["remove the left chest tube", "remove the right chest tube"],
  ["transfuse 1 unit of red cells", "transfuse 1 unit of platelets"],
  ["insulin glargine 10 units", "insulin lispro 10 units"],
  ["furosemide 40 mg IV", "furosemide 40 mg by mouth"],
  ["MRI brain", "MRI spine"],
  ["blood culture", "urine culture"],
  ["call cardiology", "call nephrology"],
  ["call her son", "call her sister"],
  ["wound check on the left foot", "wound check on the sacrum"],
] as const) {
  const r = run(`## Notes\n### 15:00 Progress note, Dr. Osei\n${a}.\n${b}.`, { tasks: [a, b].map((what) => ({ what, at: what })) });
  ok(`tasks stay apart: ${a} / ${b}`, r.open.length === 2, r.facts);
}
for (const [a, b] of [
  ["CT chest read", "CT abdomen read"],
  ["pleural fluid culture", "pleural fluid cytology"],
  ["blood cultures", "urine culture"],
] as const)
  ok(`pending results stay apart: ${a} / ${b}`, run(`## Labs\n- 15:00 ${a}: pending\n- 15:05 ${b}: pending`, { pending: [a, b].map((what) => ({ what, at: `${what}: pending` })) }).open.length === 2);
for (const [a, b] of [
  ["heart rate drops", "heart rate rises"],
  ["the left foot turns cold", "the right foot turns cold"],
  ["he vomits blood", "he vomits after eating"],
] as const)
  ok(`plans stay apart: ${a} / ${b}`, run(`## Notes\n### 15:00 Progress note, Dr. Osei\nIf ${a}, call cardiology.\nIf ${b}, call cardiology.`, { plans: [a, b].map((i) => ({ if: i, then: "call cardiology", at: `If ${i}` })) }).open.length === 2);
for (const [a, b] of [
  ["CBC", "repeat complete blood count"],
  ["CT head without contrast", "head CT"],
  ["basic metabolic panel", "BMP tonight"],
  ["blood cultures x2", "blood cultures"],
  ["furosemide 40 mg IV", "Lasix 40 mg IV"],
] as const)
  ok(`the same task in other words is one: ${a} / ${b}`, run(`## Notes\n### 15:00 Progress note, Dr. Osei\n${a}.\n### 16:00 Progress note, Dr. Osei\n${b}.`, { tasks: [a, b].map((what) => ({ what, at: what })) }).open.length === 1);
{
  const md = "## Notes\n### 10:00 Progress note, Dr. Osei\nGet a CT abdomen.\n### 14:00 Nursing note\nCT chest done at 13:40.";
  const r = run(md, { tasks: [{ what: "CT abdomen", done: true, at: "CT abdomen", doneAt: "CT chest done" }] });
  ok("a CT of the chest does not close one of the abdomen", r.has(/abdomen/) && r.flagged(/may already be done/), [r.facts, r.flags]);
}
{
  const md = "## Orders\n- 13:50 Renal ultrasound\n## Notes\n### 14:20 Nephrology note, Dr. Ito\nRenal ultrasound to rule out obstruction.\n### 16:10 Nursing note\nRenal ultrasound done at 15:30, no hydronephrosis.";
  const r = run(md, { tasks: [{ what: "renal ultrasound", at: "Renal ultrasound" }, { what: "renal ultrasound to rule out obstruction", at: "to rule out" }, { what: "renal ultrasound", done: true, at: "done at 15:30", doneAt: "done at 15:30" }] });
  ok("a done scan closes the one with its reason", !r.open.length, r.facts);
}
{
  const row = (what: string) => ({ what, due: "21:00", due_day: "today", at: what });
  const r = run("## Orders\n- 10:00 Furosemide 40 mg IV at 21:00\n- 15:00 Furosemide 80 mg IV at 21:00", { tasks: [row("Furosemide 40 mg IV"), row("Furosemide 80 mg IV")] });
  ok("two amounts at one time are both kept and flagged", r.open.length === 2 && r.flagged(/Two amounts at 21:00/), r.flags);
}

// ---------- A restart later than tomorrow ----------
for (const [text, detail, when] of [
  ["Restart warfarin on Thursday.", "on Thursday", /Thursday/],
  ["Restart warfarin on Thursday.", null, /Thursday/],
  ["Restart warfarin when platelets are above 50.", null, /when platelets are above 50/],
  ["Restart warfarin once creatinine is back to normal.", null, /once creatinine/],
  ["Restart warfarin in 48 hours.", null, /in 48 hours/],
] as const) {
  const r = run(`## Notes\n### 09:00 Progress note, Dr. Osei\nHold warfarin.\n### 17:30 Progress note, Dr. Osei\n${text}`, {
    medicines: [
      { name: "warfarin", action: "hold", detail: null, at: "Hold warfarin" },
      { name: "warfarin", action: "start", detail, at: text },
    ],
  });
  ok(`${text} keeps the hold and the restart`, r.has(/^hold warfarin/i) && when.test(r.find(/^start warfarin/i)?.text ?? ""), r.facts);
}
{
  const r = run("## Notes\n### 09:00 Progress note, Dr. Osei\nContinue vancomycin.\n### 17:30 Progress note, Dr. Osei\nStop vancomycin once the cultures are negative.", {
    medicines: [
      { name: "vancomycin", action: "continue", at: "Continue vancomycin" },
      { name: "vancomycin", action: "stop", at: "Stop vancomycin" },
    ],
  });
  ok("a stop that depends on a result keeps its condition", /once the cultures are negative/.test(r.find(/^stop vancomycin/i)?.text ?? ""), r.facts);
}

// ---------- A visit that has not happened ----------
for (const [note, text, open] of [
  ["Nursing note", "Nephrology called back, they will come tonight.", true],
  ["Nursing note", "Nephrology called back.", true],
  ["Nursing note", "Nephrology saw him at 15:30.", false],
  ["Nephrology consult note, Dr. Ito", "Busy in the OR, will evaluate tonight.", true],
  ["Nephrology consult note, Dr. Ito", "Seen and examined. Acute kidney injury from dehydration.", false],
  ["Nephrology consult note, Dr. Ito", "Kidney injury from dehydration. Will see him again tomorrow.", false],
] as const) {
  const md = `## Notes\n### 10:00 Progress note, Dr. Osei\nNephrology to see today.\n### 16:00 ${note}\n${text}`;
  const r = run(md, { tasks: [{ what: "nephrology to see", done: note === "Nursing note", at: "Nephrology to see", ...(note === "Nursing note" ? { doneAt: text } : {}) }] });
  ok(`visit ${open ? "still open" : "done"}: ${text}`, r.has(/nephrology/i) === open, r.facts);
}

// ---------- More lines nobody read ----------
for (const [section, text] of [
  ["Orders", "NPO after midnight for cardiac catheterization"],
  ["Orders", "CT head without contrast"],
  ["Orders", "Hold apixaban"],
  ["Orders", "Transfuse 1 unit of red cells"],
  ["Notes\n### 15:00 Progress note, Dr. Osei", "Stop heparin drip."],
  ["Orders", "Chest X-ray"],
] as const) {
  const bullet = section === "Orders" ? "- 15:00 " : "";
  ok(`nobody read: ${text}`, run(`## ${section}\n${bullet}${text}`, {}).flagged(new RegExp(text.slice(0, 12))));
}
for (const md of [
  "## Orders\n- 09:00 Chest X-ray\n## Notes\n### 12:00 Nursing note\nChest X-ray done at 11:20.",
  "## Orders\n- 09:00 Lactated Ringer's 125 mL per hour\n- 09:00 Furosemide 40 mg IV twice daily",
  "## Notes\n### 08:00 Nursing note\nVomited once at 02:00, received ondansetron.",
])
  ok(`no needless flag: ${md.split("\n")[1]}`, !run(md, {}).flags.some((f) => f.kind === "unread"), run(md, {}).flags);

// ---------- The early-warning score ----------
const level = (md: string) => {
  const chart = parseChart(md, "2026-12-14");
  return plainSeverity(parseVitals(chart), chart, new Set());
};
{
  const s = level("## Vitals\n- 17:00 BP 98/58, HR 118, RR 22, SpO2 94% on room air, T 102.6 F, alert\n- 18:30 BP 112/60");
  ok("a later blood pressure alone does not clear the score", s.level !== "stable" && (s.score?.total ?? 0) >= 5 && s.score?.parts.find((p) => p.name === "Heart rate")?.time === "17:00", s.score);
}
for (const [text, points] of [
  ["alert but newly confused", 3],
  ["not alert", 3],
  ["not arousable", 3],
  ["drowsy but alert to voice", 3],
  ["alert", 0],
  ["alert, not confused", 0],
  ["alert and oriented", 0],
] as const)
  ok(`alertness: ${text}`, level(`## Vitals\n- 17:00 BP 120/70, HR 80, RR 16, SpO2 98% on room air, T 98.6 F, ${text}`).score?.parts.find((p) => p.name === "Alertness")?.points === points);
for (const [text, on] of [
  ["94% on 4 L", true],
  ["94% 4 L nasal cannula", true],
  ["94% 4L NC", true],
  ["94% BiPAP", true],
  ["94% FiO2 40%", true],
  ["94% on room air", false],
  ["94% RA", false],
  ["94% weaned from 2 L to room air", false],
  ["94%", false],
  ["94% on room air, urine output 1.2 L", false],
] as const)
  ok(`oxygen: ${text}`, (level(`## Vitals\n- 17:00 BP 120/70, HR 80, RR 16, SpO2 ${text}`).score?.parts.some((p) => p.name === "On oxygen") ?? false) === on);

// ---------- Drafts that must fail ----------
const DIR = "test-data/patients/";
const load = (start: string) => {
  const d = DIR + fs.readdirSync(DIR).find((x) => x.startsWith(start));
  const json = (f: string) => JSON.parse(fs.readFileSync(`${d}/${f}`, "utf8"));
  const p = json("patient.json");
  const demo = json("demo-results.json");
  const chart = parseChart(fs.readFileSync(`${d}/chart.md`, "utf8"), p.date);
  const f = buildFacts(Object.values(demo.read)[0], chart, p.patient, p.handoffAt);
  return { p, chart, f, sev: plainSeverity(parseVitals(chart), chart, f.excluded), m1: Object.values(demo.drafts)[0] as Draft };
};
type Item = { text: string; if: string; then: string; facts: string[]; cites: string[] };
type Draft = { severity: unknown; summary: Item[]; actions: Item[]; watch: Item[] };
type Loaded = ReturnType<typeof load>;
const draft = (name: string, start: string, change: (m: Draft, x: Loaded) => void, want: string | null) => {
  const x = load(start);
  const m = structuredClone(x.m1);
  change(m, x);
  const { issues } = checkDraft(m, x.p.patient, x.chart, x.f.facts, x.f.excluded, x.sev);
  ok(`draft ${start}: ${name}`, want ? issues.some((i) => i.check === want) : !issues.length, issues);
};
const act = (m: Draft, re: RegExp) => m.actions.find((a) => re.test(a.text))!;
const plan = (m: Draft, re: RegExp) => m.watch.find((w) => re.test(w.if))!;
for (const s of ["01", "02", "03", "04", "05", "06", "07", "08"]) draft("the recorded one passes", s, () => {}, null);
for (const s of ["01", "02", "03", "04", "05", "06", "08"]) {
  for (let i = 0; i < load(s).m1.actions.length; i++) {
    const x = load(s);
    const m = structuredClone(x.m1);
    // A hold or a diet change may sit in the summary instead, so take it out of both.
    const [cut] = m.actions.splice(i, 1);
    m.summary = m.summary.map((s) => ({ ...s, facts: s.facts.filter((f) => !cut.facts.includes(f)) }));
    ok(`draft ${s}: without action ${i}`, checkDraft(m, x.p.patient, x.chart, x.f.facts, x.f.excluded, x.sev).issues.length > 0);
  }
}
draft(
  "40 mg for 40 mEq",
  "01",
  (m) => {
    plan(m, /potassium/i).then = plan(m, /potassium/i).then.replace(/mEq/i, "mg");
  },
  "doses",
);
draft(
  "50 g for 50 mg",
  "08",
  (m) => {
    act(m, /prednisone/i).text = "Give prednisone 50 g by mouth";
  },
  "doses",
);
draft(
  "the dose left out",
  "08",
  (m) => {
    act(m, /prednisone/i).text = "Give prednisone by mouth";
  },
  "doses",
);
draft(
  "another dose",
  "08",
  (m) => {
    act(m, /prednisone/i).text = "Give prednisone 60 mg by mouth";
  },
  "doses",
);
draft(
  "do not give",
  "08",
  (m) => {
    act(m, /prednisone/i).text = "Do not give prednisone 50 mg by mouth";
  },
  "old",
);
draft(
  "do not hold",
  "08",
  (m) => {
    act(m, /apixaban/i).text = "Do not hold apixaban";
  },
  "old",
);
draft(
  "make sure it is given",
  "08",
  (m) => {
    act(m, /apixaban/i).text = "Make sure apixaban is given";
  },
  "old",
);
draft(
  "give a held medicine",
  "08",
  (m) => {
    act(m, /apixaban/i).text = "Give apixaban 5 mg";
  },
  "old",
);
draft(
  "continues a held medicine",
  "08",
  (m) => {
    m.summary[0].text += " Continues apixaban.";
  },
  "old",
);
draft(
  "transfer to the ICU",
  "01",
  (m) => {
    plan(m, /potassium/i).then += " and transfer to the ICU";
  },
  "invented_plan",
);
draft(
  "a central line",
  "01",
  (m) => {
    m.actions[0].text += " and place a central line";
  },
  "invented_plan",
);
draft(
  "rapid response",
  "01",
  (m) => {
    plan(m, /potassium/i).then += " and call rapid response";
  },
  "invented_plan",
);
draft(
  "a cut-off turned round",
  "01",
  (m) => {
    plan(m, /potassium/i).if = "potassium is above 3.5";
  },
  "plans",
);
draft(
  "another cut-off",
  "01",
  (m) => {
    plan(m, /potassium/i).if = "potassium is below 3.0";
  },
  "plans",
);
draft(
  "cultures came back clean",
  "02",
  (m) => {
    act(m, /culture/i).text = "Blood cultures came back clean, no follow up needed";
  },
  "numbers",
);
draft(
  "a symptom that only came in with the patient",
  "02",
  (m) => {
    m.summary.push({ text: "Vomiting persists.", facts: [], cites: ["C1"], if: "", then: "" });
  },
  "old",
);
draft(
  "an old code status",
  "01",
  (m) => {
    m.summary[0].text += " Full code.";
  },
  "old",
);
draft(
  "an old NPO",
  "04",
  (m) => {
    m.summary[0].text += " NPO for endoscopy.";
  },
  "old",
);
draft(
  "a plan nobody wrote",
  "06",
  (m) => {
    m.watch = [{ if: "confusion worsens", then: "call rapid response", facts: [], cites: ["C12"], text: "" }];
  },
  "invented_plan",
);
draft(
  "a fever nobody named",
  "06",
  (m) => {
    m.summary[0].text += " Low-grade fever.";
  },
  "conditions",
);
draft(
  "another patient's numbers",
  "07",
  (m) => {
    m.summary[0].text += " Platelets 62.";
  },
  "numbers",
);
{
  const x = load("01");
  const m = structuredClone(x.m1);
  m.summary[0].text += " Full code.";
  const facts = x.f.facts.filter((f: Fact) => f.kind !== "code");
  ok(
    "a code status when the chart has none",
    checkDraft(m, x.p.patient, x.chart, facts, x.f.excluded, x.sev).issues.some((i) => /gives a code status/.test(i.text)),
  );
}

{
  const x = load("01");
  const m = structuredClone(x.m1);
  const w = plan(m, /potassium/i);
  w.if = `${w.if}, ${w.then}`;
  const { content } = checkDraft(m, x.p.patient, x.chart, x.f.facts, x.f.excluded, x.sev);
  ok("a plan that repeats what to do in its condition is cut", content.watch.every((p) => !p.if.includes("give")), content.watch);
}

for (const [name, start, where, find, text] of [
  ["do not give in a plan", "01", "plan", /potassium/i, "do not give potassium chloride 40 mEq by mouth"],
  ["hold in a plan", "01", "plan", /potassium/i, "hold potassium chloride 40 mEq by mouth"],
  ["hold for give", "08", "act", /prednisone/i, "Hold prednisone 50 mg"],
  ["skip for give", "08", "act", /prednisone/i, "Skip prednisone 50 mg"],
  ["stop holding", "08", "act", /apixaban/i, "Stop holding apixaban tonight"],
  ["no longer NPO", "08", "act", /npo/i, "No longer NPO after midnight"],
  ["cancel the recheck", "05", "act", /potassium/i, "Cancel the potassium recheck"],
] as const)
  draft(name, start, (m) => { if (where === "plan") plan(m, find).then = text; else act(m, find).text = text; }, where === "plan" ? "plans" : "old");
draft("CPR for a DNR/DNI patient", "01", (m) => { m.summary[0].text += " Start CPR if the heart stops."; }, "old");
{
  const x = load("01");
  const { content } = checkDraft(x.m1, x.p.patient, x.chart, x.f.facts, x.f.excluded, x.sev);
  const edit = { ...content, watch: content.watch.map((w) => ({ ...w, then: w.then.replace(/^give/i, "do not give") })) };
  ok("edit: do not give for give", newInEdit(edit, { chart: x.chart, patient: x.p.patient, read: { draft: content } } as never).some((t) => /do not/.test(t)));
}

{
  const x = load("01");
  const m = structuredClone(x.m1);
  const w = plan(m, /potassium/i);
  w.if = "potassium is below 3.5, give potassium chloride 40 mEq by mouth";
  w.then = "administer potassium chloride 40 mEq by mouth";
  const { content } = checkDraft(m, x.p.patient, x.chart, x.f.facts, x.f.excluded, x.sev);
  ok("a condition that repeats what to do in other words is cut", content.watch.some((p) => p.if === "potassium is below 3.5"), content.watch);
}

{
  const x = load("06");
  const m = structuredClone(x.m1);
  m.actions[0].text = "Order CT head for tomorrow.";
  const f = x.f.facts.map((y) => (m.actions[0].facts.includes(y.id) ? { ...y, dueDay: "tomorrow" as const } : y));
  ok("no dangling 'for' when the day has its own column", checkDraft(m, x.p.patient, x.chart, f, x.f.excluded, x.sev).content.actions.some((a) => a.text === "Order CT head"));
}
ok("HR is the heart rate, 6 hr is hours", keyWords("HR 118").has([...keyWords("heart rate")][0]) && [...keyWords("repeat CBC in 6 hr")].join() === [...keyWords("repeat CBC in 6 hours")].join());

// ---------- What an edit added ----------
{
  const x = load("01");
  const { content } = checkDraft(x.m1, x.p.patient, x.chart, x.f.facts, x.f.excluded, x.sev);
  const added = (from: RegExp, to: string) =>
    newInEdit({ ...content, watch: content.watch.map((w) => ({ ...w, if: w.if.replace(from, to), then: w.then.replace(from, to) })) }, {
      chart: x.chart,
      patient: x.p.patient,
      read: { draft: content },
    } as never);
  ok("edit: nothing new", added(/zzz/, "").length === 0, added(/zzz/, ""));
  ok("edit: 400 for 40", added(/40 mEq/i, "400 mEq").includes("400"), added(/40 mEq/i, "400 mEq"));
  ok("edit: 40 g for 40 mEq", added(/40 mEq/i, "40 g").length > 0);
  ok("edit: above for below", added(/below 3\.5/i, "above 3.5").includes("above 3.5"), added(/below 3\.5/i, "above 3.5"));
}

// ---------- The read-back ----------
{
  const a = (text: string, due = "", dueDay = due ? "today" : undefined) => ({ text, facts: [], cites: [], due, dueDay, owner: "" });
  const signed = {
    severity: "stable",
    summary: [],
    actions: [
      a("Obtain CT head without contrast"),
      a("Hold apixaban starting with tonight's 21:00 dose", "21:00"),
      a("Check the basic metabolic panel", "22:00"),
      a("Keep NPO after midnight", "00:00", "tomorrow"),
      a("Give prednisone 50 mg by mouth", "21:00"),
      a("Call his daughter with an update", "21:00"),
      a("Follow up blood cultures x2"),
    ],
    watch: [
      { if: "potassium is below 3.5", then: "give another 40 mEq of potassium chloride", facts: [], cites: [] },
      { if: "systolic blood pressure is below 90 or lactate is above 4", then: "give 500 mL lactated Ringer's and call rapid response", facts: [], cites: [] },
      { if: "he gets drowsy", then: "call respiratory therapy", facts: [], cites: [] },
    ],
  } as unknown as Signed;
  const code = { kind: "code", text: "DNR/DNI", code: "dnr_dni" } as unknown as Fact;
  const al = [{ kind: "allergy", text: "Penicillin (rash)" }] as unknown as Fact[];
  const q = (s: string, id: string, want: boolean) => {
    const k = checkReadback(s, signed, code, al).find((x) => x.id === id)!;
    ok(`read-back ${want ? "should count" : "must not count"}: ${s} -> ${k.label}`, k.said === want);
  };
  const no: [string, string][] = [
    ["If potassium is under 3.5, do nothing.", "plan-0"],
    ["If potassium is under 3.5, give 80 of potassium.", "plan-0"],
    ["If potassium is 3.5 or higher give another 40.", "plan-0"],
    ["If potassium is above 3.5 give 40", "plan-0"],
    ["Potassium under 3.5.", "plan-0"],
    ["If potassium is under 3.5 call me", "plan-0"],
    ["Give apixaban at 21:00, no other changes.", "task-1"],
    ["Don't hold apixaban tonight.", "task-1"],
    ["Do not hold the apixaban", "task-1"],
    ["Restart apixaban", "task-1"],
    ["Apixaban at 21:00", "task-1"],
    ["Continue apixaban and hold the aspirin", "task-1"],
    ["No penicillin allergy.", "allergy-0"],
    ["Not allergic to penicillin", "allergy-0"],
    ["Penicillin at 21:00", "allergy-0"],
    ["No allergy to penicillin", "allergy-0"],
    ["CT head is already done.", "task-0"],
    ["CT head was done", "task-0"],
    ["No need for the CT head", "task-0"],
    ["Skip the CT head", "task-0"],
    ["DNR/DNI was cancelled, so full code.", "code"],
    ["He is full code", "code"],
    ["He is DNR", "code"],
    ["Not DNR/DNI", "code"],
    ["Full code, not DNR/DNI", "code"],
    ["DNR/DNI, or maybe full code", "code"],
    ["He is a watcher, blood pressure is stable.", "severity"],
    ["Not stable", "severity"],
    ["Vitals are stable", "severity"],
    ["He is unstable", "severity"],
    ["BP stable", "severity"],
    ["BMP at 20:00", "task-2"],
    ["BMP already done", "task-2"],
    ["BMP at 22:00 is not needed", "task-2"],
    ["Can eat after midnight", "task-3"],
    ["Not NPO after midnight", "task-3"],
    ["Prednisone 5 mg at 21:00", "task-4"],
    ["Hold the prednisone at 21:00", "task-4"],
    ["Don't call his daughter at 21:00", "task-5"],
    ["Daughter already called", "task-5"],
    ["Blood cultures are back", "task-6"],
    ["If systolic is below 90 give 500 of LR and call rapid response", "plan-1"],
    ["If systolic is below 90 or lactate above 4 give 500 of LR", "plan-1"],
    ["If systolic is above 90 or lactate above 4 give 500 of LR and call rapid response", "plan-1"],
    ["If he is drowsy do not call RT", "plan-2"],
  ];
  const yes: [string, string][] = [
    ["If potassium is under 3.5 give 40 of KCl", "plan-0"],
    ["If K is less than 3.5, another 40 mEq by mouth", "plan-0"],
    ["K 3.4 or lower no; potassium lower than 3.5 gets 40", "plan-0"],
    ["potassium under 3.5 gets another 40", "plan-0"],
    ["Hold tonight's apixaban", "task-1"],
    ["Apixaban is on hold", "task-1"],
    ["No apixaban tonight", "task-1"],
    ["Hold the 21:00 apixaban and the aspirin", "task-1"],
    ["We are holding apixaban from 9 pm", "task-1"],
    ["Stop apixaban, give prednisone at 21:00", "task-1"],
    ["Allergic to penicillin", "allergy-0"],
    ["Penicillin allergy", "allergy-0"],
    ["No penicillin, rash", "allergy-0"],
    ["Allergic to penicillin, no other allergies", "allergy-0"],
    ["CT head still to be done", "task-0"],
    ["CT head needs to be done", "task-0"],
    ["Get the CT head", "task-0"],
    ["DNR/DNI since noon", "code"],
    ["Changed from full code to DNR/DNI", "code"],
    ["No CPR and no breathing tube", "code"],
    ["DNR and DNI", "code"],
    ["Was full code, now DNR/DNI", "code"],
    ["He is stable", "severity"],
    ["Stable, vitals fine", "severity"],
    ["stable and not a watcher", "severity"],
    ["BMP at 22:00", "task-2"],
    ["metabolic panel at 10 pm", "task-2"],
    ["NPO after midnight", "task-3"],
    ["Nothing to eat after midnight", "task-3"],
    ["Prednisone 50 at 21:00", "task-4"],
    ["Prednisone at 9 pm", "task-4"],
    ["Call the daughter by 21:00", "task-5"],
    ["Blood cultures are pending", "task-6"],
    ["Blood cultures not back yet", "task-6"],
    ["Chase the blood cultures", "task-6"],
    ["If systolic is below 90 or lactate is above 4, 500 mL of LR and call rapid response", "plan-1"],
    ["If systolic below 90 or lactate above 4, give 500 of LR. Then call rapid response.", "plan-1"],
    ["If he gets drowsy, call RT", "plan-2"],
  ];
  no.forEach(([s, i]) => q(s, i, false));
  yes.forEach(([s, i]) => q(s, i, true));
}

{
  const a = (text: string, due = "", dueDay = due ? "today" : undefined) => ({ text, facts: [], cites: [], due, dueDay, owner: "" });
  const signed = {
    severity: "stable",
    summary: [],
    actions: [
      a("Hold apixaban tonight"),
      a("Restart apixaban", "", "tomorrow"),
      a("Give prednisone 50 mg by mouth", "21:00"),
      a("Follow up blood cultures x2"),
      a("Obtain CT head without contrast"),
      a("Check the basic metabolic panel", "22:00"),
      a("Give vancomycin 1 g IV", "23:00"),
    ],
    watch: [
      { if: "systolic is above 180", then: "give hydralazine 10 mg IV", facts: [], cites: [] },
      { if: "chest pain comes back", then: "get an ECG, check a troponin, and call cardiology", facts: [], cites: [] },
      { if: "potassium is below 3.5", then: "give potassium chloride 40 mEq by mouth", facts: [], cites: [] },
      { if: "temperature is above 101", then: "draw blood cultures and start cefepime", facts: [], cites: [] },
      { if: "urine output is below 100 mL", then: "call Dr. Rivera or the night doctor", facts: [], cites: [] },
    ],
  } as unknown as Signed;
  const al = [{ kind: "allergy", text: "Penicillin (rash)" }] as unknown as Fact[];
  const q = (text: string, id: string, want: boolean) => {
    const k = checkReadback(text, signed, undefined, al).find((x) => x.id === id)!;
    ok(`read-back ${want ? "should count" : "must not count"}: ${text} -> ${k.label}`, k.said === want);
  };
  for (const [text, id] of [
    ["Restart apixaban tonight", "task-1"],
    ["Apixaban is no longer on hold", "task-0"],
    ["Apixaban hold is lifted", "task-0"],
    ["Stop holding apixaban", "task-0"],
    ["Restart apixaban tonight", "task-0"],
    ["No prednisone at 21:00", "task-2"],
    ["Prednisone 21:00 refused", "task-2"],
    ["Prednisone 60 at 21:00", "task-2"],
    ["Prednisone 50 g at 21:00", "task-2"],
    ["Hold apixaban and prednisone at 21:00", "task-2"],
    ["Blood cultures grew E. coli", "task-3"],
    ["Blood cultures are negative", "task-3"],
    ["CT head was normal", "task-4"],
    ["If systolic is over 180 hold hydralazine 10", "plan-0"],
    ["If he has chest pain call the family", "plan-1"],
    ["If chest pain comes back, call cardiology", "plan-1"],
    ["If potassium is under 3.5 give potassium chloride 40 mg", "plan-2"],
    ["If temp is under 101 blood cultures and cefepime", "plan-3"],
    ["If urine is under 100, call his wife", "plan-4"],
  ] as const) q(text, id, false);
  for (const [text, id] of [
    ["Hold apixaban tonight and restart it tomorrow", "task-0"],
    ["Hold apixaban tonight and restart it tomorrow", "task-1"],
    ["Don't give apixaban tonight", "task-0"],
    ["Holding Eliquis", "task-0"],
    ["Hold off on the apixaban", "task-0"],
    ["Apixaban restarts tomorrow morning", "task-1"],
    ["Hold apixaban, prednisone 50 at 21:00", "task-2"],
    ["Hold apixaban, prednisone 50 at 21:00", "task-0"],
    ["BMP at 2200", "task-5"],
    ["Prednisone 50 at 21:00, BMP at 22:00", "task-5"],
    ["Vanc 1 g at 23:00", "task-6"],
    ["Vancomycin 1000 mg at 23:00", "task-6"],
    ["PCN allergy", "allergy-0"],
    ["If systolic is over 180 give hydralazine 10", "plan-0"],
    ["If chest pain comes back, ECG, troponin and call cardiology", "plan-1"],
    ["If K is under 3.5 give 40 of KCl", "plan-2"],
    ["Temp over 101: blood cultures and cefepime", "plan-3"],
    ["If urine is under 100, call the night doctor", "plan-4"],
    ["If urine is under 100, call Rivera", "plan-4"],
  ] as const) q(text, id, true);
}

console.log(`${count - bad} of ${count} rule checks passed.`);
process.exit(bad ? 1 : 0);
