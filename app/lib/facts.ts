/**
 * Step 3, in plain code: turn what Text to JSON read into the facts that are true at the handoff.
 *
 *   - a line about another patient is left out, and flagged
 *   - the newest entry wins for code status, diet and each medicine; a line copied forward from an older note
 *     counts as old as its first copy, so a stale "NPO" or "Full code" cannot beat the newer entry
 *   - a task drops off only when a later line says it was done and names the same thing; when plain code cannot
 *     confirm that, the task stays and is flagged
 *   - two entries become one only when neither names anything the other lacks, and every number, cut-off and medicine
 *     is the same; giving a medicine and checking its level are never the same task
 *   - "again tonight" is its own round: the dose given at midday does not close it
 *   - entries that disagree are flagged for the outgoing clinician to check before signing
 *
 * Every fact keeps the line it came from and the exact words. Browser-safe.
 */
import unit from "@/config/unit.json";
import { CODE_LABELS } from "./labels";
import { minutes, writtenAt } from "./parse";
import { findQuote } from "./quote";
import { apart, CALLS, codesIn, coveredByPanel, covers, dosesIn, keyWords, mayMerge, medicinesIn, numbersIn, pad, plainCode, resultOfPanel, sameFigures, sameTask, sameThing, shared, taskKind, timesIn, unnamedCare, unnamedConditions } from "./terms";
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
  const today = new Set<Fact>();
  for (const r of rows(raw, "tasks")) {
    // "Call her son before 21:00" keeps its 21:00 when Text to JSON leaves the time out. A time earlier than the line is when something happened, not a due time.
    // Only from the task's own part of the sentence: in "40 mEq now, then recheck potassium at 20:00", the 20:00 is the recheck's.
    const parts = s(r.quote).split(/[,;.]|\band\b|\bthen\b/i).filter((x) => keyWords(x).size || timesIn(x).length);
    const mine = parts.length === 1 ? parts : parts.some((x) => !keyWords(x).size) ? [] : parts.filter((x) => sameTask(x, s(r.what)));
    const said = timesIn(`${s(r.what)} ${mine.length === 1 && !/\b(now|stat)\b/i.test(mine[0]) ? mine[0] : ""}`.match(/\b(?:before|by|at|due|for)\s+(?:about\s+)?(?:midnight|noon|\d[^\s,;]*(?:\s*[ap]\.?m\.?)?)/gi)?.join(" ") ?? "").filter((x, i, all) => all.indexOf(x) === i);
    const written = at(place(r)?.line);
    // "Recheck lactate by 02:00", written in the afternoon, is after midnight.
    const small = said.length === 1 && (minutes(said[0]) ?? 0) < 420 && written >= 720 && !DONE.test(s(r.quote));
    const fill = said.length === 1 && ((minutes(said[0]) ?? 0) > written || small) ? said[0] : undefined;
    const read = timesIn(s(r.due))[0];
    const due = read ?? fill;
    const f = add("task", s(r.what), r, { due, dueDay: due ? (s(r.due_day) === "tomorrow" || (!read && small) ? "tomorrow" : "today") : undefined, owner: ns(r.owner) ?? undefined });
    if (!f) continue;
    // "Repeat swallow study tomorrow" has a day and no time.
    if (!due && s(r.due_day) === "tomorrow" && /\b(tomorrow|next day|morning)\b/i.test(byId.get(f.line)!.text)) f.dueDay = "tomorrow";
    if (!due && s(r.due_day) === "today") today.add(f);
    if (r.done === true) saysDone.add(f);
    if (ns(r.done_line)) doneLine.set(f, id(r.done_line));
  }
  for (const r of rows(raw, "pending")) {
    const f = add("pending", s(r.what), r);
    if (!f) continue;
    const text = byId.get(f.line)!.text;
    // "Troponin 0.61 ng/mL (high)" is a result, whatever the model called it.
    const waiting = /\b(pending|awaiting|in process|not back|to follow|sent|collected|taken|drawn)\b/i.test(text);
    if (notFinal(f, text)) {
      // Not final yet: it stays, until a later line is.
      if (r.resulted === true) saysDone.add(f);
      if (ns(r.result_line)) doneLine.set(f, id(r.result_line));
      continue;
    }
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
    const text = byId.get(here ?? "")?.text ?? "";
    // "Metoprolol was stopped at home 3 days ago" is history, and "no dialysis today" is not a medicine.
    if (/\b(was|were|had been|has been|stopped|stopping)\b[^.;]*\b(at home|before (?:admission|coming in)|(?:\d+|one|two|three|four|five|six|a few|several) (?:days?|weeks?|months?|years?) ago|last (?:week|month|year))\b/i.test(text)) continue;
    // "Off the nicardipine drip since 11:00" is done, unless an order for it is still active.
    if (action === "stop" && text.split(/[.;,]/).some((c) => /\boff\b.*\bsince\b/i.test(c) && medicinesIn(c.split(/\boff\b/i)[1].split(/\bsince\b/i)[0]).includes(name) && !/\b(stop|hold|keep|stay|discontinue|(?:do not|don't|dont|never|not to) (?:re)?(?:start|sume|give|begin)\w*|because|bleed\w*)\b/i.test(text)) && !chart.some((l) => l.order && medicinesIn(l.text).includes(name))) continue;
    if (!medicinesIn(name).length && unnamedCare(name, "").length) continue;
    const VERB = { hold: /\b(hold|skip)\b/i, stop: /\b(stop|discontinue)\b/i, start: /\b(start|restart|resume|give|add|begin)\b/i, continue: /\b(continue|keep)\b/i, change: /\b(change|switch|increase|decrease|raise|lower)\b/i }[action];
    if (facts.some((f) => f.kind === "plan" && f.line === here && VERB.test(f.then ?? "") && medicinesIn(f.then ?? "").includes(name))) continue;
    const cond = byId.get(here ?? "")?.text.match(/^((?:please )?(?:hold|skip|stop|give|start|restart|continue)\b[^.;]*?),? if ([^.;]+)/i);
    if (cond && medicinesIn(cond[1]).includes(name)) {
      add("plan", `If ${cond[2]}, ${cond[1].charAt(0).toLowerCase()}${cond[1].slice(1)}`, r, { if: cond[2], then: cond[1].charAt(0).toLowerCase() + cond[1].slice(1) });
      continue;
    }
    const detail = ns(r.detail);
    // What this line says about this order alone: "restart it tomorrow" in "hold it tonight and restart it tomorrow".
    const said = `${clauseOf(byId.get(here ?? "")?.text ?? "", action, VERB)} ${detail ?? ""}`;
    const stopping = action === "hold" || action === "stop";
    // "Do not restart warfarin yet" is no restart: the hold stays.
    if (!stopping && medicinesIn(text.match(/\b(?:do not|don't|dont|not|never)\s+(?:\w+\s+)?(?:give|start|restart|resume|continue)\b([^.;,]*)/i)?.[1] ?? "").includes(name)) continue;
    // "Restart at 08:00", written at 17:30.
    const early = !stopping && action !== "continue" && timesIn(`${detail ?? ""} ${said}`).some((x) => (minutes(x) ?? 0) < Math.min(at(here), minutes(handoffAt) ?? 0)) && !DONE.test(said);
    const nextDay = early || /\b(tomorrow|in the morning|next (day|morning|week)|day after|after (the|his|her|their) (procedure|surgery|operation|cath\w*|scan|endoscopy))\b/i.test(said);
    // "Restart on Thursday", "in 48 hours", "once creatinine is back to normal": not now, and the list says when.
    const wait = action === "continue" ? undefined : said.replace(/\bsince \w+/gi, " ").match(LATER_ON)?.[0].trim();
    // "Hold it until after the procedure tomorrow" holds from now; "hold metformin tomorrow morning" does not.
    const later = stopping
      ? (nextDay || Boolean(wait)) && !/\b(until|till|tonight|today|now|from tonight|before|after|for|pending|unless|provided|soon)\b/i.test(said)
      : nextDay || Boolean(wait) || (action !== "continue" && /\btonight\b/i.test(said));
    const time = timesIn(detail ?? "")[0] ?? (action === "start" || action === "change" ? timesIn(said)[0] : undefined);
    const ahead = time !== undefined && (minutes(time) ?? 0) >= (minutes(handoffAt) ?? 0);
    const due = stopping || ahead || (later && nextDay) ? time : undefined;
    // "No sedatives" is something to avoid, not something to stop.
    const avoid = (action === "stop" || action === "hold") && !medicinesIn(name).length && /^(no|avoid)\b/i.test(byId.get(here ?? "")?.text ?? "");
    const start = later && wait && !LATER_ON.test(detail ?? "") ? wait : undefined;
    add("medicine", `${avoid ? "avoid" : action} ${name}${detail ? `, ${detail}` : ""}${start ? `, ${start}` : ""}`, r, { action, due, dueDay: later && nextDay ? "tomorrow" : due ? "today" : undefined, later: later || (!stopping && ahead) || undefined });
  }
  for (const r of rows(raw, "diet")) {
    const f = add("diet", s(r.what), r, { action: r.npo === true ? "hold" : "continue", later: r.later === true || undefined });
    if (!f?.later) continue;
    // The chart's own time: midnight only when it says midnight, blank when it gives none.
    const words = `${f.text} . ${f.quote ?? ""} . ${byId.get(f.line)!.text}`;
    f.due = timesIn(words.match(/\b(?:after|from|at|starting|beginning|since|past)\s+(?:about\s+)?(?:midnight|noon|\d[^\s,;]*(?:\s*[ap]\.?m\.?)?)/i)?.[0] ?? "")[0];
    if (f.due) f.dueDay = (minutes(f.due) ?? 0) < Math.min(720, minutes(handoffAt) ?? 0) ? "tomorrow" : "today";
    else if (/\b(tomorrow|in the morning)\b/i.test(words)) f.dueDay = "tomorrow";
  }
  for (const r of rows(raw, "allergies")) {
    const name = s(r.name).charAt(0).toUpperCase() + s(r.name).slice(1);
    const f = add("allergy", ns(r.reaction) ? `${name} (${s(r.reaction)})` : name, r);
    if (f && /^(none|no known)/i.test(name)) f.found ||= /\b(nkda|nka|no known|none)\b/i.test(byId.get(f.line)!.text);
  }
  const newestOf = (list: Fact[]) => [...list].sort((a, b) => at(b.line) - at(a.line) || Number(b.line.slice(1)) - Number(a.line.slice(1)))[0];
  for (const r of rows(raw, "code_status")) {
    const status = s(r.status) as CodeStatus;
    const p = place(r);
    if (!CODES.includes(status) || !p) continue;
    // Read the line again in plain code. When it plainly says something else ("no breathing tube or CPR" read as DNI), the line wins, and it is flagged.
    const line = byId.get(p.line)!;
    const own = plainCode(line.text);
    const code = own && status !== "limited" && own !== status ? own : status;
    add("code", CODE_LABELS[code], r, { code });
    if (code !== status && !excluded.has(line.id)) flag("code_status", `${line.id} was first read as ${CODE_LABELS[status]}, but its words say ${CODE_LABELS[code]}: "${line.text}" Check the code status with the team before you sign.`, [line.id]);
  }
  // A newer line that plainly gives a code status, and that Text to JSON skipped, counts too. It is always flagged.
  // Anything less plain ("no CPR given by bystanders") never replaces what was read: see unreadFlags.
  for (const l of chart) {
    if (l.heading || l.copiedFrom || excluded.has(l.id) || facts.some((f) => f.kind === "code" && f.line === l.id)) continue;
    const own = plainCode(l.text);
    if (!own) continue;
    const read = facts.filter((f) => f.kind === "code" && !excluded.has(f.line));
    if (read.some((f) => at(f.line) >= at(l.id)) || (read.length && newestOf(read).code === own)) continue;
    add("code", CODE_LABELS[own], { line: l.id, quote: l.text }, { code: own });
    flag("code_status", `Text to JSON did not read ${l.id} as a code status, but its words say ${CODE_LABELS[own]}: "${l.text}" Check the code status with the team before you sign.`, [l.id]);
  }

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
  const newest = newestOf;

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
  const dietNow = live("diet").filter((f) => !f.later);
  const diet = newest(dietNow);
  for (const f of dietNow) {
    if (f !== diet) close(f, "superseded", diet.line);
  }
  // "NPO for endoscopy this morning" read as a task as well: it ends when the diet entry does, or when a newer one lets the patient eat.
  for (const t of live("task")) {
    if (!/^(?:keep |patient |remain |stay )*(?:npo|nothing by mouth|nil by mouth)\b/i.test(t.text) || t.due || t.dueDay || /\b(after|midnight|tonight|tomorrow)\b/i.test(`${t.text} ${t.quote ?? ""}`)) continue;
    const old = facts.find((f) => f.kind === "diet" && f.line === t.line && f.state === "superseded");
    if (old?.by) close(t, "superseded", old.by);
    else if (diet && diet.action === "continue" && at(diet.line) > at(t.line)) close(t, "superseded", diet.line);
  }
  // Two later changes of the same kind ("NPO after midnight", "NPO after 20:00"): the newest wins, and a different time is flagged.
  for (const stop of [true, false]) {
    const later = live("diet").filter((f) => f.later && (f.action === "hold") === stop);
    const last = newest(later);
    // Said twice with the same time: the first wording is usually the fuller one.
    const win = later.find((f) => f.due === last?.due) ?? last;
    for (const f of later) {
      if (f === win) continue;
      if (f.due === win.due) win.also.push(f.line);
      else if (f.due && win.due) flag("medicine", `Two times for the diet change: "${f.text}" (${f.line}) and "${win.text}" (${win.line}). The handoff uses the newest one. Check it.`, [win.line, f.line]);
      else win.due ??= f.due;
      close(f, "superseded", win.line);
    }
  }

  // "Start heparin at 21:00" read both as a task and as a medicine is one thing: the task carries it.
  for (const m of live("medicine").filter((f) => f.later && f.action !== "hold" && f.action !== "stop")) {
    const names = medicinesIn(m.text);
    const t = live("task").find((x) => x.line === m.line && medicinesIn(x.text).some((n) => names.includes(n)));
    if (!t) continue;
    t.due ??= m.due;
    t.dueDay ??= m.dueDay;
    facts.splice(facts.indexOf(m), 1);
  }

  // ---------- Medicines: per medicine, the newest entry wins; a hold against a continue or an active order is flagged ----------
  for (const name of new Set(live("medicine").map((f) => medicinesIn(f.text)[0] ?? f.text))) {
    const all = live("medicine").filter((f) => (medicinesIn(f.text)[0] ?? f.text) === name);
    const stops = (f: Fact) => f.action === "hold" || f.action === "stop";
    // "Restart it tomorrow" does not end tonight's hold: both stay. The newest of each later change is kept.
    for (const stop of [true, false]) {
      const ahead = all.filter((f) => f.later && stops(f) === stop);
      for (const f of ahead) if (f !== newest(ahead) && (f.due ?? "") === (newest(ahead).due ?? "") && f.dueDay === newest(ahead).dueDay) close(f, "superseded", newest(ahead).line);
    }
    const list = all.filter((f) => !f.later);
    const win = newest(list);
    if (!win) continue;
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
        `${cap(name)}: the newest entry (${when(win.line) ?? win.line}) says ${win.action}${differ.length ? `, and an earlier one (${when(differ[0].line) ?? differ[0].line}) says ${differ[0].action}` : ""}.${order ? " The order is still active: change it before you leave." : ""} ${stops(win) ? `The handoff says ${win.action}.` : "The handoff leaves the old entry out."}`,
        [win.line, ...differ.map((f) => f.line), ...(order ? [order.id] : [])],
      );
    }
  }

  // ---------- Tasks and pending results: drop the ones a later line closed ----------
  const handoff = minutes(handoffAt) ?? 0;
  const unsure: Array<{ f: Fact; from?: string }> = [];
  // "Furosemide now, and again tonight": the second round is its own task. One done line closes one round.
  const tasks = live("task");
  // Only the task's own part of the line: in "40 mEq now, then recheck potassium", the recheck is another task.
  const own = (f: Fact) => {
    const parts = byId.get(f.line)!.text.split(/[,;]|\band\b|\bthen\b/i);
    const best = parts.map((p) => shared(p, f.text).length + (sameTask(p, f.text) ? 10 : 0));
    const i = best.indexOf(Math.max(...best));
    const next = parts.slice(i + 1).findIndex((p) => keyWords(p).size > 0);
    return `${f.text} ${parts.slice(i, next < 0 ? undefined : i + 1 + next).join(" ")}`;
  };
  /** "Repeat CBC tonight" has no time, and is still not the CBC of tomorrow at 06:00. */
  const dayOf = (f: Fact) => f.dueDay ?? (today.has(f) || TONIGHT.test(`${own(f)} ${f.quote ?? ""}`) ? "today" : /\b(?:tomorrow|morning|daily)\b/i.test(own(f)) ? "tomorrow" : "open");
  // "Lactate now" is not the lactate at 22:00.
  const soon = (f: Fact) => /\b(?:now|stat|immediately|right away|after the)\b/i.test(own(f));
  // A task with no day never disappears into one for tomorrow: "repeat CBC after the transfusion" is not the 06:00 one.
  // A visit is one visit: "speech therapy should look at him" is the evaluation ordered for tomorrow.
  const otherDay = (a: Fact, b: Fact) => dayOf(a) !== dayOf(b) && (a.kind === "task" || b.kind === "task") && [dayOf(a), dayOf(b)].includes("tomorrow") && !([a, b].every((f) => VISIT.test(f.text) || /\b(?:therapy|look at)\b/i.test(f.text)) && [dayOf(a), dayOf(b)].includes("open") && !soon(a) && !soon(b));
  const otherRound = (a: Fact, b: Fact) => otherDay(a, b) || (a.due !== b.due && soon(a) !== soon(b));
  /** The task's part of the line and what follows about the same task: "now, then 40 mg more at 21:00", not "now, and recheck lactate at 20:00". */
  const ownRounds = (f: Fact) => {
    const parts = byId.get(f.line)!.text.split(/[,;.]|\band\b|\bthen\b/i);
    const i = parts.findIndex((p) => sameTask(p, f.text) || shared(p, f.text).length > 0);
    const mine = keyWords(f.text);
    const rest = parts.slice(i + 1);
    const others = (p: string) => CALLS.test(p) || [...keyWords(p.replace(/\bif\b.*$/i, " ").replace(/\b(?:bedtime|bed|hours?|later|evening|night|morning|midnight|once|twice|more|another|second|doses?|again|repeat|needed)\b/gi, " "))].some((w) => !mine.has(w));
    const other = rest.findIndex(others);
    if (i < 0) return byId.get(f.line)!.text;
    // "Furosemide now, watch urine output, second dose at 22:00": a dose comes back after something else.
    const back = other < 0 || !(taskKind(f.text) === "give" || (taskKind(f.text) === "other" && medicinesIn(f.text).length)) ? [] : rest.slice(other + 1).filter((p) => /\b(?:repeat|again|second|another|more)\b/i.test(p) && !others(p));
    return [...parts.slice(i, other < 0 ? undefined : i + 1 + other), ...back].join(" , ");
  };
  const round = new Map<Fact, { again: boolean; tonight: boolean; second: boolean }>();
  // "Now, repeat in 8 hours" or "twice today" read as one task: one done line does not settle it.
  const two = new Set<Fact>();
  for (const f of tasks) {
    const twins = tasks.filter((x) => x.line === f.line && sameTask(x.text, f.text));
    const named = twins.filter((x) => AGAIN.test(x.text) || TONIGHT.test(x.text));
    // Two of the same from one line: the words may sit in the task itself, or the second one is the later round.
    const words = twins.length > 1 ? (named.length ? f.text : f === twins[0] ? "" : byId.get(f.line)!.text) : own(f);
    round.set(f, { again: AGAIN.test(words), tonight: TONIGHT.test(words), second: SECOND.test(words) });
    const line = ownRounds(f);
    if (twins.length === 1 && (TWICE.test(line) || (taskKind(f.text) === "give" && /\b(?:x ?2|twice)\b(?! (?:daily|a day))/i.test(line))) && !tasks.some((x) => x !== f && x.line === f.line && sameThing(x.text, f.text))) two.add(f);
  }
  const isRound = (f: Fact) => Boolean(round.get(f)?.again || round.get(f)?.tonight);
  for (const f of [...tasks.filter((x) => !isRound(x)), ...tasks.filter(isRound), ...live("pending")]) {
    if (!saysDone.has(f) && !doneLine.has(f)) continue;
    const closing = byId.get(doneLine.get(f) ?? f.line);
    // "Repeat lactate in 4 hours", written at 14:00, is for 18:00.
    const wait = own(f).match(/\bin (\d+|two|three|four|six|eight|twelve) hours?\b/i)?.[1].toLowerCase();
    const due = dueMinutes(f) ?? (wait ? at(f.line) + 60 * ({ two: 2, three: 3, four: 4, six: 6, eight: 8, twelve: 12 }[wait] ?? Number(wait)) : undefined);
    const sameLine = closing?.id === f.line;
    // A panel is back with one of its values, drawn at that time or later. A fingerstick or a urine value is another test.
    const drawn = minutes(timesIn(byId.get(f.line)!.text)[0]) ?? at(f.line) - 60;
    const panel = Boolean(closing && f.kind === "pending" && !closing.note && !closing.order && at(closing.id) >= drawn && !/\b(urine|finger ?stick|poc|point of care|csf|pleural)\b/i.test(closing.text) && resultOfPanel(closing.text, f.text));
    const names = closing ? (shared(f.text, `${closing.note ?? ""} ${closing.text}`).length > 0 && covers(closing.text, f.text)) || panel : false;
    const laterLine = closing && !sameLine && at(closing.id) >= at(f.line) - (f.kind === "pending" ? 60 : 0) && !excluded.has(closing.id);
    // The line must say it happened ("Chest X-ray done at 11:20") or give the result, and not say the opposite.
    const says = closing ? reportsDone(f, closing) && !visitAhead(f, closing.text) && !(f.kind === "pending" || /^(?:follow|chase)/i.test(f.text) ? interim(f, closing.text) : notFinal(f, closing.text)) : false;
    // Done hours before it is due is another round of the same test, not this one.
    const said = wait && closing && timesIn(closing.text).length === 1 ? minutes(timesIn(closing.text)[0]) : undefined;
    const gap = due !== undefined && closing ? due - (said ?? at(closing.id)) : 0;
    const first = closing && isRound(f) ? facts.find((d) => d !== f && d.kind === "task" && d.state === "done" && d.by === closing.id && !(f.due && d.due === f.due) && sameTask(d.text, f.text)) : undefined;
    // "Tonight" is not the round drawn at midday.
    const before = closing && due === undefined && round.get(f)?.tonight ? handoff - at(closing.id) > 120 : false;
    const early = Boolean(first) || before || two.has(f) || (due !== undefined && (gap > 90 || due > handoff));
    // Text to JSON named the line but left "done" off: "Renal ultrasound done at 15:30" settles it, anything less is a flag.
    const named = !saysDone.has(f) && f.kind === "task" && names && says && laterLine;
    const plainly = named && !isRound(f) && closing!.text.split(/[,;]/).some((c) => covers(c, f.text) && sameTask(c, f.text) && /\b(?:done|given|drawn|completed|taken)\b/i.test(c) && !NOT_DONE.test(c));
    if ((saysDone.has(f) || plainly) && names && says && !early && (sameLine || laterLine)) close(f, "done", closing!.id);
    else if (named && !early) unsure.push({ f, from: closing!.id });
    // A call or a dose reported early ("called him at 18:35", due by 21:00) may be this one: ask. A lab hours early is not.
    else if (saysDone.has(f) && names && (!early || first || before || two.has(f) || (says && (gap <= 90 || taskKind(f.text) === "call" || taskKind(f.text) === "give")))) unsure.push({ f, from: closing?.id });
    else if (saysDone.has(f) && !early) unsure.push({ f, from: closing?.id });
  }
  // A task a done line reports also closes the order for it. Never a later round: "repeat tonight" stays.
  for (const f of live("task")) {
    if (isRound(f)) continue;
    // Two from one line are two things, unless they are word for word the same.
    const done = facts.find((d) => d.kind === "task" && d.state === "done" && (d.line !== f.line || d.text === f.text) && sameTask(d.text, f.text) && d.due === f.due && at(d.by) >= at(f.line));
    if (done?.by) close(f, "done", done.by);
  }

  // "Pharmacy to switch azithromycin to doxycycline" was done, so "stop azithromycin" from that line was too.
  for (const m of live("medicine")) {
    const t = facts.find((x) => x.kind === "task" && x.state === "done" && x.by && x.line === m.line && medicinesIn(x.text).some((n) => medicinesIn(m.text).includes(n)));
    if (t?.by) close(m, "done", t.by);
  }

  // A stopped medicine the patient is allergic to, with no order left for it, is settled: the allergy line carries it.
  for (const m of live("medicine").filter((x) => x.action === "stop" || x.action === "hold")) {
    // "Stop azithromycin, pharmacy to switch to doxycycline": the one stopped, not the one that replaces it.
    const names = medicinesIn(m.text.split(/[,;]/)[0]);
    const allergy = live("allergy").find((a) => medicinesIn(a.text).some((n) => names.includes(n)));
    const ordered = chart.some((l) => l.order && !excluded.has(l.id) && medicinesIn(l.text).some((n) => names.includes(n)));
    if (allergy && !ordered) close(m, "superseded", allergy.line);
  }
  // "Cardiology to see today" is done once there is a later cardiology note.
  for (const t of live("task")) {
    if (!/\b(see|consult|evaluate|evaluation)\b/i.test(`${t.text} ${t.quote ?? ""}`)) continue;
    // "To see again tomorrow" is the next visit, not the one already written.
    if (t.dueDay === "tomorrow" || /\b(again|tomorrow|in the morning)\b/i.test(`${t.text} ${byId.get(t.line)!.text}`)) continue;
    const note = chart.find((l) => {
      if (l.heading || !l.note || at(l.id) <= at(t.line) || excluded.has(l.id) || apart(t.text, l.note)) return false;
      if (!shared(t.text, l.note.replace(/\b(progress|nursing|note|consult|therapy)\b/gi, "")).length) return false;
      // "Busy in the OR, will evaluate tonight": they wrote, and have not come yet.
      return !chart.some((x) => x.note === l.note && x.time === l.time && visitAhead(t, x.text));
    });
    if (note) close(t, "done", note.id);
  }

  // ---------- The same thing written twice ----------
  mergeSame(live("task"), (a, b) => sameTask(a.text, b.text) && (a.due === b.due || !a.due || !b.due) && !otherRound(a, b) && (a.due !== undefined || b.due !== undefined || round.get(a)?.second === round.get(b)?.second), at);
  // "Magnesium at 21:00" is in "recheck potassium and magnesium" at 21:00.
  const test = (f: Fact) => f.due && !["give", "call"].includes(taskKind(f.text));
  for (const t of live("task").filter(test)) {
    const all = live("task").find((x) => x !== t && test(x) && x.due === t.due && x.dueDay === t.dueDay && covers(x.text, t.text) && [...keyWords(t.text)].every((w) => keyWords(x.text).has(w)));
    if (!all) continue;
    all.also.push(t.line);
    close(t, "superseded", all.line);
  }
  // An undated "recheck potassium tonight" is the panel at 22:00.
  for (const t of live("task")) {
    const panel = !t.due && live("task").find((x) => x !== t && x.due && !otherRound(t, x) && coveredByPanel(t.text, x.text));
    if (!panel) continue;
    panel.also.push(t.line);
    close(t, "superseded", panel.line);
  }
  mergeSame(live("pending"), (a, b) => sameThing(a.text, b.text) && mayMerge(a.text, b.text), at);
  // "Blood cultures x2 and urine culture" next to both of them, one by one.
  for (const kind of ["task", "pending"] as const) {
    for (const t of live(kind)) {
      if (kind === "task" && taskKind(t.text) === "give") continue;
      // "Blood culture" is one word to the matcher; here it is two.
      const all = (x: Fact) => [...keyWords(x.text)].flatMap((w) => w.match(/^(blood|urine|sputum)(cultur)/)?.slice(1) ?? w.replace(/^culture?s?$/, "cultur"));
      const parts = [...live(kind), ...(kind === "task" ? live("pending") : [])].filter((x) => x !== t && x.due === t.due && !otherRound(x, t) && !isRound(x) && !isRound(t) && covers(t.text, x.text) && all(x).every((w) => all(t).includes(w)) && (x.kind === kind || at(x.line) >= at(t.line) || /^(?:follow|chase)/i.test(t.text)));
      const words = new Set(parts.flatMap(all));
      if (parts.length < 2 || !all(t).every((w) => words.has(w)) || !parts.some((x) => parts.some((y) => y !== x && apart(x.text, y.text)))) continue;
      for (const x of parts) if (x.line !== t.line) x.also.push(t.line);
      close(t, "superseded", parts[0].line);
    }
  }
  mergeSame(live("plan"), (a, b) => [[a.if, b.if], [a.then, b.then]].every(([x, y]) => sameThing(x ?? "", y ?? "") && mayMerge(x ?? "", y ?? "")) && sameFigures(a.if ?? "", b.if ?? "") && sameFigures(a.then ?? "", b.then ?? ""), at);
  mergeSame(live("problem"), (a, b) => sameThing(a.text, b.text) && !apart(a.text, b.text), at);
  mergeSame(live("allergy"), (a, b) => sameThing(a.text, b.text), at);
  // "Send a urine sample" and "urinalysis: pending" are one thing to follow.
  for (const p of live("pending")) {
    const t = live("task").find((x) => !x.due && !isRound(x) && sameTask(x.text, p.text) && at(x.line) <= at(p.line));
    if (t) {
      if (t.line !== p.line) p.also.push(t.line);
      close(t, "superseded", p.line);
    }
  }
  // "NPO after midnight" and "hold apixaban" are already facts of their own kind.
  for (const t of live("task")) {
    const twin = [...live("diet").filter((d) => d.later), ...live("medicine").filter((m) => m.action === "hold" || m.action === "stop")].find((x) =>
      x.kind === "diet" ? x.action === "hold" && /\b(npo|nothing by mouth|nil by mouth)\b/i.test(t.text) && (!t.due || !x.due || t.due === x.due) : /\b(hold|stop)\b/i.test(t.text) && medicinesIn(t.text).some((m) => medicinesIn(x.text).includes(m)),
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
    if (CANCELLED.test(own(f))) flag("done_unsure", `"${f.text}" may be cancelled (${f.line}). It stays on the list until you check.`, [f.line]);
    const due = dueMinutes(f);
    if (due !== undefined && due < handoff) flag("overdue", `"${f.text}" was due at ${f.due} and no line says it was done.`, [f.line]);
  }

  // The same medicine at the same time in two amounts: both stay, and someone has to say which.
  for (const [i, a] of live("task").entries()) {
    const b = live("task").slice(i + 1).find((x) => a.due && x.due === a.due && x.dueDay === a.dueDay && dosesIn(a.text).length && dosesIn(x.text).length && dosesIn(a.text).join() !== dosesIn(x.text).join() && medicinesIn(a.text).some((m) => medicinesIn(x.text).includes(m)));
    if (b) flag("medicine", `Two amounts at ${a.due}: "${a.text}" (${a.line}) and "${b.text}" (${b.line}). Check which one holds.`, [a.line, b.line]);
  }

  // ---------- Copied-forward lines that no longer hold ----------
  for (const l of chart) {
    if (!l.copiedFrom || flags.some((x) => x.kind === "code_status" && x.lines.includes(l.id))) continue;
    // Replaced by a newer entry that says something else, not merged into one that says the same.
    const read = facts.find((f) => f.line === l.id && f.kind !== "code" && f.by && f.by !== l.copiedFrom && at(f.by) > at(l.id) && (f.state === "done" || (f.state === "superseded" && !facts.some((k) => k.line === f.by && k.also.includes(l.id)))));
    // Text to JSON sometimes skips the copied line. An old NPO in it is still found through the diet entry it repeats.
    const origin = at(l.copiedFrom);
    const stale = read ?? (facts.some((f) => f.line === l.id) ? undefined : facts.find((f) => f.kind === "diet" && f.action === "hold" && f.state === "superseded" && f.by && /\b(?:npo|nothing by mouth)\b/i.test(l.text) && at(f.by) > origin && facts.some((k) => k.kind === "diet" && k.line === f.by && k.action === "continue" && k.state === "open")));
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
  const known = new Set(facts.filter((f) => f.kind === "medicine" && (f.action === "hold" || f.action === "stop") && !f.later).flatMap((f) => medicinesIn(f.text)));
  const handoff = minutes(handoffAt) ?? 0;
  const has = (kind: FactKind, line: string) => facts.some((f) => f.kind === kind && (f.line === line || f.also.includes(line)));
  const code = facts.find((f) => f.kind === "code" && f.state === "open")?.code;
  const told = new Set<string>();
  const tell = (l: ChartLine, why: string) => {
    told.add(l.id);
    flags.push({ id: `W${flags.length + 1}`, kind: "unread", text: `"${l.text.replace(/[.\s]+$/, "")}" ${why}`, lines: [l.id] });
  };
  // A line that plainly holds a code status, an allergy, an if/then plan or a pending result, and was not read as one.
  for (const l of chart) {
    if (l.heading || excluded.has(l.id) || l.copiedFrom) continue;
    const named = codesIn(l.text).filter((c) => c !== code);
    if (named.length && !has("code", l.id) && !has("plan", l.id)) tell(l, "names a code status the app did not use. Check the code status before you sign.");
    else if (!named.length && !has("code", l.id) && /\bno code\b(?! (?:status|blue))/i.test(l.text)) tell(l, "may be a code status. The app did not use it. Check the code status before you sign.");
    else if (!named.length && !has("code", l.id) && /\b(?:dnr|dni|comfort care)\b/i.test(l.text) && /\b(?:revok\w*|rescind\w*|reversed?|suspend\w*|on hold|declin\w*|refus\w*|remov\w*|cancel\w*|lifted|no longer)\b/i.test(l.text)) tell(l, "is about the code status, and the app did not use it. Check the code status before you sign.");
    else if ((/allerg/i.test(l.section) || /\ballerg(y|ic) to\b|\b(?!no\b|known\b|drug\b|seasonal\b|any\b)\w+ allergy\b|\ballergic reaction\b|\bcaused? (?:\w+ )?(?:anaphylaxis|hives|rash|angioedema|swelling)\b/i.test(l.text)) && !has("allergy", l.id) && !facts.some((f) => f.kind === "allergy" && (shared(f.text, l.text).length || (/^(none|no known)/i.test(f.text) && /\b(nkda|nka|no known|none)\b/i.test(l.text))))) tell(l, "looks like an allergy the app did not read. Check it: the handoff does not show it.");
    else if (/(^|[.;:,]\s*|\b(?:and|call|page|hold|give)\b[^.;]*\s)if\b|^should \w+[^;,]*,|^for [^;,]*\b(?:below|above|under|over|less than|more than)\b[^;,]*,|^(?:when|once) [^;,]*,\s*(?:stop|give|start|restart|call|page|hold|get|check|switch)\b/i.test(l.text) && !/\b(home|discharge|asked? if|see if|know if|check if|unsure if)\b/i.test(l.text) && !has("plan", l.id)) tell(l, "looks like an if/then plan the app did not read. Add it if it still holds.");
    else if (/\b(pending|awaiting|not back|in process|to follow|outstanding|results? expected)\b/i.test(l.text) && !/\b(nothing|none|no \w+)\b[^.;]*\bpending\b/i.test(l.text) && !has("pending", l.id) && !has("task", l.id) && !cited.includes(l.id) && !facts.some((f) => f.kind === "pending" && shared(f.text, l.text).length)) tell(l, "looks like a pending result the app did not read. Add it if it is not back.");
  }
  // A line with two times ("prednisone at 21:00 and 03:00") where only one was read.
  for (const l of chart) {
    if (l.heading || told.has(l.id) || excluded.has(l.id) || l.copiedFrom || (!l.note && !l.order)) continue;
    const mine = facts.filter((f) => f.line === l.id || f.also.includes(l.id));
    if (!mine.some((f) => f.state === "open" && f.due)) continue;
    const left = timesIn(l.text).filter((x) => ((minutes(x) ?? 0) >= handoff || (minutes(x) ?? 0) < 420) && !mine.some((f) => f.due === x || timesIn(f.text).includes(x)));
    if (left.length) tell(l, `also gives ${left.join(" and ")}, and the list does not. Add it if it still holds.`);
  }
  for (const l of chart) {
    if (told.has(l.id)) continue;
    if (l.heading || used.has(l.id) || excluded.has(l.id) || l.copiedFrom || (!l.note && !l.order)) continue;
    if (/^(no|nothing)\b(?! blood products)/i.test(l.text) || /\b(home|discharge)\b/i.test(l.text)) continue;
    // The order for a medicine a newer line already changed.
    if (l.order && medicinesIn(l.text).some((m) => known.has(m))) continue;
    // "Magnesium and potassium at 21:00" when the list has "recheck potassium", 21:00.
    if (actions.some((a) => a.due && timesIn(l.text).includes(a.due) && shared(a.text, l.text).length)) continue;
    const times = timesIn(l.text).map((x) => minutes(x) ?? 0);
    // Midnight and the early hours are still ahead, unless the line says it happened.
    const future = times.some((x) => x >= handoff || (x < 420 && !DONE.test(l.text)));
    const past = times.length > 0 && !future && !/\btomorrow\b/i.test(l.text);
    if (future || (!past && /\b(tonight|overnight|tomorrow|recheck|follow[- ]?up|awaiting|needs? to|wants? a call|will (see|call|come)|to see)\b/i.test(l.text))) {
      tell(l, "may need something tonight, and nothing in the handoff comes from it. Add it if it does.");
      continue;
    }
    // "Hold apixaban", "NPO", "Transfuse 1 unit", "CT head": an order or an instruction nobody read, with no later line that reports it.
    if (!past && (ORDERS.test(l.text) || (l.order && TESTS.test(l.text))) && !chart.some((x) => !x.heading && !x.order && x.id !== l.id && writtenAt(x, chart) >= writtenAt(l, chart) && shared(l.text, x.text).length && !apart(l.text, x.text) && DONE_OR_RESULT(x))) {
      tell(l, "reads like an order, and nothing in the handoff comes from it. Add it if it still holds.");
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
        (f.kind === "medicine" && (f.action === "hold" || f.action === "stop" || f.later)) ||
        (f.kind === "diet" && (f.later || f.action === "hold")) ||
        (f.kind === "problem" && (f.main || f.trend === "new" || f.trend === "worse"))),
  );
}

const DONE = /\b(done|given|gave|drawn|taken|completed|resulted|finished|called|spoke|told|notified|informed|signed|seen|placed|started|switched|sent|removed|pulled|inserted|administered|infused|hung|transfused|passed|performed|received|cancelled|canceled|rechecked|repeated|updated|shows|showed)\b/i;
const NOT_DONE = /\b(not|never|isn't|wasn't|hasn't|haven't|didn't)\b[^.;,]{0,20}\b(done|given|drawn|taken|completed|called|sent|started|seen|placed|performed|received|back|resulted)\b|\bnot yet\b|\bstill (needs?|waiting|pending|to)\b|\b(pending|awaiting|unable to|refused|missed|held off|to be (done|given|drawn)|needs? to be|will be|scheduled for)\b/i;

const DONE_OR_RESULT = (l: ChartLine) => !NOT_DONE.test(l.text) && (DONE.test(l.text) || (!l.note && numbersIn(l.text).length > 0));
const TESTS = /\b(ct|cat scan|mri|x-?ray|cxr|ultrasound|doppler|echo(?:cardiogram)?|ecg|ekg|cultures?|blood gas|abg|lumbar puncture|endoscopy|cbc|blood count|metabolic panel|bmp|cmp|troponin|lactate|evaluation|consult)\b/i;
const ORDERS = /^(?:please |now |do not |don't )?(?:hold|stop|discontinue|npo|nothing by mouth|transfuse|repeat|recheck|obtain|get|send|call|consult|give|start|restart|resume|begin|remove|page|tell|ask|increase|decrease|change|turn (?:off|on|down|up)|check|draw|collect|wean|needs?|no blood)\b/i;

/** Words of a second round of the same thing, and of a round that is still to come. */
const AGAIN = /\b(again|repeat|recheck|second|third|another|next|after|(?:once|one|\w+) more|in (?:\d+|\w+) hours?)\b/i;
const SECOND = /\b(again|second|third|another|(?:once|one|\w+) more|in (?:\d+|\w+) hours?)\b/i;
const TONIGHT = /\b(tonight|overnight|this evening|in the evening|later|at bedtime|before bed|before midnight)\b/i;
/** One order for two rounds: "now, repeat in 8 hours", "now and at bedtime", "x2, now and this evening". */
const TWICE = /\b(?:now|stat|this morning|today)\b[^.;]*\b(?:and|then|,)?[^.;]*\b(?:again|repeat|another|once more|one more|more at|tonight|overnight|this evening|bedtime|later|in (?:\d+|\w+) hours?|at \d{1,2}:?\d{0,2})\b/i;
const CANCELLED = /\b(?:cancell?ed|called off|no longer needed)\b/i;
/** When a later start or stop begins: "on Thursday", "in 48 hours", "once creatinine is back to normal". */
const LATER_ON = /\b(?:(?:on |by |this |next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day\b(?: morning| evening)?|(?:on|by|this|next) (?:mon|tues?|wed|thurs?|fri|sat|sun)\b\.?|\b(?:tues|thurs?)\b\.?|(?:in|after) (?:about )?(?:\d+|one|two|three|a few)(?:\s*(?:-|to)\s*\d+)? (?:hours?|days?|weeks?)\b|(?:on )?(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.? \d{1,2}\b|(?:on )?\d{1,2}\/\d{1,2}\b(?!\s*mm)|next week\b|soon\b|(?:at|on|after) discharge\b|as (?:an )?outpatient\b|(?:\d+ hours? )?after (?:the |his |her |their )?(?!each\b|every\b|meals?\b|food\b)[a-z]+\b|postoperative day \d+|(?:provided|pending|unless|only if|if)\b[^.;,]+|(?:when|once|as soon as)\b(?! (?:daily|a day|needed|necessary|nightly))[^.;,]+)/i;

/** "No growth to date", "gram stain: cocci": a culture line that says it is not final yet. */
const notFinal = (f: Fact, text: string) => CULTURE.test(f.text) && !FINAL.test(text) && (/\b(?:to date|ngtd|prelim\w*|so far|at \d+ (?:hours?|hrs?|h)|to follow|final pending|gram[- ](?:positive|negative))\b/i.test(text) || (/\bgram stain\b/i.test(text) && !/\bgram stain\b/i.test(f.text)) || /\bno growth\b/i.test(text));
/** A pending culture is back only when a line says final, 5 days or what the organism is sensitive to, or a urine or swab is negative. "Gram-negative rods" is the start. */
const interim = (f: Fact, text: string) => CULTURE.test(f.text) && !FINAL.test(text) && !(!/\bblood\b/i.test(f.text) && /(?<!gram[- ])\bnegative\b/i.test(text) && !notFinal(f, text));
const CULTURE = /\b(?:cultures?|b?cx)\b/i;
// "Final report to follow" and "incubating 5 days" are not final: the words for not yet win.
const FINAL = /^(?!.*\b(?:to date|ngtd|prelim\w*|so far|to follow|not (?:yet )?final|pending|day \d of|held|incubat\w*|at \d+ (?:hours?|hrs?|h))\b).*(?:\bfinal(?:ized)?\b(?! (?:pending|to follow|result pending))|\b(?:5|five) days\b|\b(?:sensitive|susceptible|resistant) to\b)/i;

const VISIT = /\b(see|consult|evaluate|evaluation|assess|review)\b/i;
/** "They will come tonight", "will evaluate after the OR": the visit is still ahead. */
function visitAhead(f: Fact, text: string): boolean {
  if (!VISIT.test(`${f.text} ${f.quote ?? ""}`)) return false;
  return /\b(?:will|to|plans? to|going to|can)\s+(?:\w+\s+)?(?:come|see|evaluate|assess|stop by|review|be (?:there|by|up))\b(?![^.;]*\b(?:again|clinic|follow|outpatient)\b)|\b(?:coming|on (?:his|her|their|the) way)\b|\bnot (?:yet |been )?seen\b|\bshould be (?:here|by|there|up|down)\b|\buntil (?:they|he|she|\w+) sees?\b|\b(?:note|exam|recommendations|recs|consult) (?:to follow|pending|tonight|later)\b/i.test(text);
}

/** A line says this task was done, or gives its result. Giving potassium does not check its level, and a level does not give the dose. */
function reportsDone(f: Fact, l: ChartLine): boolean {
  if (NOT_DONE.test(l.text)) return false;
  const kind = taskKind(f.text);
  const gave = /\b(given|gave|administered|infused|hung|transfused|received|started|taken|finished|completed?|done)\b/i.test(l.text);
  if (kind === "give") {
    const [want, got] = [dosesIn(f.text), dosesIn(l.text)];
    return gave && (!want.length || !got.length || want.some((d) => got.includes(d)));
  }
  if (kind === "call") return /\b(called|spoke|told|notified|informed|updated|paged|aware|talked|reached|done)\b/i.test(l.text);
  if (kind === "check" && dosesIn(l.text).length && gave && !/\b(level|recheck\w*|repeat\w*|result\w*)\b/i.test(l.text)) return false;
  // "Nephrology called back" is not a visit. Someone has to have come.
  if (kind === "other" && VISIT.test(`${f.text} ${f.quote ?? ""}`)) return /\b(seen|saw|examined|evaluated|assessed|reviewed|came|visited|at (?:the )?bedside|done|completed|cleared)\b/i.test(l.text) && !/\b(?:by|over the|on the) (?:phone|telephone)\b|\breviewed (?:the )?(?:chart|labs?|images?|scans?)\b|\b(?:consult|request|page|order|referral)\b[^.;]{0,12}\b(?:placed|sent|done)\b/i.test(l.text);
  // A lab or imaging line with a value or a finding is the result itself.
  return DONE.test(l.text) || (!l.note && !l.order) || numbersIn(l.text).length > 0 || /\b(negative|positive|normal|no acute|unremarkable|clear)\b/i.test(l.text);
}

/** The part of a line that belongs to one order: from its verb to the next order's verb. */
function clauseOf(text: string, action: string, own: RegExp): string {
  const m = text.match(own);
  if (!m) return text;
  const rest = text.slice(m.index! + m[0].length);
  const NEXT: Record<string, RegExp> = {
    hold: /\b(restart|resume|start|give|continue)\b/i,
    stop: /\b(restart|resume|start|give|continue|switch)\b/i,
    start: /\b(hold|stop|discontinue)\b/i,
    continue: /\b(hold|stop|discontinue|start)\b/i,
  };
  const next = NEXT[action] ? rest.search(NEXT[action]) : -1;
  return m[0] + (next > 0 ? rest.slice(0, next) : rest);
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
export const clock = (min: number) => `${pad(Math.floor((((min % 1440) + 1440) % 1440) / 60))}:${pad(((min % 60) + 60) % 60)}`;
