"use client";

/**
 * A timestamp shown as a long date ("December 8, 2026") in the reader's own time zone.
 * The server renders it in UTC; the browser corrects it, so a review just after midnight
 * shows the reader's date, not the server's.
 */
export function LocalDay({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} suppressHydrationWarning>
      {new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
    </time>
  );
}
