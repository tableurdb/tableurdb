/**
 * The image pull the engines' job and the sample suites run before a
 * registry that has answered 404. The pull is tried again; a count or a
 * pause that is not digits pulls nothing, and is not read as code.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const script = join(root, "scripts", "ci-pull.sh");

/** A `docker` that records each pull and fails until `succeedsAt`. */
async function fakeDocker(dir, succeedsAt) {
  const bin = join(dir, "bin");
  const calls = join(dir, "calls");
  await mkdir(bin);
  const program = `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(calls)}
count=$(wc -l < ${JSON.stringify(calls)} | tr -d ' ')
if [ "$count" -lt ${String(succeedsAt)} ]; then
  echo "registry answered 404" >&2
  exit 1
fi
exit 0
`;
  await writeFile(join(bin, "docker"), program);
  await chmod(join(bin, "docker"), 0o755);
  return { bin, calls };
}

describe("pulling an image before the suites", () => {
  let dir;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "ci-pull-"));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** Runs the script with the fake docker, and the lines it was given. */
  async function pulled(image, env, succeedsAt) {
    const nest = await mkdtemp(join(dir, "try-"));
    const { bin, calls } = await fakeDocker(nest, succeedsAt);
    const run = spawnSync(script, image === undefined ? [] : [image], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        ...env,
      },
    });
    // A pull never tried leaves no file.
    const asked = await readFile(calls, "utf8").catch(() => "");
    return { status: run.status, stderr: run.stderr, asked };
  }

  it("tries again after a refusal, then keeps the image", async () => {
    const run = await pulled(
      "example.invalid/db:1",
      {
        PULL_ATTEMPTS: "4",
        PULL_PAUSE_SECONDS: "0",
      },
      3,
    );
    assert.equal(run.status, 0);
    assert.equal(
      run.asked,
      "pull example.invalid/db:1\npull example.invalid/db:1\npull example.invalid/db:1\n",
    );
  });

  it("stops when every attempt is refused", async () => {
    const run = await pulled(
      "example.invalid/db:1",
      {
        PULL_ATTEMPTS: "2",
        PULL_PAUSE_SECONDS: "0",
      },
      9,
    );
    assert.equal(run.status, 1);
    assert.equal(
      run.asked,
      "pull example.invalid/db:1\npull example.invalid/db:1\n",
    );
  });

  it("refuses a count or a pause that is not digits, and pulls nothing", async () => {
    const marker = join(dir, "ran");
    for (const env of [
      { PULL_ATTEMPTS: `1[$(touch ${marker})]`, PULL_PAUSE_SECONDS: "0" },
      { PULL_ATTEMPTS: "2", PULL_PAUSE_SECONDS: `0[$(touch ${marker})]` },
      { PULL_ATTEMPTS: "0", PULL_PAUSE_SECONDS: "0" },
    ]) {
      const run = await pulled("example.invalid/db:1", env, 1);
      assert.notEqual(run.status, 0);
      assert.equal(run.asked, "");
    }
    await assert.rejects(readFile(marker, "utf8"));
  });

  it("needs an image name", async () => {
    const run = await pulled(undefined, { PULL_ATTEMPTS: "1" }, 1);
    assert.notEqual(run.status, 0);
    assert.equal(run.asked, "");
  });

  it("pulls every image the engines' suites start, one by one", async () => {
    const nest = await mkdtemp(join(dir, "engines-"));
    const { bin, calls } = await fakeDocker(nest, 1);
    const run = spawnSync(join(root, "scripts", "ci-pull-engines.sh"), [], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
    assert.equal(run.status, 0, run.stderr);
    const pulls = (await readFile(calls, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => line.replace(/^pull /, ""));

    const sources = join(root, "apps/api/src/sources");
    const suites = (await readdir(sources, { recursive: true }))
      .filter((name) => /\.integration\.test\.ts$|-global\.ts$/.test(name))
      .map((name) => join(sources, name));
    const named = new Set();
    for (const file of [
      ...suites,
      join(root, "apps/api/src/postgres-global.ts"),
    ])
      for (const [, image] of (await readFile(file, "utf8")).matchAll(
        /"((?:postgres|mysql|mariadb|gvenzl\/oracle-free|mcr\.microsoft\.com\/mssql\/server):[\w.-]+)"/g,
      ))
        named.add(image);
    assert.deepEqual([...pulls].sort(), [...named].sort());
  });

  it("is what each job that starts the engines runs first", async () => {
    for (const workflow of ["ci", "samples", "verify"]) {
      const text = await readFile(
        join(root, `.github/workflows/${workflow}.yml`),
        "utf8",
      );
      assert.ok(text.includes("run: scripts/ci-pull-engines.sh"), workflow);
    }
  });
});
