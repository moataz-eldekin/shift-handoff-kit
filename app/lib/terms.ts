/**
 * Plain-code matching helpers: the words that carry meaning in a short text (synonyms mapped through
 * config/terms.json, filler dropped), how many two texts share, and the numbers and times in a text. No model.
 * Browser-safe.
 */
import terms from "@/config/terms.json";
import medicines from "@/config/medicines.json";
import type { CodeStatus } from "./types";

const SAME = (terms as { same: Record<string, string[]> }).same;
const GENERIC = new Set((terms as { generic: string[] }).generic);
const MEDS = medicines as { generic: Record<string, string[]>; endings: string[] };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const BRANDS = Object.entries(MEDS.generic)
  .flatMap(([generic, brands]) => brands.map((b) => [b, generic] as const))
  .sort((a, b) => b[0].length - a[0].length)
  .map(([b, generic]) => [new RegExp(`(?<![a-z0-9])${esc(b)}(?![a-z0-9])`, "gi"), generic] as const);

/** Brand and short names as the generic name: "Eliquis" -> "apixaban", "PCN" -> "penicillin". */
export function genericNames(text: string): string {
  return BRANDS.reduce((t, [re, generic]) => t.replace(re, generic), text);
}
const ALIASES: Array<[RegExp, string]> = Object.entries(SAME)
  .flatMap(([canon, list]) => list.map((a) => [a.toLowerCase(), canon] as [string, string]))
  .sort((a, b) => b[0].length - a[0].length)
  .map(([a, canon]) => [new RegExp(`(?<![a-z0-9])${esc(a)}(?![a-z0-9])`, "g"), ` ${canon} `]);

/** A rough word stem, the same on both sides: "cultures", "culture" -> "cultur"; "drowsy", "drowsiness" -> "drows". */
function stem(w: string): string {
  if (w.length <= 4 || /\d/.test(w)) return w;
  for (const end of ["iness", "ings", "ing", "ies", "ed", "es", "s", "y", "e"]) if (w.endsWith(end) && w.length - end.length >= 4) return w.slice(0, -end.length);
  return w;
}

const SIDED = /(?<![\d.]\s?)\b([LR])\b(?=\s+(?:wrist|ankle|foot|hand|elbow|leg|arm|knee|hip|shoulder|eye|ear|lung|kidney|heel|flank|breast|calf|thigh|groin|side|lower|upper|chest|IJ|AC)\b)/g;
/** "X-ray of the L wrist" is the left wrist. "2 L nasal cannula" is not. */
const sides = (t: string) => t.replace(SIDED, (s) => (s === "L" ? "left" : "right"));

/** The meaning-carrying words of a text, stemmed, synonyms mapped. Numbers are left out: see numbersIn. */
export function keyWords(text: string): Set<string> {
  let t = ` ${genericNames(sides(text)).toLowerCase().replace(/[’']/g, "'")} `
    // "in 6 hr" is hours, "HR 118" is the heart rate.
    .replace(/(\d)\s*hrs?\b/g, "$1 hours");
  for (const [re, canon] of ALIASES) t = t.replace(re, canon);
  const out = new Set<string>();
  for (const w of t.split(/[^a-z0-9']+/)) {
    const c = w.replace(/^'+|'+$/g, "").replace(/'s$/, "");
    if (c.length < 2 || /^\d/.test(c) || GENERIC.has(c)) continue;
    out.add(stem(c));
  }
  return out;
}

const PANELS = Object.entries((terms as { panels: Record<string, string[]> }).panels).map(([name, parts]) => [name, new Set(parts.flatMap((p) => [...keyWords(p)]))] as const);

/** "Check potassium" is covered by an open "basic metabolic panel". */
export function coveredByPanel(task: string, panel: string): boolean {
  const t = keyWords(task);
  const p = keyWords(panel);
  return t.size > 0 && !["call", "give"].includes(taskKind(task)) && PANELS.some(([name, parts]) => [...keyWords(name)].some((n) => p.has(n)) && [...t].every((w) => parts.has(w) || p.has(w)));
}

/** "Hemoglobin 8.0" is the result of a pending "CBC". */
export function resultOfPanel(lab: string, panel: string): boolean {
  const p = keyWords(panel);
  return PANELS.some(([name, parts]) => [...keyWords(name)].some((n) => p.has(n)) && [...keyWords(lab)].some((w) => parts.has(w)));
}

const CONDITIONS = (terms as { conditions: string[][] }).conditions.map((row) => new RegExp(`(?<![a-z])(?:${row.map(esc).join("|")})(?![a-z])`, "i"));

/** Findings and diagnoses a text names that the chart never does ("low-grade fever" for a temperature of 99.4). */
export function unnamedConditions(text: string, chartText: string): string[] {
  return CONDITIONS.flatMap((re) => {
    const m = text.match(re);
    return m && !re.test(chartText) ? [m[0]] : [];
  });
}

const word = (list: string[]) => new RegExp(`(?<![a-z])(?:${list.map(esc).join("|")})(?![a-z])`, "i");
const CARE = (terms as { care: string[][] }).care.map(word);

/** Care a text names that its source never does ("and transfer to the ICU"). */
export function unnamedCare(text: string, source: string): string[] {
  return CARE.flatMap((re) => {
    const m = text.match(re);
    return m && !re.test(source) ? [m[0]] : [];
  });
}

const APART = (terms as { apart: string[][] }).apart.map((row) => row.map((choice) => word(choice.split("|"))));

/** Each names a different one of two choices: left and right, chest and abdomen, IV and by mouth, drops and rises. */
export function apart(a: string, b: string): boolean {
  return choices(a, b).some(([ka, kb]) => !ka.some((i) => kb.includes(i)));
}
/** The rows both texts choose from, with what each one says. */
const choices = (a: string, b: string) => APART.map((row) => [a, b].map((t) => row.flatMap((re, i) => (re.test(sides(t)) ? [i] : [])))).filter(([ka, kb]) => ka.length > 0 && kb.length > 0);

/** The second text speaks of everything the first one names: "CT chest done" does not cover "CT chest and abdomen". */
export const covers = (done: string, task: string): boolean => choices(task, done).every(([kt, kd]) => kt.every((i) => kd.includes(i)));

/** "Drain 1" and "drain 2": a number or letter that is a name, not an amount, a time or how many. */
const marks = (t: string) => [...t.matchAll(/\b(?:drain|tube|line|site|wound|port|bed|unit|pump|chamber|lumen|[Hh]epatitis|[Vv]itamin|[Ff]actor|[Tt]roponin|[Gg]roup)\s*(?:#|no\.?\s*)?(\d+|[A-Z]\d*|V?I+|IX|IV)\b/g)].map((m) => m[1]);

/** Words that differ between two wordings of the same thing and change nothing. */
const LOOSE = new Set((terms as { loose: string[] }).loose.flatMap((w) => [...keyWords(w)]));

/**
 * Two entries may become one: one of them says nothing the other lacks. "CBC" and "repeat CBC in the evening" may;
 * "CT chest" and "CT abdomen" each name something the other does not, so both stay.
 */
export function mayMerge(a: string, b: string): boolean {
  if (choices(a, b).some(([x, y]) => x.join() !== y.join())) return false;
  const [ma, mb] = [marks(a), marks(b)];
  if (ma.length && mb.length && ma.join() !== mb.join()) return false;
  const [ka, kb] = [a, b].map((t) => [...keyWords(t)].filter((w) => !LOOSE.has(w)));
  return ka.every((w) => kb.includes(w)) || kb.every((w) => ka.includes(w));
}

/** The words two texts share. */
export function shared(a: string, b: string): string[] {
  const kb = keyWords(b);
  return [...keyWords(a)].filter((w) => kb.has(w));
}

/** The symptoms in config/terms.json as matching words. */
export const SYMPTOMS = new Set((terms as { symptoms: string[] }).symptoms.flatMap((x) => [...keyWords(x)]));

/** Two short texts name the same thing: they share most of the shorter one's words. */
export function sameThing(a: string, b: string): boolean {
  const ka = keyWords(a);
  const kb = keyWords(b);
  const min = Math.min(ka.size, kb.size);
  if (!min) return a.trim().toLowerCase() === b.trim().toLowerCase();
  return shared(a, b).length / min >= 0.6;
}

export const CALLS = /\b(call|calls|calling|tell|notify|page|phone|update|talk|speak|inform)\b/i;
const CHECKS = /\b(check|recheck|repeat|draw|follow|level|levels|trough|peak|monitor)\b/i;
const GIVES = /\b(give|administer|infuse|transfuse|replace|replete|start|restart|resume)\b/i;

const UNIT: Record<string, [string, number]> = { mg: ["mg", 1], mcg: ["mg", 0.001], g: ["mg", 1000], meq: ["meq", 1], unit: ["unit", 1], units: ["unit", 1], ml: ["ml", 1], l: ["ml", 1000], liter: ["ml", 1000], liters: ["ml", 1000], tab: ["tablet", 1], tabs: ["tablet", 1], tablet: ["tablet", 1], tablets: ["tablet", 1], puff: ["puff", 1], puffs: ["puff", 1] };

/** The doses in a text with their unit, in one form: "40 mEq" -> "40 meq", "1 g" -> "1000 mg". A lab value ("7.9 g/dL") is not a dose. */
export function dosesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(mg|mcg|g|meq|units?|ml|liters?|l|tabs?|tablets?|puffs?)\b(?!\s*\/)/gi)) {
    const [unit, by] = UNIT[m[2].toLowerCase()];
    out.push(`${Math.round(Number(m[1].replace(/,/g, "")) * by * 1000) / 1000} ${unit}`);
  }
  return [...new Set(out)];
}

/** What kind of thing a task is. Giving potassium and checking potassium are never the same task. */
export function taskKind(text: string): "call" | "check" | "give" | "other" {
  if (CALLS.test(text)) return "call";
  if (CHECKS.test(text)) return "check";
  if (dosesIn(text).length || (GIVES.test(text) && medicinesIn(text).length)) return "give";
  return "other";
}

/** Numbers, cut-offs and medicines are the same on both sides. Two plans that differ in any of them are two plans. */
export function sameFigures(a: string, b: string): boolean {
  const key = (t: string) => JSON.stringify([[...new Set(numbersIn(t))].sort((x, y) => x - y), [...new Set(limitsIn(t))].sort(), [...new Set(timesIn(t))].sort()]);
  const [ma, mb] = [medicinesIn(a), medicinesIn(b)];
  return key(a) === key(b) && (!ma.length || !mb.length || (ma.every((m) => mb.includes(m)) && mb.every((m) => ma.includes(m))));
}

/** "Do not", "never", "no need to": the sentence says the opposite of what its words name. */
export const NEGATED = /\b(do not|don't|dont|does not|doesn't|never|no need|not needed|not necessary|not|without|nothing|avoid)\b/i;

/** Turns what follows round: "hold", "skip", "cancel", "stop holding", "no longer". */
const TURNS = /\b(hold|holding|skip|cancel|stop|stopping|avoid|no longer|do not|don't|dont|do without|never|omit|withhold|discontinue|defer|postpone|delay|refuse|refused|decline|optional|can wait)\b/gi;
export const turnsIn = (t: string) => [...new Set([...t.matchAll(TURNS)].map((m) => m[1].toLowerCase().replace(/^don'?t$/, "do not").replace(/^(hold|stop)ing$|^(stop)ping$/, (_, a, b) => a ?? b)))];

/**
 * A task may stand for another one only when nothing is lost: "CBC" and "repeat complete blood count", but not "CBC"
 * and "call her daughter after the blood count", or "CT chest" and "CT abdomen". When in doubt both stay: twice on
 * the list beats gone.
 */
export function sameTask(one: string, two: string): boolean {
  // Why a test is done is not which test it is: "renal ultrasound to rule out obstruction".
  const [a, b] = [one, two].map((t) => t.replace(/\s+(?:to (?:rule out|look for|check for|evaluate for)|because(?: of)?)\b.*$/i, ""));
  const [ka, kb] = [taskKind(a), taskKind(b)];
  if ((ka === "call") !== (kb === "call") || !sameThing(a, b) || !mayMerge(a, b)) return false;
  if (ka === "give" || kb === "give") {
    // A dose is never the same as a level. Two doses are the same only with the same amount.
    if (ka === "check" || kb === "check") return false;
    const meds = medicinesIn(b);
    if (ka !== kb && !medicinesIn(a).some((m) => meds.includes(m))) return false;
    const [da, db] = [dosesIn(a), dosesIn(b)];
    if (da.length && db.length && da.join() !== db.join()) return false;
  }
  const n = shared(a, b).length;
  return !n || n / Math.max(keyWords(a).size, keyWords(b).size) >= 0.5;
}

const CODES: Array<[RegExp, CodeStatus]> = [
  [/\bdnr\s*(?:\/|and|,|\+|&)?\s*dni\b|\bdni\s*(?:\/|and|,)\s*dnr\b|\b(?:no cpr|do not resuscitate)\b[^.;]*\b(?:no breathing tube|no tube|do not intubate|no intubation)\b/gi, "dnr_dni"],
  [/\b(?:dnr|do not resuscitate|no cpr)\b/gi, "dnr"],
  [/\b(?:dni|do not intubate|no breathing tube|no intubation)\b/gi, "dni"],
  [/\bfull code\b/gi, "full_code"],
  [/\bcomfort (?:care|measures)\b/gi, "comfort_care"],
];
const CODE_OFF_BEFORE = /\b(?:not|isn't|is not|no longer|never|no|from|was|were|previously|used to be|old|revoked?|rescind(?:ed)?|reversed?|cancel(?:l?ed)?|lift(?:ed)?|removed?|declin(?:es?|ed)|refus(?:es?|ed))\s+(?:a\s+|the\s+|his\s+|her\s+|their\s+|listed as\s+|written as\s+)?$/i;
const CODE_OFF_AFTER = /^\s*(?:order\s+|status\s+)?(?:was |is |has been |been )?(?:cancelled|canceled|revoked|reversed|rescinded|removed|no longer|discontinued|lifted|stopped|suspended|on hold|declined|refused|off|(?:his|her|their|the|an) old)\b/i;

/** The code statuses a text says hold. "Not DNR", "changed from full code" and "DNR was cancelled" do not count. */
export function codesIn(text: string): CodeStatus[] {
  let t = text;
  const out: CodeStatus[] = [];
  // In plain words: "she would not want a breathing tube or CPR".
  const refuses = (what: string) => text.split(/[.;]|\bbut\b/i).some((p) => new RegExp(`\\b(?:no|not want|not have|not do|not start|not attempt|never want|n't want|refuses?|refused|declines?|declined|against|without)\\b[^,]{0,45}\\b(?:${what})\\b(?![^,]{0,12}\\b(?:ok|okay|fine|allowed|acceptable)\\b)`, "i").test(p));
  const cpr = refuses("cpr|chest compressions|resuscitation|resuscitated");
  const tube = refuses("breathing tube|intubation|be intubated|breathing machine|ventilator");
  if (cpr && tube) return ["dnr_dni"];
  if (cpr) out.push("dnr");
  if (tube) out.push("dni");
  for (const [re, code] of CODES) {
    t = t.replace(re, (m, ...rest) => {
      const at = rest.find((x) => typeof x === "number") as number;
      if (!CODE_OFF_BEFORE.test(t.slice(0, at)) && !CODE_OFF_AFTER.test(t.slice(at + m.length)) && !out.includes(code)) out.push(code);
      return " ".repeat(m.length);
    });
  }
  return out;
}

/**
 * A code status said so plainly that it may stand against what Text to JSON read: "Code status is now DNR/DNI", a line
 * that is only "DNR", or the patient's own "she would not want a breathing tube or CPR". "No CPR given by bystanders",
 * "her husband is DNR" and "declines comfort care" are not.
 */
export function plainCode(text: string): CodeStatus | undefined {
  const own = codesIn(text);
  // "Code status changed to DNR after a talk with family": the talk is over.
  const now = text.replace(/\b(?:after|per|following)\b[^.;]*\b(?:talk\w*|discussion|meeting|conversation)\b[^.;]*/gi, " ");
  if (own.length !== 1 || /\?|\b(if|whether|unless|discuss\w*|talk\w*|ask\w*|clarify|confirm\w*|consider\w*|unsure|unclear|previous(?:ly)?|prior|last (?:admission|stay|year)|used to|mother|father|parents?|sister|brother|roommate|training|form|papers?|bracelet)\b/i.test(now)) return undefined;
  const CODE = "(?:dnr|dni|do not resuscitate|do not intubate|full code|comfort care|comfort measures)";
  const stated = new RegExp(`\\bcode status\\b\\s*(?:is|was|now|:|-|,|to|as|has been|changed|updated|reversed|made|\\s)*\\b${CODE}\\b|^\\W*(?:now |made |patient is (?:now )?|s?he is (?:now )?)?${CODE}(?:\\s*(?:/|and|,)\\s*${CODE})?\\W*$|\\bwants? to be (?:made )?${CODE}\\b`, "i");
  const refused = /\b(?:patient|pt|he|she|they)\b[^.;]{0,30}\b(?:(?:would|does|do|did)(?: not|n't) want|never want(?:s|ed)?|wants? no|refuses?|declines?)\b[^.;]{0,40}\b(?:cpr|chest compressions|resuscitation|breathing tube|intubation|be intubated|be resuscitated|breathing machine)\b(?!\s+(?:discussed|training|today|for now))/i;
  return stated.test(text) || refused.test(text) ? own[0] : undefined;
}

const CLOCK = /\b([01]?\d|2[0-3]):([0-5]\d)(?:\s*(am|pm|a\.m\.|p\.m\.))?|\b(1[0-2]|[1-9])\s*(am|pm|a\.m\.|p\.m\.)(?![a-z])|\b([01]\d|2[0-3])([0-5]\d)\s*(?:h|hrs|hours)\b/gi;
export const pad = (n: number) => String(n).padStart(2, "0");

/** Every clock time in a text as "HH:MM": "22:00", "10 pm", "10:30 PM", "2200 hours", "midnight", "noon". */
export function timesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(CLOCK)) {
    let h = Number(m[1] ?? m[4] ?? m[6]);
    const min = Number(m[2] ?? m[7] ?? 0);
    const ap = (m[3] ?? m[5] ?? "").toLowerCase().replace(/\./g, "");
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    out.push(`${pad(h)}:${pad(min)}`);
  }
  if (/\bmidnight\b/i.test(text)) out.push("00:00");
  if (/\bnoon\b/i.test(text)) out.push("12:00");
  return out;
}

/** The numbers in a text, clock times taken out ("40 mEq at 22:00" -> [40]; "1,000" -> [1000]; "142/88" -> [142, 88]). */
export function numbersIn(text: string): number[] {
  const t = text.replace(CLOCK, " ").replace(/,(?=\d{3}\b)/g, "").replace(/\b(\d+)(st|nd|rd|th)\b/gi, "$1");
  return [...t.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0])).filter(Number.isFinite);
}

const LOW = /(?:\b(?:below|under|less than|lower than|fewer than|drops? (?:below|to|under)|falls? (?:below|to|under)|at most)|<=?|≤)\s*(?:of\s*)?(\d+(?:\.\d+)?)/gi;
const HIGH = /(?:\b(?:above|over|more than|greater than|higher than|rises? (?:above|to|over)|goes (?:above|over)|at least)|>=?|≥)\s*(?:of\s*)?(\d+(?:\.\d+)?)(?!\.?\d)/gi;
/** "3.5 or higher", "90 or less". */
const OR_HIGH = /(\d+(?:\.\d+)?)\s*%?\s*(?:or|and)\s+(?:higher|above|more|greater|over|up)\b/gi;
const OR_LOW = /(\d+(?:\.\d+)?)\s*%?\s*(?:or|and)\s+(?:lower|below|less|under|fewer)\b/gi;

/** The cut-offs in a text with their direction: "potassium below 3.5 or lactate above 4" -> ["low 3.5", "high 4"]. */
export function limitsIn(text: string): string[] {
  // "Less than 100 mL over 4 hours": the 4 is how long, not a cut-off.
  const t = text.replace(/,(?=\d{3}\b)/g, "").replace(/\bover (?:the (?:next|last) )?\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|min|days?)\b/gi, " ");
  const or = [...[...t.matchAll(OR_LOW)].map((m) => `low ${Number(m[1])}`), ...[...t.matchAll(OR_HIGH)].map((m) => `high ${Number(m[1])}`)];
  return [...or, ...[...t.matchAll(LOW)].map((m) => `low ${Number(m[1])}`), ...[...t.matchAll(HIGH)].map((m) => `high ${Number(m[1])}`)];
}

/** Medicine names (generic, brand, or a typical drug ending) in a text, as their generic names. */
export function medicinesIn(text: string): string[] {
  const t = ` ${text.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9' -]+/g, " ").replace(/\s+/g, " ")} `;
  const found = new Set<string>();
  for (const [generic, brands] of Object.entries(MEDS.generic)) {
    for (const n of [generic, ...brands]) if (t.includes(` ${n} `)) found.add(generic);
  }
  for (const w of t.split(" ")) {
    // A class name ("a thiazide") is not one medicine.
    if (w.length < 7 || MEDS.endings.includes(w)) continue;
    if (MEDS.endings.some((e) => w.endsWith(e)) && ![...found].some((g) => g.includes(w) || w.includes(g))) found.add(w);
  }
  return [...found];
}
