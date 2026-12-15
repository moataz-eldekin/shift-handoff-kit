import { NextResponse } from "next/server";
import { requireHandoffAccess } from "@/lib/auth";
import { errorResponse, readJsonBody } from "@/lib/http";
import { acceptHandoff } from "@/lib/pipeline";

/**
 * POST /api/handoffs/[id]/accept {readback, ticked: ["task-1"], question?}
 * The clinician taking over reads the handoff back. Plain code checks the read-back on the server; 409 with
 * `missing` while a key point was neither said nor ticked. Never the clinician who signed it.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/handoffs/[id]/accept">) {
  const access = await requireHandoffAccess((await ctx.params).id, "taker");
  if (access instanceof NextResponse) return access;
  const { handoff, user } = access;
  if (!handoff.signed) return errorResponse({ title: "Not signed yet", message: `${handoff.provider.name} has not signed this handoff.` }, 409);
  if (handoff.accepted) return errorResponse({ title: "Already accepted", message: `${handoff.accepted.by} has taken over this patient.` }, 409);
  const body = await readJsonBody(request);
  const readback = String(body?.readback ?? "").trim().slice(0, 4000);
  if (readback.length < 20) return errorResponse({ title: "Read it back", message: "Say the handoff back in your own words first." });
  const ticked = Array.isArray(body?.ticked) ? body.ticked.filter((x): x is string => typeof x === "string") : [];
  const result = await acceptHandoff(handoff.id, { readback, ticked, question: String(body?.question ?? "").trim().slice(0, 500) }, { id: user.id, name: user.name });
  if (result.missing) return NextResponse.json({ error: { title: "Some key points were not said", message: `Say them, or tick that you have them: ${result.missing.join("; ")}.` }, missing: result.missing }, { status: 409 });
  return NextResponse.json({ handoff: result.handoff });
}
