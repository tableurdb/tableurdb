// The image a release publishes is the one it tried: the Release workflow
// builds twice, once to load the image it starts and scans, once to push
// it from the build's cache. Both builds are written out in full, and one
// changed alone would publish what no step looked at.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** Where a build's image goes: the only lines the two may differ by. */
const WHERE = /^ {10}(?:load|tags|outputs): /;

/** The settings of each step of a workflow that builds an image. */
function builds(workflow) {
  const lines = workflow.split("\n");
  const found = [];
  lines.forEach((line, at) => {
    if (!/^ {8}uses: docker\/build-push-action@/.test(line)) return;
    assert.equal(lines[at + 1], "        with:", "a build without settings");
    const end = lines.findIndex(
      (next, index) => index > at + 1 && !next.startsWith("          "),
    );
    found.push(lines.slice(at + 2, end === -1 ? undefined : end));
  });
  return found;
}

/** The labels a list of lines gives, by name. */
function labels(lines) {
  return Object.fromEntries(
    lines.flatMap((line) => {
      const match =
        /(org\.opencontainers\.image\.[a-z]+)="?([^"\\]*?)"?\s*\\?$/.exec(line);
      return match ? [[match[1], match[2]]] : [];
    }),
  );
}

describe("the image a release publishes", () => {
  it("reads a workflow's builds, and what each gives its image", () => {
    const [one] = builds(
      [
        "      - name: Build",
        "        uses: docker/build-push-action@0000 # v1",
        "        with:",
        "          context: .",
        "          labels: |",
        "            org.opencontainers.image.title=TableurDB",
        "          load: true",
        "",
        "      - name: Next",
      ].join("\n"),
    );
    assert.deepEqual(one, [
      "          context: .",
      "          labels: |",
      "            org.opencontainers.image.title=TableurDB",
      "          load: true",
    ]);
    assert.deepEqual(one.filter((line) => !WHERE.test(line)).length, 3);
    assert.deepEqual(labels(one), {
      "org.opencontainers.image.title": "TableurDB",
    });
    assert.deepEqual(
      labels(['LABEL org.opencontainers.image.licenses="MIT" \\']),
      { "org.opencontainers.image.licenses": "MIT" },
    );
  });

  it("is built as the one the workflow started and scanned", async () => {
    const workflow = await readFile(
      join(root, ".github", "workflows", "release.yml"),
      "utf8",
    );
    const [tried, pushed, ...others] = builds(workflow);
    assert.ok(tried && pushed, "the release builds twice");
    assert.deepEqual(others, []);
    const what = (lines) => lines.filter((line) => !WHERE.test(line));
    assert.deepEqual(what(pushed), what(tried));
    // The first is loaded here, the second pushed: each says where it goes.
    assert.ok(tried.some((line) => line === "          load: true"));
    assert.ok(pushed.some((line) => /^ {10}outputs: .*push=true$/.test(line)));
    assert.ok(what(tried).length > 10);
  });

  it("carries the labels the image gives itself, with no other value", async () => {
    const [workflow, image] = await Promise.all([
      readFile(join(root, ".github", "workflows", "release.yml"), "utf8"),
      readFile(join(root, "docker", "Dockerfile"), "utf8"),
    ]);
    const given = labels(builds(workflow)[0] ?? []);
    const own = labels(image.split("\n"));
    assert.ok(Object.keys(given).length >= 5);
    for (const [name, value] of Object.entries(given)) {
      assert.ok(name in own, `the image has no label ${name}`);
      // What a build fills in is an argument in one, an expression in the other.
      if (value.includes("${")) assert.ok(own[name].includes("${"), name);
      else assert.equal(own[name], value, name);
    }
  });
});

describe("the image", () => {
  it("holds the binaries of its own system and processor alone", async () => {
    // pnpm-workspace.yaml asks for those of every machine that develops.
    const recipe = await readFile(join(root, "docker/Dockerfile"), "utf8");
    const installs = recipe
      .replaceAll("\\\n", " ")
      .split("\n")
      .filter((line) => line.includes("pnpm install"));
    assert.equal(installs.length, 2);
    for (const line of installs) {
      assert.match(line, / --os current --cpu current /, line);
    }
  });
});
