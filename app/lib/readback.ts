/**
 * Step 6, the last S in I-PASS: synthesis by the receiver. The night clinician says the handoff back in their own
 * words and plain code checks which key points they said: the severity, the code status, each allergy, each action
 * with its time, and each if/then plan. A point they did not say is highlighted; they say it, or tick that they
 * have it, before they can accept. No model. Browser-safe, so the list updates while they type.
 */
import { dueLabel, planLabel } from "./format";
import { SEVERITY_LABELS } from "./labels";
import { sentences } from "./parse";
import { limitsIn, numbersIn, shared, timesIn } from "./terms";
import type { Fact, KeyPoint, Signed } from "./types";

const CODE_SAID: Record<string, RegExp> = {
  full_code: /\bfull code\b/i,
  dnr: /\b(dnr|do not resuscitate|no cpr)\b/i,
  dni: /\b(dni|do not intubate|no breathing tube)\b/i,
  dnr_dni: /\bdnr\s*(\/|and|,)?\s*dni\b|\b(no cpr|do not resuscitate)\b.*\b(no breathing tube|no tube|do not intubate)\b/i,
  comfort_care: /\bcomfort (care|measures)\b/i,
  limited: /\blimited\b/i,
};
const NOT_SAID = /\b(not|isn't|no longer)\s+(a\s+)?$/i;

export function keyPoints(signed: Signed, code: Fact | undefined, allergies: Fact[]): KeyPoint[] {
  const out: KeyPoint[] = [{ id: "severity", label: SEVERITY_LABELS[signed.severity], kind: "severity", said: false }];
  if (code) out.push({ id: "code", label: code.text, kind: "code", said: false });
  allergies.filter((a) => !/^(none|no known)/i.test(a.text)).forEach((a, i) => out.push({ id: `allergy-${i}`, label: `Allergy: ${a.text}`, kind: "allergy", said: false }));
  signed.actions.forEach((a, i) => out.push({ id: `task-${i}`, label: `${a.text}${a.due || a.dueDay === "tomorrow" ? ` (${dueLabel(a).toLowerCase()})` : ""}`, kind: "task", said: false }));
  signed.watch.forEach((w, i) => {
    out.push({ id: `plan-${i}`, label: `${planLabel(w)}: ${w.then}`, kind: "plan", said: false });
  });
  return out;
}

export function checkReadback(text: string, signed: Signed, code: Fact | undefined, allergies: Fact[]): KeyPoint[] {
  const parts = text.split("\n").flatMap((p) => sentences(p));
  const known = allergies.filter((a) => !/^(none|no known)/i.test(a.text));
  return keyPoints(signed, code, allergies).map((k) => {
    let said = false;
    if (k.kind === "severity") {
      const re = new RegExp(`\\b${signed.severity}\\b`, "i");
      const m = text.match(re);
      said = Boolean(m) && !NOT_SAID.test(text.slice(0, m!.index));
    } else if (k.kind === "code") {
      const m = code?.code ? text.match(CODE_SAID[code.code]) : null;
      said = Boolean(m) && !NOT_SAID.test(text.slice(0, m!.index));
      // "DNR" alone is not DNR/DNI, and "DNR/DNI" is more than DNR.
      if (said && (code!.code === "dnr" || code!.code === "dni") && CODE_SAID.dnr_dni.test(text)) said = false;
    } else if (k.kind === "allergy") {
      const a = known[Number(k.id.split("-")[1])];
      said = shared(text, a.text.replace(/\(.*\)/, "")).length > 0;
    } else if (k.kind === "task") {
      const a = signed.actions[Number(k.id.split("-")[1])];
      // "Hold tonight's apixaban" is enough for a hold; "give tonight's apixaban" is the opposite of it.
      const hold = /^(hold|stop|keep)\b/i.test(a.text);
      said = parts.some((p) => shared(p, a.text).length > 0 && (hold ? /\b(hold|holding|held|stop|stopped|no|off|skip|npo|nothing)\b/i.test(p) : !a.due || timesIn(p).includes(a.due)));
    } else {
      const w = signed.watch[Number(k.id.split("-")[1])];
      // A Watcher with no plan: the one taking over says they know there is none, or that they asked.
      if (w.by === "app") return { ...k, said: /\b(no|without|missing)\b[^.]{0,20}\bplans?\b|\bask(ed|ing)?\b[^.]{0,20}\b(day team|dr\.? )/i.test(text) };
      // The condition and what to do, both in one sentence: a word of each, and a number when the condition has one.
      said = parts.some((p) => {
        const nums = numbersIn(w.if);
        const limits = limitsIn(p);
        // "Above 3.5" for "below 3.5" was heard wrong: it does not count.
        if (limits.length && limitsIn(w.if).some((x) => limits.some((y) => y.split(" ")[1] === x.split(" ")[1] && y !== x))) return false;
        return shared(p, w.if).length > 0 && (nums.length === 0 || nums.some((n) => numbersIn(p).includes(n))) && (shared(p, w.then).length > 0 || numbersIn(w.then).some((n) => numbersIn(p).includes(n)));
      });
    }
    return { ...k, said };
  });
}
