/**
 * The words one search looks for at most, each in every field: past them it
 * is a sentence, looked for as it is.
 */
const SEARCH_WORDS = 5;

/**
 * Words between quotes, a quote still open included: a search is read while
 * it is typed. Then a word alone. A quote inside a word is a character of it.
 */
const TERM = /["“„«]([^"“”„«»]+)(?:["”“»]|$)|\S+/gu;

/**
 * What a search looks for: each of its words, wherever it is in the row, so
 * that a name and a town find the row that holds one in each field. Words
 * between quotes are looked for together, as written.
 */
export function searchTerms(search: string | undefined): string[] {
  const whole = search?.trim() ?? "";
  const terms = new Map<string, string>();
  for (const [word, quoted] of whole.matchAll(TERM)) {
    const term = quoted?.trim() || word.trim();
    const same = term.toLowerCase();
    if (!terms.has(same)) terms.set(same, term);
  }
  return terms.size > SEARCH_WORDS ? [whole] : [...terms.values()];
}
