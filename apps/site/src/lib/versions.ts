import { getCollection, type CollectionEntry } from "astro:content";

export type Version = CollectionEntry<"releases">;

const rank = (tag: string) =>
  tag
    .slice(1)
    .split(".")
    .reduce((sum, part) => sum * 1000 + Number(part), 0);

/** The versions of TableurDB, the latest first. */
export async function versions(): Promise<Version[]> {
  return (await getCollection("releases")).sort(
    (a, b) => rank(b.data.tag) - rank(a.data.tag),
  );
}

/** A version's number, without the `v` of its tag. */
export const numberOf = (version: Version) => version.data.tag.slice(1);

/** The page of a version's notes: they are in English alone. */
export const addressOf = (version: Version) =>
  `/releases/${numberOf(version)}/`;

/** The moment a version was published; its day alone when no more is known. */
export const publishedAt = (version: Version) =>
  version.data.published ?? `${version.data.date}T00:00:00Z`;

/** A day as a reader of the language writes it. */
export const dayIn = (language: "en" | "fr") => {
  const format = new Intl.DateTimeFormat(
    language === "fr" ? "fr-FR" : "en-GB",
    {
      dateStyle: "long",
      timeZone: "UTC",
    },
  );
  return (version: Version) => format.format(new Date(version.data.date));
};

/** What a search engine shows of a text: its first words, cut at a space. */
export function shortened(text: string, most = 158): string {
  if (text.length <= most) return text;
  const start = text.slice(0, most - 3);
  return `${start.slice(0, start.lastIndexOf(" "))}…`;
}
