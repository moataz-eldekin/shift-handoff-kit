import { Badge } from "@/components/ui/Badge";
import { SEVERITY_LABELS } from "@/lib/labels";
import type { Severity } from "@/lib/types";

/** Unstable is the one ink-filled badge; Watcher uses the accent. No red anywhere. */
export function SeverityBadge({ level }: { level: Severity }) {
  if (level === "unstable") return <Badge className="!bg-ink !text-paper">{SEVERITY_LABELS.unstable}</Badge>;
  if (level === "watcher") return <Badge tone="sky">{SEVERITY_LABELS.watcher}</Badge>;
  return <Badge tone="outline">{SEVERITY_LABELS.stable}</Badge>;
}
