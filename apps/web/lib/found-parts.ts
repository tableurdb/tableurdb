import { accentPattern, searchTerms } from "@tableurdb/core";

/** The most a text marks: past them, a letter searched would mark them all. */
const MARKS = 50;

/** The last search read: every cell of a page asks for the same one. */
const last: { search?: string; words: readonly RegExp[]; any?: RegExp } = {
  words: [],
};

/** The words searched for as patterns: each, and whichever comes first. */
function patternsOf(search: string): typeof last {
  if (last.search === search) return last;
  // The longest first: of "par" and "paris", "Paris" holds the second.
  const patterns = searchTerms(search)
    .toSorted((a, b) => b.length - a.length)
    .map((term) => accentPattern(term));
  last.search = search;
  last.words = patterns.map((pattern) => new RegExp(pattern, "iu"));
  last.any =
    patterns.length > 0 ? new RegExp(patterns.join("|"), "giu") : undefined;
  return last;
}

/** Whether a text holds each word searched for, as the server finds a row. */
export function holdsSearch(text: string, search: string): boolean {
  return patternsOf(search).words.every((word) => word.test(text));
}

/**
 * A text cut where it holds the words searched for (`searchTerms`), whatever
 * their case and accents: put together again, the parts are the text.
 */
export function foundParts(
  text: string,
  search: string,
): Array<{ text: string; found: boolean }> {
  const { any } = patternsOf(search);
  if (!any || text === "") return [{ text, found: false }];
  const parts: Array<{ text: string; found: boolean }> = [];
  let at = 0;
  let marks = 0;
  for (const match of text.matchAll(any)) {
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
