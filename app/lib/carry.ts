/**
 * Which open facts a handoff does not carry. Used on M1's draft, while the clinician edits, and again when they
 * sign, so an edit cannot quietly drop an open task. Browser-safe.
 */
import { mustCarry } from "./facts";
import { medicinesIn, numbersIn, shared, timesIn } from "./terms";
import type { ActionItem, Fact, Handoff, HandoffContent } from "./types";

/** Carries a fact: the item names it, and its words are really there. */
function carries(text: string, factIds: string[], f: Fact): boolean {
  if (!factIds.includes(f.id)) return false;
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
  return [...new Set([...added(medicinesIn), ...added(numbersIn), ...added(timesIn)])];
}

/** By due time, then the ones with no time, then "tomorrow" with no time. */
export function sortActions(list: ActionItem[]): ActionItem[] {
  const key = (a: ActionItem) => (a.due ? `${a.dueDay === "tomorrow" ? 1 : 0}${a.due}` : a.dueDay === "tomorrow" ? "9" : "8");
  return [...list].sort((a, b) => key(a).localeCompare(key(b)));
}
