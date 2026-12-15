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

/**
 * The vital signs as they stand at the last line: each value is the newest one, no older than vitalsMaxAgeHours
 * before that line. "BP 112/60" alone at 18:30 does not wipe out the heart rate and the fever of 17:00.
 */
export function current(vitals: Vitals[]): { now: Vitals; from: Map<keyof Vitals, Vitals> } | undefined {
  const last = vitals[vitals.length - 1];
  if (!last) return undefined;
  const recent = vitals.filter((v) => (minutes(last.time) ?? 0) - (minutes(v.time) ?? 0) <= C.vitalsMaxAgeHours * 60);
  const now: Vitals = { line: last.line, time: last.time, oxygen: false };
  const from = new Map<keyof Vitals, Vitals>();
  const take = (key: keyof Vitals, also: Array<keyof Vitals> = []) => {
    const v = [...recent].reverse().find((x) => x[key] !== undefined);
    if (!v) return;
    from.set(key, v);
    for (const k of [key, ...also]) Object.assign(now, { [k]: v[k] });
  };
  take("rr");
  take("spo2");
  take("oxygenText", ["oxygen"]);
  take("systolic", ["diastolic"]);
  take("hr");
  take("tempC", ["tempText"]);
  take("alert", ["mental"]);
  return { now, from };
}

export function score(v: Vitals, scale2: boolean, from: Map<keyof Vitals, Vitals> = new Map()): Score {
  const parts: ScorePart[] = [];
  const missing: string[] = [];
  const old = (key: keyof Vitals) => (from.get(key) && from.get(key)!.time !== v.time ? { time: from.get(key)!.time } : {});
  const add = (name: string, key: keyof Vitals, value: number | undefined, band: Band, show: string) => {
    if (value === undefined) missing.push(name.toLowerCase());
    else parts.push({ name, value: show, points: points(band, value), ...old(key) });
  };
  add("Breathing rate", "rr", v.rr, C.bands.rr, `${v.rr}`);
  const oxygenBand = scale2 ? (v.oxygen ? C.bands.spo2Scale2Oxygen : C.bands.spo2Scale2Air) : C.bands.spo2;
  add("Oxygen saturation", "spo2", v.spo2, oxygenBand, `${v.spo2}%${scale2 ? " (target 88 to 92%)" : ""}`);
  if (v.oxygen) parts.push({ name: "On oxygen", value: v.oxygenText ?? "yes", points: C.oxygenPoints, ...old("oxygenText") });
  add("Systolic blood pressure", "systolic", v.systolic, C.bands.systolic, `${v.systolic}`);
  add("Heart rate", "hr", v.hr, C.bands.hr, `${v.hr}`);
  // Rounded to one decimal, as the bands are written (102.2 F is 39.0 C, 102.6 F is 39.2 C).
  const temp = v.tempC === undefined ? undefined : Math.round(v.tempC * 10) / 10;
  add("Temperature", "tempC", temp, C.bands.tempC, v.tempText ?? `${temp} C`);
  if (v.alert === undefined) missing.push("alertness");
  else parts.push({ name: "Alertness", value: v.mental ?? "alert", points: v.alert ? 0 : C.notAlertPoints, ...old("alert") });
  const lines = [...new Set([v.line, ...[...from.values()].map((x) => x.line)])];
  return { total: parts.reduce((n, p) => n + p.points, 0), parts, missing, line: v.line, lines, time: v.time, scale2 };
}

const NOT = /\b(no|not|never|if|unless|consider|would|call|for)\b[^.,;]{0,25}$/i;

export function plainSeverity(vitals: Vitals[], chart: ChartLine[], excluded: Set<string>): SeverityResult {
  const reasons: SeverityReason[] = [];
  const scale2 = Boolean(oxygenTarget(chart.filter((l) => !excluded.has(l.id))));
  const cur = current(vitals);
  const now = cur ? score(cur.now, scale2, cur.from) : undefined;
  // The first full set of the day is what the last one is compared with.
  const full = (v: Vitals) => [v.rr, v.spo2, v.systolic, v.hr, v.tempC].filter((x) => x !== undefined).length >= 4;
  const start = vitals.find(full) ?? vitals[0];
  const first = start && start !== vitals[vitals.length - 1] ? score(start, scale2) : undefined;
  if (now) {
    const three = now.parts.find((p) => p.points >= 3);
    if (now.total >= C.unstableAtLeast) reasons.push({ level: "unstable", rule: "score", text: `Early-warning score ${now.total} at ${now.time} (${C.unstableAtLeast} or more)`, lines: now.lines, source: "rule" });
    else if (now.total >= C.watcherAtLeast) reasons.push({ level: "watcher", rule: "score", text: `Early-warning score ${now.total} at ${now.time} (${C.watcherAtLeast} or more)`, lines: now.lines, source: "rule" });
    if (three && C.watcherOnSingleThree) reasons.push({ level: "watcher", rule: "single", text: `${three.name} (${three.value}) alone scores 3 at ${three.time ?? now.time}`, lines: now.lines, source: "rule" });
    if (first && now.total - first.total >= C.watcherOnRise) reasons.push({ level: "watcher", rule: "rise", text: `The score rose from ${first.total} at ${first.time} to ${now.total} at ${now.time}`, lines: [...new Set([first.line, ...now.lines])], source: "rule" });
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
