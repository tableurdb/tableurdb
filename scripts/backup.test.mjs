import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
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
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const backup = join(root, "scripts", "backup.sh");

/**
 * A `docker` that answers what the script asks of a composition, and runs
 * a container's command here, after its image: the command the script
 * gives the container is the one that runs, with the `tar` beside it.
 *
 * A composition with an object store (`FAKE_STORE`, the stack's own or
 * one elsewhere) names it in its first lines and goes on for longer than
 * a pipe holds: whoever stops reading at the name leaves its writer with
 * a closed pipe.
 */
const FAKE_DOCKER = `#!/bin/sh
case " $* " in
  *" -f - config "*)
    cat >/dev/null
    printf '{"services":{"env":{"environment":{\\n'
    printf '"POSTGRES_USER": "grid",\\n"POSTGRES_DB": "sheets"\\n}}}}\\n'
    exit 0 ;;
  *" config --format json "*)
    case "$FAKE_STORE" in
      own) printf '{\\n  "volumes": {\\n    "rustfs_data": {}\\n  },\\n' ;;
      elsewhere) printf '{\\n  "services": {"app": {"environment": {\\n    "STORAGE_DRIVER": "s3"\\n  }}},\\n' ;;
      *) echo '{"services":{}}'; exit 0 ;;
    esac
    printf '  "x-filler": [\\n'
    yes '    "a line of a composition, as its other services and settings are",' | head -n 5000
    printf '    "the last"\\n  ]\\n}\\n'
    exit 0 ;;
  *" config "*) echo 'name: fake'; exit 0 ;;
  *" volume inspect "*) exit 0 ;;
  *"select rolname"*) echo postgres; exit 0 ;;
  *" psql "*" -U postgres "*) cat >"$FAKE_SQL"; exit 0 ;;
  *" pg_dump -U tableurdb_backup "*) echo dump; exit 0 ;;
  *" pg_dump "*) echo "not the backup's role" >&2; exit 1 ;;
  *" run "*)
    while [ "$1" != "docker.io/library/postgres:18" ]; do shift; done
    shift
    exec "$@" ;;
esac
exit 0
`;

/** A GNU tar that writes an archive, takes its time, and ends as it is told. */
const FAKE_TAR = `#!/bin/sh
printf 'archive'
sleep "\${FAKE_TAR_SLEEP:-0}"
exit "\${FAKE_TAR_EXIT:-0}"
`;

/** A folder to run the script in, with its fakes and their settings. */
async function prepared(tarExit, tarSleep = 0, store = "") {
  const dir = await mkdtemp(join(tmpdir(), "tableurdb-backup-"));
  const bin = join(dir, "bin");
  const kept = join(dir, "backups");
  await mkdir(bin);
  await writeFile(join(bin, "docker"), FAKE_DOCKER);
  await writeFile(join(bin, "tar"), FAKE_TAR);
  await chmod(join(bin, "docker"), 0o755);
  await chmod(join(bin, "tar"), 0o755);
  const envFile = join(dir, ".env");
  await writeFile(envFile, "POSTGRES_USER=grid\nPOSTGRES_DB=sheets\n");
  const sql = join(dir, "role.sql");
  const env = {
    ...process.env,
    FAKE_SQL: sql,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    ENV_FILE: envFile,
    BACKUP_DIR: kept,
    FAKE_TAR_EXIT: String(tarExit),
    FAKE_TAR_SLEEP: String(tarSleep),
    FAKE_STORE: store,
  };
  return { dir, kept, sql, env };
}

async function run(tarExit, store = "") {
  const { dir, kept, sql, env } = await prepared(tarExit, 0, store);
  try {
    const { stdout, stderr } = await exec("bash", [backup], { env });
    const folders = await readdir(kept);
    return {
      code: 0,
      stdout,
      stderr,
      folders,
      files: await readdir(join(kept, folders[0] ?? ".")),
      sql: await readFile(sql, "utf8"),
    };
  } catch (error) {
    return {
      code: error.code,
      stdout: error.stdout,
      stderr: error.stderr,
      folders: await readdir(kept).catch(() => []),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("backup.sh", () => {
  // Two runs of one second had one folder: the second wrote over the first's
  // files and, stopped, removed them.
  for (const [ends, tarExit] of [
    ["when it is made", 0],
    ["when it stops", 2],
  ]) {
    it(`leaves the backup of the same second as it was, ${ends}`, async () => {
      const { dir, kept, env } = await prepared(tarExit);
      try {
        const bin = join(dir, "bin");
        // The clock stays on one second until the script waits for the next.
        await writeFile(
          join(bin, "date"),
          `#!/bin/sh\nif [ -e "${dir}/waited" ]; then s=25; else s=24; fi\ncase "$*" in *%Y-*) echo "2026-12-29T00:38:\${s}Z" ;; *) echo "20261229T0038\${s}Z" ;; esac\n`,
        );
        await writeFile(
          join(bin, "sleep"),
          `#!/bin/sh\nif [ "$1" = 1 ]; then : >"${dir}/waited"; fi\n`,
        );
        await chmod(join(bin, "date"), 0o755);
        await chmod(join(bin, "sleep"), 0o755);
        const first = join(kept, "fake-20261229T003824Z");
        await mkdir(first, { recursive: true });
        await writeFile(join(first, "database.dump"), "the first run's");
        const code = await exec("bash", [backup], { env }).then(
          () => 0,
          (error) => error.code,
        );
        assert.equal(code === 0, tarExit === 0);
        assert.deepEqual(
          await readdir(kept),
          tarExit === 0
            ? ["fake-20261229T003824Z", "fake-20261229T003825Z"]
            : ["fake-20261229T003824Z"],
        );
        assert.deepEqual(await readdir(first), ["database.dump"]);
        assert.equal(
          await readFile(join(first, "database.dump"), "utf8"),
          "the first run's",
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  it("says that no folder can be made, and does not wait for one", async () => {
    const { dir, kept, env } = await prepared(0);
    try {
      await writeFile(kept, "a file where the folder should be");
      await assert.rejects(
        exec("bash", [backup], { env, timeout: 10_000 }),
        (error) => error.code === 1,
      );
      assert.equal(
        await readFile(kept, "utf8"),
        "a file where the folder should be",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps a backup during which a file changed as tar read it", async () => {
    const done = await run(1);
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stdout, /Backup: /);
    assert.equal(done.folders.length, 1);
  });

  // The composition is asked whether the stack runs an object store. The
  // question stopped reading at its first match, and the composition's
  // writer, cut short, failed it: "no store", and a backup without the
  // store's files that said it went well.
  it("holds the object store's files, however long the composition", async () => {
    const done = await run(0, "own");
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stdout, /== Volume fake_rustfs_data/);
    assert.deepEqual(done.files.sort(), [
      "SHA256SUMS",
      "database.dump",
      "files_data.tar.gz",
      "rustfs_data.tar.gz",
      "tls_data.tar.gz",
    ]);
    assert.doesNotMatch(done.stderr, /object store outside/);
  });

  it("says that a store elsewhere is not in it, however long the composition", async () => {
    const done = await run(0, "elsewhere");
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stderr, /object store outside it/);
    assert.ok(!done.files.includes("rustfs_data.tar.gz"));
  });

  it("holds no store's files, and says nothing of one, where the stack has none", async () => {
    const done = await run(0);
    assert.equal(done.code, 0, done.stderr);
    assert.deepEqual(done.files.sort(), [
      "SHA256SUMS",
      "database.dump",
      "files_data.tar.gz",
      "tls_data.tar.gz",
    ]);
    assert.doesNotMatch(done.stderr, /object store/);
  });

  it("dumps with a role that reads everything and is no superuser", async () => {
    const done = await run(0);
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.sql, /ALTER ROLE tableurdb_backup LOGIN/);
    assert.match(done.sql, /BYPASSRLS\s+NOSUPERUSER/);
    // The one it has is the backup service's: it would lose its sign-in.
    assert.doesNotMatch(done.sql, /PASSWORD/);
    assert.match(done.sql, /GRANT pg_read_all_data TO tableurdb_backup/);
    // As psql reads it: a backslash, not two.
    assert.match(done.sql, /^SELECT .* AS absent \\gset$/m);
  });

  it("keeps nothing when tar fails otherwise", async () => {
    const failed = await run(2);
    assert.notEqual(failed.code, 0);
    // It failed at the files, once the database was dumped.
    assert.match(failed.stdout, /== Volume fake_files_data/);
    assert.match(failed.stderr, /nothing is kept of it/);
    assert.deepEqual(failed.folders, []);
  });

  it("keeps nothing when it is stopped while it copies the files", async () => {
    const { dir, kept, env } = await prepared(0, 1);
    try {
      const child = spawn("bash", [backup], { env });
      let stdout = "";
      let stderr = "";
      let begun;
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        // The dump is written: what is stopped now is a backup half made.
        if (begun === undefined && stdout.includes("== Volume")) {
          begun = readdir(kept).finally(() => child.kill("SIGTERM"));
        }
      });
      const code = await new Promise((resolve) => child.on("close", resolve));
      assert.ok(begun, `the run never reached the files: ${stderr}`);
      assert.equal((await begun).length, 1, "the run had begun its folder");
      assert.equal(code, 143);
      assert.match(stderr, /nothing is kept of it/);
      assert.deepEqual(await readdir(kept), []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
