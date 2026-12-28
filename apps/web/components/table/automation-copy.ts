import { cutTo, type MadeNames } from "@tableurdb/core";

/** The longest name an automation takes. */
const LONGEST = 100;

/** What a copy is first called: a name none of its table's has. */
export function copyName(
  name: string,
  taken: readonly string[],
  names: MadeNames,
): string {
  const others = new Set(taken);
  let copied = shortened(name, (kept) => names.copy(kept));
  for (let index = 2; others.has(copied); index += 1) {
    copied = shortened(name, (kept) => names.copy(kept, index));
  }
  return copied;
}

/** The name loses its end, never the word that says it is a copy. */
function shortened(name: string, called: (kept: string) => string): string {
  return called(cutTo(name, LONGEST - called("").length));
}
