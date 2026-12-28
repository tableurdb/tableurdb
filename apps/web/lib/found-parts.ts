import { searchTerms } from "@tableurdb/core";

/** What was typed as a pattern that holds it alone: none of it is one. */
export function literalPattern(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);
}

/** The most a text marks: past them, a letter searched would mark them all. */
const MARKS = 50;

/**
 * A text cut where it holds the words searched for (`searchTerms`), in any
 * case: put together again, the parts are the text.
 */
export function foundParts(
  text: string,
  search: string,
): Array<{ text: string; found: boolean }> {
  const terms = searchTerms(search);
  if (terms.length === 0 || text === "") return [{ text, found: false }];
  // The longest first: of "par" and "paris", "Paris" holds the second.
  const pattern = terms
    .toSorted((a, b) => b.length - a.length)
    .map(literalPattern)
    .join("|");
  const parts: Array<{ text: string; found: boolean }> = [];
  let at = 0;
  let marks = 0;
  for (const match of text.matchAll(new RegExp(pattern, "giu"))) {
    if (marks === MARKS) break;
    marks += 1;
    if (match.index > at) {
      parts.push({ text: text.slice(at, match.index), found: false });
    }
    parts.push({ text: match[0], found: true });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), found: false });
  return parts;
}
