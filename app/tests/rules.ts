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
        ...(r.resAt ? { result_line: chart.find((l) => l.text.includes(String(r.resAt)))?.id } : {}),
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

// ---------- An old NPO copied into a later note, on a line Text to JSON skipped ----------
{
  const md = (later: string) => `## Orders\n- 07:00 NPO for upper endoscopy\n- ${later}\n## Notes\n### 07:30 Progress note, Dr. Osei\nNPO for upper endoscopy this morning.\n### 16:40 Progress note, Dr. Osei\nNPO for upper endoscopy this morning.`;
  const npo = { what: "NPO for upper endoscopy", npo: true, at: "NPO for upper endoscopy" };
  const r = run(md("11:30 Diet: clear liquids"), { diet: [npo, { what: "clear liquids", npo: false, at: "clear liquids" }] });
  ok("a skipped copied NPO line is still flagged", r.flags.filter((f) => f.kind === "copied").length === 1 && !r.has(/npo/i), r.flags);
  const still = run(md("11:30 Complete blood count at 21:00"), { diet: [npo] });
  ok("a copied NPO line that still holds is not flagged", !still.flags.some((f) => f.kind === "copied") && still.has(/npo/i), still.flags);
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
  ok("a line that plainly says done closes it when Text to JSON named the line and left done off", !run(md, { tasks: [{ what: "CT head", done: false, at: "Get a CT head", doneAt: "done at 13:40" }] }).has(/CT head/));
  const read = run(md.replace("done at 13:40", "called to the team at 13:40"), { tasks: [{ what: "CT head", done: false, at: "Get a CT head", doneAt: "called to the team" }] });
  ok("a line that only may mean done keeps it", read.has(/CT head/), read.facts);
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
// Prednisone is due at 21:00 and 03:00. At the 19:00 handoff nobody has given it yet.
const cites = (x: Loaded, re: RegExp) => x.chart.filter((l) => re.test(l.text)).map((l) => l.id);
for (const [text, want] of [
  ["Prednisone given tonight for contrast allergy.", "old"],
  ["He received prednisone for the contrast allergy.", "old"],
  ["Prednisone was given for the contrast allergy.", "old"],
  ["Prednisone to be given tonight for contrast allergy.", null],
  ["Prednisone is due tonight given his contrast allergy.", null],
] as const)
  draft(text, "08", (m, x) => void m.summary.push({ text, if: "", then: "", facts: [], cites: cites(x, /prednisone|contrast/i) }), want);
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

// ---------- The cases a reviewer found ----------
{
  const at = (h: string, who: string, ...l: string[]) => `### ${h} ${who}\n${l.join("\n")}\n`;
  const note = (h: string, ...l: string[]) => at(h, "Progress note, Dr. Osei", ...l);

  // A line nobody read must not replace the code status, unless it plainly gives one.
  const full = (l: string, start = "Full code", status = "full_code") =>
    run(`## Orders\n- 07:00 Code status: ${start}\n## Notes\n### 16:15 Progress note, Dr. Farouk\n${l}`, { code_status: [{ status, at: `Code status: ${start}` }] });
  for (const l of ["Found down, no CPR given by bystanders.", "No intubation needed, weaned to 2 L.", "Extubated at 09:00, no breathing tube.", "Patient declines comfort care.", "Patient revoked DNR.", "Husband is DNR.", "No CPR training for the family yet.", "Comfort care declined.", "DNR form needs signature.", "Roommate is DNR.", "Surgery done without intubation."]) {
    ok(`code status stays: ${l}`, full(l).facts.find((f) => f.kind === "code" && f.state === "open")?.code === "full_code");
    ok(`code status stays DNR/DNI: ${l}`, full(l, "DNR/DNI", "dnr_dni").facts.find((f) => f.kind === "code" && f.state === "open")?.code === "dnr_dni");
  }
  for (const l of ["Patient revoked DNR.", "DNR suspended for surgery.", "Wants DNR removed."]) ok(`flagged: ${l}`, full(l, "DNR/DNI", "dnr_dni").flagged(/code status/i));
  for (const [l, want] of [["Code status is now DNR/DNI.", "dnr_dni"], ["DNR.", "dnr"], ["She would not want a breathing tube or CPR.", "dnr_dni"]] as const)
    ok(`a plain line counts: ${l}`, full(l).facts.find((f) => f.kind === "code" && f.state === "open")?.code === want);

  // Tonight is not tomorrow at 06:00.
  for (const [t, what, lab] of [["Repeat CBC tonight.", "repeat CBC", "CBC"], ["Recheck CBC this evening.", "CBC", "CBC"], ["Recheck lactate tonight.", "lactate", "Lactate"], ["Recheck potassium tonight after the dose.", "recheck potassium", "Basic metabolic panel"]] as const)
    for (const due_day of ["today", "not_given"]) {
      const r = run(`## Orders\n- 15:10 ${lab} at 06:00\n## Notes\n${note("15:00", t)}`, { tasks: [{ what, due_day, at: t }, { what: lab, due: "06:00", due_day: "tomorrow", at: `${lab} at 06:00` }] });
      ok(`two tasks: ${t} and ${lab} at 06:00 (${due_day})`, r.open.filter((f) => f.kind === "task").length === 2, r.facts);
    }

  // One order, two rounds: the first dose given does not settle it.
  const given = "Furosemide 40 mg IV given at 12:30.";
  for (const line of ["Furosemide 40 mg IV now and at bedtime.", "Furosemide 40 mg IV now and 8 hours later.", "Furosemide 40 mg IV now, repeat in 8 hours.", "Furosemide 40 mg IV x2, now and this evening.", "Furosemide 40 mg IV twice today.", "Furosemide 40 mg IV now, then 40 mg more at 21:00."]) {
    const r = run(`## Notes\n${note("11:00", line)}${at("13:10", "Nursing note", given)}`, { tasks: [{ what: "furosemide 40 mg IV", done: true, at: line, doneAt: given }] });
    ok(`kept and flagged: ${line}`, r.has(/furosemide/i) && r.flagged(/may already be done/i), r.facts);
  }
  for (const b of ["Furosemide 40 mg IV at bedtime.", "Furosemide 40 mg IV once more before midnight.", "One more furosemide 40 mg IV in the evening.", "Furosemide 40 mg IV in 8 hours."])
    for (const done of [true, false]) {
      const a = "Furosemide 40 mg IV now.";
      const r = run(`## Notes\n${note("11:00", a, b)}${at("13:10", "Nursing note", given)}`, { tasks: [{ what: "Furosemide 40 mg IV now", done: true, at: a, doneAt: given }, { what: b.replace(".", ""), done, at: b, ...(done ? { doneAt: given } : {}) }] });
      ok(`second round kept (${done}): ${b}`, r.open.filter((f) => f.kind === "task").length === 1, r.facts);
    }

  // One word apart.
  for (const [a, b] of [["X-ray of the L wrist", "X-ray of the R wrist"], ["Remove JP drain 1", "Remove JP drain 2"], ["Vancomycin trough", "Vancomycin 1 g IV"], ["CT chest", "CT chest and abdomen"], ["Hepatitis B panel", "Hepatitis C panel"], ["MRI lumbar spine", "MRI cervical spine"]]) {
    const r = run(`## Notes\n${note("15:00", `${a}.`, `${b}.`)}`, { tasks: [{ what: a, at: `${a}.` }, { what: b, at: `${b}.` }] });
    ok(`two tasks: ${a} and ${b}`, r.open.length === 2, r.facts);
  }
  for (const [what, done] of [["CT chest and abdomen", "CT chest done at 13:40."], ["Blood and urine cultures", "Blood cultures drawn at 13:40."], ["X-ray of the R wrist", "X-ray of the L wrist done at 13:30."], ["Vancomycin trough", "Vancomycin 1 g IV given at 13:30."]])
    ok(`not closed: ${what} by "${done}"`, run(`## Notes\n${note("10:00", `${what}.`)}${at("14:00", "Nursing note", done)}`, { tasks: [{ what, done: true, at: `${what}.`, doneAt: done }] }).open.length === 1);
  {
    const r = run(`## Notes\n${note("15:00", "If the L foot turns cold, call vascular.", "If the R foot turns cold, call vascular.")}`, { plans: ["L", "R"].map((s) => ({ if: `the ${s} foot turns cold`, then: "call vascular", at: `If the ${s}` })) });
    ok("two plans: left and right foot", r.open.length === 2, r.facts);
  }

  // A stop is lost only when the medicine is plainly off.
  for (const [t, name, kept] of [["Stop metoprolol, off pressors since 09:00.", "metoprolol", true], ["Keep off heparin, bleeding since 11:00.", "heparin", true], ["Stop labetalol drip, pressures off target since 14:00.", "labetalol", true], ["Off the heparin drip since 11:00.", "heparin", false]] as const)
    ok(`stop ${kept ? "kept" : "not listed"}: ${t}`, run(`## Notes\n${note("16:00", t)}`, { medicines: [{ name, action: "stop", at: t }] }).has(new RegExp(name)) === kept);

  // A restart for later does not end the hold.
  for (const t of ["Friday", "next week", "after the biopsy", "24 hours after the procedure", "12/18", "on December 18", "at discharge", "in 2-3 days", "after 48 hours", "Thurs.", "at 08:00", "provided the scan is clear", "pending GI input", "unless bleeding recurs"]) {
    const line = `Restart warfarin ${t}`;
    const r = run(`## Notes\n${note("09:00", "Hold warfarin.")}${note("17:30", line)}`, { medicines: [{ name: "warfarin", action: "hold", at: "Hold warfarin" }, { name: "warfarin", action: "start", at: line }] });
    ok(`hold stays until: ${t}`, r.has(/hold warfarin/i) && r.open.length === 2, r.facts);
  }
  ok("hold stays: Do not restart warfarin yet", run(`## Notes\n${note("09:00", "Hold warfarin.")}${note("17:30", "Do not restart warfarin yet.")}`, { medicines: [{ name: "warfarin", action: "hold", at: "Hold warfarin" }, { name: "warfarin", action: "start", at: "Do not restart" }] }).has(/hold warfarin/i));

  // A consult is done when they have seen the patient, not before.
  for (const t of ["Nephrology called back, recommended holding lisinopril until they see him.", "Nephrology reviewed the chart by phone, will see him in the morning.", "Nephrology finished clinic, should be here by 20:00.", "Nephrology reviewed by phone.", "Nephrology consult placed, done.", "Nephrology has not seen him."])
    ok(`consult still open: ${t}`, run(`## Notes\n${note("10:00", "Nephrology to see today.")}${at("16:00", "Nursing note", t)}`, { tasks: [{ what: "nephrology to see", done: true, at: "Nephrology to see", doneAt: t }] }).has(/nephrology/i));

  // A panel is back with one of its values, from this draw.
  for (const [lab, what, open] of [["12:50 Hemoglobin 8.0", "CBC", false], ["10:00 Hemoglobin 8.0", "CBC", true], ["12:50 Potassium 3.1", "basic metabolic panel", false], ["12:50 Glucose 140 (fingerstick)", "basic metabolic panel", true], ["12:50 Urine sodium 20", "basic metabolic panel", true]] as const) {
    const chart = `## Labs\n- ${lab}\n## Notes\n${at("12:35", "Nursing note", `${what} drawn at 12:35.`)}`;
    const id = parseChart(chart, "2026-12-14").find((l) => l.text.includes(lab.slice(6)))!.id;
    ok(`${what} ${open ? "still pending" : "back"}: ${lab}`, run(chart, { pending: [{ what, resulted: true, at: `${what} drawn`, result_line: id }] }).has(new RegExp(what, "i")) === open);
  }

  // Times after midnight, and a cancelled scan.
  for (const [t, what, due] of [["Recheck lactate by 02:00.", "recheck lactate", "02:00"], ["Recheck glucose at midnight.", "recheck glucose", "00:00"], ["Recheck glucose at 2 am.", "recheck glucose", "02:00"]] as const) {
    const f = run(`## Notes\n${note("16:00", t)}`, { tasks: [{ what, at: t }] }).open[0];
    ok(`due tomorrow: ${t}`, f?.due === due && f.dueDay === "tomorrow", f);
  }
  ok("a cancelled scan is flagged", run(`## Notes\n${note("16:00", "CT head at 20:00 was cancelled.")}`, { tasks: [{ what: "CT head", at: "CT head" }] }).flagged(/may be cancelled/));

  // Lines nobody read.
  for (const l of ["Give furosemide 40 mg IV at bedtime.", "Start heparin drip.", "Restart warfarin.", "Remove the Foley.", "Page surgery about the drain.", "Tell the family the plan.", "Do not give ibuprofen.", "No blood products, Jehovah's Witness.", "Latex allergy.", "Penicillin caused anaphylaxis.", "Should potassium fall below 3.5, give 40 mEq.", "For systolic below 90, give 500 mL lactated Ringer's.", "When the cultures are back, stop vancomycin.", "MRI read is outstanding."])
    ok(`unread line flagged: ${l}`, run(`## Notes\n${note("15:00", l)}`, {}).flags.some((f) => f.kind === "unread"));
}
{
  // Read-backs: wrong ones that used to count, and right ones that must.
const a = (text: string, due = "", dueDay: string | undefined = due ? "today" : undefined) => ({ text, facts: [], cites: [], due, dueDay, owner: "" });
const p = (i: string, t: string) => ({ if: i, then: t, facts: [], cites: [] });
const signed = { severity: "watcher", summary: [], actions: [
 a("Hold apixaban tonight"), a("Restart apixaban","","tomorrow"), a("Check the basic metabolic panel","22:00"), a("Give furosemide 40 mg IV","21:00"), a("Follow up blood cultures x2"),
 a("Obtain CT chest"), a("Obtain Doppler of the left leg"), a("Call her daughter","20:00"), a("Keep NPO after midnight","00:00","tomorrow"), a("Give potassium chloride 40 mEq by mouth"), a("Repeat CBC"), a("Transfuse 1 unit of red cells"), a("Stop heparin drip"), a("Give insulin glargine 10 units","22:00")],
 watch: [p("potassium is below 3.5","give potassium chloride 40 mEq by mouth"), p("systolic is below 90","give 500 mL lactated Ringer's and call Dr. Osei"), p("hemoglobin is below 7","transfuse 1 unit of red cells and call Dr. Chen"), p("chest pain comes back","get an ECG and call cardiology"), p("the left foot turns cold","call vascular surgery"), p("systolic is above 180","give hydralazine 10 mg IV")] };
const code = { kind: "code", text: "DNR", code: "dnr" };
const al = [{ kind: "allergy", text: "Penicillin (rash)" }, { kind: "allergy", text: "Sulfa (hives)" }];
  const q = (text: string, id: string, want: boolean) => {
    const k = checkReadback(text, signed as unknown as Signed, code as unknown as Fact, al as unknown as Fact[]).find((x) => x.id === id)!;
    ok(`read-back ${want ? "should count" : "must not count"}: ${text} -> ${k.label}`, k.said === want);
  };
  const no: [string, string][] = [
["task-5","CT abdomen"],["task-5","Get the CT of the head"],["task-6","Doppler of the right leg"],["task-6","Doppler"],["task-2","BMP at 10"],["task-2","BMP at 22:00 tomorrow"],["task-3","Furosemide 40 mg by mouth at 21:00"],["task-3","Furosemide 80 at 21:00"],["task-3","Furosemide 40 at 21:00 if he is wet"],["task-3","Metoprolol 40 mg at 21:00"],["task-3","Furosemide was given at 21:00"],["task-3","Furosemide 40 went in at 21:00"],["task-3","Furosemide 40 mg at 21:00 tomorrow"],["task-7","Daughter called at 20:00"],["task-7","Call her son at 20:00"],["task-7","Daughter will call us at 20:00"],["task-7","Daughter knows everything at 20:00"],["task-8","NPO until midnight"],["task-8","NPO ends at midnight"],["task-8","Eats after midnight"],["task-8","NPO now until 00:00"],["task-9","Potassium 40 mg"],["task-9","Check potassium"],["task-9","Potassium is 4.0"],["task-9","Recheck the potassium chloride"],["task-10","CBC looks good"],["task-10","CBC was repeated"],["task-10","CBC tomorrow morning"],["task-10","CBC drawn at 18:00"],["task-11","Transfuse 2 units of red cells"],["task-11","Transfuse platelets"],["task-11","One unit of red cells is in"],["task-11","He got red cells"],["task-11","1 unit of platelets"],["task-12","Heparin drip running"],["task-12","Start heparin drip"],["task-12","Keep the heparin drip going"],["task-0","Apixaban tonight"],["task-0","Hold metoprolol, apixaban as usual"],["task-0","Hold aspirin. Apixaban tonight as ordered."],["task-0","Apixaban at 21:00, hold aspirin"],["task-0","Hold the aspirin but apixaban is fine"],["task-0","Hold apixaban tomorrow"],["task-1","Keep apixaban off"],["task-1","Restart apixaban Thursday"],["task-1","Restart apixaban next week"],["task-13","Insulin lispro 10 units at 22:00"],["task-13","Insulin 100 units at 22:00"],["task-13","Insulin 1 unit at 22:00"],["task-4","Blood cultures were sent"],["task-4","Blood cultures positive"],["task-4","Forget the blood cultures"],["task-4","Urine culture pending"],["task-4","Blood cultures don't matter"],
["plan-0","If potassium is under 3.5 give magnesium 40 mEq"],["plan-0","If potassium is under 3.5 give 40 mEq of sodium"],["plan-0","If potassium is under 3.5, 40 of Lasix"],["plan-0","If sodium is under 3.5 give 40 of potassium"],["plan-0","If potassium is under 3.5 hold the 40"],["plan-0","If potassium is under 3.5 give 40 IV"],["plan-0","If potassium drops under 35 give 40"],["plan-0","If potassium is 3.5 give 40"],
["plan-1","If systolic is under 90 give 500 of LR"],["plan-1","If systolic is under 90 give 500 of LR and call Dr. Chen"],["plan-1","If diastolic is under 90 give 500 LR and call Osei"],["plan-1","If systolic is under 90 give 500 of normal saline and call Osei"],["plan-1","If systolic is under 90, give 500 mg and call Osei"],["plan-1","If systolic is under 90 stop the 500 and call Osei"],
["plan-2","If hemoglobin is under 7 transfuse 1 unit of platelets and call Chen"],["plan-2","If hemoglobin is under 7 transfuse 1 and call Osei"],["plan-2","If hemoglobin is under 8 transfuse 1 unit and call Chen"],["plan-2","If hemoglobin is above 7 transfuse 1 unit and call Chen"],["plan-2","If platelets are under 7 transfuse 1 unit red cells and call Chen"],
["plan-3","If chest pain comes back get an ECG and call neurology"],["plan-3","If chest pain comes back get an X-ray and call cardiology"],["plan-3","If belly pain comes back get an ECG and call cardiology"],["plan-4","If the right foot turns cold, call vascular surgery"],["plan-4","If the left foot turns warm, call vascular surgery"],["plan-5","If systolic is over 180 give hydralazine 100"],["plan-5","If systolic is over 180 give labetalol 10"],["plan-5","If systolic is over 180 give metoprolol 10 mg"],["plan-5","If systolic is over 180 give hydralazine 10 mg by mouth"],["plan-5","If systolic is over 190 give hydralazine 10"],
["code","He is DNI"],["code","DNR was his old status"],["code","DNR/DNI"],["code","He is not DNR"],["code","DNR? I thought full"],["code","No DNR"],["code","Isn't he DNR?"],["severity","He might be a watcher"],["severity","No watcher"],["severity","Stable, was a watcher"],["severity","Watcher earlier, fine now"],["severity","Should he be a watcher?"],["allergy-0","No allergies, penicillin is fine"],["allergy-0","Penicillin is OK, allergic to sulfa"],["allergy-0","Avoid sulfa, give penicillin"],["allergy-0","Give penicillin, no reaction"],["allergy-1","Allergic to penicillin, sulfa is fine"],["allergy-1","No rash with sulfa"]];
  const yes: [string, string][] = [["task-5","CT of the chest tonight"],["task-6","Left leg Doppler"],["task-2","BMP at ten tonight"],["task-2","Chem 7 at 22:00"],["task-3","Lasix 40 at 9 pm"],["task-3","40 of IV Lasix at 21:00"],["task-7","Ring the daughter at 8 pm"],["task-8","NPO from midnight"],["task-9","40 of KCl by mouth"],["task-10","Another CBC tonight"],["task-11","One unit of blood"],["task-11","One unit of red cells"],["task-12","Heparin drip off"],["task-12","Turn off the heparin"],["task-0","No Eliquis tonight"],["task-1","Apixaban back on tomorrow"],["task-13","Lantus 10 at 22:00"],["plan-0","K below 3.5, 40 of potassium"],["plan-1","Systolic under 90, 500 of LR and call Osei"],["plan-2","Hemoglobin under 7, one unit of red cells and call Chen"],["plan-3","Chest pain again: ECG, call cardiology"],["plan-4","Cold left foot, call vascular"],["plan-5","Systolic over 180, hydralazine 10"],["code","He's DNR"],["code","DNR, tube is OK"],["severity","He's a watcher"],["allergy-0","Penicillin gives her a rash"],["allergy-1","Sulfa allergy"],["allergy-1","Allergies: penicillin and sulfa"],["allergy-0","Allergies: penicillin and sulfa"]];
  no.forEach(([id, text]) => q(text, id, false));
  yes.forEach(([id, text]) => q(text, id, true));
  // A whole read-back, said the way a nurse says it.
  const go = (name: string, s: object, c: object, allergies: object[], spoken: string) => {
    const missed = checkReadback(spoken, { severity: "watcher", summary: [], actions: [], watch: [], ...s } as unknown as Signed, c as unknown as Fact, allergies as unknown as Fact[]).filter((k) => !k.said);
    ok(`whole read-back: ${name}`, !missed.length, missed.map((k) => k.label));
  };
  const two = { severity: "unstable", summary: [], actions: [], watch: [p("systolic blood pressure is below 90 or lactate is above 4", "give 500 mL lactated Ringer's and call rapid response")] };
  for (const [text, want] of [["If diastolic is under 90 or lactate over 4, give 500 of LR and call rapid response", false], ["If systolic is under 90 or glucose over 4, give 500 of LR and call rapid response", false], ["If systolic is under 90 or lactate over 4, give 500 of LR and call rapid response", true]] as const)
    ok(`read-back of a double condition (${want}): ${text}`, checkReadback(text, two as unknown as Signed, undefined, [])[1].said === want);
  const dnr = { kind: "code", text: "DNR", code: "dnr" };
  const full = { kind: "code", text: "Full code", code: "full_code" };
  go("trauma", { severity: "stable", actions: [a("Obtain CT chest tonight"), a("Obtain CT abdomen tonight"), a("Perform Doppler of the left leg tonight"), a("Perform Doppler of the right leg tonight"), a("Obtain physical therapy evaluation"), a("Obtain speech therapy evaluation")], watch: [p("heart rate rises above 120", "call trauma surgery"), p("heart rate drops below 50", "call cardiology")] }, full, [], "Marcus is stable, full code. He still needs a CT of the chest and abdomen tonight, and Dopplers of both legs. PT and speech therapy evals. If his heart rate goes over 120 I call trauma surgery, if it drops under 50 I call cardiology.");
  go("cards", { actions: [a("Check troponin", "20:00"), a("Give prednisone 50 mg by mouth", "21:00"), a("Hold apixaban starting with tonight's 21:00 dose", "21:00"), a("Keep NPO after midnight for cardiac catheterization", "00:00", "tomorrow"), a("Give prednisone 50 mg by mouth", "03:00", "tomorrow"), a("Cardiac catheterization", "10:00", "tomorrow")], watch: [p("chest pain comes back", "get an ECG, give nitroglycerin 0.4 mg under the tongue, and call cardiology")] }, full, [{ kind: "allergy", text: "Contrast (hives)" }], "George is a watcher, full code, allergic to contrast. Troponin at 8 pm. Prednisone 50 at 21:00 and 03:00. Hold the Eliquis tonight at 21:00. NPO after midnight, cath tomorrow at 10:00. If the chest pain comes back, get an ECG, give nitro 0.4 and call cardiology.");
  go("sepsis", { severity: "unstable", actions: [a("Check the repeat lactate", "20:00"), a("Follow up the urine culture"), a("Follow up the blood cultures x2")], watch: [p("systolic blood pressure is below 90 or lactate is above 4", "give 500 mL lactated Ringer's and call rapid response"), p("blood cultures grow gram-negative rods", "call infectious disease to review the antibiotic")] }, full, [{ kind: "allergy", text: "Penicillin (rash)" }], "Priya is unstable, full code, penicillin allergy. Repeat lactate at 8 pm. Chase the blood and urine cultures. If systolic is under 90 or lactate over 4, give 500 of LR and call rapid response. If the blood cultures grow gram-negative rods, call ID.");
  go("gi", { actions: [a("Give furosemide 40 mg IV tonight"), a("Check CBC tonight"), a("Gastroenterology consult tonight"), a("Hold warfarin")], watch: [p("hemoglobin is below 7", "transfuse 1 unit of red cells and call Dr. Haddad"), p("the stomach doctors agree", "restart warfarin on Thursday")] }, dnr, [], "Rosa is a watcher, DNR. She gets Lasix 40 IV tonight and another CBC. GI is coming tonight. Hold the warfarin. If hemoglobin is under 7, transfuse one unit of red cells and call Dr. Haddad. If the stomach doctors agree, warfarin restarts Thursday.");
  go("heart block", { actions: [a("Keep NPO after 20:00 for pacemaker placement", "20:00"), a("Call her son with the plan", "21:00"), a("Pacemaker placement", "09:30", "tomorrow"), a("Hold apixaban tonight"), a("Start apixaban tomorrow evening after the pacemaker", "", "tomorrow")], watch: [p("heart rate is below 35 or she faints", "put on transcutaneous pacing pads and call cardiology")] }, full, [], "Watcher, full code. NPO after 20:00. Call the son at 9 pm with the plan. Pacemaker tomorrow 09:30. Hold apixaban tonight and restart it tomorrow evening. If heart rate is below 35 or she faints, put pacing pads on and call cardiology.");
  go("potassium", { severity: "stable", actions: [a("Recheck potassium", "22:00"), a("Follow up the pending magnesium level")], watch: [p("potassium is below 3.5 at 22:00", "give another 40 mEq potassium chloride by mouth and recheck with morning labs"), p("there are new changes on telemetry", "get an ECG and call Dr. Rivera or the night doctor")] }, full, [{ kind: "allergy", text: "Penicillin (rash)" }, { kind: "allergy", text: "Sulfa (hives)" }], "James is stable and full code, allergic to penicillin and sulfa. Potassium recheck at 22:00, and if it's under 3.5 give another 40 by mouth and recheck in the morning. Magnesium is still pending, I'll follow it up. If anything changes on telemetry, get an ECG and call the night doctor.");
  go("bp", { actions: [a("Give labetalol 200 mg by mouth", "21:00"), a("Check the basic metabolic panel", "22:00"), a("Give labetalol 200 mg by mouth", "05:00", "tomorrow"), a("Give potassium chloride 20 mEq by mouth tonight with food")], watch: [p("systolic BP is above 190", "give hydralazine 10 mg IV and call Dr. Banerjee"), p("systolic BP is below 120", "hold the next labetalol and call Dr. Banerjee"), p("potassium is below 3.5 at 22:00", "give potassium chloride 40 mEq by mouth")] }, full, [], "Watcher, full code. Labetalol 200 at 21:00 and at 05:00. BMP at 22:00. Potassium 20 by mouth tonight with food. If systolic is over 190, hydralazine 10 IV and call Dr. Banerjee. If it's under 120, hold the labetalol and call Banerjee. If potassium is below 3.5, give 40 by mouth.");
}

// ---------- Drafts a reviewer altered by one word ----------
for (const [name, s, change, want] of [
  ["IV for by mouth", "08", (m: Draft) => { act(m, /prednisone/i).text = "Give prednisone 50 mg IV at 21:00"; }, "old"],
  ["son for daughter", "03", (m: Draft) => { act(m, /daughter/i).text = "Call his son with an update tonight before 21:00."; }, "old"],
  ["daughter called", "03", (m: Draft) => { act(m, /daughter/i).text = "Daughter called with an update."; }, "old"],
  ["in the morning for tonight", "03", (m: Draft) => { act(m, /daughter/i).text = "Call his daughter with an update in the morning."; }, "times"],
  ["defer the CT", "06", (m: Draft) => { act(m, /CT head/i).text = "Defer the CT head without contrast"; }, "old"],
  ["CT chest for CT head", "06", (m: Draft) => { act(m, /CT head/i).text = "Check the CT chest without contrast"; }, "old"],
  ["refuse the fluid", "02", (m: Draft) => { plan(m, /systolic/i).then = "refuse 500 mL lactated Ringer's and call rapid response"; }, "plans"],
  ["sodium for potassium", "01", (m: Draft) => { plan(m, /potassium/i).if = "sodium is below 3.5"; }, "plans"],
  ["IV potassium for by mouth", "01", (m: Draft) => { plan(m, /potassium/i).then = "give potassium chloride 40 mEq IV"; }, "plans"],
  ["pending cultures are negative", "02", (m: Draft) => { m.summary[0].text += " Blood cultures are negative."; }, "numbers"],
  ["an all-clear nobody wrote", "08", (m: Draft) => { m.summary[0].text += " Neurologically intact."; }, "conditions"],
  ["no allergies", "08", (m: Draft) => { m.summary[0].text += " No known drug allergies."; }, "old"],
  ["resume all home medicines", "08", (m: Draft) => { m.summary[0].text += " Resume all home medicines."; }, "old"],
] as [string, string, (m: Draft) => void, string][])
  draft(name, s, change, want);

// ---------- "Magnesium and potassium at 21:00" is a blood test ----------
{
  const md = "## Orders\n- 16:00 Magnesium and potassium at 21:00\n## Notes\n### 18:20 Progress note, Dr. Osei\nRecheck potassium and magnesium at 21:00.";
  const one = { due: "21:00", due_day: "today" };
  const r = run(md, { tasks: [{ what: "magnesium at 21:00", ...one, at: "Magnesium and" }, { what: "potassium at 21:00", ...one, at: "Magnesium and" }, { what: "recheck potassium and magnesium at 21:00", ...one, at: "Recheck potassium" }] });
  ok("three readings of one blood test are one task", r.open.length === 1 && /recheck potassium and magnesium/i.test(r.open[0].text), r.facts);
  const r2 = run(md, { tasks: [{ what: "magnesium and potassium", ...one, at: "Magnesium and" }] });
  for (const [text, fails] of [["Give magnesium and potassium at 21:00", true], ["Check magnesium and potassium at 21:00", false]] as const) {
    const { issues } = checkDraft({ severity: { level: "stable", reason: "", cites: [] }, summary: [], actions: [{ text, facts: r2.open.map((f) => f.id), cites: [] }], watch: [] }, PATIENT as never, r2.chart, r2.facts, r2.excluded, plainSeverity([], r2.chart, r2.excluded));
    ok(`draft: ${text}`, issues.some((i) => i.check === "old") === fails, issues);
  }
}

// ---------- What two live runs brought back ----------
{
  const md = "## Labs\n- 14:50 Urine culture: pending\n- 14:50 Blood cultures x2: pending\n## Notes\n### 15:10 Nursing note\nBlood cultures x2 and urine culture sent before antibiotics.";
  const both = "Blood cultures x2 and urine culture";
  const r = run(md, { pending: [{ what: "urine culture", at: "Urine culture" }, { what: "blood cultures x2", at: "Blood cultures x2: pending" }, { what: both.toLowerCase(), at: both }] });
  ok("both cultures once, not a third time together", r.open.length === 2, r.facts);
  const r2 = run(md, { pending: [{ what: "urine culture", at: "Urine culture" }, { what: both.toLowerCase(), at: both }] });
  ok("the blood cultures stay when only the pair names them", r2.has(/blood cultures/i), r2.facts);
}
{
  const eat = "Diet: clear liquids, advance to regular as tolerated";
  const md = `## Orders\n- 11:30 ${eat}\n## Notes\n### 07:30 Progress note, Dr. Osei\nNPO for upper endoscopy this morning.`;
  const npo = { what: "NPO for upper endoscopy this morning", at: "NPO for upper" };
  const food = { what: "clear liquids", npo: false, at: eat };
  ok("an old NPO read as a task and a diet is gone", !run(md, { tasks: [npo], diet: [{ ...npo, npo: true }, food] }).has(/npo/i));
  ok("an old NPO read only as a task is gone", !run(md, { tasks: [npo], diet: [food] }).has(/npo/i));
  ok("NPO with no newer diet stays", run(md, { tasks: [npo] }).has(/npo/i));
  const late = "NPO after midnight for surgery.";
  ok("NPO after midnight stays", run(`${md}\n${late}`, { tasks: [{ what: "NPO after midnight for surgery", at: late }], diet: [food] }).has(/npo after midnight/i));
}

// ---------- What the last review found ----------
{
  const note = (time: string, text: string) => `### ${time} Progress note, Dr. Osei\n${text}\n`;
  const due = (what: string, at: string, time?: string) => ({ what, at, due: time, due_day: time ? (time < "07:00" ? "tomorrow" : "today") : "not_given" });
  // A test with no time never disappears into a later one.
  for (const [later, at, early, what] of [
    ["CBC tomorrow at 06:00", "06:00", "CBC now", "CBC"],
    ["Basic metabolic panel at 06:00", "06:00", "Basic metabolic panel stat", "basic metabolic panel"],
    ["CBC at 06:00", "06:00", "Repeat CBC after the transfusion", "repeat CBC after the transfusion"],
    ["Troponin at 06:00", "06:00", "Chest pain again. Repeat troponin", "repeat troponin"],
    ["Basic metabolic panel at 06:00", "06:00", "Potassium level now", "potassium level"],
    ["Lactate at 22:00", "22:00", "Lactate now", "lactate"],
  ]) {
    const last = early.split(". ").pop()!;
    const r = run(`## Orders\n- 17:00 ${later}\n## Notes\n${note("18:00", early)}`, { tasks: [due(later.replace(/ (?:tomorrow )?at .*/, ""), later, at), due(what, last)] });
    ok(`"${early}" stays next to "${later}"`, r.open.length === 2, r.facts);
  }
  // A culture result that is not final keeps the culture open, with a flag.
  for (const [result, open] of [
    ["Blood cultures x2: no growth to date", true],
    ["Blood cultures: no growth at 24 hours (preliminary)", true],
    ["Blood cultures x2: no growth at 48 hours", true],
    ["Blood culture gram stain: gram-positive cocci in 1 of 2", true],
    ["Blood cultures x2: gram-positive cocci in clusters, speciation to follow", true],
    ["Blood cultures x2: NGTD", true],
    ["Blood cultures x2: gram-positive cocci in clusters in 2 of 2 bottles", true],
    ["Blood cultures x2: positive for gram-negative rods", true],
    ["Blood cultures x2: growing E. coli", true],
    ["Blood cultures x2: E. coli, sensitive to ceftriaxone", false],
    ["Blood cultures x2: no growth, final report to follow", true],
    ["Blood cultures x2: gram-positive cocci, final identification to follow", true],
    ["Blood cultures x2: preliminary, not final", true],
    ["Blood cultures x2: no growth to date, incubating 5 days", true],
    ["Blood cultures x2: no growth, will be held for 5 days", true],
    ["Blood cultures x2: no growth on day 2 of 5 days", true],
    ["Blood cultures x2: no growth, final", false],
    ["Blood cultures x2: no growth at 5 days", false],
  ] as const) {
    const r = run(`## Labs\n- 08:00 Blood cultures x2: pending\n- 16:10 ${result}`, { pending: [{ what: "blood cultures x2", at: "Blood cultures x2: pending", resulted: true, resAt: result }] });
    ok(`culture ${open ? "stays open" : "is final"}: ${result}`, r.has(/cultures/i) === open && (!open || r.flagged(/blood cultures x2.*may already be done/i)), r.facts);
  }
  for (const [text, stays] of [["Off heparin since 11:00 for the bleed, do not restart.", true], ["Heparin drip off since 14:00, do not resume overnight.", true], ["Off heparin since 11:00 because of the bleed.", true], ["Off the heparin drip since 11:00.", false]] as const)
    ok(`stop heparin ${stays ? "stays" : "is done"}: ${text}`, run(`## Notes\n${note("15:00", text)}`, { medicines: [{ name: "heparin", action: "stop", at: text }] }).has(/heparin/i) === stays);
  // One order, two different things: the first one done is done.
  for (const [line, what, report] of [
    ["Give ceftriaxone 1 g IV now and recheck lactate at 20:00.", "ceftriaxone 1 g IV", "Ceftriaxone 1 g IV given at 14:50."],
    ["Transfuse 1 unit of red cells now, repeat hemoglobin 1 hour after.", "transfuse 1 unit of red cells", "1 unit of red cells transfused, finished at 14:50."],
    ["Ceftriaxone 1 g IV now, if blood pressure drops call me tonight.", "ceftriaxone 1 g IV", "Ceftriaxone 1 g IV given at 14:50."],
    ["CT head now, if worse tonight call neurosurgery.", "CT head", "CT head done at 14:50, no acute bleed."],
    ["ECG now and troponin at 21:00.", "ECG", "ECG done at 14:50, normal sinus rhythm."],
    ["Chest X-ray today and repeat CBC tonight.", "chest X-ray", "Chest X-ray done at 14:50."],
    ["CT head today, and MRI tomorrow at 09:00.", "CT head", "CT head done at 14:50, no acute bleed."],
  ])
    ok(`done once: ${line}`, !run(`## Notes\n${note("14:00", line)}${note("15:30", report)}`, { tasks: [{ what, at: line, doneAt: report, done: true }] }).open.length);
  for (const text of ["Code status changed to DNR after talk with family.", "He does not want to be resuscitated.", "Daughter wants to talk about DNR.", "Discuss DNR with the family tonight.", "Now DNR after we talked with his wife.", "No code."])
    ok(`code status line nobody read is flagged: ${text}`, run(`## Orders\n- 07:00 Code status: Full code\n## Notes\n${note("16:15", text)}`, { code_status: [{ status: "full_code", at: "Code status: Full code" }] }).flagged(/code status/i));
  const last = run("## Labs\n- 08:00 Blood cultures x2: pending\n- 12:00 Blood cultures x2: no growth to date\n- 18:00 Blood cultures x2: no growth, final", { pending: [{ what: "blood cultures x2", at: "Blood cultures x2: pending", resulted: true, resAt: "no growth, final" }, { what: "blood cultures x2", at: "no growth to date", resulted: true, resAt: "no growth, final" }] });
  ok("a final result also closes the entry for the early one", !last.open.length, last.facts);
  // A second dose, with something else between the two.
  for (const line of ["Furosemide 40 mg IV now, watch urine output, second dose at 22:00.", "Furosemide 40 mg IV now, recheck potassium, and repeat the dose tonight.", "Furosemide 40 mg IV now, repeat tonight if urine output is below 500 mL.", "Furosemide 40 mg IV now, check blood pressure, then 40 mg more at 21:00."]) {
    const r = run(`## Notes\n${note("12:00", line)}${note("15:30", "Furosemide 40 mg IV given at 12:15.")}`, { tasks: [{ what: "furosemide 40 mg IV", at: line, doneAt: "given at 12:15", done: true }] });
    ok(`the second dose stays, flagged: ${line}`, r.has(/furosemide/i) && r.flagged(/may already be done/), r.facts);
  }
  // Text to JSON named a line and said it was not done: a second round stays.
  for (const [line, report] of [["Repeat lactate in 4 hours.", "Lactate drawn at 14:20."], ["Repeat blood cultures.", "Blood cultures drawn at 14:20."], ["Recheck potassium after the dose.", "Potassium drawn at 14:20."]]) {
    const r = run(`## Notes\n${note("14:00", line)}${note("14:30", report)}`, { tasks: [{ what: line.replace(/\.$/, ""), at: line, doneAt: report, done: false }] });
    // Four hours too early is plainly another draw: no flag needed.
    ok(`a repeat that was not done stays: ${line}`, r.open.length === 1 && (/in 4 hours/.test(line) || r.flagged(/may already be done/)), r.facts);
  }
  for (const [time, stays] of [["14:20", true], ["18:05", false]] as const) {
    const r = run(`## Notes\n${note("14:00", "Repeat lactate in 4 hours.")}${note("18:30", `Lactate drawn at ${time}.`)}`, { tasks: [{ what: "repeat lactate in 4 hours", at: "Repeat lactate", doneAt: "Lactate drawn", done: true }] });
    ok(`"in 4 hours", drawn at ${time}: ${stays ? "stays" : "done"}`, r.has(/lactate/i) === stays, r.facts);
  }
  // Sending cultures is done when they are drawn. Following them up is not.
  for (const [what, report, stays] of [["Send blood cultures", "Blood cultures drawn at 15:00.", false], ["Follow up blood cultures", "Blood cultures drawn at 15:00.", true], ["Follow up blood cultures", "Blood cultures: Staph aureus in 2 of 2 bottles.", true], ["Follow up blood cultures", "Blood cultures x2: no growth, final.", false]] as const) {
    const r = run(`## Notes\n${note("14:00", `${what}.`)}${note("15:30", report)}`, { tasks: [{ what, at: what, doneAt: report, done: true }] });
    ok(`"${what}" ${stays ? "stays" : "is done"}: ${report}`, r.has(/cultures/i) === stays, r.facts);
  }
  const cx = run("## Labs\n- 08:00 Blood cx x2: pending\n- 16:10 Blood cx x2: NGTD", { pending: [{ what: "blood cx x2", at: "Blood cx x2: pending", resulted: true, resAt: "NGTD" }] });
  ok("the short form of cultures follows the same rule", cx.open.length === 1, cx.facts);
  // New cultures for a new fever are not the ones from this morning.
  const sent = "## Labs\n- 08:00 Blood cultures x2: pending\n- 08:00 Urine culture: pending\n## Notes\n";
  for (const [text, n] of [["Send blood and urine cultures.", 3], ["Follow up blood and urine cultures.", 2]] as const) {
    const r = run(`${sent}${note("18:15", text)}`, { tasks: [{ what: text.replace(".", ""), at: text }], pending: [{ what: "blood cultures x2", at: "Blood cultures x2" }, { what: "urine culture", at: "Urine culture" }] });
    ok(`${n === 3 ? "new cultures stay" : "following them up is one thing"}: ${text}`, r.open.length === n, r.facts);
  }
  const neuro = run("## Orders\n- 16:00 Neurology consult tomorrow morning\n- 18:00 Neurology consult now", { tasks: [{ what: "neurology consult", due_day: "tomorrow", at: "Neurology consult tomorrow" }, { what: "neurology consult", at: "Neurology consult now" }] });
  ok("a consult now is not the one for tomorrow", neuro.open.length === 2, neuro.facts);
  // Three entries for two cultures are two.
  for (const [one, two, both] of [["Blood cultures", "Urine culture", "Blood and urine cultures"], ["Sputum culture", "Urine culture", "Sputum and urine cultures"]]) {
    const r = run(`## Labs\n- 14:30 ${one}: pending\n- 14:30 ${two}: pending\n- 15:30 ${both}: pending`, { pending: [one, two, both].map((what) => ({ what, at: `${what}: pending` })) });
    ok(`two cultures, not three: ${both}`, r.open.length === 2, r.facts);
  }
  const labs = run("## Orders\n- 14:00 Magnesium level\n- 14:00 Potassium level\n- 14:10 Check potassium and magnesium tomorrow morning", { tasks: [due("magnesium level", "Magnesium level"), due("potassium level", "Potassium level"), { what: "check potassium and magnesium", due_day: "tomorrow", at: "Check potassium" }] });
  const speech = run(`## Orders\n- 16:00 Speech therapy evaluation tomorrow\n## Notes\n${note("16:30", "Speech therapy should look at his swallowing.")}`, { tasks: [{ what: "speech therapy evaluation", due_day: "tomorrow", at: "Speech therapy evaluation" }, due("speech therapy should look at his swallowing", "Speech therapy should")] });
  ok("one visit, named twice, is one task for tomorrow", speech.open.length === 1 && speech.open[0].dueDay === "tomorrow", speech.facts);
  for (const [report, open] of [["Renal ultrasound done at 15:30, no hydronephrosis.", false], ["Renal ultrasound not done yet, no transport.", true], ["Chest X-ray done at 15:30.", true]] as const) {
    const r = run(`## Orders\n- 13:50 Renal ultrasound\n## Notes\n${note("16:10", report)}`, { tasks: [{ what: "renal ultrasound to rule out obstruction", at: "Renal ultrasound", doneAt: report, done: false }] });
    ok(`the line was named, "done" was left off (${open ? "stays" : "done"}): ${report}`, r.has(/ultrasound/i) === open, r.facts);
  }
  const swap = run(`## Allergies\n- Azithromycin (hives)\n## Orders\n- 07:10 Doxycycline 100 mg by mouth twice daily\n## Notes\n${note("09:00", "Pharmacy to switch azithromycin to doxycycline because of hives.")}`, { allergies: [{ name: "azithromycin", reaction: "hives", at: "Azithromycin (hives)" }], medicines: [{ name: "azithromycin", action: "stop", detail: "because of hives; pharmacy to switch to doxycycline", at: "Pharmacy to switch" }] });
  ok("a stopped medicine on the allergy list is settled once its replacement is ordered", !swap.open.length, swap.facts);
  ok("labs for now and labs for tomorrow both stay", labs.open.length === 3, labs.facts);
}
{
  const a = (text: string, due = "", dueDay: string | undefined = due ? "today" : undefined) => ({ text, facts: [], cites: [], due, dueDay, owner: "" });
  const p = (i: string, then: string) => ({ if: i, then, facts: [], cites: [] });
  const said = (text: string, item: ReturnType<typeof a> | ReturnType<typeof p>) => {
    const s = { severity: "stable", summary: [], actions: "if" in item ? [] : [item], watch: "if" in item ? [item] : [] };
    return checkReadback(text, s as unknown as Signed, undefined, [])[1].said;
  };
  const ct = a("Obtain CT of the chest and abdomen");
  const sats = p("oxygen saturation drops below 90", "increase oxygen and call the night doctor");
  const fever = p("temperature is above 101", "draw blood cultures and give acetaminophen 650 mg");
  for (const [text, item, want] of [
    ["CT chest", ct, false],
    ["CT chest, abdomen", ct, true],
    ["Chest and belly CT", ct, true],
    ["K at 9 pm", a("Check potassium and magnesium", "21:00"), false],
    ["Vitamin K at 20:00", a("Give potassium chloride 40 mEq by mouth", "20:00"), false],
    ["No fever over 101, cultures and Tylenol 650", fever, false],
    ["K and mag at 9 pm", a("Check potassium and magnesium", "21:00"), true],
    ["Check the BP in both arms", a("Recheck blood pressure in both arms"), true],
    ["Blood cultures were sent this morning, follow up the result", a("Follow up blood cultures x2"), true],
    ["Blood cultures came back negative", a("Follow up blood cultures x2"), false],
    ["Chest X-ray at 6 in the morning", a("Obtain chest X-ray", "06:00", "tomorrow"), true],
    ["Avoid penicillin. Ativan 2 IV at 20:00.", a("Give lorazepam 2 mg IV", "20:00"), true],
    ["Sats under 90, turn up the oxygen and call the night doctor", sats, true],
    ["Sats under 90, turn down the oxygen and call the night doctor", sats, false],
    ["Fever over 101, cultures and Tylenol 650", fever, true],
    ["Fever over 101, urine cultures and Tylenol 650", fever, false],
    ["Hemoglobin under 7, give a unit of blood and call Dr. Chen", p("hemoglobin is below 7", "transfuse 1 unit of red cells and call Dr. Chen"), true],
  ] as const)
    ok(`read-back (${want}): ${text}`, said(text, item) === want);
}
{
  const md = "## Allergies\n- 07:00 Penicillin: rash\n## Orders\n- 15:10 Vancomycin trough before the 23:00 dose\n- 15:20 Vancomycin 1 g IV every 12 hours\n## Notes\n### 16:30 Progress note, Dr. Osei\nFollow up the CT chest read.";
  const r = run(md, { allergies: [{ name: "penicillin", reaction: "rash", at: "Penicillin: rash" }], tasks: [{ what: "vancomycin trough", due: "23:00", due_day: "today", at: "Vancomycin trough" }, { what: "follow up the CT chest read", at: "Follow up the CT" }] });
  const [trough, ct] = [r.find(/trough/)!, r.find(/CT chest/)!];
  const go = (t: string, c: string, s: string) =>
    checkDraft({ severity: { level: "stable", reason: "", cites: [] }, summary: s ? [{ text: s, facts: [], cites: r.chart.filter((l) => !l.heading).map((l) => l.id) }] : [], actions: [{ text: t, facts: [trough.id], cites: [] }, { text: c, facts: [ct.id], cites: [] }], watch: [] }, PATIENT as never, r.chart, r.facts, r.excluded, plainSeverity([], r.chart, r.excluded)).issues.filter((i) => i.check === "old");
  const [t, c] = ["Check vancomycin trough", "Follow up the CT chest read"];
  for (const [name, x, want] of [
    ["trough before the next dose given", go("Check vancomycin trough before next dose given", c, ""), false],
    ["trough drawn", go("Vancomycin trough drawn", c, ""), true],
    ["follow up the CT done today", go(t, "Follow up the CT chest done today", ""), false],
    ["given her penicillin allergy", go(t, c, "Given penicillin allergy, she is on vancomycin."), false],
    ["tolerating penicillin", go(t, c, "She is tolerating penicillin."), true],
  ] as const)
    ok(`draft (${want ? "fails" : "passes"}): ${name}`, x.length > 0 === want, x);
}

console.log(`${count - bad} of ${count} rule checks passed.`);
process.exit(bad ? 1 : 0);
