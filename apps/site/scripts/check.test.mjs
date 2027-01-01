import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { address } from "../address.mjs";

const exec = promisify(execFile);
const script = fileURLToPath(new URL("check.mjs", import.meta.url));
const repository = "https://github.com/tableurdb/tableurdb";

/** What the check says of a site of one page, in both languages, with a link. */
async function said(link, ...options) {
  return saidOf({ link }, ...options);
}

/** The same, of a page described otherwise. */
async function saidOf(
  { link = "/", description = "A page made up to be checked." },
  ...options
) {
  const dist = mkdtempSync(join(tmpdir(), "tableurdb-dist-"));
  try {
    for (const [path, title] of [
      ["", "Home"],
      ["fr", "Accueil"],
    ]) {
      mkdirSync(join(dist, path), { recursive: true });
      writeFileSync(
        join(dist, path, "index.html"),
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">
<title>${title}</title>
<meta name="description" content="${description}">
<h1 id="top">${title}</h1><a href="${link}">a link</a>`,
      );
    }
    writeFileSync(join(dist, "sitemap.xml"), "<urlset></urlset>");
    const { stdout } = await exec("node", [script, ...options, dist]);
    return stdout;
  } catch (error) {
    return error.stderr;
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
}

test("follows the links inside the site", async () => {
  assert.match(await said("/fr/#top"), /all there/);
  assert.match(await said("/nowhere/"), /\/nowhere\/ is not there/);
  assert.match(await said("/#nowhere"), /no such anchor/);
});

test("holds what robots are told to the site's own address", async () => {
  const told = async (map) => {
    const dist = mkdtempSync(join(tmpdir(), "tableurdb-dist-"));
    try {
      writeFileSync(join(dist, "sitemap.xml"), "<urlset></urlset>");
      writeFileSync(join(dist, "robots.txt"), `Sitemap: ${map}\n`);
      const { stdout } = await exec("node", [script, dist]);
      return stdout;
    } catch (error) {
      return error.stderr;
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  };
  assert.match(await told(`${address}/sitemap.xml`), /all there/);
  assert.match(
    await told("https://elsewhere.example/sitemap.xml"),
    /\/robots\.txt: the map of the site is not at its address/,
  );
});

test("looks in this tree for the files of the repository", async () => {
  assert.match(await said(`${repository}/blob/main/LICENSE`), /all there/);
  assert.match(await said(`${repository}/tree/main/docker`), /all there/);
  assert.match(
    await said(`${repository}/blob/main/docs/nowhere.md`),
    /docs\/nowhere\.md is not in this tree/,
  );
});

test("refuses a description that begins inside a sentence", async () => {
  assert.match(
    await saidOf({ description: "id); put the new key in its setting." }),
    /begins inside a sentence/,
  );
});

test("asks the other sites only when told to", async () => {
  const link = "https://nowhere.invalid/page";
  assert.match(await said(link), /1 addresses outside, not asked/);
  assert.match(await said(link, "--outside"), /nowhere\.invalid\/page \(/);
});

/**
 * What the check says of a built site, given as its files: a path to the
 * title of its page and, if it has one, the address its link names.
 */
async function saidOfFiles(files, ...options) {
  const page = ([title, link = "/"]) =>
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">
<title>${title}</title>
<meta name="description" content="A page made up to be checked.">
<h1>${title}</h1><a href="${link}">a link</a>`;
  const dist = mkdtempSync(join(tmpdir(), "tableurdb-dist-"));
  try {
    const all = {
      "index.html": ["Home"],
      "fr/index.html": ["Accueil"],
      "sitemap.xml": "<urlset></urlset>",
      ...files,
    };
    for (const [path, holds] of Object.entries(all)) {
      mkdirSync(join(dist, path, ".."), { recursive: true });
      writeFileSync(
        join(dist, path),
        typeof holds === "string" ? holds : page(holds),
      );
    }
    const { stdout } = await exec("node", [script, ...options, dist]);
    return stdout;
  } catch (error) {
    return error.stderr;
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
}

test("asks the other language of every page but a version's notes", async () => {
  assert.match(
    await saidOfFiles({ "releases/0.32.0/index.html": ["Version 0.32.0"] }),
    /3 pages, .* all there/,
  );
  assert.match(
    await saidOfFiles({ "releases/index.html": ["Releases"] }),
    /\/releases\/: \/fr\/releases\/ is missing/,
  );
});

test("follows the pages the feed of the versions names", async () => {
  const feed = (address) =>
    `<feed><id>https://tableurdb.github.io/</id><entry><link rel="alternate" href="${address}"/></entry></feed>`;
  assert.match(
    await saidOfFiles({
      "releases/feed.xml": feed("https://tableurdb.github.io/fr/"),
    }),
    /all there/,
  );
  assert.match(
    await saidOfFiles({
      "releases/feed.xml": feed("https://tableurdb.github.io/releases/0.1.0/"),
    }),
    /\/releases\/feed\.xml: .*\/releases\/0\.1\.0\/ is not there/,
  );
});

test("asks nobody of a release whose notes the site holds", async () => {
  const release = (number) => `${repository}/releases/tag/v${number}`;
  const notes = ["Version 0.32.0", release("0.32.0")];
  assert.match(
    await saidOfFiles({ "releases/0.32.0/index.html": notes }, "--outside"),
    /0 addresses outside, all there/,
  );
  // A release the site knows nothing of is another site's page, to be asked.
  assert.match(
    await saidOfFiles({
      "releases/0.32.0/index.html": ["Version 0.32.0", release("0.31.0")],
    }),
    /1 addresses outside, not asked/,
  );
});
