/**
 * Step 6, the last S in I-PASS: synthesis by the receiver. The night clinician says the handoff back in their own
 * words and plain code checks which key points they said: the severity, the code status, each allergy, each action
 * with its time, and each if/then plan. A point they did not say is highlighted; they say it, or tick that they
 * have it, before they can accept. No model. Browser-safe, so the list updates while they type.
 */
import { dueLabel, planLabel } from "./format";
import { SEVERITY_LABELS } from "./labels";
import { sentences } from "./parse";
import { CALLS, codesIn, dosesIn, keyWords, limitsIn, numbersIn, shared, timesIn } from "./terms";
import type { Fact, KeyPoint, Severity, Signed } from "./types";

const SAYS_NO = /\b(do not|don't|dont|doesn't|never|no need|not needed|nothing|skip|cancel(?:led)?|ignore)\b/i;
const HOLD = /\b(hold|holding|held|holds|stop|stopped|stopping|skip|off|pause|paused|avoid|npo|nothing (?:to eat|by mouth)|on hold|discontinued?)\b/i;
const NOT_HOLD = /\b(?:do not|don't|dont|not|no need to|never|instead of)\s+(?:to\s+)?(?:hold|holding|stop|stopping|skip|held|avoid|npo)\b/i;
const GIVE = /\b(give|gets?|restart|resume|continue|keep giving|keep taking|start)\b/i;
/** "Is done", "already called": they think it is finished. "Needs to be done" is fine. */
const FINISHED = /\b(?:already|is|are|was|were|has been|have been|got|been)\s+(?:already\s+|all\s+)?(?:done|given|drawn|taken|completed?|finished|called|sent off|back)\b|\balready\b/i;

/** The severities a text gives the patient. "Not stable" and "blood pressure is stable" do not count. */
function levelsIn(text: string): Severity[] {
  return (["stable", "watcher", "unstable"] as const).filter((level) =>
    [...text.matchAll(new RegExp(`\\b${level}\\b`, "gi"))].some((m) => {
      const before = text.slice(0, m.index);
      if (/\b(not|isn't|no longer|never|hardly)\s+(a\s+|yet\s+|very\s+)?$/i.test(before)) return false;
      return level !== "stable" || !/\b(pressures?|bp|vitals?|signs|hemoglobin|hgb|rate|hr|oxygen|sats?|potassium|creatinine|rhythm|temperature|pain|labs?)\b[^.;,]{0,20}$/i.test(before);
    }),
  );
}

/** The parts of a sentence around "but", "and", commas. */
const clauses = (p: string) => p.split(/[,;]|\bbut\b|\band\b|\bthen\b/i);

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

export function checkReadback(spoken: string, signed: Signed, code: Fact | undefined, allergies: Fact[]): KeyPoint[] {
  // "One unit", "two tablets": the number may be a word.
  const text = spoken.replace(/\b(one|two|three|four|five|six|eight|ten)(?=\s+(?:more |extra |another )?(?:units?|tabs?|tablets?|puffs?|liters?|grams?|doses?)\b)/gi, (w) => String({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8, ten: 10 }[w.toLowerCase()]));
  const parts = text.split("\n").flatMap((p) => sentences(p));
  const known = allergies.filter((a) => !/^(none|no known)/i.test(a.text));
  return keyPoints(signed, code, allergies).map((k) => {
    let said = false;
    if (k.kind === "severity") {
      // Two different levels in one read-back is not a clear answer.
      const levels = levelsIn(text);
      said = levels.length === 1 && levels[0] === signed.severity;
    } else if (k.kind === "code") {
      const codes = codesIn(text);
      said = code?.code === "limited" ? /\blimited\b/i.test(text) && !codes.includes("full_code") : codes.length === 1 && codes[0] === code?.code;
    } else if (k.kind === "allergy") {
      const name = known[Number(k.id.split("-")[1])].text.replace(/\(.*\)/, "");
      const about = parts.filter((p) => shared(p, name).length > 0);
      // "No penicillin allergy", "not allergic to penicillin": the opposite. "No penicillin" on its own is a warning.
      const denied = (p: string) => /\b(not|isn't|never|denies)\s+(\w+\s+)?allergic\b/i.test(p) || clauses(p).some((c) => shared(c, name).length > 0 && /\b(no|not|denies|without)\b[^.]*\ballerg/i.test(c));
      said = about.some((p) => /\b(allerg\w*|reaction|anaphyla\w*|avoid|no|rash|hives|intoleran\w*)\b/i.test(p)) && !about.some(denied);
    } else if (k.kind === "task") {
      const a = signed.actions[Number(k.id.split("-")[1])];
      const words = keyWords(a.text);
      const hold = /^(hold|stop|avoid|keep|npo|no)\b/i.test(a.text);
      const doses = dosesIn(a.text).map((d) => Number(d.split(" ")[0]));
      said = parts.some((p) => {
        const common = shared(p, a.text).length;
        const times = timesIn(p);
        const onTime = !a.due || times.includes(a.due);
        // One shared word is enough with the right time, or when the action has only one or two.
        if (!common || (common < 2 && words.size > 2 && !(a.due && onTime))) return false;
        if (hold) {
          // "Hold tonight's apixaban" is enough; "give apixaban" and "don't hold it" are the opposite.
          const mine = clauses(p).filter((c) => shared(c, a.text).length > 0);
          const direct = mine.some((c) => /\bno\s+(?:\w+\s+){0,2}\w+/i.test(c));
          return (HOLD.test(p) || direct) && !NOT_HOLD.test(p) && !mine.some((c) => GIVE.test(c) && !HOLD.test(c)) && (!a.due || !times.length || onTime);
        }
        // "40 of potassium" for "20 mEq" was heard wrong.
        const said = dosesIn(p).map((d) => Number(d.split(" ")[0]));
        if (doses.length && said.length && !said.some((d) => doses.includes(d))) return false;
        return onTime && !FINISHED.test(p) && !(SAYS_NO.test(p) && !SAYS_NO.test(a.text)) && !(HOLD.test(p) && !HOLD.test(a.text));
      });
    } else {
      const w = signed.watch[Number(k.id.split("-")[1])];
      // A Watcher with no plan: the one taking over says they know there is none, or that they asked.
      if (w.by === "app") return { ...k, said: /\b(no|without|missing|isn't a|not a)\b[^.]{0,20}\bplans?\b|\bask(ed|ing)?\b[^.]{0,20}\b(day team|dr\.? )/i.test(text) };
      said = parts.some((p, i) => saysPlan(p, parts[i + 1] ?? "", w));
    }
    return { ...k, said };
  });
}

/**
 * The condition with its cut-off in the right direction, and what to do with its dose. "Under 3.5, do nothing",
 * "under 3.5, give 80" and "3.5 or higher, give 40" do not count. The call may come in the next sentence.
 */
function saysPlan(p: string, next: string, w: { if: string; then: string }): boolean {
  // "K under 3.5" names the cut-off without the word potassium.
  const cut = limitsIn(w.if);
  if ((!shared(p, w.if).length && !(cut.length && /\bk\b/i.test(p) && cut.every((x) => limitsIn(p).includes(x)))) || (SAYS_NO.test(p) && !SAYS_NO.test(`${w.if} ${w.then}`))) return false;
  const nums = numbersIn(p);
  const want = limitsIn(w.if);
  const heard = limitsIn(p);
  if (want.length ? !want.every((x) => nums.includes(Number(x.split(" ")[1]))) : numbersIn(w.if).length > 0 && !numbersIn(w.if).some((n) => nums.includes(n))) return false;
  if (want.some((x) => !heard.includes(x) && heard.some((y) => y.split(" ")[1] === x.split(" ")[1]))) return false;
  const both = `${p} ${CALLS.test(next) && !/\bif\b/i.test(next) ? next : ""}`;
  const doses = [...w.then.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(?:mg|mcg|g|meq|units?|ml|l|liters?|tabs?|tablets?|puffs?)\b/gi)].map((m) => Number(m[1].replace(/,/g, "")));
  if (!doses.every((d) => numbersIn(both).includes(d))) return false;
  if (CALLS.test(w.then) && !CALLS.test(both)) return false;
  // A word of what to do that is not just the condition said again.
  const cond = keyWords(w.if);
  const act = [...keyWords(w.then)].filter((x) => !cond.has(x));
  return doses.length > 0 || CALLS.test(w.then) || !act.length || shared(p, w.then).some((x) => act.includes(x));
}
