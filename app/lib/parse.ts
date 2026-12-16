/**
 * Step 1, in plain code: split the chart into lines (C1, C2 ...) with the time each was written, so every fact
 * in the handoff can point at its source and "the newest entry wins" has a time to compare.
 *
 * The chart is plain text or markdown:
 *   ## Orders                                   a section
 *   - 07:15 Code status: Full code              one line, written at 07:15
 *   ## Notes
 *   ### 12:40 Family meeting note, Dr. Rivera   a note; every sentence under it was written at 12:40
 * A leading date ("Dec 14 22:10", "12/14 22:10") is allowed. A sentence that was already in an earlier note,
 * word for word, was copied forward: it is marked, and counts as old as the first copy.
 * Browser-safe: no Node imports.
 */
import { normalizeForMatch } from "./quote";
import { pad } from "./terms";
import type { ChartLine, Vitals } from "./types";

const ABBREV = /\b(Dr|Mr|Mrs|Ms|St|vs|approx|e\.g|i\.e|etc|No|Pt|pt|mg|mL|ml|mcg|tab|tabs|cap|hr|hrs|min|wk|wks|mo|mos|yr|yrs|Jr|Sr|H)\.(?=\s)/g;

/** Sentences in a block of text. Abbreviations and decimals do not end a sentence. */
export function sentences(text: string): string[] {
  const guarded = text.replace(ABBREV, (m) => m.replace(".", "\u0000"));
  return guarded
    .split(/(?<=[.!?])\s+(?=[A-Z0-9("])/)
    .map((s) => s.replace(/\u0000/g, ".").replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 1);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const STAMP = /^(?:(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})|(\d{1,2})\/(\d{1,2}))(?:,?\s+\d{4}|\/\d{2,4})?,?\s+)?([01]?\d|2[0-3]):([0-5]\d)\b\s*[:,-]?\s*/;

/** Minutes since midnight of the chart's day. An entry from the day before is negative. */
export function minutes(time: string | undefined): number | undefined {
  const m = time?.match(/^(?:day (-?\d+) )?(\d{1,2}):(\d{2})$/);
  if (!m) return undefined;
  return Number(m[1] ?? 0) * 1440 + Number(m[2]) * 60 + Number(m[3]);
}

/** "22:00" on the chart's day; an earlier day is written "day -1 22:00". */
function stamp(text: string, date: string): { time: string; rest: string } | null {
  const m = text.match(STAMP);
  if (!m) return null;
  const clock = `${pad(Number(m[5]))}:${m[6]}`;
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) + 1 : m[3] ? Number(m[3]) : 0;
  const day = Number(m[2] ?? m[4] ?? 0);
  if (m[1] && !month) return null;
  if (month && day) {
    const [y, mo] = date.split("-").map(Number);
    const year = month > mo ? y - 1 : y;
    const diff = Math.round((Date.UTC(year, month - 1, day) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
    if (diff) return { time: `day ${diff} ${clock}`, rest: text.slice(m[0].length) };
  }
  return { time: clock, rest: text.slice(m[0].length) };
}

/** The chart, one line per list item or sentence. */
export function parseChart(raw: string, date: string): ChartLine[] {
  const out: ChartLine[] = [];
  let section = "";
  let note: string | undefined;
  let noteTime: string | undefined;
  const push = (text: string, extra: Partial<ChartLine> = {}) => {
    const clean = text.replace(/\*\*/g, "").trim();
    if (clean) out.push({ id: `C${out.length + 1}`, n: out.length + 1, section, text: clean, ...extra });
  };
  for (let line of raw.replace(/\r\n/g, "\n").split("\n")) {
    line = line.trim();
    if (!line || /^[-=_*]{3,}$/.test(line)) continue;
    const md = line.match(/^(#{1,6})\s+(.+)$/);
    if (md) {
      const title = md[2].replace(/\*\*/g, "").trim();
      const st = stamp(title, date);
      // A heading with a time is a note; one without is a section.
      if (st) {
        note = st.rest.trim() || "Note";
        noteTime = st.time;
        if (!/note/i.test(section)) section = "Notes";
        push(note, { heading: true, time: noteTime, note });
      } else {
        section = title.replace(/:$/, "");
        note = undefined;
        noteTime = undefined;
        push(section, { heading: true });
      }
      continue;
    }
    const order = /order/i.test(section) || undefined;
    const item = line.replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, "");
    if (item !== line || !note) {
      const st = stamp(item, date);
      push(st ? st.rest : item, { time: st?.time ?? noteTime, note, order });
    } else for (const s of sentences(item)) push(s, { time: noteTime, note });
  }

  // Copied forward: the same sentence, of at least 3 words, in an earlier note.
  const seen = new Map<string, ChartLine>();
  for (const l of out.filter((x) => !x.heading && x.note)) {
    const k = normalizeForMatch(l.text).replace(/[.;,]+$/, "");
    if (k.split(" ").length < 3) continue;
    const first = seen.get(k);
    if (first && first.note !== undefined && (minutes(first.time) ?? 0) < (minutes(l.time) ?? 0)) l.copiedFrom = first.id;
    else if (!first) seen.set(k, l);
  }
  return out;
}

/** When a line was really written: a copied line is as old as the first copy. */
export function writtenAt(l: ChartLine | undefined, chart: ChartLine[]): number {
  if (!l) return -Infinity;
  const src = l.copiedFrom ? chart.find((x) => x.id === l.copiedFrom) : undefined;
  return minutes((src ?? l).time) ?? -Infinity;
}

const num = (m: RegExpMatchArray | null, i = 1) => (m ? Number(m[i]) : undefined);

/** The vital signs lines, oldest first. Lines without a time or any vital sign are skipped. */
export function parseVitals(chart: ChartLine[]): Vitals[] {
  const out: Vitals[] = [];
  for (const l of chart) {
    if (l.heading || !/vital/i.test(l.section) || !l.time) continue;
    const t = l.text;
    const bp = t.match(/\b(?:BP|blood pressure)\s*:?\s*(\d{2,3})\s*\/\s*(\d{2,3})/i);
    const temp = t.match(/\b(?:T|temp(?:erature)?)\s*:?\s*(\d{2,3}(?:\.\d+)?)\s*°?\s*([FC])?\b/i);
    const spo2 = t.match(/\b(?:SpO2|O2 sat|sat|oxygen saturation)\s*:?\s*(\d{2,3})\s*%?/i);
    // "On 2 L", "4 L nasal cannula", "BiPAP", "FiO2 40%": any of them is extra oxygen. Not urine output or fluid balance.
    const oxy = t.match(/(?<!\b(?:net|uo|urine|output|negative|positive|balance|intake|fluids?)\s[^,;]{0,12})\b(\d+(?:\.\d+)?\s*L(?:\/min|pm)?\b(?:\s*(?:nasal cannula|NC|mask|high.?flow))?|(?:nasal cannula|NC|non.?rebreather|NRB|venturi|face mask|mask|high.?flow|HFNC|BiPAP|CPAP|ventilator|intubated)\b[^,;]*|FiO2\s*:?\s*(?:2[2-9]|[3-9]\d|100)\s*%?)/i);
    // Trouble first: "alert but newly confused" and "not alert" are not alert.
    const unwell = t.match(/(?<!\b(?:no|not|without|denies|no longer|never)\s(?:new\s|any\s)?)\b(new(?:ly)? confus(?:ion|ed)|confus(?:ion|ed)|disoriented|delirious|agitated|responds (?:only )?to (?:voice|pain)|unresponsive|lethargic|drowsy|somnolent|sleepy|obtunded|unarousable|not (?:arousable|rousable|waking)|(?:hard|difficult) to (?:wake|arouse|rouse))\b|\b(not (?:fully |very |as )?alert|less alert)\b/i);
    // "Weaned from 2 L to room air" is room air now.
    const air = /\b(?:to|now (?:on|at)) (?:room air|RA)\b/i.test(t) || (!oxy && /\broom air\b|\bRA\b/i.test(t));
    const well = t.match(/\b(alert|awake|oriented)\b/i);
    const tv = num(temp);
    const v: Vitals = {
      line: l.id,
      time: l.time,
      rr: num(t.match(/\b(?:RR|resp(?:iratory rate|s)?)\s*:?\s*(\d{1,2})\b/i)),
      spo2: num(spo2),
      oxygen: Boolean(oxy) && !air,
      oxygenText: air ? "room air" : oxy?.[1]?.trim(),
      systolic: num(bp),
      diastolic: num(bp, 2),
      hr: num(t.match(/\b(?:HR|heart rate|pulse)\s*:?\s*(\d{2,3})\b/i)),
      tempC: tv === undefined ? undefined : temp?.[2]?.toUpperCase() === "C" || tv < 46 ? tv : (tv - 32) / 1.8,
      tempText: temp ? `${temp[1]}${temp[2] ? ` ${temp[2].toUpperCase()}` : ""}` : undefined,
      mental: (unwell?.[1] ?? unwell?.[2] ?? well?.[1])?.toLowerCase(),
      alert: unwell ? false : well ? true : undefined,
    };
    if ([v.rr, v.spo2, v.systolic, v.hr, v.tempC, v.alert].some((x) => x !== undefined)) out.push(v);
  }
  return out.sort((a, b) => (minutes(a.time) ?? 0) - (minutes(b.time) ?? 0));
}
