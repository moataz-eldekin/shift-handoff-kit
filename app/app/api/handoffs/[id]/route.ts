import { NextResponse } from "next/server";
import { requireHandoffAccess } from "@/lib/auth";
import { deleteHandoff } from "@/lib/store";

export async function GET(_request: Request, ctx: RouteContext<"/api/handoffs/[id]">) {
  const access = await requireHandoffAccess((await ctx.params).id);
  if (access instanceof NextResponse) return access;
  return NextResponse.json({ handoff: access.handoff });
}

export async function DELETE(_request: Request, ctx: RouteContext<"/api/handoffs/[id]">) {
  const access = await requireHandoffAccess((await ctx.params).id, "owner");
  if (access instanceof NextResponse) return access;
  await deleteHandoff(access.handoff.id);
  return new NextResponse(null, { status: 204 });
}
