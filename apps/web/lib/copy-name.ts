import { cutTo, type MadeNames } from "@tableurdb/core";

/**
 * What a copy is first called: a name none of those beside it has, `longest`
 * characters at most.
 */
export function copyName(
  name: string,
  taken: readonly string[],
  names: MadeNames,
  longest: number,
): string {
  const others = new Set(taken);
  // The name loses its end, never the word that says it is a copy.
  const called = (index?: number) =>
    names.copy(cutTo(name, longest - names.copy("", index).length), index);
  let copied = called();
  for (let index = 2; others.has(copied); index += 1) copied = called(index);
  return copied;
}
