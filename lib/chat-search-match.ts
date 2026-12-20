/** One contiguous match range in a text, half-open (`start` inclusive, `end` exclusive). */
export interface MatchSpan {
  start: number;
  end: number;
}

/**
 * Every occurrence of every term in `text`, case-insensitive and literal.
 * Overlapping occurrences merge into one span so React's highlighted runs stay
 * non-overlapping (and DOM Range highlights still cover every matched word).
 */
export function findMatchSpans(text: string, terms: readonly string[]): MatchSpan[] {
  if (text === "" || terms.length === 0) return [];
  const lower = text.toLowerCase();
  const spans: MatchSpan[] = [];
  for (const raw of terms) {
    const term = raw.toLowerCase();
    if (term === "") continue;
    let from = 0;
    while (from <= lower.length) {
      const at = lower.indexOf(term, from);
      if (at < 0) break;
      spans.push({ start: at, end: at + term.length });
      from = at + Math.max(1, term.length);
    }
  }
  if (spans.length === 0) return [];
  spans.sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: MatchSpan[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/** Splits text into plain and matched segments for rendering with `<mark>`. */
export function highlightSegments(text: string, terms: readonly string[]): HighlightSegment[] {
  const spans = findMatchSpans(text, terms);
  if (spans.length === 0) return text === "" ? [] : [{ text, match: false }];
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) segments.push({ text: text.slice(cursor, span.start), match: false });
    segments.push({ text: text.slice(span.start, span.end), match: true });
    cursor = span.end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
}

/** Number of distinct matched spans, used for result summaries. */
export function countMatchSpans(text: string, terms: readonly string[]): number {
  return findMatchSpans(text, terms).length;
}
