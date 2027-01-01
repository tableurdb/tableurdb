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
