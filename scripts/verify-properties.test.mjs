/**
 * What Verify asks of the property-based tests: more cases than each runs
 * by itself, and other ones each time. A count for all of them that is
 * lower than one's own, or the seed they have by default, would play again
 * what every pull request has played.
 */
import assert from "node:assert/strict";
import { glob, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** The steps of the job that play properties: their name and their text. */
async function steps() {
  const workflow = await readFile(
    join(root, ".github", "workflows", "verify.yml"),
    "utf8",
  );
  const job = /^ {2}properties:\n((?: {4}.*\n|\n)+)/m.exec(workflow)?.[1] ?? "";
  return job
    .split(/^ {6}- name: /m)
    .filter((step) => step.includes("vitest run"))
    .map((text) => ({ name: text.split("\n")[0], text }));
}

/** What the files `pattern` names give as a number of cases, as `count` reads it. */
async function countsIn(pattern, count) {
  const found = [];
  for await (const file of glob(pattern, { cwd: root })) {
    const text = await readFile(join(root, file), "utf8");
    for (const [, runs] of text.matchAll(count)) {
      found.push(Number(runs.replaceAll("_", "")));
    }
  }
  assert.ok(found.length > 0, `no count of cases in ${pattern}`);
  return found;
}

describe("the property-based tests in Verify", () => {
  it("play more cases than each does by itself", async () => {
    const own = {
      "@tableurdb/core": await countsIn(
        "packages/core/src/**/*.properties.test.ts",
        /propertyRuns\(([\d_]+)\)/g,
      ),
      "@tableurdb/api": await countsIn(
        "apps/api/src/**/*.integration.test.ts",
        /process\.env\.FC_NUM_RUNS \?\? ([\d_]+)/g,
      ),
    };
    const played = await steps();
    assert.equal(played.length, Object.keys(own).length);
    for (const [project, counts] of Object.entries(own)) {
      const step = played.find(({ text }) => text.includes(project));
      const asked = Number(/^ +FC_NUM_RUNS: "(\d+)"$/m.exec(step?.text)?.[1]);
      const most = Math.max(...counts);
      assert.ok(asked > most, `${step?.name}: ${asked} cases, ${most} without`);
    }
  });

  it("play other cases at each run, the same ones when it is run again", async () => {
    for (const { name, text } of await steps()) {
      assert.match(text, /^ +FC_SEED: \$\{\{ github\.run_id \}\}$/m, name);
    }
  });
});
