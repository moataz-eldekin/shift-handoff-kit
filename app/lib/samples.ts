/**
 * Sample patients in test-data/patients/<slug>/:
 *   patient.json       name, age, sex, room, the day and the handoff time, and what the sample tests
 *   chart.md           the day's chart: orders, vital signs, labs and notes, with times
 *   readback.txt       what the night clinician says back (some leave a key point out on purpose)
 *   expected.json      the answer key: severity, what must and must not be in the handoff
 *   demo-results.json  a recorded live run (Text to JSON and M1's draft), replayed in demo mode and when
 *                      the live cap is used up
 *
 * All synthetic. No real patient data.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { TEST_DATA_DIR } from "./config";

export type SamplePatient = {
  slug: string;
  title: string;
  /** What the sample was built to test, in a few words, for the sample picker. */
  tests: string;
  patient: { name: string; age?: number; sex?: string; room: string; reason: string };
  date: string;
  handoffAt: string;
};

export type DemoResults = {
  /** Text to JSON output, keyed by readKey(). */
  read: Record<string, unknown>;
  /** M1's draft JSON, keyed by draftKey(messages). */
  drafts: Record<string, unknown>;
};

const DIR = path.join(TEST_DATA_DIR, "patients");
const SAFE = /^[a-z0-9-]+$/;

export async function listSamples(): Promise<SamplePatient[]> {
  let slugs: string[] = [];
  try {
    slugs = await fs.readdir(DIR);
  } catch {
    return [];
  }
  const out: SamplePatient[] = [];
  for (const slug of slugs.filter((s) => SAFE.test(s)).sort()) {
    try {
      out.push({ ...JSON.parse(await fs.readFile(path.join(DIR, slug, "patient.json"), "utf8")), slug });
    } catch {
      // not a sample folder
    }
  }
  return out;
}

export async function loadSample(slug: string): Promise<{ sample: SamplePatient; chart: string } | undefined> {
  if (!SAFE.test(slug)) return undefined;
  try {
    const dir = path.join(DIR, slug);
    const sample = { ...JSON.parse(await fs.readFile(path.join(dir, "patient.json"), "utf8")), slug } as SamplePatient;
    return { sample, chart: await fs.readFile(path.join(dir, "chart.md"), "utf8") };
  } catch {
    return undefined;
  }
}

/** The sample's read-back, for the "Use a sample read-back" button. */
export async function sampleReadback(slug: string | undefined): Promise<string | undefined> {
  if (!slug || !SAFE.test(slug)) return undefined;
  try {
    return (await fs.readFile(path.join(DIR, slug, "readback.txt"), "utf8")).trim();
  } catch {
    return undefined;
  }
}

export async function demoResults(slug: string | undefined): Promise<DemoResults | undefined> {
  if (!slug || !SAFE.test(slug)) return undefined;
  try {
    const r = JSON.parse(await fs.readFile(path.join(DIR, slug, "demo-results.json"), "utf8")) as Partial<DemoResults>;
    return { read: r.read ?? {}, drafts: r.drafts ?? {} };
  } catch {
    return undefined;
  }
}
