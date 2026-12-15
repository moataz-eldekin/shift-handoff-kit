/**
 * Step 3, in plain code: the I-PASS illness severity (stable, watcher, unstable).
 *
 * An early-warning score from the latest vital signs (the NEWS2 bands in config/severity.json), how much it rose
 * since the first vitals of the day, and words in the notes ("rapid response was called") suggest the level.
 * A patient with a target SpO2 of 88 to 92% in the chart is scored on NEWS2's second oxygen scale.
 * M1 takes a second look in step 4: it can raise the level, never lower it. Browser-safe.
 */
import config from "@/config/severity.json";
import { minutes } from "./parse";
import type { ChartLine, Score, ScorePart, Severity, SeverityReason, SeverityResult, Vitals } from "./types";

type Band = Array<[number | null, number]>;
const C = config as unknown as {
  unstableAtLeast: number;
  watcherAtLeast: number;
  watcherOnSingleThree: boolean;
  watcherOnRise: number;
  vitalsMaxAgeHours: number;
  bands: Record<string, Band>;
  oxygenPoints: number;
  notAlertPoints: number;
  words: Array<{ level: Severity; text: string; pattern: string }>;
};

export const SEVERITY_ORDER: Record<Severity, number> = { stable: 0, watcher: 1, unstable: 2 };
export const higher = (a: Severity, b: Severity): Severity => (SEVERITY_ORDER[b] > SEVERITY_ORDER[a] ? b : a);

/** The first band whose upper limit is at or above the value. */
function points(band: Band, value: number): number {
  for (const [upTo, p] of band) if (upTo === null || value <= upTo) return p;
  return 0;
}

/** The line with "Target SpO2 88 to 92%", if the chart has one: the second oxygen scale is used, and the handoff shows the target. */
export function oxygenTarget(chart: ChartLine[]): ChartLine | undefined {
  return chart.find((l) => !l.heading && /\b(target|keep|goal)\b.{0,20}\b(SpO2|sats?|saturation|oxygen)\b.{0,12}\b88\b.{0,8}\b92\b|\b(SpO2|sats?|saturation)\b.{0,12}\b(target|goal)\b.{0,12}\b88\b.{0,8}\b92\b/i.test(l.text));
}

export function score(v: Vitals, scale2: boolean): Score {
  const parts: ScorePart[] = [];
  const missing: string[] = [];
  const add = (name: string, value: number | undefined, band: Band, show: string) => {
    if (value === undefined) missing.push(name.toLowerCase());
    else parts.push({ name, value: show, points: points(band, value) });
  };
  add("Breathing rate", v.rr, C.bands.rr, `${v.rr}`);
  const oxygenBand = scale2 ? (v.oxygen ? C.bands.spo2Scale2Oxygen : C.bands.spo2Scale2Air) : C.bands.spo2;
  add("Oxygen saturation", v.spo2, oxygenBand, `${v.spo2}%${scale2 ? " (target 88 to 92%)" : ""}`);
  if (v.oxygen) parts.push({ name: "On oxygen", value: v.oxygenText ?? "yes", points: C.oxygenPoints });
  add("Systolic blood pressure", v.systolic, C.bands.systolic, `${v.systolic}`);
  add("Heart rate", v.hr, C.bands.hr, `${v.hr}`);
  // Rounded to one decimal, as the bands are written (102.2 F is 39.0 C, 102.6 F is 39.2 C).
  const temp = v.tempC === undefined ? undefined : Math.round(v.tempC * 10) / 10;
  add("Temperature", temp, C.bands.tempC, v.tempText ?? `${temp} C`);
  if (v.alert === undefined) missing.push("alertness");
  else parts.push({ name: "Alertness", value: v.mental ?? "alert", points: v.alert ? 0 : C.notAlertPoints });
  return { total: parts.reduce((n, p) => n + p.points, 0), parts, missing, line: v.line, time: v.time, scale2 };
}

const NOT = /\b(no|not|never|if|unless|consider|would|call|for)\b[^.,;]{0,25}$/i;

export function plainSeverity(vitals: Vitals[], chart: ChartLine[], excluded: Set<string>): SeverityResult {
  const reasons: SeverityReason[] = [];
  const scale2 = Boolean(oxygenTarget(chart.filter((l) => !excluded.has(l.id))));
  const last = vitals[vitals.length - 1];
  const now = last ? score(last, scale2) : undefined;
  const first = vitals.length > 1 ? score(vitals[0], scale2) : undefined;
  if (now) {
    const three = now.parts.find((p) => p.points >= 3);
    if (now.total >= C.unstableAtLeast) reasons.push({ level: "unstable", rule: "score", text: `Early-warning score ${now.total} at ${now.time} (${C.unstableAtLeast} or more)`, lines: [now.line], source: "rule" });
    else if (now.total >= C.watcherAtLeast) reasons.push({ level: "watcher", rule: "score", text: `Early-warning score ${now.total} at ${now.time} (${C.watcherAtLeast} or more)`, lines: [now.line], source: "rule" });
    if (three && C.watcherOnSingleThree) reasons.push({ level: "watcher", rule: "single", text: `${three.name} (${three.value}) alone scores 3 at ${now.time}`, lines: [now.line], source: "rule" });
    if (first && now.total - first.total >= C.watcherOnRise) reasons.push({ level: "watcher", rule: "rise", text: `The score rose from ${first.total} at ${first.time} to ${now.total} at ${now.time}`, lines: [first.line, now.line], source: "rule" });
  }
  for (const w of C.words) {
    const re = new RegExp(w.pattern, "i");
    for (const l of chart) {
      if (l.heading || l.copiedFrom || excluded.has(l.id)) continue;
      const m = l.text.match(re);
      // "If systolic is below 90, call rapid response" is a plan, not an event.
      if (!m || NOT.test(l.text.slice(0, m.index))) continue;
      const same = reasons.find((r) => r.rule === w.text);
      if (same) same.lines.push(l.id);
      else reasons.push({ level: w.level, rule: w.text, text: w.text, lines: [l.id], source: "rule" });
    }
  }
  const level = reasons.reduce<Severity>((a, r) => higher(a, r.level), "stable");
  return { level, plain: level, reasons, score: now, earlier: first };
}

/** True when the last vitals are older than vitalsMaxAgeHours at the handoff, or there are none. */
export function vitalsTooOld(vitals: Vitals[], handoffAt: string): boolean {
  const last = vitals[vitals.length - 1];
  if (!last) return true;
  return (minutes(handoffAt) ?? 0) - (minutes(last.time) ?? 0) > C.vitalsMaxAgeHours * 60;
}
export const VITALS_MAX_AGE_HOURS = C.vitalsMaxAgeHours;
