"use client";

import { useSyncExternalStore } from "react";
import { formatDate } from "@/lib/format";

const never = () => () => {};

/** A timestamp in the reader's own time zone. The server sends it in UTC, and the browser swaps in local time once the page loads. */
export function LocalTime({ iso, timeOnly = false, className }: { iso: string; timeOnly?: boolean; className?: string }) {
  const text = (timeZone?: string) => (timeOnly ? new Date(iso).toLocaleTimeString("en-US", { timeZone }) : formatDate(iso, timeZone));
  const shown = useSyncExternalStore(
    never,
    () => text(),
    () => `${text("UTC")} UTC`,
  );
  return (
    <time dateTime={iso} className={className}>
      {shown}
    </time>
  );
}
