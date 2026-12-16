/** Small formatters and orders shared by the server and the browser (no Node imports). */
import { SEVERITY_LABELS } from "./labels";
import type { ActionItem, Fact, Handoff, HandoffContent, Severity, WatchItem } from "./types";

export function formatDate(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone });
}

/** "2026-08-14" -> "Aug 14, 2026" (no time zone shift). */
export function formatDay(day: string): string {
  const m = day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return day;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** "22:00", "Tomorrow 06:00", "After midnight", "Tomorrow", "No time given". */
export function dueLabel(a: Pick<ActionItem, "due" | "dueDay">): string {
  if (!a.due) return a.dueDay === "tomorrow" ? "Tomorrow" : "No time given";
  if (a.dueDay === "tomorrow") return a.due === "00:00" ? "After midnight" : `Tomorrow ${a.due}`;
  return a.due;
}

/** "If potassium is below 3.5", or the app's own "No plan is written for this patient". */
export function planLabel(w: Pick<WatchItem, "if" | "by">): string {
  return w.by === "app" ? w.if : `If ${w.if}`;
}

/** The chart's own words for a code status with a limit, when they say more than the label: "DNR, but a breathing tube is OK". */
export function codeDetail(code: Fact | undefined): string | null {
  if (!code?.quote || !code.found || code.code === "full_code") return null;
  const more = code.quote.replace(/code status|changed to|\b(dnr|dni|is|now|order)\b/gi, "").replace(/[^a-z]/gi, "");
  return more.length > 4 ? code.quote : null;
}

export type HandoffStatus = "new" | "working" | "review" | "signed" | "accepted" | "error";

export function handoffStatus(h: Pick<Handoff, "run" | "signed" | "accepted">): HandoffStatus {
  if (h.accepted) return "accepted";
  if (h.signed) return "signed";
  if (h.run.status === "running") return "working";
  if (h.run.status === "error") return "error";
  if (h.run.status !== "done") return "new";
  return "review";
}

export const STATUS_LABELS: Record<HandoffStatus, string> = {
  new: "Not read yet",
  working: "Reading",
  review: "Ready to sign",
  signed: "Waiting for read-back",
  accepted: "Accepted",
  error: "Needs attention",
};

const RANK: Record<Severity, number> = { unstable: 0, watcher: 1, stable: 2 };

/** The level that counts now: what the clinician signed, else what the app suggests. */
export function levelOf(h: Pick<Handoff, "signed" | "read">): Severity | undefined {
  return h.signed?.severity ?? h.read?.severity.level;
}

/** What the night team gets: the signed handoff, else the draft. */
export function contentOf(h: Pick<Handoff, "signed" | "read">): HandoffContent | undefined {
  return h.signed ?? h.read?.draft;
}

/** The unit's order: sickest first, patients not read yet at the top, then by room. */
export function unitOrder(a: Handoff, b: Handoff): number {
  const rank = (h: Handoff) => {
    const l = levelOf(h);
    return l ? RANK[l] : -1;
  };
  return rank(a) - rank(b) || a.patient.room.localeCompare(b.patient.room, undefined, { numeric: true });
}

export { SEVERITY_LABELS };
