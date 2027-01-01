/** A text's words, in small letters and without their accents. */
function wordsOf(text: string): string[] {
  return (
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** How many letters two words begin with alike. */
function sharedStart(one: string, other: string): number {
  let at = 0;
  while (at < one.length && one[at] === other[at]) at += 1;
  return at;
}

/**
 * Whether the words the index found in a page say what was typed. It shortens
 * a word it does not know until another begins alike, down to one letter:
 * "kubernetes" was answered a page that says "K". Each word typed must begin
 * one of those found, or share with it half its letters, three at least:
 * "copies" is said by "copy".
 */
export function saysWhatWasTyped(
  typed: string,
  found: readonly string[],
): boolean {
  const held = found.flatMap(wordsOf);
  return wordsOf(typed).every((word) => {
    const enough = Math.min(
      word.length,
      Math.max(3, Math.ceil(word.length / 2)),
    );
    return held.some((other) => sharedStart(word, other) >= enough);
  });
}
