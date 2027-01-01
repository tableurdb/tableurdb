// node scripts/docs.mjs: the product's guides and release notes, as the
// site's pages, in src/generated/. A publication names a release
// (TABLEURDB_REF): its guides and every release's notes are read from
// GitHub. Without one, the guides are those of this tree, with no notes but
// the ones TABLEURDB_RELEASES holds, and nothing is asked of the network.
// Nothing is copied by hand: a guide is corrected in this repository.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import GithubSlugger from "github-slugger";

export const repository = "tableurdb/tableurdb";
/** The most releases GitHub gives in one answer. */
const PER_PAGE = 100;

/**
 * Each guide and where it goes. One that is `cut` gives a page for each part,
 * and for each part of the parts named `inside`, too long for one page. One
 * with `contents` lists its parts on its first page: the other holds a table
 * of its own.
 */
export const guides = [
  {
    from: "docs/guide.md",
    to: "guide",
    group: "use",
    cut: true,
    contents: true,
  },
  { from: "docs/formulas.md", to: "formulas", group: "use" },
  {
    from: "docs/operations.md",
    to: "operations",
    group: "operate",
    cut: true,
    inside: ["Install"],
  },
  { from: "docs/sources.md", to: "sources", group: "connect" },
  { from: "docs/mcp.md", to: "assistants", group: "connect" },
  ...[
    "webhooks",
    "oauth",
    "notifications",
    "rooms",
    "heartbeats",
    "health",
    "metrics",
    "errors",
    "extensions",
  ].map((name) => ({
    from: `docs/integrations/${name}.md`,
    to: `integrations/${name}`,
    group: "integrate",
  })),
  { from: "SECURITY.md", to: "security", group: "trust" },
  { from: "ACCESSIBILITY.md", to: "accessibility", group: "trust" },
];

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const defaultRoot = join(siteRoot, "../..");
const defaultOut = join(siteRoot, "src/generated");

async function ask(url) {
  for (let attempt = 1; ; attempt += 1) {
    const token = url.startsWith("https://api.github.com/")
      ? process.env.GITHUB_TOKEN
      : undefined;
    const answer = await fetch(url, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (answer?.ok) return answer;
    if (answer?.status === 404) return null;
    if (attempt === 3) {
      throw new Error(`${url} answers ${answer?.status ?? "nothing"}`);
    }
    await new Promise((done) => setTimeout(done, attempt * 2_000));
  }
}

/** A guide's lines, each with whether it is inside a block of code. */
export function linesOf(text) {
  let fence = null;
  return text.split("\n").map((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    const code = fence !== null || mark !== undefined;
    if (mark && fence === null) fence = mark;
    else if (mark && fence && mark.startsWith(fence)) fence = null;
    return { line, code };
  });
}

const plain = (text) =>
  text
    .replace(/!?\[([^[\]]*)\]\([^()]*\)/g, "$1")
    .replace(/[`*]/g, "")
    .trim();

/** What a search engine shows: the first sentences that say something. */
function describe(lines) {
  const paragraph = [];
  let item = false;
  for (const { line, code } of lines) {
    // An item of a list goes on, indented, over the lines under it.
    item = /^\s*(-|\d+\.) /.test(line) || (item && /^(\s|$)/.test(line));
    if (code || item || /^\s*([#|>]|$)/.test(line)) {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(line.trim());
  }
  const text = plain(paragraph.join(" ")).replace(/\s+/g, " ");
  if (text.length <= 158) return text;
  // Cut at the last space: the text holds single ones alone.
  const start = text.slice(0, 155);
  return `${start.slice(0, start.lastIndexOf(" "))}…`;
}

/** Plain text with the quotes a page of the notes draws. */
const curled = (text) =>
  text
    .replace(/(^|[\s([{])"/g, "$1“")
    .replaceAll('"', "”")
    .replace(/(^|[\s([{])'/g, "$1‘")
    .replaceAll("'", "’");

/**
 * A version's notes open on a few sentences that say what it brings: its
 * summary, on one line. The rest is the notes themselves. Notes that open on
 * a heading, a list, or the image the release adds under them have none.
 */
export function opening(notes) {
  const lines = notes.split("\n");
  const start = lines.findIndex((line) => line.trim() !== "");
  if (start === -1) return { summary: "", rest: "" };
  const after = lines.findIndex(
    (line, index) => index > start && line.trim() === "",
  );
  const end = after === -1 ? lines.length : after;
  const first = lines.slice(start, end);
  const block =
    /^\s*(#{1,6}\s|[-*+]\s|>|\||\d+[.)]\s|`{3,}|~{3,}|-{3,}$|Image: )/;
  if (first.some((line) => block.test(line))) {
    return { summary: "", rest: notes };
  }
  return {
    summary: curled(plain(first.join(" ")).replace(/\s+/g, " ")),
    rest: lines.slice(end).join("\n"),
  };
}

/**
 * Turns the product's guides into the site's pages.
 * `readText` and `readBytes` return null when the path is missing.
 */
export async function assemble({
  readText,
  readBytes,
  releases,
  ref,
  sourceRef = ref,
  out = defaultOut,
}) {
  const pages = [];
  /** Where a heading of a guide went: `docs/x.md#anchor` to its address. */
  const places = new Map();

  for (const guide of guides) {
    const text = await readText(guide.from);
    if (text === null) {
      throw new Error(`${guide.from} is not in ${ref}`);
    }
    const lines = linesOf(text);
    const whole = new GithubSlugger();
    const parts = [];
    let within = false;
    for (const entry of lines) {
      const [, marks, heading] = /^(#{1,6}) (.+)$/.exec(entry.line) ?? [];
      if (entry.code || !marks) {
        parts.at(-1)?.lines.push(entry);
        continue;
      }
      const anchor = whole.slug(plain(heading));
      if (marks.length === 2) within = guide.inside?.includes(heading) ?? false;
      const depth = marks.length - 1;
      if (depth === 0 || (guide.cut && depth <= (within ? 2 : 1))) {
        const first = parts.length === 0;
        const path = first
          ? guide.to
          : `${guide.to}/${anchor.replace(/-+/g, "-")}`;
        parts.push({
          title: plain(heading),
          path,
          depth,
          lines: [],
          own: new GithubSlugger(),
        });
        places.set(`${guide.from}#${anchor}`, `/docs/${path}/`);
        if (first) places.set(guide.from, `/docs/${path}/`);
        continue;
      }
      const part = parts.at(-1);
      const level = marks.length - part.depth;
      part.lines.push({ line: `${"#".repeat(level)} ${heading}`, code: false });
      places.set(
        `${guide.from}#${anchor}`,
        `/docs/${part.path}/#${part.own.slug(plain(heading))}`,
      );
    }
    for (const part of parts) pages.push({ ...part, guide });
  }

  const missing = [];
  const images = new Map();
  function link(target, page) {
    if (/^[a-z]+:/.test(target)) return target;
    const [file, anchor] = target.split("#");
    const path = file
      ? posix.normalize(posix.join(posix.dirname(page.guide.from), file))
      : page.guide.from;
    const known = places.get(anchor ? `${path}#${anchor}` : path);
    if (known) return known;
    if (/\.(png|webp|svg)$/.test(path)) {
      const name = posix.basename(path);
      images.set(name, path);
      return `${"../".repeat(page.path.split("/").length - 1) || "./"}images/${name}`;
    }
    if (path === "docs/integrations" || path === "docs/integrations/") {
      return "/docs/";
    }
    if (guides.some(({ from }) => from === path)) {
      missing.push(`${page.guide.from}: ${target}`);
    }
    const kind = /\.\w+$|CODEOWNERS$/.test(path) ? "blob" : "tree";
    return `https://github.com/${repository}/${kind}/${sourceRef}/${path}${anchor ? `#${anchor}` : ""}`;
  }

  /** A link named after its file is named after its page here. */
  const titleOf = (address) =>
    pages.find(({ path }) => address.split("#")[0] === `/docs/${path}/`)
      ?.title ?? "the documentation";

  rmSync(out, { recursive: true, force: true });
  function write(path, front, body) {
    const file = join(out, path);
    mkdirSync(dirname(file), { recursive: true });
    const head = Object.entries(front)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
      .join("\n");
    writeFileSync(file, `---\n${head}\n---\n\n${body.trim()}\n`);
  }

  pages.forEach((page, order) => {
    const body = page.lines
      .map(({ line, code }) =>
        code
          ? line
          : line
              .replace(
                /\]\(([^)\s]+)\)/g,
                (_, target) => `](${link(target, page)})`,
              )
              .replace(
                /\[`?[\w/-]+\.md`?\]\((\/docs\/[^)]*)\)/g,
                (_, address) => `[${titleOf(address)}](${address})`,
              ),
      )
      .join("\n");
    write(
      `docs/${page.path}.md`,
      {
        title: page.title,
        description: describe(page.lines) || page.title,
        group: page.guide.group,
        depth: page.depth,
        contents: page.depth === 0 && page.guide.contents === true,
        source: `https://github.com/${repository}/blob/${sourceRef}/${page.guide.from}`,
        path: page.path,
        order,
      },
      body,
    );
  });
  if (missing.length > 0) {
    throw new Error(
      `Links to a heading that is not there:\n${missing.join("\n")}`,
    );
  }
  for (const [name, path] of images) {
    const bytes = await readBytes(path);
    if (!bytes) throw new Error(`${path} is not in ${ref}`);
    mkdirSync(join(out, "docs/images"), { recursive: true });
    writeFileSync(join(out, "docs/images", name), bytes);
  }

  mkdirSync(join(out, "releases"), { recursive: true });
  for (const { body, ...front } of releases) {
    // The notes' own title would be a second one on the page. They are a tag's
    // message, plain text: a kind of change alone on its line is a heading,
    // and so is the line that says which version an upgrade starts from.
    const notes = body
      .replaceAll("\r\n", "\n")
      .replace(/^(?:# .*|TableurDB [\d.]+)\n+/, "")
      .replace(
        /^(Breaking|Security|Added|Changed|Deprecated|Removed|Fixed|Upgrading from \d+(?:\.\d+)*)\n/gm,
        "\n## $1\n\n",
      );
    const { summary, rest } = opening(notes);
    write(`releases/${front.tag}.md`, { ...front, summary }, rest);
  }
  writeFileSync(join(out, "source.json"), `${JSON.stringify({ ref })}\n`);
  return {
    pages: pages.length,
    pictures: images.size,
    versions: releases.length,
  };
}

function fromDisk(root) {
  return {
    readText: async (path) => {
      try {
        return readFileSync(join(root, path), "utf8");
      } catch (error) {
        if (error && typeof error === "object" && "code" in error) {
          if (error.code === "ENOENT") return null;
        }
        throw error;
      }
    },
    readBytes: async (path) => {
      try {
        return readFileSync(join(root, path));
      } catch (error) {
        if (error && typeof error === "object" && "code" in error) {
          if (error.code === "ENOENT") return null;
        }
        throw error;
      }
    },
  };
}

function fromGitHub(ref) {
  const raw = (path) =>
    `https://raw.githubusercontent.com/${repository}/${ref}/${path}`;
  return {
    readText: async (path) => {
      const answer = await ask(raw(path));
      return answer ? await answer.text() : null;
    },
    readBytes: async (path) => {
      const answer = await ask(raw(path));
      return answer ? Buffer.from(await answer.arrayBuffer()) : null;
    },
  };
}

/**
 * The versions of TableurDB: 0.32.0 is the first under this name. One that is
 * marked as not ready is none, as it is not the latest for GitHub either.
 */
export function versionsOf(releases) {
  const number = (tag) =>
    /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)?.slice(1).map(Number) ?? null;
  return releases
    .filter((release) => {
      const at = number(release.tag_name);
      if (release.draft || release.prerelease) return false;
      return at && (at[0] > 0 || at[1] >= 32);
    })
    .map((release) => ({
      tag: release.tag_name,
      date: release.published_at.slice(0, 10),
      published: release.published_at,
      url: release.html_url,
      body: release.body ?? "",
    }));
}

/** GitHub lists releases a hundred at a time: every page of them is read. */
export async function githubReleases(read = ask) {
  const api = `https://api.github.com/repos/${repository}`;
  const all = [];
  for (let page = 1; ; page += 1) {
    const answer = await read(
      `${api}/releases?per_page=${PER_PAGE}&page=${page}`,
    );
    if (!answer) throw new Error("the releases of the product are not there");
    const listed = await answer.json();
    all.push(...listed);
    if (listed.length < PER_PAGE) return versionsOf(all);
  }
}

/** A release's guides when TABLEURDB_REF names it; else those of this tree. */
export async function build(env = process.env) {
  const named = env.TABLEURDB_REF;
  let releases = [];
  if (env.TABLEURDB_RELEASES) releases = JSON.parse(env.TABLEURDB_RELEASES);
  else if (named) {
    releases = await githubReleases();
    // A list that lacks the version published would take pages away.
    if (!releases.some(({ tag }) => tag === named)) {
      throw new Error(`${named} is not in the list of releases`);
    }
  }
  const io = named
    ? fromGitHub(named)
    : fromDisk(env.TABLEURDB_ROOT ?? defaultRoot);
  return assemble({
    ...io,
    releases,
    ref: named ?? "this tree",
    sourceRef: named ?? env.GITHUB_SHA ?? "main",
    out: env.TABLEURDB_OUT ?? defaultOut,
  });
}

const started =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (started) {
  const done = await build();
  console.log(
    `${done.pages} pages, ${done.pictures} pictures, ${done.versions} versions.`,
  );
}
