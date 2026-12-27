import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** A tool that writes down how it was called, and what it was told to build. */
const said = (name) => `#!/bin/sh
echo "${name} $* [version=\${TABLEURDB_VERSION:-} commit=\${TABLEURDB_COMMIT:-} ci=\${CI:-}]" >>"$CALLS"
`;

/**
 * A checkout that holds the script and the product's package.json, with a
 * `node` of the version given, a `pnpm` or none, and a `git` that knows no
 * checkout: only what the script itself does is played.
 */
async function played({ node, pnpm = true }) {
  const dir = await mkdtemp(join(tmpdir(), "build-native-"));
  try {
    await mkdir(join(dir, "scripts"));
    await mkdir(join(dir, "bin"));
    await cp(
      join(root, "scripts", "build-native.sh"),
      join(dir, "scripts", "build-native.sh"),
    );
    await cp(join(root, "package.json"), join(dir, "package.json"));
    const tools = {
      node: `#!/bin/sh\necho "${node}"\n`,
      git: "#!/bin/sh\nexit 1\n",
      ...(pnpm ? { pnpm: said("pnpm") } : {}),
    };
    for (const [name, text] of Object.entries(tools)) {
      await writeFile(join(dir, "bin", name), text);
      await chmod(join(dir, "bin", name), 0o755);
    }
    const calls = join(dir, "calls");
    await writeFile(calls, "");
    const result = await exec(
      "bash",
      [join(dir, "scripts", "build-native.sh")],
      {
        env: {
          // The system's own tools, and no pnpm but the one given.
          PATH: `${join(dir, "bin")}:/usr/bin:/bin`,
          CALLS: calls,
        },
      },
    ).then(
      (done) => ({ code: 0, ...done }),
      (error) => ({
        code: error.code,
        stdout: error.stdout,
        stderr: error.stderr,
      }),
    );
    return {
      ...result,
      calls: (await readFile(calls, "utf8")).trim().split("\n"),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const { version, devEngines } = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
const asked = Number(/^>=(\d+)$/.exec(devEngines.runtime.version)?.[1]);

describe("build-native.sh", () => {
  it("installs from the lockfile, builds the server and the web app, then keeps what runs", async () => {
    const { code, stdout, stderr, calls } = await played({
      node: `v${asked}.1.0`,
    });
    assert.equal(code, 0, stderr);
    // Its own machine's binaries alone, where a checkout that is worked on
    // takes those of the others too (pnpm-workspace.yaml).
    const own = "--os current --cpu current";
    const told = `[version=${version} commit= ci=true]`;
    assert.deepEqual(calls, [
      `pnpm install --frozen-lockfile ${own} --filter @tableurdb/api... --filter @tableurdb/web... ${told}`,
      `pnpm --filter @tableurdb/api build ${told}`,
      `pnpm --filter @tableurdb/web build ${told}`,
      `pnpm install --frozen-lockfile ${own} --prod --filter @tableurdb/api ${told}`,
    ]);
    assert.match(stdout, new RegExp(`^Built TableurDB ${version} `, "m"));
    assert.match(stderr, /not a git checkout/);
  });

  it("takes a later Node.js, and refuses an earlier one before anything is installed", async () => {
    assert.ok(asked >= 26, "package.json asks for no Node.js version");
    const later = await played({ node: `v${asked + 2}.0.0` });
    assert.equal(later.code, 0, later.stderr);
    const earlier = await played({ node: `v${asked - 2}.11.0` });
    assert.equal(earlier.code, 1);
    assert.match(
      earlier.stderr,
      new RegExp(
        `Node\\.js ${asked} or later is needed, and node is ${asked - 2}\\.11\\.0`,
      ),
    );
    assert.deepEqual(earlier.calls, [""]);
    const odd = await played({ node: "nightly" });
    assert.equal(odd.code, 1);
    assert.match(odd.stderr, /names no version/);
    assert.deepEqual(odd.calls, [""]);
  });

  it("says that pnpm is missing", async () => {
    const { code, stderr } = await played({
      node: `v${asked}.0.0`,
      pnpm: false,
    });
    assert.equal(code, 1);
    assert.match(stderr, /pnpm is needed/);
  });
});
