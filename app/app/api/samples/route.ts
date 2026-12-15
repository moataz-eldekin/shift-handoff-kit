import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { listSamples } from "@/lib/samples";

/** GET /api/samples: the synthetic sample patients in test-data/patients/. */
export async function GET() {
  const user = await requireApiUser();
  if (user instanceof NextResponse) return user;
  return NextResponse.json({ samples: await listSamples() });
}
