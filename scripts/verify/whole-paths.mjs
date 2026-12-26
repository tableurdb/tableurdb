/**
 * An OpenAPI document with whole paths, and one address for them all.
 *
 *   node scripts/verify/whole-paths.mjs <document.json> <origin>
 *
 * Schemathesis sends every operation to the one address it is given, and
 * passes over the address a path names for itself: the files' own, outside
 * `/api/v1`. Given whole paths, it sends each where a client would.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function withWholePaths(document, origin) {
  const under = (servers) => {
    const at = new URL(servers[0].url);
    if (at.origin !== new URL(origin).origin) {
      throw new Error(`The document names another address: ${at.origin}`);
    }
    return at.pathname.replace(/\/$/, "");
  };
  return {
    ...document,
    servers: [{ url: origin }],
    paths: Object.fromEntries(
      Object.entries(document.paths).map(([path, { servers, ...item }]) => [
        under(servers ?? document.servers) + path,
        item,
      ]),
    ),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [file, origin] = process.argv.slice(2);
  const document = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(withWholePaths(document, origin)));
}
