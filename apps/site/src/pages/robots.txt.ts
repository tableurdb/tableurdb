import type { APIRoute } from "astro";

/** Every page may be read, and the map of the site is at its address. */
export const GET: APIRoute = ({ site }) =>
  new Response(
    `User-agent: *
Allow: /

Sitemap: ${new URL("/sitemap.xml", site).href}
`,
    { headers: { "content-type": "text/plain; charset=utf-8" } },
  );
