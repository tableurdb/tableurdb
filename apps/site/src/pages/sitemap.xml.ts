import type { APIRoute } from "astro";
import { addressOf, shelf } from "../lib/shelf";
import { pagesOf } from "../lib/tree";
import { addressOf as noteOf, versions } from "../lib/versions";

export const GET: APIRoute = async ({ site }) => {
  const shown = ["/", "/releases/"];
  for (const { slug } of await pagesOf("en")) shown.push(`/${slug}/`);
  const docs = (await shelf()).flatMap(({ docs }) => docs.map(addressOf));
  const released = await versions();
  const all = [
    ...shown,
    ...shown.map((path) => `/fr${path}`),
    ...released.map((version) => noteOf(version)),
    "/docs/",
    ...docs,
  ];
  // The day a page last changed is known of those a version alone writes:
  // its notes, and the list of versions.
  const changed = new Map(
    released.map((version) => [noteOf(version), version.data.date]),
  );
  const [latest] = released;
  if (latest) {
    for (const path of ["/releases/", "/fr/releases/"]) {
      changed.set(path, latest.data.date);
    }
  }
  const entry = (path: string) => {
    const day = changed.get(path);
    const last = day ? `<lastmod>${day}</lastmod>` : "";
    return `  <url><loc>${new URL(path, site).href}</loc>${last}</url>`;
  };
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${all.map(entry).join("\n")}
</urlset>
`,
    { headers: { "content-type": "application/xml" } },
  );
};
