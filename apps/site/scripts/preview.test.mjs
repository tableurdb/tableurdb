import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import settings from "../astro.config.mjs";
import { fileOf, previews } from "./preview.mjs";

test("answers the site's address from the built site alone", () => {
  const root = mkdtempSync(join(tmpdir(), "tableurdb-site-"));
  const dist = join(root, "dist");
  try {
    mkdirSync(join(dist, "fr"), { recursive: true });
    mkdirSync(join(dist, "fonts"));
    writeFileSync(join(root, "above"), "not the site's");
    writeFileSync(join(dist, "index.html"), "home");
    writeFileSync(join(dist, "fr/index.html"), "accueil");
    writeFileSync(join(dist, "fonts/plex.woff2"), "");
    const at = (path) => fileOf(dist, `${settings.site}${path}`);
    assert.equal(at("/"), join(dist, "index.html"));
    assert.equal(at("/fr/"), join(dist, "fr/index.html"));
    assert.equal(at("/fonts/plex.woff2"), join(dist, "fonts/plex.woff2"));
    for (const { path } of previews) assert.notEqual(at(path), null);
    // Not the site's: a page it lacks, a folder without one, a file above
    // it, another site.
    assert.equal(at("/nowhere/"), null);
    assert.equal(at("/fonts/"), null);
    assert.equal(at("/..%2fabove"), null);
    assert.equal(fileOf(dist, "https://example.org/"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
