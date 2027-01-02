/**
 * scripts/restore-native.sh, which the guide gives to restore an install
 * without a container (docs/operations.md, "Without a container"), played on
 * a machine made of folders: the archives, the sums, the sorting of the dump
 * and the moves are real; PostgreSQL, the accounts and the services are
 * written down instead, a database being a file that says whose it is.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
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

/**
 * Writes its call down, and fails when the call is the one that is to. At the
 * one named by `FAKE_KILLS` it ends the script at once instead, as `kill -9`
 * or a power cut would, before anything of that call is done.
 */
const fake = (lines = "", said = "") => `#!/bin/sh
said="$(basename "$0") $*"
printf '%s\\n' "$said" | head -n 1 >>"$FAKE_LOG"
${said}
if [ -n "$FAKE_KILLS" ]; then
  case "$said" in *"$FAKE_KILLS"*) kill -9 "$(cat "$FAKE_PID")"; exit 137 ;; esac
fi
if [ -n "$FAKE_FAILS" ]; then
  case "$said" in *"$FAKE_FAILS"*) exit 3 ;; esac
fi
${lines}
`;
/**
 * A database is a file: whose it is on its first line, then a word a line:
 * `served`, the mark the application leaves; `shut`, when PUBLIC may not
 * connect to it; `closed`, when nobody may; `idle`, on a copy made while the
 * application did not run.
 */
const FAKES = {
  id: '#!/bin/sh\nif [ "$*" = -u ]; then echo 0; fi\n',
  sleep: "#!/bin/sh\nexec /bin/sleep 0.01\n",
  // The application serves as soon as it is let in, unless it is `mute`.
  systemctl: fake(`case "$1 $2" in
  "is-active tableurdb") if [ -e "$FAKE_RUNS" ]; then echo active; else echo inactive; fi ;;
  "stop "*) rm -f "$FAKE_RUNS" ;;
  "start "*)
    : >"$FAKE_RUNS"
    if [ "$FAKE_SICK" != mute ] && ! grep -qx shut "$FAKE_DATABASES/tableurdb"; then
      grep -qx served "$FAKE_DATABASES/tableurdb" || echo served >>"$FAKE_DATABASES/tableurdb"
    fi ;;
esac`),
  df: fake(`case "$2" in /pgdata*) ;; *) [ -d "$2" ] || exit 1 ;; esac
printf 'Filesystem 1K-blocks Used Available Use Mounted\\n'
printf '/dev/fake 100 50 %s 1%% /\\n' "$FAKE_FREE"`),
  chown: fake(),
  // Its owner and its group are not accounts of this machine.
  install: fake('for one; do last="$one"; done; mkdir -p "$last"'),
  runuser: fake('while [ "$1" != -- ]; do shift; done\nshift\nexec "$@"'),
  // What a real one lists first, then an entry of each kind the script sorts.
  // A backup is of an instance that served: it holds that one's mark.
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
if [ "$1 $2" = "-f -" ]; then echo "the whole dump"; exit 0; fi
while [ $# -gt 0 ]; do
  case "$1" in -d) database="$2" ;; esac
  shift
done
cd "$FAKE_DATABASES"
idle="$(grep -x idle "$database")"
printf 'of the backup\\nserved\\n%s\\n' "$idle" >"$database"`),
  psql: fake(
    `cd "$FAKE_DATABASES"
named=""
on=""
for one; do
  case "$one" in --set=name=*) named="\${one#--set=name=}" ;; esac
  if [ "$before" = -d ]; then on="$one"; fi
  before="$one"
done
new=tableurdb_restore_new
old=tableurdb_restore_old
case "$sql" in
  *pg_available_extensions*) echo "$FAKE_EXTENSIONS" ;;
  *data_directory*) echo /pgdata ;;
  *old_open*)
    if [ ! -e "$old" ]; then echo none
    elif grep -qx shut tableurdb; then echo begun
    else echo unused; fi ;;
  *"SELECT 'unused'"*) if grep -qx served "$on"; then echo used; else echo unused; fi ;;
  *shobj_description*)
    if [ ! -e "$named" ]; then :
    elif grep -qx idle "$named"; then echo f
    else echo t; fi ;;
  *"DELETE FROM public.instance_settings"*) sed -i /^served$/d "$on" ;;
  *'"old" RENAME TO :"db"'*)
    rm -f "$new"
    mv tableurdb "$new" && sed -i /^closed$/d "$old" && mv "$old" tableurdb ;;
  *'"db" RENAME TO :"old"'*)
    mv tableurdb "$old" && echo closed >>"$old" && echo shut >>"$new" && mv "$new" tableurdb ;;
  *'RENAME TO :"spent"'*) sed -i /^idle$/d tableurdb && mv "$old" tableurdb_restore_spent ;;
  "COMMENT ON DATABASE"*) echo idle >>"$named" ;;
  "GRANT CONNECT"*) sed -i /^shut$/d tableurdb ;;
  "REVOKE CONNECT"*) echo shut >>tableurdb ;;
  *"DROP DATABASE"*) rm -f "$named" ;;
  *"CREATE DATABASE"*) echo empty >"$named" ;;
  *) echo "a statement nobody expected: $sql" >&2; exit 1 ;;
esac`,
    `case " $* " in *" -c "*) sql="$*" ;; *) sql="$(cat)" ;; esac
printf '%s\\n' "$sql" | tr '\\n' ' ' | sed 's/$/\\n/' >>"$FAKE_LOG"
said="$said $sql"`,
  ),
  tableurdb: fake(`case "$1 $2" in
  "health ") [ -z "$FAKE_SICK" ] && [ -e "$FAKE_RUNS" ] ;;
  "keys status")
    if [ -n "$FAKE_OTHER_KEY" ]; then
      echo "Some values open with no key given: add the key that sealed them." >&2
      exit 1
    fi
    # The certificates of the backup, which this account reads.
    [ -e "$TLS_DIR/nested/one" ] ;;
esac`),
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
    for (const name of ["database-dump.sh", "restore-switch.sh"]) {
      await copyFile(join(root, "scripts", name), at("scripts", name));
    }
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
    await writeFile(at("databases", "tableurdb"), "of today\nserved\n");
    await writeFile(at("runs"), "");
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
      await chmod(at("tableurdb", folder), 0o2750);
      await writeFile(at("tableurdb", folder, "current"), "of today");
    }
    await sum(backup, PARTS);

    /** Restores it, and says what became of the machine. */
    const restore = async ({
      args = [],
      fails = "",
      kills = "",
      sick = "",
      lacks = false,
      otherKey = false,
      free = "1000000000",
    } = {}) => {
      await writeFile(at("log"), "");
      const { status, stdout, stderr } = await exec(
        "bash",
        [
          ...["-c", 'echo $$ >"$FAKE_PID"; exec bash "$@"', "bash"],
          ...[at("scripts", "restore-native.sh"), backup, ...args],
        ],
        {
          env: {
            PATH: `${at("bin")}:${process.env.PATH}`,
            FAKE_LOG: at("log"),
            FAKE_PID: at("pid"),
            FAKE_RUNS: at("runs"),
            FAKE_DATABASES: at("databases"),
            FAKE_EXTENSIONS: lacks ? "hstore" : "pg_trgm",
            FAKE_FAILS: fails,
            FAKE_KILLS: kills,
            FAKE_SICK: sick,
            FAKE_OTHER_KEY: otherKey ? "yes" : "",
            FAKE_FREE: free,
            RESTORE_START_SECONDS: "0",
          },
        },
      ).then(
        (done) => ({ status: 0, ...done }),
        (error) => ({ status: error.code ?? error.signal, ...error }),
      );
      const databases = {};
      for (const name of await readdir(at("databases"))) {
        const [whose] = (await readFile(at("databases", name), "utf8")).split(
          "\n",
        );
        databases[name] = whose;
      }
      const folders = {};
      for (const folder of ["files", "tls"]) {
        folders[folder] = await readdir(at("tableurdb", folder)).catch(
          () => null,
        );
      }
      const calls = (await readFile(at("log"), "utf8")).trim().split("\n");
      const beside = await readdir(at("tableurdb-restore")).catch(() => null);
      const runs = await access(at("runs")).then(
        () => true,
        () => false,
      );
      return {
        ...{ status, stdout, stderr, calls },
        ...{ databases, folders, beside, runs },
      };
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

const services = (calls) =>
  calls.filter((call) => /^systemctl (?!is-active)/.test(call));
const STOP = "systemctl stop tableurdb-backup tableurdb";
const START = "systemctl start tableurdb tableurdb-backup";
const PREPARE = "tableurdb database prepare --backup-role tableurdb_backup";
const SWITCH = '"db" RENAME TO :"old"';
/** The step that gives a folder what the backup holds. */
const switching = (folder) => `MACHINE/tableurdb/${folder}'\nstat -c`;

const TODAY = { files: ["current"], tls: ["current"] };
const RESTORED = { files: ["nested"], tls: ["nested"] };
const BOTH = {
  tableurdb: "of the backup",
  tableurdb_restore_old: "of today",
};

/** The instance as it was, serving, and nothing left of the attempt. */
function assertOfToday({ status, databases, folders, beside, runs }, code = 1) {
  assert.equal(status, code);
  assert.deepEqual(databases, { tableurdb: "of today" });
  assert.deepEqual(folders, TODAY);
  assert.equal(beside, null);
  assert.equal(runs, true);
}
/** The backup in place, serving, and nothing left of what was there. */
function assertOfTheBackup({ status, stderr, databases, folders, beside }) {
  assert.equal(status, 0, stderr);
  assert.deepEqual(databases, { tableurdb: "of the backup" });
  assert.deepEqual(folders, RESTORED);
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
      const seen = await restore();
      assertOfTheBackup(seen);
      const { stdout, calls } = seen;
      assert.deepEqual(services(calls), [STOP, START]);
      // Everything that may fail on a backup is done while it still serves.
      const stopped = calls.indexOf(STOP);
      for (const step of [
        /^pg_restore/,
        /^tableurdb database prepare/,
        /^tableurdb keys status/,
      ]) {
        const last = calls.findLastIndex((call) => step.test(call));
        assert.ok(last >= 0 && last < stopped, String(step));
      }
      assert.match(stdout, /EVENT TRIGGER - watch postgres/);
      // The group reads the files and enters the folders, and writes none.
      for (const folder of ["files", "tls"]) {
        const mode = async (...path) =>
          (
            (await stat(at("tableurdb", folder, ...path))).mode & 0o7777
          ).toString(8);
        assert.equal(await mode(), "2750");
        // Of its group too: what the application writes there later is.
        assert.equal(await mode("nested"), "2750");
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

  it("touches the instance's folders as the account that holds them", async () => {
    await machine(async ({ restore }) => {
      const { calls } = await restore();
      const inside = calls.filter((call) => / -- sh -ec /.test(call));
      assert.ok(inside.length > 0);
      for (const call of inside) {
        assert.match(call, /^runuser -u tableurdb_app -g tableurdb_files -- /);
      }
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

  for (const [what, given, code, says] of [
    [
      "a database that does not come back whole",
      { fails: "pg_restore -U tableurdb" },
      ...[1, /Nothing was changed\./],
    ],
    [
      "an extension this PostgreSQL lacks",
      { lacks: true },
      ...[1, /does not have: pg_trgm\./],
    ],
    [
      "a backup the migrations refuse",
      { fails: PREPARE },
      ...[1, /could not be brought to this version/],
    ],
    [
      "a key that does not open it",
      { otherKey: true },
      ...[3, /AUTH_ENCRYPTION_KEY does not open/],
    ],
  ]) {
    it(`stops no service for ${what}`, async () => {
      await machine(async ({ restore }) => {
        const seen = await restore(given);
        assertOfToday(seen, code);
        assert.deepEqual(services(seen.calls), []);
        assert.match(seen.stderr, says);
      });
    });
  }

  it("makes nothing where there is no room for a second copy", async () => {
    await machine(async ({ restore }) => {
      const seen = await restore({ free: "1000" });
      assertOfToday(seen, 4);
      assert.match(seen.stderr, /Not enough room/);
      assert.ok(!seen.calls.some((call) => /CREATE DATABASE/.test(call)));
      assert.deepEqual(services(seen.calls), []);
    });
  });

  it("names the copy it could not remove, which takes the disk's room", async () => {
    await machine(async ({ restore }) => {
      const { status, stderr } = await restore({ fails: "DROP DATABASE" });
      assert.equal(status, 1);
      assert.match(stderr, /takes its room on the disk: .*_restore_new/);
      assert.doesNotMatch(stderr, /Nothing was changed/);
    });
  });

  it("restores a machine where nothing was started yet", async () => {
    await machine(async ({ restore, at }) => {
      await rm(at("tableurdb"), { recursive: true });
      await rm(at("runs"));
      assertOfTheBackup(await restore());
    });
  });

  it("leaves one stopped through a run that was cut and one refused", async () => {
    await machine(async ({ restore, at }) => {
      await rm(at("tableurdb"), { recursive: true });
      await rm(at("runs"));
      const kills = switching("files").replace("MACHINE", at());
      assert.equal((await restore({ kills })).status, "SIGKILL");
      const refused = await restore({ otherKey: true });
      assert.equal(refused.status, 3);
      assert.deepEqual(refused.databases, { tableurdb: "of today" });
      assert.equal(refused.runs, false);
      assertOfTheBackup(await restore());
    });
  });

  it("starts nothing that did not run, when it fails", async () => {
    await machine(async ({ restore, at }) => {
      await rm(at("runs"));
      const seen = await restore({ fails: SWITCH });
      assertOfToday({ ...seen, runs: true });
      assert.equal(seen.runs, false);
    });
  });

  for (const [what, given] of [
    ["the services do not stop", { fails: "systemctl stop" }],
    ["the databases do not change names", { fails: SWITCH }],
    ["the second folder cannot be moved", { fails: switching("tls") }],
    ["the services do not start", { fails: "systemctl start" }],
    ["the application never comes to serve it", { sick: "mute" }],
  ]) {
    it(`puts back what was there when ${what}`, async () => {
      await machine(async ({ restore, at }) => {
        const fails = (given.fails ?? "").replace("MACHINE", at());
        const seen = await restore({ ...given, fails });
        // One of these fakes fails again when what was there is started.
        assertOfToday({ ...seen, runs: true });
        assert.equal(services(seen.calls).at(-1), START);
        assert.match(seen.stderr, /the instance holds what it held before/);
      });
    });
  }

  // Each place where nobody can have used what was restored yet. The second
  // run is one that is then refused, then one that is sound.
  for (const [where, kills] of [
    ["the services stopped", SWITCH],
    ["the databases switched", switching("files")],
    ["one folder of two switched", switching("tls")],
    ["all in place", START],
  ]) {
    it(`begins by putting back what a run replaced, killed with ${where}`, async () => {
      await machine(async ({ restore, at }) => {
        const killed = await restore({ kills: kills.replace("MACHINE", at()) });
        assert.equal(killed.status, "SIGKILL");
        const refused = await restore({ otherKey: true });
        assertOfToday(refused, 3);
        assertOfTheBackup(await restore());
      });
    });
  }

  it("keeps what was written since, when it is cut and typed again", async () => {
    await machine(async ({ restore, at }) => {
      const killed = await restore({ kills: 'RENAME TO :"spent"' });
      assert.equal(killed.status, "SIGKILL");
      assert.deepEqual(killed.databases, BOTH);
      const live = at("databases", "tableurdb");
      await writeFile(live, "of the backup\nserved\nwritten since\n");
      const again = await restore();
      assert.equal(again.status, 5);
      assert.match(again.stderr, /what was written since stays/);
      assert.match(await readFile(live, "utf8"), /written since/);
      assert.deepEqual(again.databases, { tableurdb: "of the backup" });
      assert.deepEqual(again.folders, RESTORED);
      assert.deepEqual(services(again.calls), []);
      // And typed once more, it restores.
      assertOfTheBackup(await restore());
      assert.doesNotMatch(await readFile(live, "utf8"), /written since/);
    });
  });

  it("keeps both of one that was served and is not healthy, until told otherwise", async () => {
    await machine(async ({ restore, at }) => {
      const sick = await restore({ sick: "yes" });
      assert.equal(sick.status, 1);
      assert.deepEqual(sick.databases, BOTH);
      assert.match(sick.stderr, /the database as tableurdb_restore_old/);
      assert.match(sick.stderr, /--replace-served/);
      const old = (folder) =>
        readdir(at("tableurdb", folder, ".tableurdb-restore-old"));
      assert.deepEqual(await old("files"), ["current"]);

      const again = await restore({ sick: "yes" });
      assert.equal(again.status, 5);
      assert.deepEqual(again.databases, BOTH);
      // Told to, and refused: what came first is still there.
      const args = ["--replace-served"];
      const refused = await restore({ args, sick: "yes", otherKey: true });
      assert.equal(refused.status, 3);
      assert.deepEqual(refused.databases, BOTH);
      assert.deepEqual(await old("tls"), ["current"]);
      assert.match(refused.stderr, /is still kept, the database as/);
      assertOfTheBackup(await restore({ args }));
    });
  });

  it("does not run beside another", async () => {
    await machine(async ({ restore, at }) => {
      const other = spawn("flock", [
        at("scripts", "restore-native.sh"),
        ...["sh", "-c", "echo held; read -r _"],
      ]);
      try {
        await once(other.stdout, "data");
        const seen = await restore();
        assertOfToday(seen);
        assert.match(seen.stderr, /Another restore is running/);
      } finally {
        other.stdin.end();
      }
    });
  });

  for (const args of [["another"], ["--in-place"]]) {
    it(`says how it is asked, given ${args[0]} too`, async () => {
      await machine(async ({ restore }) => {
        const seen = await restore({ args });
        assertOfToday(seen);
        assert.match(seen.stderr, /^usage: scripts\/restore-native\.sh/);
      });
    });
  }
});
