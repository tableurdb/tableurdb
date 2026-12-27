import { getCollection } from "astro:content";
import type { Language } from "./words";

/** The pages of a language, each with its address and the pages under it. */
export async function pagesOf(language: Language) {
  const all = await getCollection("pages");
  const mine = all.filter(({ id }) => id.startsWith(`${language}/`));
  const theirs = all.filter(({ id }) => !id.startsWith(`${language}/`));
  const names = (entries: typeof all) =>
    entries
      .map(({ id }) => id.slice(3))
      .sort()
      .join(" ");
  if (names(mine) !== names(theirs)) {
    throw new Error("A page is missing in one of the languages");
  }
  return mine.map((entry) => {
    const slug = entry.id.slice(3);
    return {
      slug,
      entry,
      children: mine
        .filter(({ id }) => id.startsWith(`${entry.id}/`))
        .sort((a, b) => a.data.order - b.data.order),
    };
  });
}
