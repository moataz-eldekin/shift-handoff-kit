import { NextResponse } from "next/server";
import { requireHandoffAccess } from "@/lib/auth";
import { errorResponse, readJsonBody } from "@/lib/http";
import { signHandoff, unsign } from "@/lib/pipeline";
import { timesIn } from "@/lib/terms";
import type { ActionItem, Fact, HandoffContent, Severity, SummaryItem, WatchItem } from "@/lib/types";

const LEVELS: Severity[] = ["stable", "watcher", "unstable"];
type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((x): x is Row => Boolean(x) && typeof x === "object").slice(0, 40) : []);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * POST /api/handoffs/[id]/sign
 *   {severity, summary, actions, watch, flagsChecked, note?, confirmMissing?}   the outgoing clinician signs
 *   {undo: true}                                                                take the signature back
 * 409 with `unchecked` when a flag was not checked, or `missing` when an edit dropped an open item.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/handoffs/[id]/sign">) {
  const access = await requireHandoffAccess((await ctx.params).id, "owner");
  if (access instanceof NextResponse) return access;
  const { handoff, user } = access;
  const body = await readJsonBody(request);
  if (!body) return errorResponse({ title: "Check the request", message: "Send the handoff as JSON." });
  if (body.undo === true) {
    if (handoff.accepted) return errorResponse({ title: "Already accepted", message: `${handoff.accepted.by} has taken over this patient. Talk to them about any change.` }, 409);
    return NextResponse.json({ handoff: await unsign(handoff.id, user.name) });
  }
  if (!handoff.read || handoff.run.status !== "done") return errorResponse({ title: "Write it first", message: "Write the handoff before signing it." }, 409);
  if (handoff.signed) return errorResponse({ title: "Already signed", message: "This handoff is already signed." }, 409);
  const severity = body.severity as Severity;
  if (!LEVELS.includes(severity)) return errorResponse({ title: "Check the severity", message: "severity must be stable, watcher or unstable." });

  // The fact and line ids are kept only when they exist: the browser cannot add a source.
  const facts = new Map(handoff.read.facts.map((f) => [f.id, f]));
  const lines = new Set(handoff.chart.map((l) => l.id));
  const fs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && facts.has(x)) : []);
  const cs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && lines.has(x)) : []);
  const summary: SummaryItem[] = rows(body.summary).map((x) => ({ text: text(x.text, 1200), facts: fs(x.facts), cites: cs(x.cites) })).filter((x) => x.text);
  const actions: ActionItem[] = rows(body.actions)
    .map((x) => {
      const due = timesIn(text(x.due, 20))[0] ?? "";
      const own = fs(x.facts).map((id) => facts.get(id) as Fact);
      return { text: text(x.text, 300), due, dueDay: x.dueDay === "tomorrow" ? ("tomorrow" as const) : due ? ("today" as const) : undefined, owner: text(x.owner, 80), facts: fs(x.facts), cites: cs(x.cites), by: own.length ? undefined : ("clinician" as const) };
    })
    .filter((x) => x.text);
  const watch: WatchItem[] = rows(body.watch)
    .map((x) => ({ if: text(x.if, 400), then: text(x.then, 600), facts: fs(x.facts), cites: cs(x.cites), by: x.by === "app" ? ("app" as const) : fs(x.facts).length ? undefined : ("clinician" as const) }))
    .filter((x) => x.if && x.then);
  if (!summary.length) return errorResponse({ title: "Write the summary", message: "The patient summary is empty." });
  const content: HandoffContent = { summary, actions, watch };

  const result = await signHandoff(
    handoff.id,
    { content, severity, flagsChecked: Array.isArray(body.flagsChecked) ? body.flagsChecked.filter((x): x is string => typeof x === "string") : [], note: text(body.note, 500), confirmMissing: body.confirmMissing === true },
    { id: user.id, name: user.name },
  );
  if (result.unchecked) return NextResponse.json({ error: { title: "Check the flags first", message: `Tick each flag once you have checked it: ${result.unchecked.join(" ")}` }, unchecked: result.unchecked }, { status: 409 });
  if (result.missing) return NextResponse.json({ error: { title: "Your edits left something open out", message: `Still open in the chart: ${result.missing.join("; ")}. Add it back, or sign and leave it out on purpose.` }, missing: result.missing }, { status: 409 });
  return NextResponse.json({ handoff: result.handoff });
}
