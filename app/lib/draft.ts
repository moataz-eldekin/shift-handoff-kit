/**
 * Steps 4 and 5: Sully M1 writes the I-PASS handoff, then plain code checks it both ways.
 *
 * M1 gets the chart (one line per id, without lines about other patients), the open facts plain code settled on
 * (F1, F2 ...), and plain code's severity with its reasons. It returns JSON: its own look at the severity (it may
 * raise it, never lower it), a short patient summary, the action list and the if/then plans, each naming the
 * facts and the chart lines behind it. Due times and owners are not M1's to write: plain code copies them from
 * the facts. Allergies and code status are not M1's either: the app shows them straight from the chart.
 *
 * Checks, both ways:
 *   nothing missing  every open task, pending result, if/then plan, held medicine and main or new problem is there
 *   nothing extra    every number, time, medicine and dose is in the chart lines behind it; no plan the chart does
 *                    not have; no entry that was replaced or done
 * A draft that fails gets one rewrite with the problems listed. One that still fails is kept and marked.
 */
import { MAX_ACTION_WORDS, MAX_SUMMARY_WORDS, MAX_WATCH_WORDS } from "./config";
import { missingFacts, sortActions } from "./carry";
import { mustCarry, NO_PLAN } from "./facts";
import { CODE_LABELS, KIND_LABELS } from "./labels";
import { M1_MODEL, SullyError, chat, type ChatMessage, type ChatRequest } from "./sully";
import { SEVERITY_ORDER } from "./severity";
import { minutes, sentences } from "./parse";
import { apart, dosesIn, keyWords, limitsIn, medicinesIn, numbersIn, shared, SYMPTOMS, taskKind, timesIn, turnsIn, unnamedCare, unnamedConditions } from "./terms";
import type { ActionItem, ApiCall, ChartLine, CheckId, CheckResult, Fact, HandoffContent, Issue, Severity, SeverityResult, SummaryItem, WatchItem } from "./types";

const LEVELS: Severity[] = ["stable", "watcher", "unstable"];

export function systemPrompt(): string {
  return `You write a shift handoff for one hospital patient in I-PASS form. The clinician going home reads, edits and signs it, then the night clinician reads it back. Plain code read the chart, decided which entries are still true, and listed them as facts (F1, F2 ...). Plain code checks your handoff after you write it.

First, illness severity. Plain code's level and reasons are given. Levels: "stable"; "watcher" (a clinician would want to keep a close eye on this patient: could get worse tonight); "unstable" (needs care now or is getting worse). You may raise the level when the chart gives a reason: cite the line ids (C1, C2 ...). You can never lower it. Do not raise it for a routine recheck, a pending test or a planned procedure.

Then the handoff:
- "summary": 2 to 4 short sentences, at most ${MAX_SUMMARY_WORDS - 15} words in all. Who the patient is (age, sex, why they are in the hospital), what happened today, how they are now. Give the latest value, with its time, of anything an action or an if/then plan watches (the last potassium, the last hemoglobin). When the level is not stable, give the vital signs behind it as numbers. Every fact marked [problem] must be in it. Do not put the code status, the allergies, the to-dos or the if/then plans in it: they have their own places.
- "actions": one item for every fact marked [task], [pending], [medicine] or [diet] and nothing else. Start with a verb: "Check the basic metabolic panel", "Follow up the blood cultures", "Hold apixaban". At most ${MAX_ACTION_WORDS - 5} words. One fact, one item. For a planned procedure just name it ("Cardiac catheterization"). Do not write the due time or who does it: the app adds them. For a [pending] fact, only say to follow it up: never guess the result.
- "watch": one item for every fact marked [plan], with the condition in "if" and everything to do in "then", complete, with every number, dose and person to call. Never add a plan the facts do not have. When there is no [plan] fact, "watch" is [].
- Each item lists the facts it carries in "facts" and the chart lines it uses in "cites". Every number, medicine and dose you write must be in those lines. Use the latest vital signs and results, and say the time when you give one.
- Use the chart's own words for problems. Never name a finding or a diagnosis the chart does not name: write "T 99.4 F" or "HR 102", not "low-grade fever" or "tachycardia". Say that something improved, got worse or is stable only when a note says so or two values show it. What a line only allows or plans has not happened: "OK to eat" is not "eating".
- Lines marked OLD were replaced or are done: never use them as if they were still true.
- Plain clinical English a nurse or a doctor reads in seconds. Common short forms are fine (BP, CT, IV). No dashes between clauses. Name a clinician by name, never with he or she.

Return JSON only:
{"severity": {"level": "stable", "reason": "one sentence, citing ids like C9", "cites": ["C9"]}, "summary": [{"text": "...", "facts": ["F1"], "cites": ["C20"]}], "actions": [{"text": "...", "facts": ["F3"], "cites": ["C7"]}], "watch": [{"if": "...", "then": "...", "facts": ["F6"], "cites": ["C31"]}]}`;
}

type Patient = { name: string; age?: number; sex?: string; room: string; reason: string };

export function userMessage(patient: Patient, handoffAt: string, chart: ChartLine[], facts: Fact[], excluded: Set<string>, severity: SeverityResult): string {
  const carry = new Set(mustCarry(facts));
  const old = oldLines(facts);
  const reasons = severity.reasons.length ? severity.reasons.map((r) => `- ${r.level}: ${r.text} (${r.lines.join(", ")})`).join("\n") : "- no rule matched";
  const s = severity.score;
  return [
    `Patient: ${patient.name}${patient.age !== undefined ? `, ${patient.age}` : ""}${patient.sex ? `, ${patient.sex}` : ""}, room ${patient.room}. ${patient.reason}.`,
    `Handoff at ${handoffAt}.`,
    "",
    "Facts that must be in the handoff:",
    ...(carry.size ? facts.filter((f) => carry.has(f)).map((f) => `${f.id} [${f.kind}] ${f.text} (${[f.line, ...f.also].join(", ")})`) : ["- none"]),
    "",
    "Chart:",
    ...chart
      .filter((l) => !l.heading && !excluded.has(l.id))
      .map((l) => `[${l.id}] ${l.time ? `${l.time} ` : ""}${l.note ?? l.section}: ${l.text}${old.has(l.id) ? ` [OLD: ${old.get(l.id)}]` : ""}`),
    "",
    `Severity from plain code: ${severity.level}.${s ? ` Early-warning score ${s.total} at ${s.time}.` : ""} Reasons:`,
    reasons,
  ].join("\n");
}

/** "Prednisone given tonight", "received 50 mg". Not "to be given at 21:00", "if given" or "given his allergy". */
function saysGiven(text: string): boolean {
  const rest = text.replace(/\b(?:be|being|not|not yet|not been|if|when|once|until|before) (?:given|administered)\b|\bgiven (?:his|her|their|the|that|this|a|an)\b/gi, " ");
  return /\b(?:given|administered|received|got)\b/i.test(rest);
}

/** Lines whose every fact was replaced or done, with why. */
function oldLines(facts: Fact[]): Map<string, string> {
  const out = new Map<string, string>();
  const open = new Set(facts.filter((f) => f.state === "open").flatMap((f) => [f.line, ...f.also]));
  for (const f of facts) {
    if (open.has(f.line) || !f.by || f.by === f.line) continue;
    if (f.state === "done") out.set(f.line, `done, see ${f.by}`);
    else if (f.state === "superseded" && !out.has(f.line)) out.set(f.line, `replaced by ${f.by}`);
  }
  return out;
}

export function draftRequest(messages: ChatMessage[]): ChatRequest {
  return { model: M1_MODEL, messages, temperature: 0, response_format: { type: "json_object" }, reasoning_effort: "none", max_completion_tokens: 2500 };
}

export async function callDraft(messages: ChatMessage[], label: string): Promise<{ raw: unknown; call: ApiCall }> {
  const { content, call } = await chat(draftRequest(messages), label);
  const raw = parseJson(content);
  if (!raw) throw new SullyError({ title: "The handoff could not be read", message: "M1 did not return valid JSON. Write it again; the request is in the API calls panel.", requestId: call.requestId }, call);
  return { raw, call };
}

export function parseJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

export function rewriteMessage(issues: Issue[]): string {
  return `Plain code checked your handoff and found these problems:\n${issues.map((i) => `- ${i.text}`).join("\n")}\nWrite the whole JSON again with these fixed. Keep everything else the same.`;
}

// ---------- Plain-code checks ----------

const LABELS: Record<CheckId, { side: CheckResult["side"]; label: string }> = {
  tasks: { side: "missing", label: "Every open task is on the list" },
  pending: { side: "missing", label: "Every pending result is on the list" },
  plans: { side: "missing", label: "Every if/then plan in the chart is there, with its numbers" },
  medicines_held: { side: "missing", label: "Every held or stopped medicine and diet change is there" },
  problems: { side: "missing", label: "The main problem and every new or worse one is in the summary" },
  invented_plan: { side: "extra", label: "No task or plan the chart does not have" },
  numbers: { side: "extra", label: "Every number and time is in the chart lines behind it" },
  medicines: { side: "extra", label: "No medicine that is not in the chart" },
  conditions: { side: "extra", label: "No finding or diagnosis the chart does not name" },
  doses: { side: "extra", label: "Every dose is that medicine's dose in the chart" },
  old: { side: "extra", label: "Nothing that was replaced or already done" },
  cites: { side: "form", label: "Cites only facts and lines that exist" },
  times: { side: "form", label: "Each action has one due time" },
  length: { side: "form", label: `Short: summary at most ${MAX_SUMMARY_WORDS} words, an action ${MAX_ACTION_WORDS}, a plan ${MAX_WATCH_WORDS}` },
  severity: { side: "form", label: "Severity raised only with a reason in the chart" },
};

type RawItem = { text?: unknown; if?: unknown; then?: unknown; facts?: unknown; cites?: unknown };
/** The text, without dashes between clauses or line ids written into the sentence ("(C19, C20)"): those go in "cites". */
const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s*[([]\s*[CF]\d+(?:\s*,\s*[CF]\d+)*\s*[)\]]/g, "").trim().replace(/\s*[—–]\s*/g, ", ") : "");
const ids = (v: unknown, letter: string) =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.toUpperCase().replace(/[[\]\s]/g, "")).filter((x) => x.startsWith(letter)))] : [];
const items = (v: unknown): RawItem[] => (Array.isArray(v) ? v.filter((x): x is RawItem => Boolean(x) && typeof x === "object") : []);
export const wordCount = (t: string) => (t.match(/[A-Za-z0-9/.%'-]+/g) ?? []).length;

/** "Hemoglobin is below 7." -> "hemoglobin is below 7": it is read after "If". Names and short forms keep their capital. */
const clause = (t: string) => t.replace(/[.;,\s]+$/, "").replace(/^(?!Dr\b|Mr|Ms)[A-Z](?=[a-z])/, (c) => c.toLowerCase());
/** The due time has its own column: "Check the metabolic panel at 22:00." -> "Check the metabolic panel". */
function plainAction(t: string, due?: string, tomorrow = false): string {
  const text = t.replace(/[.;\s]+$/, "");
  const timed = due ? text.replace(new RegExp(`\\s+(?:due |drawn |ordered |scheduled )?(?:at|for) ${due}(?: tonight| tomorrow)?$`, "i"), "") : text;
  const cut = tomorrow ? timed.replace(/\s+(?:(?:for|on|by|due) )?tomorrow$/i, "") : timed;
  return cut.split(/\s+/).length >= 2 ? cut : text;
}
/** Words that give a result for a test that has none yet. */
const laterWords = (t: string) => [...new Set([...t.matchAll(/\b(tomorrow|morning|next week|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/gi)].map((m) => m[1].toLowerCase()))];
const RESULT_WORDS = /\b(negative|positive|normal|no growth|grew|growing|elevated|unremarkable|clean|clear|came back|ruled out|resulted|no acute)\b/i;
/** The sentence says not to do something. */
const DO_NOT = /\b(do not|don't|dont|never|no need|not needed|not necessary|unless|no (?:further |more )?(?:follow[- ]?up|action))\b/i;
/** "Stop holding", "no longer NPO": a hold or an NPO lifted. */
const LIFTS = /\b(?:do not|don't|dont|never|stop|no longer|not|end|lift)\s+(?:the\s+)?(?:hold|holding|stop|stopping|avoid|skip|npo|nothing by mouth)\b|\bhold\b[^.;]{0,15}\b(?:lifted|over|ended|off)\b/i;
/** Said to be going on now, not only when the patient came in. */
const GOES_ON = /\b(persist(?:s|ed|ing|ent)?|ongoing|still|continu(?:es|ed|ing) to have|unresolved)\b/i;

export type CheckedDraft = {
  m1Level?: Severity;
  m1Reason?: { text: string; lines: string[] };
  content: HandoffContent;
  checks: CheckResult[];
  issues: Issue[];
};

export function checkDraft(raw: unknown, patient: Patient, chart: ChartLine[], facts: Fact[], excluded: Set<string>, severity: SeverityResult): CheckedDraft {
  const r = (raw && typeof raw === "object" ? raw : {}) as { severity?: { level?: unknown; reason?: unknown; cites?: unknown }; summary?: unknown; actions?: unknown; watch?: unknown };
  const issues: Issue[] = [];
  const fail = (check: CheckId, text: string) => {
    if (!issues.some((i) => i.text === text)) issues.push({ check, text });
  };
  const lines = new Map(chart.filter((l) => !l.heading && !excluded.has(l.id)).map((l) => [l.id, l]));
  const byFact = new Map(facts.map((f) => [f.id, f]));
  const open = mustCarry(facts);

  // ---------- Severity ----------
  let m1Level: Severity | undefined;
  let m1Reason: CheckedDraft["m1Reason"];
  const lvl = LEVELS.find((l) => l === r.severity?.level);
  if (!lvl) fail("severity", 'Give "severity.level" as one of stable, watcher, unstable.');
  else {
    m1Level = lvl;
    const cites = ids(r.severity?.cites, "C").filter((x) => lines.has(x));
    const reason = str(r.severity?.reason);
    m1Reason = { text: reason, lines: cites };
    if (SEVERITY_ORDER[lvl] > SEVERITY_ORDER[severity.level] && (!cites.length || !reason)) fail("severity", `You raised the severity to ${lvl}: give the reason and the chart lines (C1, C2 ...) it rests on.`);
  }

  // ---------- Read the items ----------
  const known = (list: string[], what: string) => {
    const bad = list.filter((x) => (x.startsWith("F") ? !byFact.has(x) : !lines.has(x)));
    if (bad.length) fail("cites", `${what} names ${bad.join(", ")}, which ${bad.length === 1 ? "does" : "do"} not exist.`);
    return list.filter((x) => !bad.includes(x));
  };
  /** The lines behind an item: what M1 cited and the lines of the facts it carries. */
  const behind = (fs: string[], cites: string[]) => [...new Set([...cites, ...fs.flatMap((f) => [byFact.get(f)!.line, ...byFact.get(f)!.also])])].filter((x) => lines.has(x));
  const summary: SummaryItem[] = items(r.summary)
    .map((x) => ({ text: str(x.text), facts: known(ids(x.facts, "F"), "The summary"), cites: known(ids(x.cites, "C"), "The summary") }))
    .filter((x) => x.text)
    .map((x) => ({ ...x, cites: behind(x.facts, x.cites) }));
  const written: ActionItem[] = items(r.actions)
    .map((x) => ({ text: str(x.text), facts: known(ids(x.facts, "F"), "An action"), cites: known(ids(x.cites, "C"), "An action") }))
    .filter((x) => x.text)
    .map((x) => {
      const own = x.facts.map((f) => byFact.get(f)!);
      const dues = [...new Set(own.filter((f) => f.due || f.dueDay).map((f) => `${f.dueDay} ${f.due}`))];
      if (dues.length > 1) fail("times", `"${x.text}" carries ${x.facts.join(" and ")}, which are due at different times. Write one item for each.`);
      const timed = own.find((f) => f.due);
      // Hold and stop are different orders: the verb is the chart's.
      const med = own.find((f) => f.kind === "medicine" && (f.action === "hold" || f.action === "stop"));
      const verb = med && (med.text.startsWith("avoid") ? "Avoid" : med.action === "stop" ? "Stop" : "Hold");
      const text = verb && !LIFTS.test(x.text) ? x.text.replace(/^(hold|stop|discontinue|avoid)\b/i, verb) : x.text;
      return { ...x, text: plainAction(text, timed?.due, own.some((f) => f.dueDay === "tomorrow")), cites: behind(x.facts, x.cites), due: timed?.due ?? "", dueDay: timed?.dueDay ?? own.find((f) => f.dueDay)?.dueDay, owner: own.find((f) => f.owner)?.owner ?? "" };
    });
  // The same fact written twice ("Check the panel", "Follow up the panel") is one item. Kept apart only when the second says more of the fact.
  const says = (a: ActionItem, f: string) => shared(a.text, byFact.get(f)!.text);
  const actions = written.filter((b, i) => !b.facts.length || !written.some((a, j) => i !== j
    && b.facts.every((f) => a.facts.includes(f) && says(b, f).every((w) => says(a, f).includes(w)))
    && (j < i || !a.facts.every((f) => b.facts.includes(f) && says(a, f).every((w) => says(b, f).includes(w))))));
  /** "Call me" in Dr. Osei's note is "call Dr. Osei" on the handoff. */
  const author = (fs: string[]) => fs.map((f) => lines.get(byFact.get(f)!.line)?.note?.match(/\bDr\. [A-Z][A-Za-z'-]+/)?.[0]).find(Boolean);
  const watch: WatchItem[] = items(r.watch)
    .map((x) => ({ if: clause(str(x.if).replace(/^if\s+/i, "")), then: clause(str(x.then).replace(/^then\s+/i, "")), facts: known(ids(x.facts, "F"), "A plan"), cites: known(ids(x.cites, "C"), "A plan") }))
    .filter((x) => x.if || x.then)
    // "If potassium is below 3.5, give 40 mEq" in "if" and "give 40 mEq" in "then": say it once.
    .map((x) => (x.then && x.if.toLowerCase().endsWith(x.then.toLowerCase()) && x.if.length > x.then.length ? { ...x, if: clause(x.if.slice(0, -x.then.length)) } : x))
    .map((x) => {
      const cut = x.then ? x.if.match(/^(.+?),\s*(?:then\s+)?((?:give|administer|transfuse|call|page|notify|start|hold|stop|get|check|repeat)\b.+)$/i) : null;
      return cut && shared(cut[2], x.then).length / Math.max(1, keyWords(cut[2]).size) >= 0.5 ? { ...x, if: clause(cut[1]) } : x;
    })
    .map((x) => ({ ...x, then: x.then.replace(/\b(call|page|notify|tell|text) me\b/gi, (all, v: string) => (author(x.facts) ? `${v} ${author(x.facts)}` : all)), cites: behind(x.facts, x.cites) }));
  const content: HandoffContent = { summary, actions, watch };
  if (!summary.length) fail("problems", "Write the summary: it is empty.");

  // ---------- Nothing missing ----------
  for (const f of missingFacts(content, facts)) {
    const where = f.kind === "plan" ? '"watch"' : f.kind === "problem" ? '"summary"' : '"actions"';
    const check: CheckId = f.kind === "task" ? "tasks" : f.kind === "pending" ? "pending" : f.kind === "plan" ? "plans" : f.kind === "problem" ? "problems" : "medicines_held";
    fail(check, `${f.id} (${KIND_LABELS[f.kind].toLowerCase()}: ${f.text}) is missing. Add it to ${where} and name ${f.id} in its "facts".`);
  }
  // A plan keeps every number the chart gives it: the cut-off, the dose, how long.
  for (const f of open.filter((x) => x.kind === "plan")) {
    const w = watch.filter((x) => x.facts.includes(f.id));
    if (!w.length) continue;
    const text = w.map((x) => `${x.if} ${x.then}`).join(" ");
    const lost = [...new Set(numbersIn(f.text))].filter((n) => !numbersIn(text).includes(n));
    const meds = medicinesIn(f.text).filter((m) => !medicinesIn(text).includes(m));
    if (lost.length || meds.length) fail("plans", `The plan for ${f.id} lost ${[...lost, ...meds].join(", ")}. Keep every number and medicine: "${f.text}".`);
    // "Below 3.5" must not come back as "above 3.5".
    const turned = limitsIn(f.text).filter((x) => !limitsIn(text).includes(x));
    if (turned.length && !lost.length) fail("plans", `The plan for ${f.id} must keep each cut-off in the same direction (${turned.map((x) => x.replace("low", "below").replace("high", "above")).join(", ")}): "${f.text}".`);
    // "Give 40 mEq" must not come back as "do not give" or "hold".
    const src = [f.text, ...[f.line, ...f.also].map((l) => lines.get(l)?.text ?? "")].join(" ");
    if (w.some((x) => apart(x.if, f.if ?? "") || apart(x.then, f.then ?? ""))) fail("plans", `The plan for ${f.id} is not the chart's: "${f.text}". Keep its condition and what to do.`);
    const when = w.flatMap((x) => laterWords(x.then)).filter((x) => !laterWords(`${f.text} ${f.quote ?? ""} ${[f.line, ...f.also].map((l) => lines.get(l)?.text ?? "").join(" ")}`).includes(x));
    if (when.length) fail("plans", `The plan for ${f.id} says "${when.join('", "')}". The chart does not: "${f.text}".`);
    const against = turnsIn(w.map((x) => x.then).join(" ")).filter((x) => !turnsIn(src).includes(x));
    if (against.length) fail("plans", `The plan for ${f.id} says "${against.join('", "')}", and the chart does not: "${f.text}".`);
    // Nothing to do may fall out: the call, and most of the words of the plan.
    const CALL = /\b(call|page|notify|tell|contact)\b/i;
    const then = keyWords(f.then ?? "");
    const kept = shared(text, f.then ?? "").length;
    if ((CALL.test(f.then ?? "") && !CALL.test(text)) || (then.size && kept / then.size < 0.6)) fail("plans", `The plan for ${f.id} lost part of what to do. Write all of it: "${f.text}".`);
  }

  // ---------- Nothing extra ----------
  for (const a of actions) {
    const own = a.facts.map((f) => byFact.get(f)!);
    if (!own.some((f) => open.includes(f) && f.kind !== "problem" && f.kind !== "plan")) {
      const closed = own.find((f) => f.state === "done" || f.state === "superseded");
      if (closed) fail("old", `"${a.text}" is ${closed.state === "done" ? "already done" : "replaced by a newer entry"} (${closed.by}). Take it out.`);
      else fail("invented_plan", `"${a.text}" is not one of the open tasks, pending results, medicine or diet facts. Take it out${own.some((f) => f.kind === "plan") ? ': an if/then plan goes only in "watch"' : ""}.`);
    }
    const orig = own.map((f) => `${f.text} ${f.quote ?? ""} ${[f.line, ...f.also].map((l) => lines.get(l)?.text ?? "").join(" ")}`).join(" ");
    // "Hold", "skip" or "cancel" where the chart says to give or to check.
    const hold = own.some((f) => f.kind === "medicine" || f.kind === "diet");
    if ((DO_NOT.test(a.text) && !DO_NOT.test(orig)) || (!hold && turnsIn(a.text).some((w) => !turnsIn(orig).includes(w)))) fail("old", `"${a.text}" says not to do it. The chart does not: "${own[0]?.text ?? ""}".`);
    if (hold && LIFTS.test(a.text) && !LIFTS.test(orig)) fail("old", `"${a.text}" ends it. The chart does not: "${own[0]?.text ?? ""}".`);
    // "Right leg" for "left leg", "by mouth" for "IV", "her son" for "her daughter".
    const cited = a.cites.map((c) => lines.get(c)!.text).join(" ");
    if (own.length && apart(a.text, orig)) fail("old", `"${a.text}" is not what the chart says: "${own[0].text}". Write it as the chart does.`);
    // "In the morning" for something the chart wants tonight.
    if (own.length && !own.some((f) => f.dueDay === "tomorrow")) {
      const when = laterWords(a.text).filter((w) => !laterWords(`${orig} ${cited}`).includes(w));
      if (when.length) fail("times", `"${a.text}" says "${when.join('", "')}". The chart does not: "${own[0].text}".`);
    }
    // "Magnesium and potassium at 21:00", with no dose, is a blood test.
    const src = own.map((f) => `${f.text} ${f.quote ?? ""}`).join(" ");
    if (own.length && own.every((f) => f.kind === "task") && /\b(?:give|administer|infuse|replace|replete|start)\b[^.;]*\b(?:potassium|magnesium|calcium|phosph\w+|sodium)\b/i.test(a.text) && !dosesIn(src).length && !/\b(?:give|administer|infuse|replace|replete|start)\b/i.test(src)) fail("old", `"${a.text}" says to give it. The chart names no dose: "${own[0].text}". Write it as a test to check.`);
    // "Daughter called" reads as done.
    const past = /\b(?:called|given|drawn|completed|done|was|were)\b/i;
    if (own.some((f) => f.kind === "task" && f.state === "open") && past.test(a.text.replace(/\b(?:before|after|until|once|when|since)\b[^,.;]*/gi, " ").replace(/^(?:follow[- ]?up|review|check (?:the )?results?)\b.*/i, " ")) && !past.test(own.map((f) => f.text).join(" "))) fail("old", `"${a.text}" reads as already done. Say what still has to be done: "${own[0].text}".`);
    // "Hold warfarin" in the item for apixaban.
    const foreign = own.length ? medicinesIn(a.text).filter((m) => !medicinesIn(`${orig} ${cited}`).includes(m)) : [];
    if (foreign.length) fail("medicines", `${foreign.join(", ")} in "${a.text}" is not in the lines behind it. Take it out.`);
    for (const f of own.filter((x) => open.includes(x))) {
      // A held medicine's item must say to hold it, never "do not hold" or "make sure it is given".
      if (f.kind === "medicine" && (f.action === "hold" || f.action === "stop") && (!/\b(hold|stop|avoid|skip|discontinue|no)\b/i.test(a.text) || /\b(?:do not|don't|never)\s+(?:hold|stop|avoid|skip)\b/i.test(a.text)))
        fail("old", `"${a.text}" must say to ${f.action} it (${f.line}).`);
      // "Restart on Thursday" without the Thursday is "restart".
      const day = f.kind === "medicine" && f.later ? f.text.match(/\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:when|once|as soon as)\b/i)?.[0] : undefined;
      if (day && !(/day$/i.test(day) ? new RegExp(`\\b${day}\\b`, "i") : /\b(when|once|as soon as|if|after|until)\b/i).test(a.text)) fail("times", `"${a.text}" lost when ${f.id} starts. Write it as the chart does: "${f.text}".`);
      // A dose to give keeps its amount.
      const want = f.kind === "task" && taskKind(f.text) === "give" ? dosesIn(f.text) : [];
      const lost = want.filter((d) => !dosesIn(a.text).includes(d));
      if (lost.length) fail("doses", `"${a.text}" lost the dose of ${f.id}. Write it as the chart does: "${f.text}".`);
    }
    if (own.some((f) => f.kind === "pending" && f.state === "open") && RESULT_WORDS.test(a.text)) fail("numbers", `"${a.text}" gives a result for a test that has none yet. Only say to follow it up.`);
  }
  for (const w of watch) {
    const plans = w.facts.filter((f) => byFact.get(f)!.kind === "plan");
    if (plans.length > 1 || /\bif\b/i.test(w.then.replace(/\b(?:see|ask|check|know) if\b/gi, "").replace(/\bif (?:needed|not|so|possible)\b/gi, "")) && !plans.some((f) => /\bif\b/i.test(byFact.get(f)!.then ?? ""))) fail("plans", `"If ${w.if}, ${w.then}" holds more than one plan (${plans.join(", ")}). Write one item in "watch" for each plan.`);
    if (!w.if || !w.then) fail("invented_plan", `A plan needs both "if" and "then": "${w.if || w.then}".`);
    if (!w.facts.some((f) => open.includes(byFact.get(f)!) && byFact.get(f)!.kind === "plan")) fail("invented_plan", `"If ${w.if}, ${w.then}" is not a plan in the chart. Never write one: take it out.`);
    // A medicine in a plan must be in that plan, not somewhere else in the chart ("another 40 mEq" may name potassium).
    const src = w.cites.map((c) => lines.get(c)!.text).join(" ").toLowerCase();
    const odd = medicinesIn(`${w.if} ${w.then}`).filter((m) => !medicinesIn(src).includes(m) && !src.includes(m.split(" ")[0]));
    if (odd.length) fail("medicines", `${odd.join(", ")} is not in the plan the chart gives for "If ${w.if}". Take it out.`);
  }

  const chartText = [...lines.values()].map((l) => l.text).join("\n");
  const chartMeds = new Set([...medicinesIn(chartText), ...medicinesIn(patient.reason)]);
  const patientNumbers = [patient.age, Number(patient.room)].filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  const check = (text: string, cites: string[], fs: string[], where?: "summary") => {
    const src = cites.map((c) => lines.get(c)!);
    const srcText = src.map((l) => l.text).join("\n");
    const allowed = new Set([...numbersIn(srcText), ...patientNumbers]);
    for (const n of new Set(numbersIn(text))) {
      if (allowed.has(n)) continue;
      const home = [...lines.values()].find((l) => numbersIn(l.text).includes(n));
      fail("numbers", home ? `${n} in "${text}" is not in the lines it cites. Cite the line it comes from (${home.id}?), or take it out.` : `${n} in "${text}" is not in the chart. Take it out.`);
    }
    const times = new Set([...src.flatMap((l) => [...timesIn(l.text), l.time ?? ""]), ...fs.map((f) => byFact.get(f)?.due ?? "")]);
    for (const t of new Set(timesIn(text))) if (!times.has(t)) fail("numbers", `${t} in "${text}" is not a time in the lines it cites. Cite the line, or take it out.`);
    // The amount and its unit go together: "40 mg" is not "40 mEq".
    const given = new Set(dosesIn([...lines.values()].map((l) => l.text).join("\n")));
    for (const d of dosesIn(text)) if (!given.has(d)) fail("doses", `The dose "${d}" in "${text}" is not in the chart. Check the number and the unit.`);
    // Care the chart never mentions: "and transfer to the ICU", "and place a central line".
    const steps = unnamedCare(text, where === "summary" ? `${chartText}\n${patient.reason}` : `${srcText}\n${fs.map((f) => byFact.get(f)?.text ?? "").join("\n")}`);
    if (steps.length) fail("invented_plan", `"${steps.join('", "')}" in "${text}" is not in the lines behind it. Take it out.`);
    const extra = medicinesIn(text).filter((m) => !chartMeds.has(m));
    if (extra.length) fail("medicines", `${extra.join(", ")} in "${text}" ${extra.length === 1 ? "is" : "are"} not in the chart. Take ${extra.length === 1 ? "it" : "them"} out.`);
    const named = unnamedConditions(text, `${chartText}\n${patient.reason}`);
    if (named.length) fail("conditions", `"${named.join('", "')}" in "${text}" is not in the chart. Give the number or the chart's own words instead.`);
    // A dose must be one the chart gives for that medicine.
    for (const part of sentences(text)) {
      const meds = medicinesIn(part);
      if (!meds.length) continue;
      const own = [...lines.values()].filter((l) => medicinesIn(l.text).some((m) => meds.includes(m))).map((l) => l.text).join("\n");
      const doses = dosesIn(own);
      // "Net negative 1.8 L on furosemide" is a fluid balance, not a dose.
      for (const d of dosesIn(part.replace(/\d+(?:\.\d+)?\s*(?:l|liters?)\b/gi, " "))) if (!doses.includes(d)) fail("doses", `"${d}" in "${text}" is not a dose the chart gives for ${meds.join(", ")}.`);
    }
  };
  for (const x of summary) {
    // A number or time from a note on the same subject is right even when M1 forgot to cite it: add the line.
    // Only notes: an old set of vital signs or an older lab must still be cited on purpose.
    for (const part of sentences(x.text)) {
      for (const l of lines.values()) {
        const common = shared(part, l.text).length;
        if (!l.note || x.cites.includes(l.id) || !common) continue;
        const have = x.cites.map((c) => lines.get(c)!);
        const newNumber = common >= 2 && numbersIn(part).some((n) => numbersIn(l.text).includes(n) && !have.some((h) => numbersIn(h.text).includes(n)));
        const newTime = timesIn(part).some((t) => timesIn(l.text).includes(t) && !have.some((h) => h.time === t || timesIn(h.text).includes(t)));
        if (newNumber || newTime) x.cites.push(l.id);
      }
    }
    check(x.text, x.cites, x.facts, "summary");
    for (const part of sentences(x.text)) {
      // "Furosemide was given" when that dose is still to come and no line reports one.
      const dose = open.find((f) => f.kind === "task" && taskKind(f.text) === "give" && medicinesIn(f.text).some((m) => medicinesIn(part).includes(m)));
      if (dose && saysGiven(part)) {
        const names = medicinesIn(dose.text);
        if (![...lines.values()].some((l) => /\b(given|gave|got|received|administered)\b/i.test(l.text) && medicinesIn(l.text).some((m) => names.includes(m)))) fail("old", `"${part}" says a dose was given. The chart still has it to give: "${dose.text}" (${dose.line}).`);
      }
      const allergy = facts.find((f) => f.kind === "allergy" && f.state === "open" && !/^(none|no known)/i.test(f.text));
      const name = allergy && facts.filter((f) => f.kind === "allergy" && f.state === "open").find((f) => new RegExp(`\\b(?:tolerat\\w*|given|on|takes|taking)\\s+${f.text.split(" (")[0].replace(/[^a-z0-9 -]/gi, ".")}\\b(?!\\s+(?:allerg|reaction))`, "i").test(part));
      if (name) fail("old", `"${part}" goes against the allergy to ${name.text} (${name.line}). Take it out.`);
      if (allergy && /\b(no (?:known )?(?:drug )?allerg\w*|nkda)\b/i.test(part)) fail("old", `"${part}" goes against the chart: ${allergy.text} (${allergy.line}). The app shows the allergies, so leave it out.`);
      const held = open.find((f) => f.kind === "medicine" && (f.action === "hold" || f.action === "stop"));
      if (held && /\b(?:resume|restart|continue|give)\b[^.;]{0,12}\ball\b[^.;]{0,20}\b(?:medicines?|medications?|meds)\b/i.test(part)) fail("old", `"${part}" goes against "${held.text}" (${held.line}). Take it out.`);
    }
    // "Blood cultures are negative" when they are still pending.
    for (const part of sentences(x.text)) {
      if (!RESULT_WORDS.test(part) || /\b(pending|awaiting|if)\b/i.test(part)) continue;
      const p = open.find((f) => f.kind === "pending" && shared(part, f.text).length / Math.max(1, keyWords(f.text).size) >= 0.6);
      if (p && !x.cites.some((c) => RESULT_WORDS.test(lines.get(c)!.text) && shared(lines.get(c)!.text, p.text).length)) fail("numbers", `"${part}" gives a result for ${p.text}, which is still pending (${p.line}). Take it out.`);
    }
    // "Vomiting persists" needs a later line that says so, not only how they came in.
    for (const part of sentences(x.text)) {
      if (!GOES_ON.test(part)) continue;
      const timed = [...lines.values()].filter((l) => l.time && !l.copiedFrom);
      const last = Math.max(...timed.map((l) => minutes(l.time) ?? 0));
      const gone = [...keyWords(part.replace(GOES_ON, " "))].filter((w) => SYMPTOMS.has(w)).filter((w) => {
        const said = timed.filter((l) => keyWords(l.text).has(w));
        return !said.some((l) => GOES_ON.test(l.text) || /\b(again|same|unchanged|worse)\b/i.test(l.text) || ((minutes(l.time) ?? 0) >= last - 240 && said.length > 1));
      });
      if (gone.length) fail("old", `"${part}" says it goes on, but no later line does (${gone.join(", ")}). Say it as how the patient came in, or take it out.`);
    }
  }
  for (const x of actions) check(x.text, x.cites, x.facts);
  for (const x of watch) check(`${x.if}, ${x.then}`, x.cites, x.facts);

  // Entries that were replaced: an old code status, an old NPO, a held medicine to keep giving.
  const all = [...summary.map((x) => x.text), ...actions.map((x) => x.text), ...watch.map((x) => `${x.if}, ${x.then}`)];
  const factsOf = (t: string) => [...summary, ...actions].find((x) => x.text === t)?.facts ?? watch.find((w) => `${w.if}, ${w.then}` === t)?.facts ?? [];
  const code = facts.find((f) => f.kind === "code" && f.state === "open");
  const CODE_WORDS = /\b(full code|dnr\/dni|dnr|dni|comfort care)\b/i;
  const npoOpen = facts.some((f) => f.kind === "diet" && f.state === "open" && f.action === "hold");
  const npoOld = facts.find((f) => f.kind === "diet" && f.state === "superseded" && f.action === "hold");
  for (const t of all) {
    const m = t.match(CODE_WORDS);
    if (code && ["dnr", "dnr_dni", "comfort_care"].includes(code.code!) && /\b(?:start|begin|do|perform|give|continue)\s+(?:cpr|chest compressions|resuscitation)\b/i.test(t)) fail("old", `"${t}" goes against the code status (${CODE_LABELS[code.code!]}, ${code.line}). Take it out.`);
    if (m && !code) fail("old", `"${t}" gives a code status. The chart has none: take it out.`);
    if (m && code?.code && m[1].toLowerCase() !== CODE_LABELS[code.code].toLowerCase()) fail("old", `"${t}" gives the code status as ${m[1]}. It is ${CODE_LABELS[code.code]}; the app shows it, so leave it out.`);
    if (npoOld && !npoOpen && /\b(npo|nothing by mouth)\b/i.test(t)) fail("old", `"${t}" says NPO, which was replaced (${npoOld.by}). The patient may eat. Take it out.`);
    for (const h of open.filter((f) => f.kind === "medicine" && (f.action === "hold" || f.action === "stop") && !f.until)) {
      const name = medicinesIn(h.text)[0];
      // "If the bleeding stops, restart apixaban" is the chart's own plan.
      if (name && watch.some((w) => `${w.if}, ${w.then}` === t && w.facts.some((f) => byFact.get(f)!.kind === "plan" && medicinesIn(byFact.get(f)!.text).includes(name)))) continue;
      // "Restart it tomorrow" is the chart's own order when it is an open fact.
      if (name && facts.some((f) => f.kind === "medicine" && f.state === "open" && f.later && f.action !== "hold" && f.action !== "stop" && medicinesIn(f.text).includes(name) && factsOf(t).includes(f.id))) continue;
      const med = name?.replace(/[^a-z -]/g, ".");
      const going = (verbs: string, part: string) => new RegExp(`\\b(${verbs})\\b[^.,;]{0,20}\\b${med}`, "i").test(part);
      // "Admitted with a bleed on daily aspirin" is how they came in, not an order to keep giving it.
      const isGiven = (part: string) => new RegExp(`\\b${med}\\b[^.,;]{0,15}\\b(?:is|be|gets?|was) (?:given|continued|restarted|resumed)\\b`, "i").test(part);
      const still = name && sentences(t).some((part) => isGiven(part) || going("continue|continues|continuing|give|restart|resume|keep taking", part) || (going("on", part) && !/\b(admitted|presented|came in|at home|home medicines?|history|was on|had been)\b/i.test(part)));
      if (still && !/\b(hold|held|stop|stopped|holding)\b/i.test(t)) fail("old", `"${t}" keeps ${name} going, but the newest entry says ${h.action} (${h.line}).`);
    }
  }

  // ---------- Length ----------
  const total = summary.reduce((n, x) => n + wordCount(x.text), 0);
  if (total > MAX_SUMMARY_WORDS) fail("length", `The summary is ${total} words. Keep it to ${MAX_SUMMARY_WORDS - 15} or fewer.`);
  for (const a of actions) if (wordCount(a.text) > MAX_ACTION_WORDS) fail("length", `"${a.text}" is ${wordCount(a.text)} words. Keep an action to ${MAX_ACTION_WORDS - 5} or fewer.`);
  for (const w of watch) if (wordCount(`${w.if} ${w.then}`) > MAX_WATCH_WORDS) fail("length", `The plan "If ${w.if}" is too long. Keep it to ${MAX_WATCH_WORDS - 10} words or fewer.`);

  content.actions = sortActions(content.actions);
  return { m1Level, m1Reason, content, checks: summarize(issues), issues };
}

/** The fixed line the app adds when the patient is not stable and the chart has no plan. M1 never writes one. */
export function withNoPlan(c: HandoffContent, level: Severity, facts: Fact[]): HandoffContent {
  if (level === "stable" || facts.some((f) => f.kind === "plan" && f.state === "open")) return c;
  return { ...c, watch: [...c.watch, { ...NO_PLAN, facts: [], cites: [], by: "app" }] };
}

function summarize(issues: Issue[]): CheckResult[] {
  return (Object.keys(LABELS) as CheckId[]).map((id) => {
    const mine = issues.filter((i) => i.check === id);
    return { id, side: LABELS[id].side, label: LABELS[id].label, pass: mine.length === 0, detail: mine.length ? mine.map((i) => i.text).join(" ") : "Passed" };
  });
}
