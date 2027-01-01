/**
 * scripts/restore-native.sh, which the guide gives to restore an install
 * without a container (docs/operations.md, "Without a container"), played on
 * a machine made of folders: the archives, the sums, the sorting of the dump
 * and the moves are real; PostgreSQL, the accounts and the services are
 * written down instead, a database being a file that says whose it is.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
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
const PARTS = ["database.dump", "files_data.tar.gz", "tls_data.tar.gz"];

/** Writes its call down, and fails when the call is the one that is to. */
const fake = (lines = "") => `#!/bin/sh
said="$(basename "$0") $*"
printf '%s\\n' "$said" | head -n 1 >>"$FAKE_LOG"
if [ -n "$FAKE_FAILS" ]; then
  case "$said" in *"$FAKE_FAILS"*) exit 3 ;; esac
fi
${lines}
`;
const FAKES = {
  id: '#!/bin/sh\nif [ "$*" = -u ]; then echo 0; fi\n',
  systemctl: fake(),
  chown: fake(),
  // Its owner and its group are not accounts of this machine.
  install: fake('for one; do last="$one"; done; mkdir -p "$last"'),
  mv: fake('exec /bin/mv "$@"'),
  runuser: fake('shift 3\nexec "$@"'),
  // What a real one lists first, then an entry of each kind the script sorts.
  pg_restore: fake(`if [ "$1" = -l ]; then
  grep -q "^PGDMP" || exit 1
  cat <<'LIST'
;
5; 2615 16500 SCHEMA - reporting reporter
2; 3079 16400 EXTENSION - pg_trgm 
9; 3466 16700 EVENT TRIGGER - watch postgres
200; 1259 16600 TABLE public things tableurdb
LIST
  exit 0
fi
cat >/dev/null
while [ $# -gt 0 ]; do
  case "$1" in -d) database="$2" ;; esac
  shift
done
echo "of the backup" >"$FAKE_DATABASES/$database"`),
  psql: fake(`sql="$(cat)"
cd "$FAKE_DATABASES"
case "$* $sql" in
  *pg_available_extensions*) echo "$FAKE_EXTENSIONS" ;;
  *"DROP DATABASE"*)
    for one; do case "$one" in --set=name=*) rm -f "\${one#--set=name=}" ;; esac; done ;;
  *"CREATE DATABASE"*) echo "empty" >tableurdb_restored ;;
  *'tableurdb RENAME TO :"old"'*)
    /bin/mv tableurdb tableurdb_replaced && /bin/mv tableurdb_restored tableurdb ;;
  *'tableurdb RENAME TO :"new"'*)
    /bin/mv tableurdb tableurdb_restored && /bin/mv tableurdb_replaced tableurdb ;;
  *"count(*)"*) ls | grep -c "^tableurdb_replaced$" ;;
  *) echo "a statement nobody expected: $sql" >&2; exit 1 ;;
esac`),
  tableurdb: '#!/bin/sh\n[ -z "$FAKE_SICK" ]\n',
};

/** A machine that holds an instance "of today", and a whole backup. */
async function machine(play) {
  const home = await mkdtemp(join(tmpdir(), "restore-native-"));
  const at = (...path) => join(home, ...path);
  const backup = at("tableurdb-backups", NAME);
  try {
    for (const folder of ["bin", "scripts", "databases"]) {
      await mkdir(at(folder));
    }
    for (const [name, text] of Object.entries(FAKES)) {
      await writeFile(at("bin", name), text, { mode: 0o755 });
    }
    await copyFile(
      join(root, "scripts", "database-dump.sh"),
      at("scripts", "database-dump.sh"),
    );
    const script = await readFile(
      join(root, "scripts", "restore-native.sh"),
      "utf8",
    );
    await writeFile(
      at("scripts", "restore-native.sh"),
      script
        .replaceAll("/var/lib/", `${home}/`)
        .replaceAll("/usr/local/bin/", `${home}/bin/`),
    );
    await writeFile(at("databases", "tableurdb"), "of today\n");
    await mkdir(backup, { recursive: true });
    await writeFile(join(backup, "database.dump"), "PGDMP of the backup");
    for (const folder of ["files", "tls"]) {
      // As a stack writes them, for its own account alone.
      await mkdir(at("made", folder, "nested"), { recursive: true });
      await writeFile(at("made", folder, "nested", "one"), "of the backup");
      await chmod(at("made", folder, "nested", "one"), 0o600);
      await chmod(at("made", folder, "nested"), 0o700);
      await exec("tar", [
        ...["-C", at("made", folder)],
        ...["-czf", join(backup, `${folder}_data.tar.gz`), "."],
      ]);
      await mkdir(at("tableurdb", folder), { recursive: true });
      await writeFile(at("tableurdb", folder, "current"), "of today");
    }
    await sum(backup, PARTS);

    /** Restores it, and says what became of the machine. */
    const restore = async ({ fails = "", sick = "", lacks = false } = {}) => {
      await writeFile(at("log"), "");
      const { status, stdout, stderr } = await exec(
        "bash",
        [at("scripts", "restore-native.sh"), backup],
        {
          env: {
            PATH: `${at("bin")}:${process.env.PATH}`,
            FAKE_LOG: at("log"),
            FAKE_DATABASES: at("databases"),
            FAKE_EXTENSIONS: lacks ? "hstore" : "pg_trgm",
            FAKE_FAILS: fails,
            FAKE_SICK: sick,
            RESTORE_START_SECONDS: "0",
          },
        },
      ).then(
        (done) => ({ status: 0, ...done }),
        (error) => ({ status: error.code, ...error }),
      );
      const databases = {};
      for (const name of await readdir(at("databases"))) {
        databases[name] = (
          await readFile(at("databases", name), "utf8")
        ).trim();
      }
      const folders = {};
      for (const folder of ["files", "tls"]) {
        folders[folder] = await readdir(at("tableurdb", folder));
      }
      const calls = (await readFile(at("log"), "utf8")).trim().split("\n");
      const beside = await readdir(at("tableurdb-restore")).catch(() => null);
      return { status, stdout, stderr, calls, databases, folders, beside };
    };
    await play({ restore, backup, at });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

/** SHA256SUMS, of the files named. */
async function sum(backup, files) {
  const { stdout } = await exec("sha256sum", files, { cwd: backup });
  await writeFile(join(backup, "SHA256SUMS"), stdout);
}
/** Leaves the backup as an encrypted one is, its sums those of what it holds. */
async function seal(backup) {
  for (const part of PARTS) {
    await rename(join(backup, part), join(backup, `${part}.age`));
  }
  await sum(
    backup,
    PARTS.map((part) => `${part}.age`),
  );
}

const services = (calls) => calls.filter((call) => /^systemctl /.test(call));
const STOP = "systemctl stop tableurdb-backup tableurdb";
const START = "systemctl start tableurdb tableurdb-backup";
const PREPARE = "systemctl start tableurdb-prepare";

/** The instance as it was, and nothing left of the attempt. */
function assertOfToday({ status, databases, folders, beside }) {
  assert.equal(status, 1);
  assert.deepEqual(databases, { tableurdb: "of today" });
  assert.deepEqual(folders, { files: ["current"], tls: ["current"] });
  assert.equal(beside, null);
}

describe("the restore of an install without a container", () => {
  it("is what the guide gives to restore a backup", async () => {
    const guide = await readFile(join(root, "docs", "operations.md"), "utf8");
    const start = guide.indexOf("### Without a container");
    const section = guide.slice(start, guide.indexOf("\n### ", start + 1));
    assert.ok(
      section.includes(
        "```sh\n/opt/tableurdb/scripts/restore-native.sh /var/lib/tableurdb-backups/tableurdb-YYYYMMDDTHHMMSSZ\n```",
      ),
    );
    assert.doesNotMatch(section, /dropdb/);
  });

  it("puts a whole backup in place, and removes what was there once it serves", async () => {
    await machine(async ({ restore, at }) => {
      const { status, stdout, stderr, calls, databases, folders, beside } =
        await restore();
      assert.equal(status, 0, stderr);
      assert.deepEqual(databases, { tableurdb: "of the backup" });
      assert.deepEqual(folders, { files: ["nested"], tls: ["nested"] });
      assert.equal(beside, null);
      assert.deepEqual(services(calls), [STOP, PREPARE, START]);
      // Everything that may fail on a backup is done while it still serves.
      const stopped = calls.indexOf(STOP);
      assert.ok(calls.findLastIndex((c) => /^pg_restore/.test(c)) < stopped);
      assert.match(stdout, /EVENT TRIGGER - watch postgres/);
      // The group reads the files and enters the folders, and writes none.
      for (const folder of ["files", "tls"]) {
        const mode = async (...path) =>
          (
            (await stat(at("tableurdb", folder, ...path))).mode & 0o7777
          ).toString(8);
        assert.equal(await mode(), "2750");
        assert.equal(await mode("nested"), "750");
        assert.equal(await mode("nested", "one"), "640");
      }
    });
  });

  it("has the superuser make the extensions, and nothing else the dump holds", async () => {
    await machine(async ({ restore }) => {
      const { calls } = await restore();
      const made = (account) =>
        calls
          .filter((call) =>
            call.startsWith(`runuser -u ${account} -- pg_restore -U`),
          )
          .map((call) => /-L \S*\/(\S+)/.exec(call)?.[1]);
      assert.deepEqual(made("postgres"), ["extensions"]);
      assert.deepEqual(made("tableurdb"), ["schemas", "rest"]);
    });
  });

  for (const [what, damage] of [
    [
      "a file of it is damaged",
      (backup) => writeFile(join(backup, "files_data.tar.gz"), "cut"),
    ],
    ["its sums are missing", (backup) => rm(join(backup, "SHA256SUMS"))],
    [
      "its sums name one part less",
      (backup) => sum(backup, ["database.dump", "files_data.tar.gz"]),
    ],
    ["it is not there", (backup) => rm(backup, { recursive: true })],
    ["it is encrypted, and was not opened", (backup) => seal(backup)],
    [
      "it is encrypted, and only its database was opened",
      async (backup) => {
        await seal(backup);
        await writeFile(join(backup, "database.dump"), "PGDMP of the backup");
      },
    ],
    [
      "an archive of it cannot be read, whatever its sums say",
      async (backup) => {
        await writeFile(join(backup, "tls_data.tar.gz"), "cut");
        await sum(backup, PARTS);
      },
    ],
  ]) {
    it(`touches nothing when ${what}`, async () => {
      await machine(async ({ restore, backup }) => {
        await damage(backup);
        const seen = await restore();
        assertOfToday(seen);
        assert.deepEqual(services(seen.calls), []);
      });
    });
  }

  it("stops no service for a database that does not come back whole", async () => {
    await machine(async ({ restore }) => {
      const seen = await restore({ fails: "pg_restore -U tableurdb" });
      assertOfToday(seen);
      assert.deepEqual(services(seen.calls), []);
      assert.match(seen.stderr, /Nothing was changed\./);
    });
  });

  it("names the extension this PostgreSQL lacks, and changes nothing", async () => {
    await machine(async ({ restore }) => {
      const seen = await restore({ lacks: true });
      assertOfToday(seen);
      assert.deepEqual(services(seen.calls), []);
      assert.match(seen.stderr, /does not have: pg_trgm\./);
    });
  });

  for (const [what, fails] of [
    ["the second folder cannot be moved", "mv -T MACHINE/tableurdb/tls"],
    ["the services do not stop", "systemctl stop"],
    ["the migrations refuse it", PREPARE],
  ]) {
    it(`puts back what was there when ${what}`, async () => {
      await machine(async ({ restore, at }) => {
        const seen = await restore({
          fails: fails.replace("MACHINE", at()),
        });
        assertOfToday(seen);
        assert.equal(services(seen.calls).at(-1), START);
        assert.match(seen.stderr, /the instance holds what it held before/);
      });
    });
  }

  it("keeps both once the application was started on it, until the next one is whole", async () => {
    await machine(async ({ restore, at }) => {
      const sick = await restore({ sick: "yes" });
      assert.equal(sick.status, 1);
      const both = {
        tableurdb: "of the backup",
        tableurdb_replaced: "of today",
      };
      assert.deepEqual(sick.databases, both);
      assert.deepEqual(sick.beside, ["replaced"]);
      assert.match(sick.stderr, /tableurdb_replaced/);
      // One that fails before it changes anything takes nothing of it away.
      const failed = await restore({ fails: "pg_restore -U tableurdb" });
      assert.equal(failed.status, 1);
      assert.deepEqual(failed.databases, both);
      assert.match(
        failed.stderr,
        /still kept, in the database tableurdb_replaced/,
      );
      assert.deepEqual(await readdir(at("tableurdb-restore", "replaced")), [
        "files",
        "tls",
      ]);
      const whole = await restore();
      assert.equal(whole.status, 0);
      assert.deepEqual(whole.databases, { tableurdb: "of the backup" });
      assert.equal(whole.beside, null);
    });
  });
});
