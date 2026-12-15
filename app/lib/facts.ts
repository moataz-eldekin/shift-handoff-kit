/**
 * Step 3, in plain code: turn what Text to JSON read into the facts that are true at the handoff.
 *
 *   - a line about another patient is left out, and flagged
 *   - the newest entry wins for code status, diet and each medicine; a line copied forward from an older note
 *     counts as old as its first copy, so a stale "NPO" or "Full code" cannot beat the newer entry
 *   - a task drops off only when a later line says it was done and names the same thing; when plain code cannot
 *     confirm that, the task stays and is flagged
 *   - entries that disagree are flagged for the outgoing clinician to check before signing
 *
 * Every fact keeps the line it came from and the exact words. Browser-safe.
 */
import unit from "@/config/unit.json";
import { CODE_LABELS } from "./labels";
import { minutes, writtenAt } from "./parse";
import { findQuote } from "./quote";
import { coveredByPanel, keyWords, medicinesIn, numbersIn, pad, sameTask, sameThing, shared, timesIn, unnamedConditions } from "./terms";
import type { ChartLine, CodeStatus, Fact, FactKind, Flag, FlagKind, Severity } from "./types";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const ns = (v: unknown) => (typeof v === "string" && v.trim() && !/^(null|none)$/i.test(v.trim()) ? v.trim() : null);
const rows = (raw: unknown, key: string): Row[] => {
  const v = raw && typeof raw === "object" ? (raw as Row)[key] : undefined;
  return Array.isArray(v) ? v.filter((x): x is Row => Boolean(x) && typeof x === "object") : [];
};
const CODES: CodeStatus[] = ["full_code", "dnr", "dni", "dnr_dni", "comfort_care", "limited"];
const id = (v: unknown) => s(v).toUpperCase().replace(/[[\]\s]/g, "");

/** A fact that no longer holds, and the line that closed it. */
function close(f: Fact, state: "done" | "superseded", by: string): void {
  f.state = state;
  f.by = by;
}

export type FactSet = { facts: Fact[]; flags: Flag[]; excluded: Set<string> };

/** "22:00" today or "06:00" tomorrow, as minutes from midnight of the chart's day. */
export function dueMinutes(f: { due?: string; dueDay?: string }): number | undefined {
  const m = minutes(f.due);
  return m === undefined ? undefined : m + (f.dueDay === "tomorrow" ? 1440 : 0);
}

export function buildFacts(raw: unknown, chart: ChartLine[], patient: { name: string; room: string; reason: string }, handoffAt: string): FactSet {
  const byId = new Map(chart.filter((l) => !l.heading).map((l) => [l.id, l]));
  const at = (lineId: string | undefined) => writtenAt(byId.get(lineId ?? ""), chart);
  const when = (lineId: string) => {
    const l = byId.get(lineId);
    return l?.copiedFrom ? byId.get(l.copiedFrom)?.time : l?.time;
  };
  const facts: Fact[] = [];
  const flags: Flag[] = [];
  const flag = (kind: FlagKind, text: string, lines: string[]) => {
    const l = [...new Set(lines.filter((x) => byId.has(x)))];
    if (!flags.some((f) => f.kind === kind && f.text === text)) flags.push({ id: `W${flags.length + 1}`, kind, text, lines: l });
  };

  /** The line Text to JSON gave, if the quote is really there; else the line that holds the quote. */
  const place = (row: Row): { line: string; quote: string | null; found: boolean } | null => {
    const q = ns(row.quote);
    const own = byId.get(id(row.line));
    if (own && (!q || findQuote(own.text, q))) return { line: own.id, quote: q, found: Boolean(q) };
    const hit = q ? [...byId.values()].find((l) => findQuote(l.text, q)) : undefined;
    if (hit) return { line: hit.id, quote: q, found: true };
    return own ? { line: own.id, quote: q, found: false } : null;
  };
  const add = (kind: FactKind, text: string, row: Row, extra: Partial<Fact> = {}): Fact | undefined => {
    const p = place(row);
    if (!p || !text) return undefined;
    const f: Fact = { id: "", kind, text, ...p, also: [], state: "open", ...extra };
    facts.push(f);
    return f;
  };

  // ---------- Another patient's lines ----------
  const excluded = new Set<string>();
  const surname = patient.name.trim().split(/\s+/).pop()!.toLowerCase().replace(/[’']/g, "'");
  for (const r of rows(raw, "other_patient")) {
    const p = place(r);
    if (!p) continue;
    const name = s(r.name);
    const line = byId.get(p.line)!;
    // Believe it only when the line names a title and a surname, or a room, that is not this patient's.
    const named = line.text.match(/\b(?:Mr|Mrs|Ms|Miss)\.?\s+([A-Z][A-Za-z’'-]+)/);
    const room = line.text.match(/\b(?:room|bed|in|rm)\s+(\d{3,4})\b/i);
    const other = (named && named[1].toLowerCase().replace(/[’']/g, "'") !== surname) || (room && room[1] !== patient.room);
    const ours = line.text.toLowerCase().replace(/[’']/g, "'").includes(surname);
    if (!other || ours) continue;
    excluded.add(line.id);
    flag("other_patient", `${line.id} is about another patient (${name || named?.[0] || `room ${room?.[1]}`}). It is left out of this handoff. Tell that patient's team.`, [line.id]);
  }

  // ---------- Read every kind ----------
  const allText = `${[...byId.values()].filter((l) => !excluded.has(l.id)).map((l) => l.text).join("\n")}\n${patient.reason}`;
  for (const r of rows(raw, "problems")) {
    const p = place(r);
    const l = p && byId.get(p.line);
    if (!p || !l) continue;
    // A problem is named in the chart's own words. "Hypotension" for BP 98/58 is the model's word: keep the quote, or nothing.
    const own = shared(s(r.name), `${l.text} ${patient.reason}`).length > 0 && !unnamedConditions(s(r.name), allText).length;
    if (!own && (!p.found || !l.note || keyWords(p.quote ?? "").size < 2)) continue;
    add("problem", own ? s(r.name) : p.quote!, r, { main: r.main === true, trend: ["new", "worse", "same", "better"].includes(s(r.trend)) ? (s(r.trend) as Fact["trend"]) : "same" });
  }
  const doneLine = new Map<Fact, string>();
  const saysDone = new Set<Fact>();
  for (const r of rows(raw, "tasks")) {
    const due = timesIn(s(r.due))[0];
    const f = add("task", s(r.what), r, { due, dueDay: due ? (s(r.due_day) === "tomorrow" ? "tomorrow" : "today") : undefined, owner: ns(r.owner) ?? undefined });
    if (!f) continue;
    // "Repeat swallow study tomorrow" has a day and no time.
    if (!due && s(r.due_day) === "tomorrow" && /\b(tomorrow|next day|morning)\b/i.test(byId.get(f.line)!.text)) f.dueDay = "tomorrow";
    if (r.done === true) saysDone.add(f);
    if (ns(r.done_line)) doneLine.set(f, id(r.done_line));
  }
  for (const r of rows(raw, "pending")) {
    const f = add("pending", s(r.what), r);
    if (!f) continue;
    const text = byId.get(f.line)!.text;
    // "Troponin 0.61 ng/mL (high)" is a result, whatever the model called it.
    const waiting = /\b(pending|awaiting|in process|not back|to follow|sent|collected|taken|drawn)\b/i.test(text);
    if (/\bresulted\b/i.test(text)) close(f, "done", f.line);
    else if (!byId.get(f.line)!.note && !waiting && numbersIn(text.replace(/\bx\s?\d\b/g, "")).length) close(f, "done", f.line);
    else if (!waiting) {
      // "Recheck potassium tonight" was not sent yet: it is a task.
      f.kind = "task";
      continue;
    }
    if (r.resulted === true) saysDone.add(f);
    if (ns(r.result_line)) doneLine.set(f, id(r.result_line));
  }
  for (const r of rows(raw, "plans")) {
    const cond = s(r.if).replace(/^if\s+/i, "").replace(/[.,;]+$/, "");
    const then = s(r.then).replace(/^then\s+/i, "").replace(/[.;]+$/, "");
    // "If he feels well, home tomorrow" is a discharge plan: it goes in the summary, not under what to watch for.
    if (/^(discharge|go(es)? home|home)\b/i.test(then)) continue;
    if (cond && then) add("plan", `If ${cond}, ${then}`, r, { if: cond, then });
  }
  for (const r of rows(raw, "medicines")) {
    const action = s(r.action) as NonNullable<Fact["action"]>;
    // "switch azithromycin to doxycycline": the one started is the last one named.
    const named = medicinesIn(s(r.name));
    const name = (action === "start" ? named[named.length - 1] : named[0]) ?? s(r.name).toLowerCase();
    if (!["hold", "stop", "start", "continue", "change"].includes(action) || !name) continue;
    // "Hold metoprolol if systolic is under 100" is an if/then plan, not a hold.
    const here = place(r)?.line;
    const VERB = { hold: /\b(hold|skip)\b/i, stop: /\b(stop|discontinue)\b/i, start: /\b(start|give|add|begin)\b/i, continue: /\b(continue|keep)\b/i, change: /\b(change|switch|increase|decrease|raise|lower)\b/i }[action];
    if (facts.some((f) => f.kind === "plan" && f.line === here && VERB.test(f.then ?? "") && medicinesIn(f.then ?? "").includes(name))) continue;
    const cond = byId.get(here ?? "")?.text.match(/^((?:please )?(?:hold|skip|stop|give|start|restart|continue)\b[^.;]*?),? if ([^.;]+)/i);
    if (cond && medicinesIn(cond[1]).includes(name)) {
      add("plan", `If ${cond[2]}, ${cond[1].charAt(0).toLowerCase()}${cond[1].slice(1)}`, r, { if: cond[2], then: cond[1].charAt(0).toLowerCase() + cond[1].slice(1) });
      continue;
    }
    const detail = ns(r.detail);
    const due = detail ? timesIn(detail)[0] : undefined;
    // "No sedatives" is something to avoid, not something to stop.
    const avoid = (action === "stop" || action === "hold") && !medicinesIn(name).length && /^(no|avoid)\b/i.test(byId.get(here ?? "")?.text ?? "");
    add("medicine", `${avoid ? "avoid" : action} ${name}${detail ? `, ${detail}` : ""}`, r, { action, due: action === "hold" || action === "stop" ? due : undefined, dueDay: due ? "today" : undefined });
  }
  for (const r of rows(raw, "diet")) add("diet", s(r.what), r, { action: r.npo === true ? "hold" : "continue", dueDay: r.later === true ? "tomorrow" : undefined });
  for (const r of rows(raw, "allergies")) {
    const name = s(r.name).charAt(0).toUpperCase() + s(r.name).slice(1);
    const f = add("allergy", ns(r.reaction) ? `${name} (${s(r.reaction)})` : name, r);
    if (f && /^(none|no known)/i.test(name)) f.found ||= /\b(nkda|nka|no known|none)\b/i.test(byId.get(f.line)!.text);
  }
  for (const r of rows(raw, "code_status")) if (CODES.includes(s(r.status) as CodeStatus)) add("code", CODE_LABELS[s(r.status) as CodeStatus], r, { code: s(r.status) as CodeStatus });

  // "Get a CT angiogram" inside "if hemoglobin is below 8 ..." is part of the plan, not a task for tonight.
  for (const t of facts.filter((f) => f.kind === "task" && !f.due)) {
    const p = facts.find((x) => x.kind === "plan" && x.line === t.line);
    const words = keyWords(t.text);
    if (!p || !words.size) continue;
    const then = keyWords(p.then ?? "");
    if ([...words].every((w) => then.has(w)) && !shared(t.text, byId.get(t.line)!.text.split(/\bif\b/i)[0]).length) facts.splice(facts.indexOf(t), 1);
  }

  // "Thiamine 500 mg IV three times daily" or "neuro checks every 2 hours" in the orders goes on all day: it is not a task for tonight.
  const REGULAR = /\b(daily|nightly|every \d+ (hours?|h|minutes?)|every (morning|evening|night)|(once|twice) a day|at bedtime|bid|tid|qid|q\d+h)\b/i;
  for (const t of facts.filter((f) => f.kind === "task" && !f.due)) {
    const l = byId.get(t.line)!;
    if (l.order && REGULAR.test(l.text) && !timesIn(l.text).length) facts.splice(facts.indexOf(t), 1);
  }

  // Lines about another patient never feed this handoff.
  for (const f of facts) if (excluded.has(f.line)) f.state = "excluded";
  const live = (kind: FactKind) => facts.filter((f) => f.kind === kind && f.state === "open");
  const newest = (list: Fact[]) => [...list].sort((a, b) => at(b.line) - at(a.line) || Number(b.line.slice(1)) - Number(a.line.slice(1)))[0];

  // ---------- Code status: the newest entry wins ----------
  const codes = live("code");
  const code = newest(codes);
  if (code) {
    for (const f of codes) {
      if (f === code) continue;
      if (f.code === code.code) code.also.push(f.line);
      close(f, "superseded", code.line);
    }
    const differ = codes.filter((f) => f.code !== code.code);
    if (differ.length) {
      const old = [...differ].sort((a, b) => at(a.line) - at(b.line))[0];
      // The newest order counts: "Full code" at 07:00 is closed by "DNR" at 14:30.
      const lastOrder = newest(codes.filter((f) => byId.get(f.line)?.order));
      const order = lastOrder && lastOrder.code !== code.code ? lastOrder : undefined;
      const lastOther = Math.max(...differ.map((f) => at(f.line)));
      const since = codes.filter((f) => f.code === code.code && at(f.line) >= lastOther).sort((a, b) => at(a.line) - at(b.line))[0] ?? code;
      const copied = differ.find((f) => byId.get(f.line)?.copiedFrom);
      flag(
        "code_status",
        `Code status changed from ${CODE_LABELS[old.code!]} to ${CODE_LABELS[code.code!]} at ${when(since.line) ?? "an unknown time"}. The handoff says ${CODE_LABELS[code.code!]}.${order ? ` The order still says ${CODE_LABELS[order.code!]}: fix it before you leave.` : ""}${copied ? ` ${copied.line} is an old line copied into a later note.` : ""}`,
        [code.line, ...differ.map((f) => f.line)],
      );
    }
  } else flag("no_code", "No code status is written in the chart. Ask before you hand over.", []);

  // ---------- Diet: the newest entry wins; "NPO after midnight" is a later change and stays ----------
  const dietNow = live("diet").filter((f) => f.dueDay !== "tomorrow");
  const diet = newest(dietNow);
  for (const f of dietNow) {
    if (f !== diet) close(f, "superseded", diet.line);
  }
  const later = live("diet").filter((f) => f.dueDay === "tomorrow");
  for (const f of later.slice(1)) {
    later[0].also.push(f.line);
    close(f, "superseded", later[0].line);
  }
  if (later[0]) {
    later[0].due = "00:00";
    later[0].dueDay = "tomorrow";
  }

  // ---------- Medicines: per medicine, the newest entry wins; a hold against a continue or an active order is flagged ----------
  for (const name of new Set(live("medicine").map((f) => medicinesIn(f.text)[0] ?? f.text))) {
    const list = live("medicine").filter((f) => (medicinesIn(f.text)[0] ?? f.text) === name);
    const win = newest(list);
    const stops = (f: Fact) => f.action === "hold" || f.action === "stop";
    const differ = list.filter((f) => f !== win && f.line !== win.line && stops(f) !== stops(win));
    for (const f of list) if (f !== win) close(f, "superseded", win.line);
    const order = stops(win) ? chart.find((l) => l.order && !excluded.has(l.id) && l.id !== win.line && medicinesIn(l.text).includes(name) && !/\b(hold|stop|discontinue)\b/i.test(l.text)) : undefined;
    // "Stop the infusion at 23:00", "stop after tonight's dose": the order must run until then.
    const until = win.action === "stop" && /\bafter\b|\blater\b/i.test(win.text) ? true : win.action === "stop" && (minutes(win.due) ?? -1) > (minutes(handoffAt) ?? 0);
    if (until) {
      win.until = true;
      if (order) flag("medicine", `${cap(win.text)}. The order is still active: make sure it ends then, not before.`, [win.line, order.id]);
    } else if (differ.length || order) {
      flag(
        "medicine",
        `${cap(name)}: the newest entry (${when(win.line) ?? win.line}) says ${win.action}${differ.length ? `, and an earlier one (${when(differ[0].line) ?? differ[0].line}) says ${differ[0].action}` : ""}.${order ? " The order is still active: change it before you leave." : ""} The handoff says ${win.action}.`,
        [win.line, ...differ.map((f) => f.line), ...(order ? [order.id] : [])],
      );
    }
  }

  // ---------- Tasks and pending results: drop the ones a later line closed ----------
  const handoff = minutes(handoffAt) ?? 0;
  const unsure: Array<{ f: Fact; from?: string }> = [];
  for (const f of [...live("task"), ...live("pending")]) {
    if (!saysDone.has(f) && !doneLine.has(f)) continue;
    const closing = byId.get(doneLine.get(f) ?? f.line);
    const due = dueMinutes(f);
    const own = closing?.id === f.line;
    const names = closing ? shared(f.text, `${closing.note ?? ""} ${closing.text}`).length > 0 : false;
    // The same line may say it was done ("Chest X-ray done at 11:20").
    const saidHere = own && /\b(done|given|drawn|taken|completed|resulted|finished|called|told|notified|informed|signed|seen|placed|started|switched|sent|removed|pulled|inserted|administered|transfused|passed|performed|received|cancelled|canceled|shows|showed)\b/i.test(closing!.text) && !/\bnot (yet )?(done|given|drawn|completed|called)\b|\bhave not\b|\bhas not\b/i.test(closing!.text);
    // A lab line carries the time of the test, which can be a little before the note that says it was sent.
    const laterLine = closing && !own && at(closing.id) >= at(f.line) - (f.kind === "pending" ? 60 : 0) && !excluded.has(closing.id);
    // Done hours before it is due is another round of the same test, not this one.
    const tooEarly = due !== undefined && closing ? due - at(closing.id) > 90 || due > handoff : false;
    if (names && !tooEarly && (saidHere || laterLine)) {
      close(f, "done", closing!.id);
    } else if (saysDone.has(f) && !tooEarly) {
      unsure.push({ f, from: closing?.id });
    }
  }
  // A task a done line reports also closes the order for it.
  for (const f of live("task")) {
    const done = facts.find((d) => d.kind === "task" && d.state === "done" && sameTask(d.text, f.text) && d.due === f.due && at(d.by) >= at(f.line));
    if (done?.by) close(f, "done", done.by);
  }

  // "Pharmacy to switch azithromycin to doxycycline" was done, so "stop azithromycin" from that line was too.
  for (const m of live("medicine")) {
    const t = facts.find((x) => x.kind === "task" && x.state === "done" && x.by && x.line === m.line && medicinesIn(x.text).some((n) => medicinesIn(m.text).includes(n)));
    if (t?.by) close(m, "done", t.by);
  }

  // A stopped medicine the patient is allergic to, with no order left for it, is settled: the allergy line carries it.
  for (const m of live("medicine").filter((x) => x.action === "stop" || x.action === "hold")) {
    const names = medicinesIn(m.text);
    const allergy = live("allergy").find((a) => medicinesIn(a.text).some((n) => names.includes(n)));
    const ordered = chart.some((l) => l.order && !excluded.has(l.id) && medicinesIn(l.text).some((n) => names.includes(n)));
    if (allergy && !ordered) close(m, "superseded", allergy.line);
  }
  // "Cardiology to see today" is done once there is a later cardiology note.
  for (const t of live("task")) {
    if (!/\b(see|consult|evaluate|evaluation)\b/i.test(`${t.text} ${t.quote ?? ""}`)) continue;
    const note = chart.find((l) => !l.heading && l.note && at(l.id) > at(t.line) && !excluded.has(l.id) && shared(t.text, l.note.replace(/\b(progress|nursing|note|consult)\b/gi, "")).length > 0);
    if (note) close(t, "done", note.id);
  }

  // ---------- The same thing written twice ----------
  mergeSame(live("task"), (a, b) => sameTask(a.text, b.text) && (a.due === b.due || !a.due || !b.due) && !otherDay(a, b), at);
  // An undated "recheck potassium tonight" is the panel at 22:00.
  for (const t of live("task")) {
    const panel = !t.due && live("task").find((x) => x !== t && x.due && !otherDay(t, x) && coveredByPanel(t.text, x.text));
    if (!panel) continue;
    panel.also.push(t.line);
    close(t, "superseded", panel.line);
  }
  mergeSame(live("pending"), (a, b) => sameThing(a.text, b.text), at);
  mergeSame(live("plan"), (a, b) => sameThing(a.if ?? "", b.if ?? "") && sameThing(a.then ?? "", b.then ?? ""), at);
  mergeSame(live("problem"), (a, b) => sameThing(a.text, b.text), at);
  mergeSame(live("allergy"), (a, b) => sameThing(a.text, b.text), at);
  // "Send a urine sample" and "urinalysis: pending" are one thing to follow.
  for (const p of live("pending")) {
    const t = live("task").find((x) => !x.due && sameTask(x.text, p.text) && at(x.line) <= at(p.line));
    if (t) {
      if (t.line !== p.line) p.also.push(t.line);
      close(t, "superseded", p.line);
    }
  }
  // "NPO after midnight" and "hold apixaban" are already facts of their own kind.
  for (const t of live("task")) {
    const twin = [...live("diet").filter((d) => d.dueDay), ...live("medicine").filter((m) => m.action === "hold" || m.action === "stop")].find((x) =>
      x.kind === "diet" ? /\b(npo|nothing by mouth|nil by mouth)\b/i.test(t.text) : /\b(hold|stop)\b/i.test(t.text) && medicinesIn(t.text).some((m) => medicinesIn(x.text).includes(m)),
    );
    if (twin) {
      twin.also.push(t.line);
      close(t, "superseded", twin.line);
    }
  }

  // Only for what is still on the list: one merged into another entry is covered there.
  for (const { f, from } of unsure) {
    if (f.state === "open") flag("done_unsure", `"${f.text}" may already be done, but plain code could not confirm it${from ? ` from ${from}` : ""}. It stays on the list until you check.`, [f.line, ...(from ? [from] : [])]);
  }
  for (const f of live("task")) {
    const due = dueMinutes(f);
    if (due !== undefined && due < handoff) flag("overdue", `"${f.text}" was due at ${f.due} and no line says it was done.`, [f.line]);
  }

  // ---------- Copied-forward lines that no longer hold ----------
  for (const l of chart) {
    if (!l.copiedFrom || flags.some((x) => x.kind === "code_status" && x.lines.includes(l.id))) continue;
    // Replaced by a newer entry that says something else, not merged into one that says the same.
    const stale = facts.find((f) => f.line === l.id && f.kind !== "code" && f.by && f.by !== l.copiedFrom && at(f.by) > at(l.id) && (f.state === "done" || (f.state === "superseded" && !facts.some((k) => k.line === f.by && k.also.includes(l.id)))));
    const now = stale && facts.find((f) => f.line === stale.by && f.kind === stale.kind);
    if (stale) flag("copied", `The ${l.time} note still says "${stale.text}", copied from the ${byId.get(l.copiedFrom)?.time} note. ${now ? `The newer entry at ${when(stale.by!) ?? stale.by} says "${now.text}", so the handoff leaves the old line out.` : `It was done at ${when(stale.by!) ?? stale.by}.`}`, [l.id, l.copiedFrom, stale.by!]);
  }

  facts.forEach((f, i) => (f.id = `F${i + 1}`));
  return { facts, flags, excluded };
}

/**
 * The safety net for what Text to JSON skipped: an order or a note line that reads like something to do tonight,
 * that gave no fact and that the handoff does not cite either. Shown to the clinician, never added for them.
 */
export function unreadFlags(flags: Flag[], facts: Fact[], chart: ChartLine[], excluded: Set<string>, cited: string[], actions: { text: string; due: string }[], handoffAt: string): void {
  const used = new Set([...cited, ...facts.flatMap((f) => [f.line, ...f.also, f.by ?? ""])]);
  const known = new Set(facts.filter((f) => f.kind === "medicine").flatMap((f) => medicinesIn(f.text)));
  const handoff = minutes(handoffAt) ?? 0;
  for (const l of chart) {
    if (l.heading || used.has(l.id) || excluded.has(l.id) || l.copiedFrom || (!l.note && !l.order)) continue;
    if (/^(no|nothing)\b/i.test(l.text) || /\b(home|discharge)\b/i.test(l.text)) continue;
    // The order for a medicine a newer line already changed.
    if (l.order && medicinesIn(l.text).some((m) => known.has(m))) continue;
    // "Magnesium and potassium at 21:00" when the list has "recheck potassium", 21:00.
    if (actions.some((a) => a.due && timesIn(l.text).includes(a.due) && shared(a.text, l.text).length)) continue;
    const times = timesIn(l.text).map((x) => minutes(x) ?? 0);
    const future = times.some((x) => x >= handoff);
    const past = times.length > 0 && !future && !/\btomorrow\b/i.test(l.text);
    if (future || (!past && /\b(tonight|overnight|tomorrow|recheck|follow[- ]?up|awaiting|needs? to|wants? a call|will (see|call|come)|to see)\b/i.test(l.text))) {
      flags.push({ id: `W${flags.length + 1}`, kind: "unread", text: `"${l.text.replace(/[.\s]+$/, "")}" may need something tonight, and nothing in the handoff comes from it. Add it if it does.`, lines: [l.id] });
    }
  }
}

/** The flags that depend on the severity, added once it is known. */
export function severityFlags(flags: Flag[], facts: Fact[], level: Severity, vitalsOld: boolean, hours: number): void {
  const push = (kind: FlagKind, text: string) => flags.push({ id: `W${flags.length + 1}`, kind, text, lines: [] });
  if (level !== "stable" && !facts.some((f) => f.kind === "plan" && f.state === "open")) {
    push("no_plan", `This patient is ${level === "unstable" ? "unstable" : "a Watcher"} and the chart has no if/then plan. Write one before you leave, or tell the night team in person.`);
  }
  if (vitalsOld) push("no_vitals", `No vital signs in the last ${hours} hours. The severity may be out of date.`);
}

export const NO_PLAN = { if: unit.noPlan.if, then: unit.noPlan.then };

function mergeSame(list: Fact[], same: (a: Fact, b: Fact) => boolean, at: (id: string) => number): void {
  const kept: Fact[] = [];
  // The newest wording is kept; a due time, an owner or "main" from the other one is added to it.
  for (const f of [...list].sort((a, b) => at(b.line) - at(a.line))) {
    const twin = kept.find((k) => same(k, f));
    if (!twin) {
      kept.push(f);
      continue;
    }
    if (!twin.also.includes(f.line) && f.line !== twin.line) twin.also.push(f.line);
    if (!twin.due && (f.due || (f.dueDay && !twin.dueDay))) {
      twin.due = f.due;
      twin.dueDay = f.dueDay;
    }
    twin.owner ??= f.owner;
    twin.main = twin.main || f.main;
    close(f, "superseded", twin.line);
  }
}

/** The open facts the handoff must carry. Allergies and code status are shown by the app itself, from the chart. */
export function mustCarry(facts: Fact[]): Fact[] {
  return facts.filter(
    (f) =>
      f.state === "open" &&
      (f.kind === "task" ||
        f.kind === "pending" ||
        f.kind === "plan" ||
        (f.kind === "medicine" && (f.action === "hold" || f.action === "stop")) ||
        (f.kind === "diet" && (f.dueDay === "tomorrow" || f.action === "hold")) ||
        (f.kind === "problem" && (f.main || f.trend === "new" || f.trend === "worse"))),
  );
}

/** "CBC at 20:00" and "CBC tomorrow" are two tasks. */
const otherDay = (a: Fact, b: Fact) => Boolean(a.dueDay && b.dueDay && a.dueDay !== b.dueDay);
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
export const clock = (min: number) => `${pad(Math.floor((((min % 1440) + 1440) % 1440) / 60))}:${pad(((min % 60) + 60) % 60)}`;
