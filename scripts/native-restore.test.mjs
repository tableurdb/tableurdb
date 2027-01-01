/**
 * The restore of an install without a container, played as the guide writes
 * it (docs/operations.md, "Without a container") and as it is pasted: in a
 * shell that goes on after a failure. What acts on the machine is written
 * down instead of done; the archives and the sums are real.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const NAME = "tableurdb-20261227T021500Z";

/** Writes its call down, then does what its lines say. */
const fake = (lines = "") =>
  `#!/bin/sh\necho "$(basename "$0") $*" >>"$FAKE_LOG"\n${lines}\n`;
const FAKES = {
  systemctl: fake(),
  chown: fake(),
  runuser: fake('case "$*" in *"$FAKE_FAILS"*) exit 1 ;; esac'),
  // The dump is told from anything else by its first bytes, as the real one.
  pg_restore: fake('grep -q "^PGDMP" "$2"'),
  // Its owner and its group are not accounts of this machine.
  install: fake('for one; do case "$one" in /*) mkdir -p "$one" ;; esac; done'),
};

/** The guide's block that restores a backup. */
async function restoreBlock() {
  const guide = await readFile(join(root, "docs", "operations.md"), "utf8");
  const start = guide.indexOf("### Without a container");
  const section = guide.slice(start, guide.indexOf("\n### ", start + 1));
  const blocks = [...section.matchAll(/^```sh\n([\s\S]*?)^```$/gm)]
    .map((match) => match[1])
    .filter((block) => block.includes("dropdb"));
  assert.equal(blocks.length, 1);
  return blocks[0];
}

/** Plays it on a machine of its own, and says what became of it. */
async function played({ damage, fails = "nothing fails" } = {}) {
  const machine = await mkdtemp(join(tmpdir(), "native-restore-"));
  try {
    const at = (...path) => join(machine, ...path);
    const backup = at("tableurdb-backups", NAME);
    await mkdir(at("bin"));
    for (const [name, text] of Object.entries(FAKES)) {
      await writeFile(at("bin", name), text, { mode: 0o755 });
    }
    await mkdir(backup, { recursive: true });
    await writeFile(join(backup, "database.dump"), "PGDMP of the backup");
    for (const folder of ["files", "tls"]) {
      // As a stack writes them, for its own account alone.
      await mkdir(at("kept", folder, "nested"), { recursive: true });
      await writeFile(at("kept", folder, "nested", "one"), "of the backup");
      await chmod(at("kept", folder, "nested", "one"), 0o600);
      await chmod(at("kept", folder, "nested"), 0o700);
      await exec("tar", [
        ...["-C", at("kept", folder)],
        ...["-czf", join(backup, `${folder}_data.tar.gz`), "."],
      ]);
      await mkdir(at("tableurdb", folder), { recursive: true });
      await writeFile(at("tableurdb", folder, "current"), "of today");
    }
    const { stdout: sums } = await exec(
      "sha256sum",
      ["database.dump", "files_data.tar.gz", "tls_data.tar.gz"],
      { cwd: backup },
    );
    await writeFile(join(backup, "SHA256SUMS"), sums);
    await damage?.(backup);
    const log = at("log");
    await writeFile(log, "");
    const block = (await restoreBlock())
      .replaceAll("/var/lib/", `${machine}/`)
      .replaceAll("tableurdb-YYYYMMDDTHHMMSSZ", NAME);
    const status = await exec("bash", ["-c", block], {
      env: {
        PATH: `${at("bin")}:${process.env.PATH}`,
        FAKE_LOG: log,
        FAKE_FAILS: fails,
      },
    }).then(
      () => 0,
      (error) => error.code,
    );
    const folders = {};
    const modes = [];
    for (const folder of ["files", "tls"]) {
      folders[folder] = await readdir(at("tableurdb", folder)).catch(() => []);
      for (const path of [["nested"], ["nested", "one"]]) {
        const found = await stat(at("tableurdb", folder, ...path)).catch(
          () => undefined,
        );
        if (found) modes.push(found.mode & 0o777);
      }
    }
    const calls = (await readFile(log, "utf8")).trim().split("\n");
    return { status, calls, folders, modes };
  } finally {
    await rm(machine, { recursive: true, force: true });
  }
}

const UNTOUCHED = { files: ["current"], tls: ["current"] };
/** What cannot be taken back: the service stopped, the database dropped. */
const acts = (calls) =>
  calls.filter((call) => /^(systemctl|runuser) /.test(call));

/** Leaves the backup as an encrypted one is, its sums those of what it holds. */
async function seal(backup) {
  const parts = ["database.dump", "files_data.tar.gz", "tls_data.tar.gz"];
  for (const part of parts) {
    await rename(join(backup, part), join(backup, `${part}.age`));
  }
  const { stdout } = await exec(
    "sha256sum",
    parts.map((part) => `${part}.age`),
    { cwd: backup },
  );
  await writeFile(join(backup, "SHA256SUMS"), stdout);
}

describe("the guide's restore without a container", () => {
  it("puts a whole backup back, and lets the backup service read it", async () => {
    const { status, calls, folders, modes } = await played();
    assert.equal(status, 0);
    const said = acts(calls);
    assert.match(said[0], /^systemctl stop /);
    assert.match(said[1], /dropdb/);
    assert.match(said.at(-1), /^systemctl start tableurdb tableurdb-backup$/);
    assert.deepEqual(folders, { files: ["nested"], tls: ["nested"] });
    // The group reads the files and enters the folders, and writes none.
    assert.deepEqual(modes, [0o750, 0o640, 0o750, 0o640]);
  });

  for (const [what, damage] of [
    [
      "a file of it is damaged",
      (backup) => writeFile(join(backup, "files_data.tar.gz"), "cut"),
    ],
    ["its sums are missing", (backup) => rm(join(backup, "SHA256SUMS"))],
    ["it is not there", (backup) => rm(backup, { recursive: true })],
    ["it is encrypted, and was not opened", (backup) => seal(backup)],
    [
      "it is encrypted, and only its database was opened",
      async (backup) => {
        await seal(backup);
        await writeFile(join(backup, "database.dump"), "PGDMP of the backup");
      },
    ],
  ]) {
    it(`touches nothing when ${what}`, async () => {
      const { status, calls, folders } = await played({ damage });
      assert.notEqual(status, 0);
      assert.deepEqual(acts(calls), []);
      assert.deepEqual(folders, UNTOUCHED);
    });
  }

  it("stops where the database does not come back, the files kept", async () => {
    const { status, calls, folders } = await played({ fails: "pg_restore" });
    assert.notEqual(status, 0);
    assert.match(acts(calls).at(-1), /pg_restore/);
    assert.deepEqual(folders, UNTOUCHED);
  });
});
