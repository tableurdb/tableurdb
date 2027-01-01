// node scripts/preview.mjs: the picture a link to the site shows where it is
// shared, one for each language (public/images/preview-en.png, -fr.png). It
// is the top of the home page as dist/ holds it, 1200 by 630, read without
// its scripts so that the row's history is there whole, and without the line
// that names the latest version, which the next one would make false. Taken
// again when that part of the page changes.
//
// It draws with the browser of the app's journeys, so it is run from there,
// once the site is built:
//
//   pnpm --filter @tableurdb/web exec playwright install chromium
//   pnpm --filter @tableurdb/site build
//   pnpm --filter @tableurdb/web exec node ../site/scripts/preview.mjs
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, normalize, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import settings from "../astro.config.mjs";

/** The address the site is published at, as its pages are built for it. */
const home = settings.site;
const site = fileURLToPath(new URL("..", import.meta.url));

/** The home page of each language, and the picture taken of it. */
export const previews = [
  { path: "/", picture: "public/images/preview-en.png" },
  { path: "/fr/", picture: "public/images/preview-fr.png" },
];

/**
 * The file of the built site an address names: a folder's is its page. Null
 * for an address of another site, or for a file the site does not hold.
 */
export function fileOf(dist, address) {
  const url = new URL(address);
  if (url.origin !== home) return null;
  const path = normalize(join(dist, decodeURIComponent(url.pathname)));
  if (path !== dist && !path.startsWith(dist + sep)) return null;
  if (!existsSync(path)) return null;
  const file = statSync(path).isDirectory() ? join(path, "index.html") : path;
  return existsSync(file) ? file : null;
}

const started =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (started) {
  const dist = normalize(join(site, "dist"));
  if (!fileOf(dist, `${home}/`)) {
    console.error("The site is not built: dist/ holds no home page.");
    process.exit(1);
  }
  // The browser is the app's: found from the folder this is run in.
  const require = createRequire(join(process.cwd(), "package.json"));
  const { chromium } = require("@playwright/test");
  const browser = await chromium.launch();
  try {
    for (const { path, picture } of previews) {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 630 },
        colorScheme: "light",
        javaScriptEnabled: false,
        // The site's own policy would refuse the line's style below.
        bypassCSP: true,
      });
      // Nothing is asked of the network: the site's address answers from dist/.
      await context.route("**/*", (route) => {
        const file = fileOf(dist, route.request().url());
        return file ? route.fulfill({ path: file }) : route.abort();
      });
      const page = await context.newPage();
      await page.goto(`${home}${path}`, { waitUntil: "networkidle" });
      await page.screenshot({
        path: join(site, picture),
        style: ".latest { display: none }",
      });
      await context.close();
      console.log(picture);
    }
  } finally {
    await browser.close();
  }
}
