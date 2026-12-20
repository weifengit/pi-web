/**
 * A search query's literal terms. Whitespace separates terms and a double-quoted
 * run stays one exact phrase; every term must appear somewhere in the target.
 * A quote opens a phrase only at the start of a term, so `foo"bar` stays literal,
 * and an unclosed quote reads to the end. The caller supplies the query's fallback
 * when it holds no term at all (`""`).
 */
export function parseTerms(query: string): string[] {
  const terms: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of query) {
    if (char === '"' && (quoted || !current)) {
      if (quoted && current) terms.push(current);
      if (quoted) current = "";
      quoted = !quoted;
    } else if (!quoted && /\s/.test(char)) {
      if (current) terms.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current) terms.push(current);
  return terms;
}
