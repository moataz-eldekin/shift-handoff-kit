/**
 * Plain-code matching helpers: the words that carry meaning in a short text (synonyms mapped through
 * config/terms.json, filler dropped), how many two texts share, and the numbers and times in a text. No model.
 * Browser-safe.
 */
import terms from "@/config/terms.json";
import medicines from "@/config/medicines.json";

const SAME = (terms as { same: Record<string, string[]> }).same;
const GENERIC = new Set((terms as { generic: string[] }).generic);
const MEDS = medicines as { generic: Record<string, string[]>; endings: string[] };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

/** The meaning-carrying words of a text, stemmed, synonyms mapped. Numbers are left out: see numbersIn. */
export function keyWords(text: string): Set<string> {
  let t = ` ${text.toLowerCase().replace(/[’']/g, "'")} `;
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
  return t.size > 0 && !CALLS.test(task) && PANELS.some(([name, parts]) => [...keyWords(name)].some((n) => p.has(n)) && [...t].every((w) => parts.has(w) || p.has(w)));
}

const CONDITIONS = (terms as { conditions: string[][] }).conditions.map((row) => new RegExp(`(?<![a-z])(?:${row.map(esc).join("|")})(?![a-z])`, "i"));

/** Findings and diagnoses a text names that the chart never does ("low-grade fever" for a temperature of 99.4). */
export function unnamedConditions(text: string, chartText: string): string[] {
  return CONDITIONS.flatMap((re) => {
    const m = text.match(re);
    return m && !re.test(chartText) ? [m[0]] : [];
  });
}

/** The words two texts share. */
export function shared(a: string, b: string): string[] {
  const kb = keyWords(b);
  return [...keyWords(a)].filter((w) => kb.has(w));
}

/** Two short texts name the same thing: they share most of the shorter one's words. */
export function sameThing(a: string, b: string): boolean {
  const ka = keyWords(a);
  const kb = keyWords(b);
  const min = Math.min(ka.size, kb.size);
  if (!min) return a.trim().toLowerCase() === b.trim().toLowerCase();
  return shared(a, b).length / min >= 0.6;
}

const CALLS = /\b(call|calls|tell|notify|page|phone|update|talk|speak|inform)\b/i;

/**
 * A task may close another one only when little is lost: "CBC" and "repeat complete blood count", but not "CBC"
 * and "call her daughter after the blood count". When in doubt both stay: twice on the list beats gone.
 */
export function sameTask(a: string, b: string): boolean {
  if (CALLS.test(a) !== CALLS.test(b) || !sameThing(a, b)) return false;
  const n = shared(a, b).length;
  return !n || n / Math.max(keyWords(a).size, keyWords(b).size) >= 0.5;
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
const HIGH = /(?:\b(?:above|over|more than|greater than|higher than|rises? (?:above|to|over)|goes (?:above|over)|at least)|>=?|≥)\s*(?:of\s*)?(\d+(?:\.\d+)?)/gi;

/** The cut-offs in a text with their direction: "potassium below 3.5 or lactate above 4" -> ["low 3.5", "high 4"]. */
export function limitsIn(text: string): string[] {
  const t = text.replace(/,(?=\d{3}\b)/g, "");
  return [...[...t.matchAll(LOW)].map((m) => `low ${Number(m[1])}`), ...[...t.matchAll(HIGH)].map((m) => `high ${Number(m[1])}`)];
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
