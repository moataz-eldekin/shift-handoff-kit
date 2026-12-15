/** Labels shared by plain code, the pages and the exports. Browser-safe. */
import type { CodeStatus, FactKind, FlagKind, Severity } from "./types";

export const CODE_LABELS: Record<CodeStatus, string> = {
  full_code: "Full code",
  dnr: "DNR",
  dni: "DNI",
  dnr_dni: "DNR/DNI",
  comfort_care: "Comfort care",
  limited: "Limited code",
};

export const SEVERITY_LABELS: Record<Severity, string> = { stable: "Stable", watcher: "Watcher", unstable: "Unstable" };

export const KIND_LABELS: Record<FactKind, string> = {
  problem: "Problem",
  task: "Task",
  pending: "Pending result",
  plan: "If/then plan",
  medicine: "Medicine change",
  diet: "Diet",
  allergy: "Allergy",
  code: "Code status",
};

export const FLAG_LABELS: Record<FlagKind, string> = {
  code_status: "Code status",
  medicine: "Entries disagree",
  copied: "Old line copied forward",
  other_patient: "Another patient",
  done_unsure: "Maybe done",
  overdue: "Overdue",
  unread: "Not on the list",
  no_plan: "No plan written",
  no_vitals: "Old vital signs",
  no_code: "No code status",
};
