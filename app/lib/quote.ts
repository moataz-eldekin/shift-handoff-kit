/** Finding a cited quote inside a source. Shared by the server (validation) and the browser (highlighting). */

export function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’“”"'`]/g, "")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** A normalized copy of the text with a map back to original offsets. `loose` keeps letters, digits and decimal points only. */
function normalized(text: string, loose: boolean): { norm: string; map: number[] } {
  const map: number[] = [];
  let norm = "";
  let lastSpace = false;
  for (let i = 0; i < text.length; i++) {
    let ch = text[i].toLowerCase();
    if (loose) {
      if (!/[a-z0-9.]/.test(ch)) continue;
    } else {
      if (/[‘’“”"'`]/.test(ch)) continue;
      if (/[–—]/.test(ch)) ch = "-";
      if (/[\s|]/.test(ch)) {
        if (lastSpace || norm.length === 0) continue;
        ch = " ";
        lastSpace = true;
      } else lastSpace = false;
    }
    norm += ch;
    map.push(i);
  }
  return { norm, map };
}

/**
 * Where a quote sits in the source text (for highlighting), or null. Ignores case, quotes and
 * extra spaces. A quote from a table row ("Hemoglobin A1c 7.6 H 4.0-5.6 %") is also found when
 * the page has column bars or other punctuation between the cells.
 */
export function findQuote(text: string, quote: string | null | undefined): { start: number; end: number } | null {
  if (!quote) return null;
  const q = normalizeForMatch(quote).replace(/\|/g, " ").replace(/\s+/g, " ").replace(/[.;,]+$/, "").trim();
  if (q.length < 3) return null;
  for (const loose of [false, true]) {
    const { norm, map } = normalized(text, loose);
    const needle = loose ? q.replace(/[^a-z0-9.]/g, "") : q;
    if (loose && needle.length < 8) return null;
    const at = norm.indexOf(needle);
    if (at >= 0) return { start: map[at], end: map[at + needle.length - 1] + 1 };
  }
  return null;
}
