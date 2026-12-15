/**
 * Who is logged in, and what they may do.
 *   admin:    manages provider accounts, sees every patient (read-only)
 *   provider: sees every patient on the unit; signs out the patients they added, and takes over the others
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { readSessionToken, SESSION_COOKIE } from "./session";
import { getHandoff, getUser } from "./store";
import type { Handoff, Role, User } from "./types";

export async function getCurrentUser(): Promise<User | null> {
  const id = readSessionToken((await cookies()).get(SESSION_COOKIE)?.value);
  return id ? ((await getUser(id)) ?? null) : null;
}

/** For pages: redirect to /login (or home) unless the user has the role. */
export async function requirePageUser(role?: Role): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (role && user.role !== role) redirect("/");
  return user;
}

/** For API routes: returns the user, or a 401/403 response to send back. */
export async function requireApiUser(role?: Role): Promise<User | NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: { title: "Please log in", message: "Your session has ended. Log in again." } }, { status: 401 });
  }
  if (role && user.role !== role) {
    return NextResponse.json(
      { error: { title: "Not allowed", message: role === "admin" ? "Only the admin can do this." : "Only providers can hand over patients." } },
      { status: 403 },
    );
  }
  return user;
}

/**
 * Loads a patient for an API route.
 *   "view"   anyone on the unit
 *   "owner"  the clinician handing over: read, edit, sign, delete
 *   "taker"  any other clinician: the read-back and accepting
 */
export async function requireHandoffAccess(id: string, as: "view" | "owner" | "taker" = "view"): Promise<{ user: User; handoff: Handoff } | NextResponse> {
  const user = await requireApiUser();
  if (user instanceof NextResponse) return user;
  const handoff = await getHandoff(id);
  if (!handoff) return NextResponse.json({ error: { title: "Not found", message: "That patient does not exist." } }, { status: 404 });
  const owner = handoff.provider.id === user.id;
  if (as === "owner" && !owner) {
    return NextResponse.json({ error: { title: "Read only", message: `Only ${handoff.provider.name}, who is handing this patient over, can do that.` } }, { status: 403 });
  }
  if (as === "taker" && user.role !== "provider") {
    return NextResponse.json({ error: { title: "Read only", message: "Only the clinician taking over can accept a patient." } }, { status: 403 });
  }
  if (as === "taker" && owner) {
    return NextResponse.json({ error: { title: "Another clinician takes over", message: "The clinician who hands a patient over cannot also accept them. Log in as the one taking over." } }, { status: 403 });
  }
  return { user, handoff };
}
