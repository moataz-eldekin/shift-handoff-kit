import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { contentOf, dueLabel, handoffStatus, levelOf, SEVERITY_LABELS, STATUS_LABELS, unitOrder, planLabel } from "@/lib/format";
import { listHandoffs } from "@/lib/store";

const cell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : String(v);
  // A cell starting with =, +, - or @ is read as a formula by spreadsheets: neutralize it.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** GET /api/handoffs/export: one CSV row per patient, for whoever audits handoffs. */
export async function GET() {
  const user = await requireApiUser();
  if (user instanceof NextResponse) return user;
  const list = (await listHandoffs()).filter((h) => h.read).sort(unitOrder);
  const head = ["date", "handoff_at", "room", "patient", "status", "severity", "severity_from_rules", "severity_from_m1", "early_warning_score", "code_status", "allergies", "actions", "if_then_plans", "flags", "draft_checks", "signed_by", "signed_at", "edited", "left_out_on_purpose", "accepted_by", "accepted_at", "key_points_said", "key_points_ticked", "question"];
  const rows = list.map((h) => {
    const r = h.read!;
    const c = contentOf(h)!;
    return [
      h.date,
      h.handoffAt,
      h.patient.room,
      h.patient.name,
      STATUS_LABELS[handoffStatus(h)],
      SEVERITY_LABELS[levelOf(h)!],
      SEVERITY_LABELS[r.severity.plain],
      r.severity.m1 ? SEVERITY_LABELS[r.severity.m1] : "",
      r.severity.score?.total ?? "",
      r.codeStatus?.text ?? "Not written",
      r.allergies.map((a) => a.text).join("; "),
      c.actions.map((a) => `${dueLabel(a)}: ${a.text}${a.owner ? ` (${a.owner})` : ""}`).join("; "),
      c.watch.map((w) => `${planLabel(w)}: ${w.then}`).join("; "),
      r.flags.map((f) => f.text).join(" "),
      r.draft.passed ? "Passed" : `Failed: ${[...new Set(r.draft.issues.map((i) => i.check))].join(", ")}`,
      h.signed?.by ?? "",
      h.signed?.at ?? "",
      h.signed ? (h.signed.edited ? "yes" : "no") : "",
      h.signed?.leftOut.join("; ") ?? "",
      h.accepted?.by ?? "",
      h.accepted?.at ?? "",
      h.accepted ? h.accepted.points.filter((p) => p.said).length : "",
      h.accepted ? h.accepted.points.filter((p) => p.ticked).length : "",
      h.accepted?.question ?? "",
    ];
  });
  const csv = [head, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
  return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="shift-handoffs-${new Date().toISOString().slice(0, 10)}.csv"` } });
}
