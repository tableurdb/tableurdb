import { folded } from "@tableurdb/core";

/**
 * Whether a text holds every word typed, in any order, its case and its
 * accents put aside: how a short list is searched as one types. Nothing typed
 * is held by every text.
 */
export function holdsWords(typed: string): (text: string) => boolean {
  const words = folded(typed).split(/\s+/).filter(Boolean);
  return (text) => {
    const read = folded(text);
    return words.every((word) => read.includes(word));
  };
}
