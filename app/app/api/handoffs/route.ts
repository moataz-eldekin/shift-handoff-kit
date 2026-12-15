import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import unit from "@/config/unit.json";
import { requireApiUser } from "@/lib/auth";
import { isDemoMode, MAX_CHART_CHARS } from "@/lib/config";
import { errorResponse, readJsonBody } from "@/lib/http";
import { parseChart } from "@/lib/parse";
import { loadSample } from "@/lib/samples";
import { getProvider, saveHandoff } from "@/lib/store";
import { pad, timesIn } from "@/lib/terms";
import type { Handoff } from "@/lib/types";

/**
 * POST /api/handoffs: add one patient to the handoff (providers only).
 *   {sample: "<slug>"}                                                a sample from test-data/patients/
 *   {name, room, reason, chart, age?, sex?, date?, handoffAt?}        a pasted chart
 * The chart is split into timed lines here. Nothing is sent to Sully until the provider presses Write the handoff.
 */
export async function POST(request: Request) {
  const user = await requireApiUser("provider");
  if (user instanceof NextResponse) return user;
  const provider = await getProvider(user.id);
  if (!provider) return errorResponse({ title: "Not allowed", message: "Only providers can hand over patients." }, 403);

  let fields = (await readJsonBody(request)) ?? {};
  let sample: string | undefined;
  let sourceName = "Pasted chart";
  if (typeof fields.sample === "string") {
    const loaded = await loadSample(fields.sample);
    if (!loaded) return errorResponse({ title: "Not found", message: "That sample patient does not exist." }, 404);
    const s = loaded.sample;
    fields = { ...s.patient, date: s.date, handoffAt: s.handoffAt, chart: loaded.chart };
    sample = s.slug;
    sourceName = `Sample patient: ${s.title}`;
  }
  const chart = String(fields.chart ?? "").replace(/\r\n/g, "\n").trim();
  if (chart.length > MAX_CHART_CHARS) return errorResponse({ title: "Too long", message: `The chart can be at most ${MAX_CHART_CHARS.toLocaleString()} characters. Paste today's entries only.` });
  const name = String(fields.name ?? "").trim().slice(0, 120);
  const room = String(fields.room ?? "").trim().slice(0, 20);
  const reason = String(fields.reason ?? "").trim().slice(0, 160);
  if (!name || !room) return errorResponse({ title: "Check the form", message: "Add the patient's name and room." });
  if (!reason) return errorResponse({ title: "Check the form", message: "Say why the patient is in the hospital, in a few words." });
  const now = new Date();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(fields.date ?? "")) ? String(fields.date) : `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const handoffAt = timesIn(String(fields.handoffAt ?? ""))[0] ?? unit.handoffAt;
  const lines = parseChart(chart, date);
  if (lines.filter((l) => !l.heading).length < 4) return errorResponse({ title: "Check the chart", message: "Paste the day's chart: orders, vital signs, labs and notes, one entry per line under headings." });
  if (!lines.some((l) => l.time)) return errorResponse({ title: "Add the times", message: "No line of the chart has a time. The newest entry wins, so every order, vital sign and note needs the time it was written, for example \"- 07:15 Code status: Full code\" or \"### 12:40 Progress note\"." });

  const iso = now.toISOString();
  const ageNum = Number(fields.age);
  const handoff: Handoff = {
    id: randomUUID(),
    createdAt: iso,
    updatedAt: iso,
    demo: isDemoMode(),
    provider: { id: provider.id, name: provider.name, credentials: provider.credentials, specialty: provider.specialty },
    patient: { name, age: fields.age !== undefined && fields.age !== "" && Number.isInteger(ageNum) && ageNum >= 0 && ageNum < 130 ? ageNum : undefined, sex: String(fields.sex ?? "").trim().slice(0, 20) || undefined, room, reason },
    date,
    handoffAt,
    chartText: chart,
    chart: lines,
    sample,
    sourceName,
    run: { status: "idle" },
    log: [{ at: iso, by: user.name, text: `Added ${sample ? "a sample patient" : "a patient from a pasted chart"}.` }],
    calls: [],
  };
  await saveHandoff(handoff);
  return NextResponse.json({ id: handoff.id }, { status: 201 });
}
