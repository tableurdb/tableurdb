import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { assemble, build, guides } from "./docs.mjs";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "tableurdb-site-"));
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const read = (path) => {
    try {
      return readFileSync(join(root, path), "utf8");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error) {
        if (error.code === "ENOENT") return null;
      }
      throw error;
    }
  };
  return {
    root,
    out: join(root, "out"),
    readText: async (path) => read(path),
    readBytes: async (path) => {
      const text = read(path);
      return text === null ? null : Buffer.from(text);
    },
  };
}

function stubs(extra = {}) {
  const files = Object.fromEntries(
    guides.map(({ from }) => [from, `# ${from}\n\nA guide of the product.\n`]),
  );
  return { ...files, ...extra };
}

const releases = [
  {
    tag: "v0.32.0",
    date: "2026-12-23",
    url: "https://github.com/tableurdb/tableurdb/releases/tag/v0.32.0",
    body: "Fixed\nA line.\n",
  },
];

test("writes a page for each guide of the tree", async () => {
  const files = stubs({
    "docs/guide.md":
      "# Using TableurDB\n\nSee [the functions](formulas.md#same).\n\n## Same\n\nHeld.\n",
    "docs/formulas.md": "# Functions\n\n## Same\n\nA formula.\n",
  });
  const io = tree(files);
  const done = await assemble({
    ...io,
    releases,
    ref: "v0.32.0",
    sourceRef: "main",
  });
  assert.equal(done.pages > 0, true);
  const guide = readFileSync(join(io.out, "docs/guide.md"), "utf8");
  assert.match(guide, /\/docs\/formulas\/#same/);
  const formulas = readFileSync(join(io.out, "docs/formulas.md"), "utf8");
  assert.match(
    formulas,
    /source: "https:\/\/github.com\/tableurdb\/tableurdb\/blob\/main\/docs\/formulas.md"/,
  );
});

test("refuses a guide that is not in the tree", async () => {
  const files = stubs();
  delete files["docs/guide.md"];
  const io = tree(files);
  await assert.rejects(
    () =>
      assemble({
        ...io,
        releases,
        ref: "this tree",
        sourceRef: "main",
      }),
    /docs\/guide\.md is not in this tree/,
  );
});

test("refuses a link to a heading that is not there", async () => {
  const files = stubs({
    "docs/guide.md":
      "# Using TableurDB\n\nSee [nowhere](formulas.md#no-such-heading).\n",
    "docs/formulas.md": "# Functions\n\nA formula.\n",
  });
  const io = tree(files);
  await assert.rejects(
    () =>
      assemble({
        ...io,
        releases,
        ref: "this tree",
        sourceRef: "main",
      }),
    /Links to a heading that is not there/,
  );
});

test("asks the network nothing of a tree that names no release", async (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("the network was asked");
  });
  const { root, out } = tree(stubs());
  const env = { TABLEURDB_ROOT: root, TABLEURDB_OUT: out };
  const done = await build(env);
  assert.equal(done.pages, guides.length);
  assert.equal(done.versions, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "source.json"), "utf8")), {
    ref: "this tree",
  });
  // Notes are drawn when they are given, and read when a release is named.
  const noted = { ...env, TABLEURDB_RELEASES: JSON.stringify(releases) };
  assert.equal((await build(noted)).versions, 1);
  await assert.rejects(() => build({ ...env, TABLEURDB_REF: "v0.32.0" }));
});
