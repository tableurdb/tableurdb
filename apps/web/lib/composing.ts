import type { KeyboardEvent } from "react";

/**
 * Whether a key belongs to the word being composed (Japanese, Chinese,
 * Korean): Enter then chooses the word and Escape drops it, and neither
 * ends the edit. Safari says a composition is over before the Enter that
 * ended it: that key keeps the code of one the input method took.
 */
export function composing(event: KeyboardEvent): boolean {
  if (event.nativeEvent.isComposing) return true;
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- nothing else tells Safari's
  return event.keyCode === 229;
}
