import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const restore = join(root, "scripts", "restore.sh");

/**
 * A `docker` that answers what the script asks of a composition and writes
 * down every other call: a backup refused here must reach none of them. It
 * reads the composition it is given, as the real one does: leaving before
 * the script has written it closes the pipe under the script's hand. A
 * composition with an object store names it in its first lines and goes
 * on for longer than a pipe holds: whoever stops reading at the name
 * leaves its writer with a closed pipe. `FAKE_LISTED` is how many times
 * more the engine lists the database as running once it is stopped: `up`,
 * asked meanwhile, leaves it down and refuses what waits for it.
 * `FAKE_CERTS` is the volume of the services' certificates on a stack that
 * never started: `none` at all, or still `empty`.
 *
 * It follows a switch as the databases would tell of it: where one that was
 * cut stands (`FAKE_SWITCH`), then what each statement makes of it. Once it
 * has started the application, `FAKE_SERVES` says that it has served, and
 * `FAKE_HEALTH` what its container says of itself: `looping` is one that
 * starts again and again. `FAKE_LEFT` are the containers a run that was cut
 * left behind, and `FAKE_FAILS` the words of a statement psql stops on, with
 * the code it has for that.
 */
const FAKE_DOCKER = `#!/bin/sh
case " $* " in
  *" -f - config "*)
    cat >/dev/null
    printf '{"services":{"env":{"environment":{\\n'
    printf '"TABLEURDB_ENV_DOLLAR": "$$",\\n"POSTGRES_USER": "grid",\\n"POSTGRES_DB": "sheets",\\n"POSTGRES_PASSWORD": "p"\\n}}}}\\n'
    exit 0 ;;
  *" config --format json "*)
    if [ -z "$FAKE_STORE" ]; then echo '{"volumes":{}}'; exit 0; fi
    printf '{\\n  "volumes": {\\n    "rustfs_data": {}\\n  },\\n  "x-filler": [\\n'
    yes '    "a line of a composition, as its other services and settings are",' | head -n 5000
    printf '    "the last"\\n  ]\\n}\\n'
    exit 0 ;;
  *" config "*) echo 'name: fake'; exit 0 ;;
  *" df -Pk "*)
    printf 'Filesystem 1K-blocks Used Available Use Mounted\\n'
    printf '/dev/fake 100 50 %s 1%% /\\n' "\${FAKE_FREE:-1000000000}"
    exit 0 ;;
  *"select rolname"*) echo postgres; exit 0 ;;
  *"like '%ciphertext'"*) echo totp_secrets; exit 0 ;;
  *" ps -aq --filter "*) printf '%s' "$FAKE_LEFT"; exit 0 ;;
  *" ps -q --status running app "* | *" ps -q app "*)
    if [ -e "$FAKE_LOG.app" ]; then echo app-id; fi
    exit 0 ;;
  *" ps -q --status running db "*)
    left="$(cat "$FAKE_LOG.listed" 2>/dev/null || echo 0)"
    if [ "$left" -gt 0 ]; then
      echo $((left - 1)) > "$FAKE_LOG.listed"
      echo db-id
    fi
    exit 0 ;;
  *" volume inspect fake_service_certs "*)
    if [ "$FAKE_CERTS" = none ]; then exit 1; fi
    exit 0 ;;
  *" run --rm -i "*"db_cert.pem"*)
    if [ "$FAKE_CERTS" = none ] || [ "$FAKE_CERTS" = empty ]; then exit 1; fi
    exit 0 ;;
  *" inspect -f "*)
    if [ "$FAKE_HEALTH" = looping ]; then
      echo 3 >> "$FAKE_LOG.restarts"
      echo "starting $(awk '{ n += $1 } END { print n }' "$FAKE_LOG.restarts")"
    else
      echo "\${FAKE_HEALTH:-healthy} 0"
    fi
    exit 0 ;;
  *" run "*"tar -tvf"*) cat >/dev/null; echo '10 1'; exit 0 ;;
  *" run "*"pg_restore -f"*) cat >/dev/null; echo 10; exit 0 ;;
esac
sql=""
case " $* " in
  *" -c "*) ;;
  *" exec -T db psql "*) sql="$(cat)" ;;
esac
echo "$*\${sql:+ $(echo "$sql" | tr '\\n' ' ')}" >> "$FAKE_LOG"
if [ -n "$FAKE_FAILS" ]; then
  case "$sql" in *"$FAKE_FAILS"*) exit 3 ;; esac
fi
stands="$FAKE_LOG.switch"
case "$sql" in
  *old_open*) cat "$stands" ;;
  *shobj_description*)
    case "$*" in
      *name=tableurdb_restore_new*) printf '%s' "$FAKE_COPY" ;;
      *) echo "\${FAKE_RAN:-t}" ;;
    esac ;;
  *"SELECT 'unused'"*)
    if [ -e "$FAKE_LOG.served" ]; then echo used; else echo unused; fi ;;
  *'RENAME TO :"old"'*) echo begun > "$stands" ;;
  GRANT*) echo unused > "$stands" ;;
  REVOKE*) echo begun > "$stands" ;;
  *'"old" RENAME TO :"db"'* | *'RENAME TO :"spent"'*) echo none > "$stands" ;;
esac
case " $* " in
  *" stop app "*) rm -f "$FAKE_LOG.app" ;;
  *" stop db "*) echo "\${FAKE_LISTED:-0}" > "$FAKE_LOG.listed" ;;
  *" up -d "*)
    if [ "$(cat "$FAKE_LOG.listed" 2>/dev/null || echo 0)" -gt 0 ]; then
      echo 'dependency failed to start: container db exited (0)' |
        tee -a "$FAKE_LOG" >&2
      exit 1
    fi
    case " $* " in
      *" db ") ;;
      *)
        : > "$FAKE_LOG.app"
        if [ -n "$FAKE_SERVES" ]; then : > "$FAKE_LOG.served"; fi ;;
    esac ;;
  *" run --rm -i "*"_\${FAKE_BAD_VOLUME:-none}:"*"-mindepth 1 -delete"*) cat >/dev/null; exit 1 ;;
  *" exec -T db pg_restore "* | *" run --rm -i "*) cat >/dev/null ;;
  *" keys status "*)
    if [ -n "$FAKE_SLOW_KEY" ]; then /bin/sleep 0.5; fi
    if [ -n "$FAKE_OTHER_KEY" ]; then
      echo 'Some values open with no key given: add the key that sealed them.' >&2
      exit 1
    fi ;;
esac
exit 0
`;

const sumOf = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A backup's folder, a fake docker, and the log of what reached it. */
async function prepared({ names, sums, env = {} }) {
  const dir = await mkdtemp(join(tmpdir(), "tableurdb-restore-"));
  const backup = join(dir, "backup");
  const bin = join(dir, "bin");
  await mkdir(backup);
  await mkdir(bin);
  await writeFile(join(bin, "docker"), FAKE_DOCKER);
  await chmod(join(bin, "docker"), 0o755);
  // A wait takes no time here but for the one the fake above asks for.
  await writeFile(join(bin, "sleep"), "#!/bin/sh\nexec /bin/sleep 0.01\n");
  await chmod(join(bin, "sleep"), 0o755);
  const log = join(dir, "calls.log");
  await writeFile(log, "");
  const lines = [];
  for (const name of names) {
    const bytes = Buffer.from(`content of ${name}`);
    await writeFile(join(backup, name), bytes);
    lines.push(`${sumOf(bytes)}  ${name}`);
  }
  // A list of null is none at all: the folder of a backup still being made.
  if (sums !== null) {
    await writeFile(
      join(backup, "SHA256SUMS"),
      sums === undefined ? `${lines.join("\n")}\n` : sums(lines),
    );
  }
  await writeFile(`${log}.switch`, `${env.FAKE_SWITCH ?? "none"}\n`);
  if (env.FAKE_APP_RUNS) await writeFile(`${log}.app`, "");
  if (env.FAKE_SERVED) await writeFile(`${log}.served`, "");
  const envFile = join(dir, ".env");
  await writeFile(envFile, "POSTGRES_USER=grid\nPOSTGRES_DB=sheets\n");
  return { dir, backup, bin, log, envFile };
}

async function refused(setup, options = {}) {
  const { dir, backup, bin, log, envFile } = await prepared(setup);
  try {
    await assert.rejects(
      exec("bash", [restore, backup, "-p", "fake"], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          ENV_FILE: envFile,
          FAKE_LOG: log,
          ...(options.store ? { FAKE_STORE: "yes" } : {}),
        },
      }),
      (error) => {
        assert.match(error.stderr, options.says);
        return true;
      },
    );
    assert.equal(await readFile(log, "utf8"), "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const WHOLE = ["database.dump", "files_data.tar.gz", "tls_data.tar.gz"];

describe("restore.sh, before it touches anything", () => {
  // A backup is read while it is made, stage by stage: its archives
  // without their list, the list as it is opened, then with a line short.
  it("refuses a folder whose list of sums is not written yet", () =>
    refused({ names: WHOLE, sums: null }, { says: /no readable SHA256SUMS/ }));

  it("refuses an empty list of sums", () =>
    refused({ names: WHOLE, sums: () => "" }, { says: /SHA256SUMS/ }));

  it("refuses a list that is not one", () =>
    refused(
      { names: WHOLE, sums: () => "this is not a list of sums\n" },
      { says: /SHA256SUMS/ },
    ));

  it("refuses a list that leaves a file out", () =>
    refused(
      { names: WHOLE, sums: (lines) => `${lines[0]}\n` },
      { says: /files_data\.tar\.gz/ },
    ));

  it("refuses a list that names a file of no backup", () =>
    refused(
      {
        names: WHOLE,
        sums: (lines) =>
          `${lines.join("\n")}\n${"a".repeat(64)}  ../elsewhere\n`,
      },
      { says: /elsewhere/ },
    ));

  it("refuses a file whose sum differs", () =>
    refused(
      {
        names: WHOLE,
        sums: (lines) =>
          `${"0".repeat(64)}  database.dump\n${lines.slice(1).join("\n")}\n`,
      },
      { says: /database\.dump/ },
    ));

  it("refuses a backup missing a file", () =>
    refused(
      { names: ["database.dump", "files_data.tar.gz"] },
      { says: /tls_data\.tar\.gz/ },
    ));

  it("refuses a backup without the store's files on a stack that has one", () =>
    refused({ names: WHOLE }, { store: true, says: /--keep-store-files/ }));

  const NUMBERS = [
    ["the time it is given", (mark) => ({ RESTORE_START_SECONDS: mark })],
    ["the free space a container reports", (mark) => ({ FAKE_FREE: mark })],
  ];

  // Read as octal, 090 is no number: bash ends the command that computes
  // with it and goes on, past the wait for a healthy application.
  for (const [what, given] of NUMBERS) {
    for (const mark of ["090", "0600"]) {
      it(`refuses ${mark}, a zero in front, for ${what}`, async () => {
        const { dir, backup, bin, log, envFile } = await prepared({
          names: WHOLE,
        });
        try {
          await assert.rejects(
            exec("bash", [restore, backup, "-p", "fake"], {
              env: {
                ...process.env,
                PATH: `${bin}:${process.env.PATH}`,
                ENV_FILE: envFile,
                FAKE_LOG: log,
                ...given(mark),
              },
            }),
            (error) => {
              assert.match(error.stderr, /is not a number/);
              return true;
            },
          );
          // Refused before the application is stopped: nothing is replaced.
          assert.doesNotMatch(
            await readFile(log, "utf8").catch(() => ""),
            / stop app/,
          );
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      });
    }
  }

  for (const [what, hostile] of NUMBERS) {
    it(`runs nothing held by ${what}`, async () => {
      const { dir, backup, bin, log, envFile } = await prepared({
        names: WHOLE,
      });
      const ran = join(dir, "ran");
      try {
        await assert.rejects(
          exec("bash", [restore, backup, "-p", "fake"], {
            env: {
              ...process.env,
              PATH: `${bin}:${process.env.PATH}`,
              ENV_FILE: envFile,
              FAKE_LOG: log,
              ...hostile(`a[$(touch ${ran})]`),
            },
          }),
          (error) => {
            assert.match(error.stderr, /is not a number/);
            return true;
          },
        );
        await assert.rejects(access(ran));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }
});

/** What a restore is asked with, and what it did, in order. */
async function restored(given, env = {}) {
  const { dir, backup, bin, log, envFile } = await prepared({
    names: WHOLE,
    env,
  });
  try {
    const ended = await exec(
      "bash",
      [restore, ...given(backup), "-p", "fake"],
      {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          ENV_FILE: envFile,
          FAKE_LOG: log,
          ...env,
        },
      },
    ).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
    );
    return { ...ended, calls: (await readFile(log, "utf8")).split("\n") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const at = (calls, what) => calls.findIndex((call) => call.includes(what));

describe("restore.sh --in-place", () => {
  const orders = [
    ["before the folder", (backup) => ["--in-place", backup]],
    ["after the folder", (backup) => [backup, "--in-place"]],
  ];
  for (const [where, given] of orders) {
    it(`replaces the data once the key is proved, asked ${where}`, async () => {
      const { code, stdout, calls } = await restored(given);
      assert.equal(code, 0);
      assert.match(stdout, /Restored from .*, in place\./);
      const sealed = at(calls, "--data-only");
      const proved = at(calls, "keys status");
      const stopped = at(calls, " stop app");
      const emptied = at(calls, "-mindepth 1 -delete");
      assert.ok(sealed >= 0 && sealed < proved, "the sealed rows come first");
      assert.match(calls[sealed], /-d tableurdb_restore_new .*-t totp_secrets/);
      assert.ok(proved < stopped, "the key is tried while all still runs");
      assert.ok(stopped < emptied);
    });

    it(`changes nothing under a key that does not open the backup, asked ${where}`, async () => {
      const { code, stderr, calls } = await restored(given, {
        FAKE_OTHER_KEY: "yes",
      });
      assert.equal(code, 3);
      assert.match(stderr, /AUTH_ENCRYPTION_KEY does not open/);
      assert.match(stderr, /Nothing was changed\./);
      assert.equal(at(calls, " stop app"), -1);
      assert.equal(at(calls, "-mindepth 1 -delete"), -1);
      assert.equal(at(calls, "--set=name=sheets"), -1);
    });
  }
});

describe("restore.sh, starting the database it restores into", () => {
  const firstStart = (calls) => calls.find((call) => call.includes(" up -d"));

  for (const [stack, FAKE_CERTS] of [
    ["has never been started", "none"],
    ["stopped before its first certificate", "empty"],
  ]) {
    it(`makes the certificates first, on a stack that ${stack}`, async () => {
      const { code, stderr, calls } = await restored((backup) => [backup], {
        FAKE_CERTS,
      });
      assert.equal(code, 0, stderr);
      assert.match(firstStart(calls), / up -d --wait db$/);
    });
  }

  it("starts it alone where it has its certificate", async () => {
    const { code, stderr, calls } = await restored((backup) => [backup]);
    assert.equal(code, 0, stderr);
    assert.match(firstStart(calls), / up -d --wait --no-deps db$/);
  });
});

describe("restore.sh, once the data is in place", () => {
  for (const [how, given] of [
    ["beside what was there", (backup) => [backup]],
    ["in place", (backup) => ["--in-place", backup]],
  ]) {
    it(`starts a database still listed as running, restored ${how}`, async () => {
      const { code, stdout, stderr, calls } = await restored(given, {
        FAKE_LISTED: "3",
      });
      assert.equal(code, 0, stderr);
      assert.match(stdout, /Restored from /);
      const stopped = at(calls, " stop db");
      assert.ok(stopped >= 0);
      assert.ok(calls.slice(stopped).some((call) => call.includes(" up -d")));
    });
  }

  it("says the data is whole when only the start failed, restored in place", async () => {
    const { code, stderr } = await restored(
      (backup) => ["--in-place", backup],
      { RESTORE_START_SECONDS: "0" },
    );
    assert.equal(code, 1);
    assert.match(stderr, /The data is the backup's, whole/);
    assert.doesNotMatch(stderr, /partly replaced/);
  });

  it("says the data is partly replaced when its files stopped midway", async () => {
    const { code, stderr } = await restored(
      (backup) => ["--in-place", backup],
      { FAKE_BAD_VOLUME: "tls_data" },
    );
    assert.equal(code, 1);
    assert.match(stderr, /partly replaced: restore a sound backup/);
    assert.doesNotMatch(stderr, /whole/);
  });

  it("starts what ran before, still listed as running, when it puts it back", async () => {
    const { code, stderr, calls } = await restored((backup) => [backup], {
      FAKE_APP_RUNS: "yes",
      FAKE_HEALTH: "starting",
      FAKE_LISTED: "3",
      RESTORE_START_SECONDS: "0",
    });
    assert.equal(code, 1);
    assert.match(stderr, /the instance holds what it held before/);
    assert.equal(calls.filter((call) => call.includes(" stop db")).length, 2);
    assert.equal(at(calls, "failed to start"), -1);
    assert.match(
      calls.findLast((call) => call.includes(" up -d")),
      / app/,
    );
  });
});

/** What putting back alone does, to a volume and to the databases. */
const FILES_BACK = "rmdir .tableurdb-restore-old";
const DATABASE_BACK = '"old" RENAME TO :"db"';

describe("restore.sh, where its switch stands", () => {
  it("shuts everyone out of both databases until the files are in place", async () => {
    const { code, stderr, calls } = await restored((backup) => [backup]);
    assert.equal(code, 0, stderr);
    const unmarked = at(calls, "DELETE FROM public.instance_settings");
    const switched = at(calls, 'RENAME TO :"old"');
    const opened = at(calls, "GRANT CONNECT");
    const started = calls.findLastIndex((call) => / up -d$/.test(call));
    assert.ok(unmarked >= 0 && unmarked < switched);
    // In the one transaction that renames them.
    assert.match(
      calls[switched],
      /BEGIN; REVOKE CONNECT ON DATABASE :"new" FROM PUBLIC; .*"old" WITH ALLOW_CONNECTIONS false; .*COMMIT;/,
    );
    assert.ok(switched < opened && opened < started);
  });

  for (const stands of ["begun", "unused", "from before"]) {
    it(`puts back what one that was cut replaced, left ${stands}`, async () => {
      const { code, stderr, calls } = await restored((backup) => [backup], {
        FAKE_SWITCH: stands,
      });
      assert.equal(code, 0, stderr);
      assert.match(stderr, /putting back what was there before it/);
      const closed = at(calls, "REVOKE CONNECT");
      const files = at(calls, FILES_BACK);
      const named = at(calls, DATABASE_BACK);
      assert.ok(closed >= 0 && closed < files && files < named);
    });

    it(`says so when it then changes nothing itself, left ${stands}`, async () => {
      const { code, stderr } = await restored((backup) => [backup], {
        FAKE_SWITCH: stands,
        FAKE_OTHER_KEY: "yes",
      });
      assert.equal(code, 3);
      assert.match(stderr, /was undone: the instance holds what it held/);
      assert.doesNotMatch(stderr, /Nothing was changed/);
    });
  }

  // `start_what_ran` starts the application without the rest of the stack.
  const STARTED_AGAIN = / up -d app$/;
  const refusing = { FAKE_OTHER_KEY: "yes" };

  for (const [what, env] of [
    ["before its switch", { FAKE_COPY: "t" }],
    ["within it", { FAKE_SWITCH: "begun" }],
  ]) {
    it(`starts TableurDB again after one cut ${what}, which had stopped it`, async () => {
      const { code, calls } = await restored((backup) => [backup], {
        ...refusing,
        ...env,
      });
      assert.equal(code, 3);
      assert.ok(calls.some((call) => STARTED_AGAIN.test(call)));
    });
  }

  for (const [what, env] of [
    ["before its switch", { FAKE_COPY: "f" }],
    ["within it", { FAKE_SWITCH: "begun", FAKE_RAN: "f" }],
  ]) {
    it(`starts nothing after one cut ${what}, when nothing ran before it`, async () => {
      const { code, calls } = await restored((backup) => [backup], {
        ...refusing,
        ...env,
      });
      assert.equal(code, 3);
      assert.ok(!calls.some((call) => STARTED_AGAIN.test(call)));
    });
  }

  it("writes on its copy that the application did not run, when it did not", async () => {
    for (const [env, written] of [
      [{}, true],
      [{ FAKE_APP_RUNS: "yes" }, false],
    ]) {
      const { calls } = await restored((backup) => [backup], env);
      assert.equal(at(calls, 'COMMENT ON DATABASE :"name"') >= 0, written);
    }
  });

  // The backup is a sound one: the same command typed again after a cut.
  it("finishes one the application serves, and restores nothing over it", async () => {
    const { code, stderr, calls } = await restored((backup) => [backup], {
      FAKE_SWITCH: "unused",
      FAKE_APP_RUNS: "yes",
    });
    assert.equal(code, 5);
    assert.match(stderr, /finished now, and what was written since stays/);
    assert.match(stderr, /run this script again/);
    assert.ok(at(calls, 'RENAME TO :"spent"') >= 0);
    assert.equal(at(calls, "CREATE DATABASE"), -1);
    assert.equal(at(calls, " stop app"), -1);
    assert.equal(at(calls, FILES_BACK), -1);
    assert.equal(at(calls, DATABASE_BACK), -1);
  });

  for (const [how, env] of [
    ["is stopped since", {}],
    ["is not healthy", { FAKE_APP_RUNS: "yes", FAKE_HEALTH: "looping" }],
  ]) {
    it(`keeps both of one the application served, which ${how}`, async () => {
      const { code, stderr, calls } = await restored((backup) => [backup], {
        FAKE_SWITCH: "unused",
        FAKE_SERVED: "yes",
        ...env,
      });
      assert.equal(code, 5);
      assert.match(stderr, /the database as tableurdb_restore_old/);
      assert.match(stderr, /--replace-served/);
      assert.equal(at(calls, 'RENAME TO :"spent"'), -1);
      assert.equal(at(calls, "rm -rf .tableurdb-restore"), -1);
      assert.equal(at(calls, "CREATE DATABASE"), -1);
      assert.equal(at(calls, DATABASE_BACK), -1);
    });
  }

  const replacing = (backup) => ["--replace-served", backup];
  const SICK = {
    FAKE_SWITCH: "unused",
    FAKE_SERVED: "yes",
    FAKE_APP_RUNS: "yes",
    FAKE_HEALTH: "looping",
  };

  it("keeps what came before until the backup that replaces both is proved", async () => {
    const { code, stderr, calls } = await restored(replacing, {
      ...SICK,
      FAKE_OTHER_KEY: "yes",
    });
    assert.equal(code, 3);
    assert.match(stderr, /changed nothing\. .* still kept, the database as/);
    assert.equal(at(calls, 'RENAME TO :"spent"'), -1);
    assert.equal(at(calls, "rm -rf .tableurdb-restore"), -1);
    assert.equal(at(calls, " stop app"), -1);
  });

  it("removes it then, and switches, when asked to replace what was served", async () => {
    const { code, calls } = await restored(replacing, SICK);
    // Still not healthy on this one: kept in its turn, undone by nobody.
    assert.equal(code, 1);
    const proved = at(calls, "keys status");
    const removed = at(calls, 'RENAME TO :"spent"');
    const switched = at(calls, 'RENAME TO :"old"');
    assert.ok(proved >= 0 && proved < removed && removed < switched);
  });

  it("says that the copy it keeps takes some of the room it lacks", async () => {
    const { code, stderr, calls } = await restored(replacing, {
      ...SICK,
      FAKE_FREE: "100",
    });
    assert.equal(code, 4);
    assert.match(stderr, /tableurdb_restore_old can be dropped/);
    assert.equal(at(calls, "CREATE DATABASE"), -1);
    assert.equal(at(calls, 'RENAME TO :"spent"'), -1);
  });

  it("undoes nothing once served, though it does not stay healthy", async () => {
    const { code, stderr, calls } = await restored((backup) => [backup], {
      FAKE_SERVES: "yes",
      FAKE_HEALTH: "looping",
    });
    assert.equal(code, 1);
    assert.match(stderr, /Nothing was undone/);
    assert.equal(at(calls, FILES_BACK), -1);
    assert.equal(at(calls, DATABASE_BACK), -1);
    // The next one removes them: nobody else should, before it is well.
    assert.equal(at(calls, 'RENAME TO :"spent"'), -1);
  });

  it("has succeeded even when the old database cannot be set aside", async () => {
    const { code, stdout, stderr, calls } = await restored(
      (backup) => [backup],
      { FAKE_FAILS: 'RENAME TO :"spent"' },
    );
    assert.equal(code, 0, stderr);
    assert.match(stdout, /Restored from /);
    assert.match(stderr, /it is kept as tableurdb_restore_old/);
    assert.equal(at(calls, FILES_BACK), -1);
  });
});

describe("restore.sh, what it ends on and leaves", () => {
  it("does not pass a statement's failure for another key", async () => {
    const { code, stderr } = await restored((backup) => [backup], {
      FAKE_FAILS: "CREATE DATABASE",
    });
    assert.equal(code, 1);
    assert.match(stderr, /Nothing was changed\./);
  });

  it("names the copy it could not remove, and does not say that nothing changed", async () => {
    const { code, stderr, calls } = await restored((backup) => [backup], {
      FAKE_FAILS: 'DROP DATABASE IF EXISTS :"name"',
    });
    assert.equal(code, 1);
    assert.match(
      stderr,
      /takes its room on the disk: .* tableurdb_restore_new/,
    );
    assert.doesNotMatch(stderr, /Nothing was changed/);
    // Asked again, for a server on its way back up.
    assert.ok(calls.filter((c) => c.includes("DROP DATABASE")).length > 10);
  });

  it("removes what an earlier run left running, before and after", async () => {
    const { code, stderr, calls } = await restored((backup) => [backup], {
      FAKE_LEFT: "left-id",
    });
    assert.equal(code, 0, stderr);
    const made = at(calls, "volume create fake_restore_tls");
    const removed = calls.flatMap((call, index) =>
      call.startsWith("rm -f left-id") ? [index] : [],
    );
    assert.ok(removed[0] < at(calls, "CREATE DATABASE"));
    assert.ok(removed.at(-1) > made && made >= 0);
    // What it runs itself can be told again by the next one.
    for (const call of calls) {
      if (!call.startsWith("run ") && !call.includes("keys status")) continue;
      assert.match(call, /--label tableurdb\.restore=fake /);
    }
  });

  it("does not run beside another of the same instance", async () => {
    const { dir, backup, bin, log, envFile } = await prepared({
      names: WHOLE,
    });
    const other = spawn("flock", [envFile, "sh", "-c", "echo held; read -r _"]);
    try {
      await once(other.stdout, "data");
      await assert.rejects(
        exec("bash", [restore, backup, "-p", "fake"], {
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            ENV_FILE: envFile,
            FAKE_LOG: log,
          },
        }),
        (error) => {
          assert.equal(error.code, 1);
          assert.match(error.stderr, /Another restore is running/);
          return true;
        },
      );
      assert.equal(await readFile(log, "utf8").catch(() => ""), "");
    } finally {
      other.stdin.end();
      await rm(dir, { recursive: true, force: true });
    }
  });

  for (const [signal, code] of [
    ["SIGHUP", 129],
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ]) {
    it(`ends on ${code} when ${signal} stops it`, async () => {
      const { dir, backup, bin, log, envFile } = await prepared({
        names: WHOLE,
      });
      try {
        const child = spawn("bash", [restore, backup, "-p", "fake"], {
          stdio: "ignore",
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            ENV_FILE: envFile,
            FAKE_LOG: log,
            FAKE_SLOW_KEY: "yes",
          },
        });
        const ended = once(child, "exit");
        while (!(await readFile(log, "utf8")).includes("keys status")) {
          await setTimeout(20);
        }
        child.kill(signal);
        assert.deepEqual(await ended, [code, null]);
        // Stopped as it checked the key: nothing was replaced.
        assert.doesNotMatch(await readFile(log, "utf8"), / stop app/);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }
});

describe("restore.sh, asked wrongly", () => {
  for (const [what, args] of [
    ["nothing", []],
    ["an option it does not have", ["--inplace", "backup"]],
    ["options and no folder", ["--in-place"]],
  ]) {
    it(`says how it is asked, given ${what}`, () =>
      assert.rejects(exec("bash", [restore, ...args]), (error) => {
        assert.equal(error.code, 1);
        assert.match(error.stderr, /^usage: scripts\/restore\.sh <backup/);
        return true;
      }));
  }
});
