// node scripts/check.mjs: the site built in dist/ holds together. Every
// file, anchor and address its pages name is there; each page has one
// heading, a title and a description of its own, and its other language; the
// product's former name is nowhere but where the guide tells how to leave it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../dist", import.meta.url).pathname;
const home = "https://tableurdb.github.io";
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

const unescape = (text) =>
  text.replaceAll("&amp;", "&").replaceAll("&#38;", "&");
const outside = new Map();
let named = 0;

function follow(name, from) {
  const text = unescape(name);
  if (/^(data|mailto):/.test(text)) return;
  const url = new URL(text, `${home}${from}`);
  if (url.origin !== home) {
    if (url.hostname === "localhost") return;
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
  if (!/<meta name="description" content="[^"]{20,}"/.test(html)) {
    wrong.push(`${path}: no description`);
  }
  if (!html.includes("Content-Security-Policy")) {
    wrong.push(`${path}: no policy`);
  }
  if (/\sstyle="|\son[a-z]+="/.test(html)) {
    wrong.push(`${path}: a style or a script its policy refuses`);
  }
  const translated = !path.startsWith("/docs/") && path !== "/404.html";
  if (translated) {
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
for (const [, address] of readFileSync(
  join(root, "sitemap.xml"),
  "utf8",
).matchAll(/<loc>([^<]+)<\/loc>/g)) {
  follow(address, "/sitemap.xml");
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
const queue = [...outside];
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
  `${pages.size} pages, ${named} links inside, ${outside.size} addresses outside: all there.`,
);
