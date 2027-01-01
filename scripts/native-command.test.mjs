import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const command = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "../systemd/tableurdb",
);

/** Runs `tableurdb version` as an account, from a folder of its own, with a
 * `node` that says which one it is, where it stands and what it was given: one
 * on the PATH, another in a folder that stands for /usr/local/bin. */
async function typed(account, settings) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "native-command-")));
  try {
    const home = join(dir, "checkout");
    const from = join(dir, "from");
    const local = join(dir, "local");
    for (const made of [
      join(home, "apps/api"),
      join(dir, "bin"),
      local,
      from,
    ]) {
      await mkdir(made, { recursive: true });
    }
    const node =
      '#!/bin/sh\necho "$0"\npwd\nfor said in "$@"; do echo "$said"; done\n';
    const played = join(dir, "tableurdb");
    for (const [file, text] of [
      [join(dir, "bin", "node"), node],
      [join(local, "node"), node],
      [join(dir, "bin", "id"), `#!/bin/sh\necho "${account}"\n`],
      [
        played,
        (await readFile(command, "utf8")).replace(
          /\/usr\/local\/bin(?!\/)/g,
          local,
        ),
      ],
    ]) {
      await writeFile(file, text);
      await chmod(file, 0o755);
    }
    const { code, stdout, stderr } = await exec(played, ["version"], {
      cwd: from,
      env: {
        PATH: `${join(dir, "bin")}:/usr/bin:/bin`,
        TABLEURDB_HOME: home,
        ...(settings ? { TABLEURDB_ENV: settings } : {}),
      },
    }).then(
      (done) => ({ code: 0, ...done }),
      (error) => error,
    );
    const lines = stdout.trim().split("\n");
    return {
      code,
      stderr,
      ran: lines[0],
      stands: lines[1],
      given: lines.slice(2),
      home,
      local,
      from,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("tableurdb, without a container", () => {
  it("stands where the service does, whatever folder it is typed in", async () => {
    const { code, stderr, stands, given, home } = await typed("tableurdb_app");
    assert.equal(code, 0, stderr);
    assert.equal(stands, join(home, "apps/api"));
    assert.deepEqual(given, [
      "--env-file=/etc/tableurdb/env",
      "--enable-source-maps",
      "dist/cli.js",
      "version",
    ]);
  });

  it("gives the tables' owner its own settings, or the file named, from where it was named", async () => {
    const owner = await typed("tableurdb");
    assert.equal(owner.given[0], "--env-file=/etc/tableurdb/owner.env");
    const beside = await typed("someone", "trial.env");
    assert.equal(beside.given[0], `--env-file=${beside.from}/trial.env`);
    const whole = await typed("someone", "/srv/trial.env");
    assert.equal(whole.given[0], "--env-file=/srv/trial.env");
  });

  it("runs the Node.js the units run, where root's PATH finds another", async () => {
    const { ran, local } = await typed("tableurdb_app");
    assert.equal(ran, join(local, "node"));
  });

  it("refuses anyone else", async () => {
    const { code, stderr } = await typed("root");
    assert.equal(code, 2);
    assert.match(
      stderr,
      /runuser -u tableurdb_app -- \/usr\/local\/bin\/tableurdb/,
    );
  });
});
