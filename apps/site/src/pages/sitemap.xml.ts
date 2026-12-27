import type { APIRoute } from "astro";
import { addressOf, shelf } from "../lib/shelf";
import { pagesOf } from "../lib/tree";

export const GET: APIRoute = async ({ site }) => {
  const shown = ["/", "/releases/"];
  for (const { slug } of await pagesOf("en")) shown.push(`/${slug}/`);
  const docs = (await shelf()).flatMap(({ docs }) => docs.map(addressOf));
  const all = [
    ...shown,
    ...shown.map((path) => `/fr${path}`),
    "/docs/",
    ...docs,
  ];
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${all.map((path) => `  <url><loc>${new URL(path, site).href}</loc></url>`).join("\n")}
</urlset>
`,
    { headers: { "content-type": "application/xml" } },
  );
};
