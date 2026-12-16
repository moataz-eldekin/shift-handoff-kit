/**
 * Which open facts a handoff does not carry. Used on M1's draft, while the clinician edits, and again when they
 * sign, so an edit cannot quietly drop an open task. Browser-safe.
 */
import { mustCarry } from "./facts";
import { sentences } from "./parse";
import { apart, dosesIn, limitsIn, medicinesIn, numbersIn, shared, timesIn, turnsIn } from "./terms";
import type { ActionItem, Fact, Handoff, HandoffContent } from "./types";

/** Carries a fact: the item names it, and its words are really there. */
function carries(text: string, factIds: string[], f: Fact): boolean {
  if (!factIds.includes(f.id)) return false;
  // Naming a held medicine is not enough: "on apixaban" does not say to hold it, and a planned procedure does not say NPO.
  if (f.kind === "medicine" && (f.action === "hold" || f.action === "stop") && !sentences(text).some((p) => /\b(hold|held|holding|stop|stopped|avoid|skip|discontinued?|no|off)\b/i.test(p) && (!medicinesIn(f.text).length || medicinesIn(p).some((m) => medicinesIn(f.text).includes(m))))) return false;
  if (f.kind === "diet" && f.action === "hold" && !/\b(npo|nothing (?:by mouth|to eat)|nil by mouth)\b/i.test(text)) return false;
  if (f.kind === "medicine") return medicinesIn(f.text).some((m) => medicinesIn(text).includes(m)) || shared(text, f.text).length > 0;
  return shared(text, f.text).length > 0;
}

/** Every open fact the handoff does not carry, in words a person can act on. Also used when the clinician edits and signs. */
export function missingFacts(c: HandoffContent, facts: Fact[]): Fact[] {
  const summary = { text: c.summary.map((x) => x.text).join(" "), facts: c.summary.flatMap((x) => x.facts) };
  return mustCarry(facts).filter((f) => {
    if (f.kind === "plan") return !c.watch.some((w) => carries(`${w.if} ${w.then}`, w.facts, f));
    if (f.kind === "problem") return !(carries(summary.text, summary.facts, f) || shared(summary.text, f.text).length >= 2 || c.watch.some((w) => carries(w.if, w.facts, f)));
    if (c.actions.some((a) => carries(a.text, a.facts, f))) return false;
    // A hold or a diet may sit in the summary instead of the list.
    return !((f.kind === "medicine" || f.kind === "diet") && carries(summary.text, summary.facts, f));
  });
}

/**
 * Numbers, times and medicines a clinician's edit added that are nowhere in the chart or the draft: "400" typed for
 * "40". Shown, never blocked: the clinician may know something the chart does not say.
 */
export function newInEdit(c: HandoffContent, h: Pick<Handoff, "chart" | "patient" | "read">): string[] {
  const words = (x: HandoffContent) => [...x.summary.map((s) => s.text), ...x.actions.map((a) => `${a.text}. ${a.due}`), ...x.watch.map((w) => `${w.if}. ${w.then}`)].join(" . ");
  const known = [...h.chart.map((l) => `${l.time ?? ""} ${l.text}`), h.patient.age ?? "", h.read ? words(h.read.draft) : ""].join(" . ");
  const edited = words(c);
  const added = <T,>(find: (t: string) => T[]) => [...new Set(find(edited))].filter((x) => !find(known).includes(x)).map(String);
  const numbers = added(numbersIn);
  const isNew = (x: string) => !numbers.some((n) => x.split(" ").includes(n));
  // The same number with another unit ("40 g" for "40 mEq"), or the cut-off turned round ("above 3.5" for "below 3.5").
  const doses = added(dosesIn).filter(isNew);
  const limits = added(limitsIn).filter(isNew).map((x) => x.replace("low", "below").replace("high", "above"));
  // "Do not give" where the draft said "give": compared item by item, since the words are often elsewhere in the chart.
  const items = (x: HandoffContent) => [...x.actions.map((a) => ({ facts: a.facts, text: a.text, part: "do" })), ...x.watch.flatMap((w) => [{ facts: w.facts, text: w.then, part: "then" }, { facts: w.facts, text: w.if, part: "if" }])];
  const drafted = h.read ? items(h.read.draft) : [];
  const turned = items(c).flatMap((x) => {
    const was = drafted.filter((d) => d.part === x.part && d.facts.some((f) => x.facts.includes(f)));
    // "Right leg" typed for "left leg", "by mouth" for "IV".
    const other = was.length && was.every((d) => apart(x.text, d.text)) ? [`"${x.text}" instead of "${was[0].text}"`] : [];
    return was.length ? [...turnsIn(x.text).filter((w) => !was.some((d) => turnsIn(d.text).includes(w))).map((w) => `"${w}" in "${x.text}"`), ...other] : [];
  });
  return [...new Set([...added(medicinesIn), ...numbers, ...doses, ...limits, ...added(timesIn), ...turned])];
}

/** By due time, then the ones with no time, then "tomorrow" with no time. */
export function sortActions(list: ActionItem[]): ActionItem[] {
  const key = (a: ActionItem) => (a.due ? `${a.dueDay === "tomorrow" ? 1 : 0}${a.due}` : a.dueDay === "tomorrow" ? "9" : "8");
  return [...list].sort((a, b) => key(a).localeCompare(key(b)));
}
