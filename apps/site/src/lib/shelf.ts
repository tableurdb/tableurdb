import { getCollection, type CollectionEntry } from "astro:content";

export type Doc = CollectionEntry<"docs">;

const GROUPS = [
  ["use", "Use TableurDB"],
  ["connect", "Connect"],
  ["integrate", "Integrations"],
  ["operate", "Install and operate"],
  ["trust", "Security and accessibility"],
] as const;

export const addressOf = (doc: Doc) => `/docs/${doc.data.path}/`;

/** The documentation in the order it is read, by group. */
export async function shelf() {
  const all = (await getCollection("docs")).sort(
    (a, b) => a.data.order - b.data.order,
  );
  return GROUPS.map(([key, name]) => ({
    key,
    name,
    docs: all.filter(({ data }) => data.group === key),
  })).filter(({ docs }) => docs.length > 0);
}
