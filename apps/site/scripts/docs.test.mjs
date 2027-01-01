import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { assemble, build, githubReleases, guides, opening } from "./docs.mjs";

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

test("describes a page by its first paragraph, never by the end of a list's item", async () => {
  const io = tree(
    stubs({
      "docs/guide.md":
        "# Using TableurDB\n\n- a first step,\n  which goes on here;\n- a second.\n\n1. Another\n   that goes on.\n\nWhat the page is about.\n",
      "docs/formulas.md": "# Functions\n\n- a list,\n  and nothing else.\n",
    }),
  );
  await assemble({ ...io, releases, ref: "v0.32.0", out: io.out });
  const described = (page) =>
    /^description: (.+)$/m.exec(
      readFileSync(join(io.out, "docs", page), "utf8"),
    )?.[1];
  assert.equal(described("guide.md"), '"What the page is about."');
  assert.equal(described("formulas.md"), '"Functions"');
});

test("has a page for every guide of the integrations", () => {
  const written = readdirSync(
    new URL("../../../docs/integrations", import.meta.url),
  ).map((name) => `docs/integrations/${name}`);
  const named = guides.map(({ from }) => from);
  assert.deepEqual(
    written.filter((name) => !named.includes(name)),
    [],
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

test("cuts the guide into a page for each part, listed on its first page", async () => {
  const files = stubs({
    "docs/guide.md":
      "# Using TableurDB\n\nFor someone who has an account.\n\n## Edit rows\n\nType in a cell.\n\n## Make a form\n\nEach answer is [a row](#edit-rows).\n",
    "docs/sources.md":
      "# Connecting a database\n\nThen [make a form](guide.md#make-a-form).\n",
  });
  const io = tree(files);
  const done = await assemble({
    ...io,
    releases,
    ref: "this tree",
    sourceRef: "main",
  });
  assert.equal(done.pages, guides.length + 2);
  const page = (path) => readFileSync(join(io.out, "docs", path), "utf8");
  assert.match(page("guide.md"), /^contents: true$/m);
  assert.doesNotMatch(page("guide.md"), /Type in a cell/);
  const form = page("guide/make-a-form.md");
  assert.match(form, /^title: "Make a form"$/m);
  assert.match(form, /^contents: false$/m);
  assert.match(form, /\[a row\]\(\/docs\/guide\/edit-rows\/\)/);
  // A link from another guide follows the part to its page.
  assert.match(page("sources.md"), /\(\/docs\/guide\/make-a-form\/\)/);
  // A guide kept whole lists nothing: its parts are on its one page.
  assert.match(page("sources.md"), /^contents: false$/m);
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

test("takes the first sentences of a version's notes as its summary", () => {
  assert.deepEqual(
    opening(
      'A form is asked step\nby step, and "closes" when it\'s full.\n\n## Added\n\n- A line.\n',
    ),
    {
      summary: "A form is asked step by step, and “closes” when it’s full.",
      rest: "\n## Added\n\n- A line.\n",
    },
  );
  // Notes that open on a heading, on a list, or on what the release adds
  // under them, say nothing before it.
  for (const notes of [
    "\n## Fixed\n\n- A line.\n",
    "- A line.\n- Another.\n",
    "---\n\nImage: `example@sha256:0`\n",
    "Image: `example@sha256:0`\n",
  ]) {
    assert.deepEqual(opening(notes), { summary: "", rest: notes });
  }
  assert.deepEqual(opening(""), { summary: "", rest: "" });
});

test("writes a version's summary apart, and what its upgrade asks as a part", async () => {
  const io = tree(stubs());
  await assemble({
    ...io,
    releases: [
      {
        tag: "v0.33.0",
        date: "2026-12-24",
        published: "2026-12-24T03:50:47Z",
        url: "https://github.com/tableurdb/tableurdb/releases/tag/v0.33.0",
        body: "TableurDB 0.33.0\n\nA row starts from a template.\n\nUpgrading from 0.32.0\n- Nothing to do by hand.\n\nAdded\n- A template.\n",
      },
      ...releases,
    ],
    ref: "v0.33.0",
    sourceRef: "main",
  });
  const noted = readFileSync(join(io.out, "releases/v0.33.0.md"), "utf8");
  assert.match(noted, /^summary: "A row starts from a template\."$/m);
  assert.match(noted, /^published: "2026-12-24T03:50:47Z"$/m);
  assert.match(noted, /^## Upgrading from 0\.32\.0$/m);
  assert.match(noted, /^## Added$/m);
  assert.doesNotMatch(noted, /^A row starts from a template\.$/m);
  // A note given without its moment, or without a summary, says neither.
  const bare = readFileSync(join(io.out, "releases/v0.32.0.md"), "utf8");
  assert.match(bare, /^summary: ""$/m);
  assert.doesNotMatch(bare, /published/);
});

test("reads every page of the list of releases", async () => {
  const release = (number) => ({
    tag_name: `v0.32.${number}`,
    published_at: "2026-12-23T09:06:28Z",
    html_url: `https://github.com/tableurdb/tableurdb/releases/tag/v0.32.${number}`,
    body: "Fixed\n- A line.\n",
    draft: false,
  });
  const listed = Array.from({ length: 101 }, (_, number) => release(number));
  const asked = [];
  const read = async (url) => {
    asked.push(url);
    const page = Number(new URL(url).searchParams.get("page"));
    return { json: async () => listed.slice((page - 1) * 100, page * 100) };
  };
  const versions = await githubReleases(read);
  assert.equal(versions.length, 101);
  assert.equal(asked.length, 2);
  assert.equal(versions[100].published, "2026-12-23T09:06:28Z");
  // One marked as not ready is not a version yet, nor the latest.
  for (const mark of [{ draft: true }, { prerelease: true }]) {
    const json = async () => [release(1), { ...release(2), ...mark }];
    const ready = await githubReleases(async () => ({ json }));
    assert.deepEqual(
      ready.map(({ tag }) => tag),
      ["v0.32.1"],
    );
  }
  // A list GitHub does not give is an error, not a site without its versions.
  await assert.rejects(
    () => githubReleases(async () => null),
    /the releases of the product are not there/,
  );
});

test("publishes no version the list of releases lacks", async (t) => {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(url);
    return { ok: true, json: async () => [] };
  });
  const { root, out } = tree(stubs());
  await assert.rejects(
    () =>
      build({
        TABLEURDB_ROOT: root,
        TABLEURDB_OUT: out,
        TABLEURDB_REF: "v0.32.0",
      }),
    /v0\.32\.0 is not in the list of releases/,
  );
  // Nothing of it is read, and nothing written, before that.
  assert.equal(asked.length, 1);
});
