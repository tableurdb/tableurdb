// node scripts/check.mjs [--outside] [dist]: the site built in dist/ holds
// together. Every file and anchor its pages name is there, and every file of
// the repository is in this tree; each page has one heading, a title and a
// description of its own, and its other language; the product's former name
// is nowhere but where the guide tells how to leave it; robots are told of
// the map of the site at the site's address (address.mjs). With --outside, the
// addresses of other sites are asked too: one of them down is no fault of a
// change, so a schedule asks them, and no pull request waits for them.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { address as home } from "../address.mjs";

const asked = process.argv.slice(2);
const askOutside = asked.includes("--outside");
const root =
  asked.find((word) => !word.startsWith("--")) ??
  new URL("../dist", import.meta.url).pathname;
const tree = new URL("../../..", import.meta.url).pathname;
const wrong = [];

const files = readdirSync(root, { recursive: true }).map(String);
const pages = new Map(
  files
    .filter((file) => file.endsWith(".html"))
    .map((file) => {
      const html = readFileSync(join(root, file), "utf8");
      return [
        file === "404.html"
          ? "/404.html"
          : `/${file.replace(/index\.html$/, "")}`,
        {
          html,
          ids: new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])),
        },
      ];
    }),
);

const unescape = (text) => text.replace(/&amp;|&#38;/g, "&");
const outside = new Map();
let named = 0;

/** The repository's file an address names, at what this tree holds. */
function fileOfTree(url) {
  if (url.origin !== "https://github.com") return null;
  const [, ref, path] =
    /^\/tableurdb\/tableurdb\/(?:blob|tree)\/([^/]+)\/(.+)$/.exec(
      url.pathname,
    ) ?? [];
  const here = ref === "main" || ref === process.env.GITHUB_SHA;
  return path && here ? decodeURIComponent(path) : null;
}

/**
 * Whether an address is a release of the product whose notes the site holds:
 * GitHub gave that release itself, so nobody is asked whether it is there.
 * A site of hundreds of versions would else ask as many addresses each time
 * it is published.
 */
function releaseOfSite(url) {
  if (url.origin !== "https://github.com") return false;
  const tag = /^\/tableurdb\/tableurdb\/releases\/tag\/v([^/]+)$/.exec(
    url.pathname,
  );
  return tag !== null && pages.has(`/releases/${tag[1]}/`);
}

function follow(name, from) {
  const text = unescape(name);
  if (/^(data|mailto):/.test(text)) return;
  const url = new URL(text, `${home}${from}`);
  if (url.origin !== home) {
    if (url.hostname === "localhost") return;
    const file = fileOfTree(url);
    if (file !== null) {
      named += 1;
      if (!existsSync(join(tree, file))) {
        wrong.push(`${from}: ${file} is not in this tree`);
      }
      return;
    }
    if (releaseOfSite(url)) {
      named += 1;
      return;
    }
    url.hash = "";
    outside.set(url.href, from);
    return;
  }
  named += 1;
  const path = decodeURIComponent(url.pathname);
  const page = pages.get(path);
  if (!page) {
    const file = join(root, path);
    if (!existsSync(file) || !statSync(file).isFile()) {
      wrong.push(`${from}: ${name} is not there`);
    }
  } else if (url.hash) {
    const id = decodeURIComponent(url.hash.slice(1));
    if (!page.ids.has(id)) wrong.push(`${from}: ${name} has no such anchor`);
  }
}

/** Written in English alone: the guides, and the notes of each version. */
const englishAlone = (path) =>
  path.startsWith("/docs/") || /^\/releases\/\d[^/]*\/$/.test(path);

const titles = new Map();
for (const [path, { html }] of pages) {
  for (const [, name] of html.matchAll(/\s(?:href|src|action)="([^"]*)"/g)) {
    follow(name, path);
  }
  for (const [, set] of html.matchAll(/\ssrcset="([^"]+)"/g)) {
    for (const entry of set.split(",")) {
      follow(entry.trim().split(/\s+/)[0], path);
    }
  }
  for (const [, name] of html.matchAll(
    /property="og:image" content="([^"]+)"/g,
  )) {
    follow(name, path);
  }
  const headings = [...html.matchAll(/<h1[\s>]/g)].length;
  if (headings !== 1) wrong.push(`${path}: ${headings} first headings`);
  const title = /<title>([^<]+)<\/title>/.exec(html)?.[1];
  if (!title) wrong.push(`${path}: no title`);
  else if (titles.has(title)) {
    wrong.push(`${path}: the title of ${titles.get(title)}`);
  } else titles.set(title, path);
  const description = /<meta name="description" content="([^"]{20,})"/.exec(
    html,
  )?.[1];
  if (!description) wrong.push(`${path}: no description`);
  else if (/^\p{Ll}/u.test(description)) {
    wrong.push(`${path}: its description begins inside a sentence`);
  }
  if (!html.includes("Content-Security-Policy")) {
    wrong.push(`${path}: no policy`);
  }
  if (/\sstyle="|\son[a-z]+="/.test(html)) {
    wrong.push(`${path}: a style or a script its policy refuses`);
  }
  if (!englishAlone(path) && path !== "/404.html") {
    const other = path.startsWith("/fr/") ? path.slice(3) : `/fr${path}`;
    if (!pages.has(other)) wrong.push(`${path}: ${other} is missing`);
    if (/anygriddb/i.test(html) && !path.endsWith("/releases/")) {
      wrong.push(`${path}: the former name`);
    }
  }
}
for (const file of files.filter((name) => name.endsWith(".css"))) {
  const css = readFileSync(join(root, file), "utf8");
  for (const [, name] of css.matchAll(/url\("?([^")]+)"?\)/g)) {
    follow(name, `/${file}`);
  }
}
// Robots are told where the map of the site is: at the site's own address.
const robots = join(root, "robots.txt");
if (
  existsSync(robots) &&
  !readFileSync(robots, "utf8").includes(`Sitemap: ${home}/sitemap.xml\n`)
) {
  wrong.push("/robots.txt: the map of the site is not at its address");
}
for (const [, address] of readFileSync(
  join(root, "sitemap.xml"),
  "utf8",
).matchAll(/<loc>([^<]+)<\/loc>/g)) {
  follow(address, "/sitemap.xml");
}
// The feed of the versions names a page for each: a reader opens them.
const feed = "releases/feed.xml";
if (existsSync(join(root, feed))) {
  for (const [, id, link] of readFileSync(join(root, feed), "utf8").matchAll(
    /<id>([^<]+)<\/id>|\shref="([^"]+)"/g,
  )) {
    follow(id ?? link, `/${feed}`);
  }
}

/** Missing is what the other end says is missing, or a name nobody holds. */
async function missing(url) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const { status } = await fetch(url, {
        method: attempt === 1 ? "HEAD" : "GET",
        signal: AbortSignal.timeout(15_000),
      });
      if (status < 400 || [401, 403, 429].includes(status)) return null;
      if (status === 404 && attempt > 1) return "404";
    } catch {
      // Asked again below.
    }
    if (attempt < 3) await new Promise((done) => setTimeout(done, 1_500));
  }
  return "no answer";
}
const queue = askOutside ? [...outside] : [];
await Promise.all(
  Array.from({ length: 8 }, async () => {
    for (let next = queue.pop(); next; next = queue.pop()) {
      const [url, from] = next;
      const said = await missing(url);
      if (said) wrong.push(`${from}: ${url} (${said})`);
    }
  }),
);

if (wrong.length > 0) {
  console.error(
    wrong.sort((one, other) => one.localeCompare(other, "en")).join("\n"),
  );
  process.exit(1);
}
console.log(
  `${pages.size} pages, ${named} links inside: all there. ${outside.size} addresses outside, ${askOutside ? "all there" : "not asked"}.`,
);
