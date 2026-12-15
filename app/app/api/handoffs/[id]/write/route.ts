import { after, NextResponse } from "next/server";
import { requireHandoffAccess } from "@/lib/auth";
import { errorResponse } from "@/lib/http";
import { claimRun, runHandoff } from "@/lib/pipeline";
import { getHandoff } from "@/lib/store";

export const maxDuration = 300;

/**
 * POST /api/handoffs/[id]/write: Text to JSON reads the chart (cached), plain code settles the facts and the
 * severity, M1 writes the handoff, plain code checks it. Returns at once; the page polls GET /api/handoffs/[id].
 * Only the clinician handing over. A second request while one is running gets 409.
 */
export async function POST(_request: Request, ctx: RouteContext<"/api/handoffs/[id]/write">) {
  const access = await requireHandoffAccess((await ctx.params).id, "owner");
  if (access instanceof NextResponse) return access;
  if (access.handoff.signed) return errorResponse({ title: "Already signed", message: "Take back the signature before writing it again." }, 409);
  if (!(await claimRun(access.handoff.id))) return errorResponse({ title: "Already running", message: "This handoff is already being written." }, 409);
  after(() => runHandoff(access.handoff.id));
  return NextResponse.json({ handoff: await getHandoff(access.handoff.id) });
}
