import type { APIRoute } from "astro";
import { addressOf, numberOf, publishedAt, versions } from "../../lib/versions";

/** A feed holds the latest versions: a reader keeps the ones it was told of. */
const FED = 30;
/** The day of the first version under this name, for a feed with none yet. */
const BEGAN = "2026-12-23T00:00:00Z";

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The versions as an Atom feed, for whoever runs an instance. */
export const GET: APIRoute = async ({ site }) => {
  const all = (await versions()).slice(0, FED);
  const at = (path: string) => new URL(path, site).href;
  const entries = all.flatMap((version) => {
    const { summary, url } = version.data;
    const page = at(addressOf(version));
    const opening = summary ? `<p>${escape(summary)}</p>` : "";
    const notes = opening + (version.rendered?.html ?? "");
    return [
      "  <entry>",
      `    <id>${page}</id>`,
      `    <title>TableurDB ${numberOf(version)}</title>`,
      `    <updated>${publishedAt(version)}</updated>`,
      `    <link rel="alternate" type="text/html" href="${page}"/>`,
      `    <link rel="related" href="${escape(url)}"/>`,
      ...(summary ? [`    <summary>${escape(summary)}</summary>`] : []),
      `    <content type="html">${escape(notes)}</content>`,
      "  </entry>",
    ];
  });
  const [latest] = all;
  const feed = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en" xml:base="${at("/")}">`,
    `  <id>${at("/releases/")}</id>`,
    "  <title>TableurDB releases</title>",
    "  <subtitle>What changed in each version, beginning with what an operator has to do.</subtitle>",
    `  <updated>${latest ? publishedAt(latest) : BEGAN}</updated>`,
    "  <author><name>TableurDB</name></author>",
    `  <link rel="self" type="application/atom+xml" href="${at("/releases/feed.xml")}"/>`,
    `  <link rel="alternate" type="text/html" href="${at("/releases/")}"/>`,
    ...entries,
    "</feed>",
    "",
  ];
  return new Response(feed.join("\n"), {
    headers: { "content-type": "application/atom+xml; charset=utf-8" },
  });
};
