/**
 * Operator commands, run where the API runs (`tableurdb` in the image):
 *
 *   tableurdb storage migrate --from disk --to s3 [--dry-run]
 *   tableurdb storage sweep [--dry-run] [--force]
 *   tableurdb health
 *   tableurdb version
 *   tableurdb tls services --out <dir> [--postgres <name[:uid:gid]>] [--service <name[:uid:gid]>]…
 *   tableurdb tls reset --yes
 *   tableurdb keys new [--id <id>]
 *   tableurdb keys status
 *   tableurdb keys rotate
 *   tableurdb backups record --name <name> --started <time> [--failed] [--bytes <n>] [--encrypted]
 *   tableurdb backups serve
 *   tableurdb install-token
 *   tableurdb admin recover --email <address> [--create <name>] [--clear-factors] [--any-address]
 *   tableurdb trash recover-links [--dry-run]
 *   tableurdb demo
 *
 * They read the API's environment. `migrate` needs only the storage
 * settings; `sweep`, `backups record`, `install-token`, `admin recover`,
 * `trash recover-links`, and `demo` also need DATABASE_URL; `keys status` and
 * `keys rotate` need DATABASE_URL and the encryption keys.
 */
import { parseArgs } from "node:util";
import type pg from "pg";
import {
  createDb,
  DatabaseFromBefore,
  DatabaseNewer,
  grantBackupServiceRole,
  grantRuntimeRole,
  PostgresTooOld,
} from "@tableurdb/db";
import type { RecoveryChange, RecoveryRefusal } from "./auth/admin-recovery.js";
import { rotateKeys, type KeyRotation } from "./auth/key-rotation.js";
import { mintInstallToken } from "./auth/installation-token.js";
import { mintKey } from "./auth/key-ring.js";
import { recordBackup } from "./alerts.js";
import { BUILD, describeBuild } from "./build-info.js";
import {
  assertDatabaseFiles,
  authorityNotRead,
  databaseAddress,
  databasePasswordHint,
  publicUrl,
  readEncryptionKey,
  readEnv,
  readFileSettings,
  readOutboundProxy,
  secretFromEnv,
  strictInteger,
} from "./env.js";
import {
  issueApplicationPassword,
  issueBackupPassword,
  issueServiceCertificates,
  loadTls,
  resetTlsFolder,
  shareWithBackups,
  type StackService,
} from "./tls/authority.js";
import { ScriptRunner } from "./automation-scripts/sandbox.js";
import {
  createFileStore,
  storeTrouble,
  type FileSettings,
} from "./files/index.js";
import { sweepOrphanFiles, type SweepReport } from "./files/sweep.js";
import { copyFiles, type CopyReport } from "./files/transfer.js";
import { recoverTrashedLinks } from "./data/trash-links.js";
import { buildFileIndexes } from "./data/file-indexes.js";
import { buildSortIndexes } from "./data/sort-indexes.js";
import { buildTrailIndex } from "./data/trail-index.js";
import {
  describeTrailReport,
  linesOf,
  verifyTrail,
} from "./integrations/trail-verify.js";
import {
  awaitSessionConnection,
  NoDatabaseConnection,
  migrateStore,
  PooledConnection,
} from "./database-start.js";
import { notifyMigrationFailure } from "./notify/migrate.js";
import { useOutboundProxy } from "./outbound/proxy.js";

export const USAGE = `Usage:
  tableurdb storage migrate --from <disk|s3> --to <disk|s3> [--dry-run] [--concurrency <n>]
      Copies every file the target lacks. Nothing is deleted.
  tableurdb storage sweep [--dry-run] [--force]
      Deletes files older than a day that no row names, once this database
      has been alone on the store for seven days. With --force, at once: the
      store is this instance's, and its files are of the same moment.
  tableurdb health
      Exits 0 when the API on this machine answers (container health checks).
  tableurdb version [--json]
      The version, commit, and build time of this TableurDB.
  tableurdb settings check
      Reads the settings as a start of this version does, and exits 1 with
      the one it refuses. It reaches nothing and changes nothing: an
      update's first step, before the migrations.
  tableurdb database prepare [--role <name>] [--backup-role <name>] [--wait <seconds>]
      With the address of the role that owns the tables: runs the
      migrations, and gives <name> (tableurdb_app) what the application
      needs and no table of its own. With --backup-role, for an install
      without a container, also gives the role the backup service signs in
      as what it writes. With --wait, a PostgreSQL that is not up yet is
      waited for that long; nothing it has refused is asked again.
  tableurdb database indexes
      With that same address: builds the indexes file fields, the change
      trail and sorted views of large tables lack, beside the writes. A
      role of its own cannot.
  tableurdb trail verify < <file>
      Compares what a collector kept of the change trail, one batch a line,
      read on the standard input, with the database: a batch lost or
      changed, an event changed, deleted outside a purge, given another
      author, or never sent. Exits 1 when it finds one.
  tableurdb tls services --out <dir> [--postgres <name[:uid:gid]>] [--service <name[:uid:gid]>] [--application <name:uid:gid>]
      Issues the stack's services their certificates, from the instance's
      internal authority: <dir>/<name>/<name>_cert.pem and _key.pem, owned
      by uid:gid, and <dir>/internal-authority.crt. With --application, also
      the password of the role the application signs in as, made once:
      <dir>/<name>/db_password, and PostgreSQL's copy of it. With
      BACKUP_SECRET_DIR set, the one of the role backups are read as too,
      in that folder, and the certificates folder is made readable to the
      group BACKUP_GROUP names.
  tableurdb tls reset --yes
      Only when the key that sealed the certificates is lost for good.
      Moves them to a folder beside them; the next start issues new ones,
      and every workstation must install the new authority.
  tableurdb keys new [--id <id>]
      Prints a new encryption key, named by today's date or by <id>, as
      AUTH_ENCRYPTION_KEY takes it. Nothing is changed.
  tableurdb keys status
      Counts what the instance keeps sealed, by the key that sealed it.
  tableurdb keys rotate
      Seals again, under AUTH_ENCRYPTION_KEY, what an earlier key sealed.
      That earlier key must be in AUTH_ENCRYPTION_PREVIOUS_KEYS.
  tableurdb install-token
      Prints the token the instance's first account is made with. It works
      once, for an hour; asking again replaces it. Nothing is printed
      once the instance has an account.
  tableurdb admin recover --email <address> [--create <name>] [--clear-factors] [--any-address]
      When no administrator can sign in. Makes the account of that address
      an active administrator and prints a link that sets its password,
      once, within the hour. --create makes the account, under that name,
      when the address has none; --clear-factors removes its second
      factors; --any-address empties the list of addresses sign-in is
      allowed from. What it changed is on the sign-in trail.
  tableurdb trash recover-links [--dry-run]
      Finds, in the change trail, the links of rows deleted by an earlier
      version and still in the trash, so that restoring them brings their
      links back. Adds to the trail and changes no row. --dry-run only
      counts what it would add.
  tableurdb backups record --name <name> --started <time> [--failed] [--bytes <n>] [--encrypted]
      Tells the instance a backup ended, for Administration to show and
      to raise an alert when backups stop: scripts/backup.sh runs it, and
      so can a backup made by other means. <time> is ISO 8601.
  tableurdb backups serve
      Makes the backups Administration schedules or asks for, until it is
      stopped: the stack's backup service runs it, and so does the unit
      of an install without a container.
  tableurdb scripts check
      Runs one script as an automation would, apart from this process,
      and exits 0 when it answered: where the instance is installed lets
      scripts run.
  tableurdb demo
      For trying TableurDB (docker/compose.demo.yml): fills an instance
      that has no account with made-up bases and the people who use them,
      and says how to sign in. Their password is DEMO_PASSWORD, or what the file
      DEMO_PASSWORD_FILE names holds. An instance in use is left as it is.

A command exits 0 once it did what it was asked, 1 when it failed, was
refused or found something wrong, and 2 when it was asked wrongly: a command
or an option that is not one of these, or something it needs left out.
`;

/**
 * What a command asked wrongly is answered under its fault: the usage of
 * the command meant, or of those of its group, and not every command's,
 * which would push the fault itself off the screen.
 */
export function usageFor(argv: readonly string[]): string {
  const [commands = ""] = USAGE.split("\n\n");
  const entries = commands.split(/^(?= {2}tableurdb )/m).slice(1);
  const flag = argv.findIndex((word) => word.startsWith("-"));
  const words = argv.slice(0, flag === -1 ? 2 : Math.min(flag, 2));
  const of = (named: readonly string[]) =>
    named.length === 0
      ? []
      : entries.filter((entry) =>
          `${entry.trim().replaceAll("\n", " ")} `.startsWith(
            `tableurdb ${named.join(" ")} `,
          ),
        );
  const exact = of(words);
  const meant = exact.length > 0 ? exact : of(words.slice(0, 1));
  const usage =
    meant.length > 0
      ? `Usage:\n${meant.map((entry) => entry.trimEnd()).join("\n")}\n\n`
      : "";
  return `${usage}tableurdb --help lists every command.\n`;
}

class UsageError extends Error {}

/** `parseArgs` reports an unknown or malformed flag this way. */
function parseError(error: unknown): error is Error {
  return (
    error instanceof TypeError &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith("ERR_PARSE_ARGS")
  );
}

function driverOf(value: string | undefined, flag: string) {
  if (value !== "disk" && value !== "s3") {
    throw new UsageError(`${flag} must be disk or s3`);
  }
  return value;
}

function message(error: unknown): string {
  const said = error instanceof Error ? error.message : String(error);
  // The operator's own terminal: why the store did not serve.
  const trouble = storeTrouble(error);
  return trouble ? `${said} (${trouble.code})` : said;
}

function size(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KiB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

async function migrate(args: string[], settings: FileSettings) {
  const { values } = parseArgs({
    args,
    options: {
      from: { type: "string" },
      to: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      concurrency: { type: "string", default: "4" },
    },
    strict: true,
  });
  const from = driverOf(values.from, "--from");
  const to = driverOf(values.to, "--to");
  if (from === to) throw new UsageError("--from and --to must differ");
  const concurrency = strictInteger(values.concurrency);
  if (concurrency === undefined || concurrency < 1 || concurrency > 32) {
    throw new UsageError("--concurrency must be an integer between 1 and 32");
  }
  const source = createFileStore({ ...settings, STORAGE_DRIVER: from });
  const target = createFileStore({ ...settings, STORAGE_DRIVER: to });
  // Creates the folder or the bucket, and proves the target is writable.
  if (!values["dry-run"]) await target.check();

  let shown = Date.now();
  const progress = (report: CopyReport) => {
    if (Date.now() - shown < 2_000) return;
    shown = Date.now();
    process.stderr.write(
      `… ${report.copied} copied, ${report.skipped} already there, ${report.failed} failed\n`,
    );
  };
  const report = await copyFiles(source, target, {
    dryRun: values["dry-run"],
    concurrency,
    onError: (key, error) => {
      process.stderr.write(`failed ${key}: ${message(error)}\n`);
    },
    onProgress: progress,
  });
  const verb = values["dry-run"] ? "would copy" : "copied";
  process.stdout.write(
    `${verb} ${report.copied} files (${size(report.bytes)}), ${report.skipped} already in ${to}, ${report.failed} failed\n`,
  );
  if (!values["dry-run"] && report.failed === 0 && report.copied > 0) {
    process.stdout.write(
      settings.STORAGE_DRIVER === to
        ? `This instance keeps its files in ${to}: those copied are read there now.\n`
        : `Next: set STORAGE_DRIVER=${to}, restart the API, then run this command again to copy what was written meanwhile.\n`,
    );
  }
  return report.failed === 0 ? 0 : 1;
}

/** Keeps, for a restore, the links of rows an earlier version deleted. */
async function trashRecoverLinks(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { "dry-run": { type: "boolean", default: false } },
    strict: true,
  });
  const { db, close } = createDb(databaseUrl(), { max: 2 });
  try {
    const report = await recoverTrashedLinks(db, {
      dryRun: values["dry-run"],
    });
    const done = values["dry-run"]
      ? "nothing written (dry run)"
      : `${report.written} rows noted in the change trail`;
    process.stdout.write(
      `found ${report.links} links of ${report.rows} rows in the trash, on ${report.tables} tables: ${done}\n`,
    );
  } finally {
    await close();
  }
  return 0;
}

/**
 * What a start reads before it reaches anything. A setting refused there
 * stops the application once the migrations have run, when the version
 * before no longer opens the database: asked first, nothing is lost.
 */
async function settingsCheck(args: string[]): Promise<number> {
  parseArgs({ args, options: {}, strict: true });
  const env = readEnv();
  const ignored = authorityNotRead(process.env);
  if (ignored) process.stderr.write(`${ignored}\n`);
  // The operator's own certificate is opened. The instance's authority is
  // left alone: a start may issue or renew it.
  if (env.TLS_CERT_FILE) {
    await loadTls(env, (warning) => process.stderr.write(`${warning}\n`));
  }
  process.stdout.write("This version takes these settings.\n");
  return 0;
}

/** The database's address, from DATABASE_URL or the file DATABASE_URL_FILE names. */
function databaseUrl(): string {
  const url = databaseAddress(process.env);
  if (!url) {
    throw new UsageError("DATABASE_URL or DATABASE_URL_FILE is required");
  }
  assertDatabaseFiles(url);
  return url;
}

/**
 * One process at a time, as the migrations are: each machine of an instance
 * prepares the database at its start, and two that give the same rights at
 * once undo each other's.
 */
async function grantRoles(
  pool: pg.Pool,
  role: string,
  backupRole: string | undefined,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(
      "select pg_advisory_lock(hashtext('tableurdb.role_rights'))",
    );
    await grantRuntimeRole(client, role);
    if (backupRole !== undefined) {
      await grantBackupServiceRole(client, backupRole);
    }
  } finally {
    // Closed, which lets the lock go, rather than given back to the pool.
    client.release(true);
  }
}

async function databasePrepare(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      role: { type: "string", default: "tableurdb_app" },
      "backup-role": { type: "string" },
      wait: { type: "string", default: "0" },
    },
    strict: true,
  });
  const wait = strictInteger(values.wait);
  if (wait === undefined || wait < 0 || wait > 3_600) {
    throw new UsageError("--wait must be an integer between 0 and 3600");
  }
  const url = databaseUrl();
  const { db, pool, close } = createDb(url, { max: 2 });
  try {
    try {
      await awaitSessionConnection(pool, wait * 1_000, (code) => {
        process.stderr.write(
          `PostgreSQL does not answer yet (${code}): waiting up to ${values.wait} seconds for it.\n`,
        );
      });
      await migrateStore(pool, url, {
        error: (_meta, text) => process.stderr.write(`${text}\n`),
        warn: (_meta, text) => process.stderr.write(`${text}\n`),
        info: () => undefined,
        debug: () => undefined,
      });
    } catch (error) {
      // Nothing was changed, and nothing failed half-way: said, not told.
      if (
        error instanceof PostgresTooOld ||
        error instanceof DatabaseFromBefore ||
        error instanceof DatabaseNewer ||
        error instanceof PooledConnection
      ) {
        process.stderr.write(`${error.message}\n`);
      } else if (error instanceof NoDatabaseConnection) {
        // Not even a connection: nothing to tell through it either.
        const hint = databasePasswordHint(process.env, error.cause);
        process.stderr.write(`${hint ?? error.message}\n`);
      } else {
        await notifyMigrationFailure(db, error);
      }
      return 1;
    }
    await grantRoles(pool, values.role, values["backup-role"]);
    process.stdout.write(`The database is ready for ${values.role}.\n`);
    return 0;
  } finally {
    await close();
  }
}

/** Compares what a collector kept of the change trail with the database. */
async function trailVerify(args: string[]): Promise<number> {
  parseArgs({ args, options: {}, strict: true });
  if (process.stdin.isTTY) {
    throw new UsageError(
      "trail verify reads what a collector kept on its input: tableurdb trail verify < trail.jsonl",
    );
  }
  const ring = readEncryptionKey();
  const { db, close } = createDb(databaseUrl(), { max: 2 });
  try {
    // A line at a time: a month of a busy instance's trail is millions of events.
    const report = await verifyTrail(db, ring, linesOf(process.stdin));
    process.stdout.write(`${describeTrailReport(report)}\n`);
    return report.findings.length > 0 ? 1 : 0;
  } finally {
    await close();
  }
}

async function databaseIndexes(args: string[]): Promise<number> {
  parseArgs({ args, options: {}, strict: true });
  const url = databaseUrl();
  const { db, close } = createDb(url, { max: 2 });
  const failures: string[] = [];
  const log = {
    info: (_fields: object, text: string) => process.stdout.write(`${text}\n`),
    error: (_fields: object, text: string) => {
      failures.push(text);
      process.stderr.write(`${text}\n`);
    },
  };
  try {
    await buildFileIndexes(db, url, log);
    await buildTrailIndex(db, url, log).catch((error: unknown) => {
      log.error({ err: error }, "trail index failed");
    });
    await buildSortIndexes(db, url, log).catch((error: unknown) => {
      log.error({ err: error }, "sort index failed");
    });
  } finally {
    await close();
  }
  return failures.length > 0 ? 1 : 0;
}

/** Why a sweep left the files no row names, and what to do about it. */
function keptBecause(kept: NonNullable<SweepReport["kept"]>): string {
  const day = kept.until.toISOString().slice(0, 10);
  const why = kept.shared
    ? "another database used this store in the last two days: a copy of this instance, or this one before its database was brought back"
    : "this database has not been alone on this store for seven days yet";
  return `kept ${kept.count} that no row names: ${why}. They go from ${day} on, or at once with --force when no other instance uses the store\n`;
}

async function sweep(args: string[], settings: FileSettings) {
  const { values } = parseArgs({
    args,
    options: {
      "dry-run": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
    },
    strict: true,
  });
  const url = databaseUrl();
  const files = createFileStore(settings);
  const { db, close } = createDb(url, { max: 2 });
  let failed = 0;
  try {
    const report = await sweepOrphanFiles(
      { db, files },
      {
        dryRun: values["dry-run"],
        force: values.force,
        onOrphan: values["dry-run"]
          ? (key) => process.stdout.write(`${key}\n`)
          : undefined,
        onError: (key, error) => {
          failed += 1;
          process.stderr.write(`failed ${key}: ${message(error)}\n`);
        },
      },
    );
    const verb = values["dry-run"] ? "would remove" : "removed";
    process.stdout.write(
      `checked ${report.checked} files in ${files.driver}, ${verb} ${report.removed}, cleared ${report.tidied} leftovers\n`,
    );
    if (report.kept) process.stdout.write(keptBecause(report.kept));
  } finally {
    await close();
  }
  return failed === 0 ? 0 : 1;
}

/** Which TableurDB this is: one line, or the facts as JSON. */
function version(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: { json: { type: "boolean", default: false } },
    strict: true,
  });
  process.stdout.write(
    values.json ? `${JSON.stringify(BUILD)}\n` : `${describeBuild(BUILD)}\n`,
  );
  return 0;
}

/** `db:999:999`: a service's name, and the user and group its key belongs to. */
function service(spec: string, postgres: boolean): StackService {
  const [name = "", uid, gid] = spec.split(":");
  if (uid === undefined) return { name, postgres };
  const owner = { uid: strictInteger(uid), gid: strictInteger(gid ?? uid) };
  if (owner.uid === undefined || owner.gid === undefined) {
    throw new UsageError(`${spec}: expected name:uid:gid`);
  }
  return { name, owner: { uid: owner.uid, gid: owner.gid }, postgres };
}

async function tlsServices(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      postgres: { type: "string", multiple: true, default: [] },
      service: { type: "string", multiple: true, default: [] },
      application: { type: "string" },
    },
    strict: true,
  });
  if (!values.out) throw new UsageError("--out is required");
  const services = [
    ...values.postgres.map((spec) => service(spec, true)),
    ...values.service.map((spec) => service(spec, false)),
  ];
  if (services.length === 0) {
    throw new UsageError("name at least one --postgres or --service");
  }
  const { fingerprint } = await issueServiceCertificates(
    {
      AUTH_ENCRYPTION_KEY: readEncryptionKey(),
      TLS_DIR: process.env.TLS_DIR || "./data/tls",
      TLS_CERT_FILE: process.env.TLS_CERT_FILE || undefined,
    },
    services,
    values.out,
    (note) => process.stderr.write(`${note}\n`),
  );
  if (values.application) {
    const [database] = values.postgres.map((spec) => service(spec, true));
    const application = service(values.application, false);
    if (!database?.owner || !application.owner) {
      throw new UsageError(
        "--application needs a --postgres, and both as name:uid:gid",
      );
    }
    await issueApplicationPassword(values.out, database, application);
    const secret = process.env.BACKUP_SECRET_DIR;
    if (secret) {
      await issueBackupPassword(
        values.out,
        database,
        secret,
        application.owner,
      );
      const group = process.env.BACKUP_GROUP;
      if (!group || !/^[1-9]\d{0,9}$/.test(group)) {
        throw new UsageError(
          "BACKUP_SECRET_DIR needs BACKUP_GROUP, the number of the group the backup service reads the certificates by",
        );
      }
      await shareWithBackups(
        process.env.TLS_DIR || "./data/tls",
        application.owner,
        Number(group),
      );
    }
  }
  process.stdout.write(
    `issued ${services.map((item) => item.name).join(", ")}; internal authority ${fingerprint}\n`,
  );
  return 0;
}

/** For whoever lost the key: sets the certificates aside, with a word. */
async function tlsReset(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { yes: { type: "boolean", default: false } },
    strict: true,
  });
  if (!values.yes) {
    throw new UsageError(
      "tls reset sets the instance's certificates aside and every workstation must install a new authority: add --yes only if the key that sealed them is lost",
    );
  }
  const { moved, folder } = await resetTlsFolder(
    process.env.TLS_DIR || "./data/tls",
  );
  process.stdout.write(
    folder === null
      ? "No certificates to set aside.\n"
      : `${String(moved.length)} files kept in ${folder}, in the certificates folder. The next start issues new ones: install the new authority on each workstation.\n`,
  );
  return 0;
}

function keysNew(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: { id: { type: "string" } },
    strict: true,
  });
  const today = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  try {
    process.stdout.write(`${mintKey(values.id ?? today)}\n`);
  } catch (error) {
    throw new UsageError(message(error));
  }
  return 0;
}

function describeKeys(report: KeyRotation, current: string): string {
  const lines = Object.entries(report.byKey)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([id, count]) =>
        `${String(count).padStart(8)}  ${id}${id === current ? " (current)" : ""}`,
    );
  return [
    lines.length > 0 ? lines.join("\n") : "nothing sealed yet",
    ...report.unreadable.map((where) => `no key opens: ${where}`),
  ].join("\n");
}

/** Counts sealed values by key and, for `rotate`, seals the old ones again. */
async function keys(write: boolean): Promise<number> {
  const url = databaseUrl();
  const ring = readEncryptionKey();
  const { db, close } = createDb(url, { max: 2 });
  try {
    const report = await rotateKeys(db, ring, {
      write,
      tlsDir: process.env.TLS_DIR || "./data/tls",
    });
    process.stdout.write(`${describeKeys(report, ring.currentId)}\n`);
    if (write) {
      process.stdout.write(
        `sealed ${String(report.rewritten)} again under ${ring.currentId}\n`,
      );
    }
    const earlier = Object.keys(report.byKey).filter(
      (id) => id !== ring.currentId,
    );
    if (report.unreadable.length > 0) {
      process.stderr.write(
        "Some values open with no key given: add the key that sealed them to AUTH_ENCRYPTION_PREVIOUS_KEYS and run this again.\n",
      );
      return 1;
    }
    if (report.forbidden.length > 0) {
      process.stderr.write(
        `${report.forbidden.join(", ")}: not readable from this account. Start the stack again (docker compose up -d), which seals the certificates' keys, then run this as the instance's own account (docker compose exec app tableurdb keys ${write ? "rotate" : "status"}).\n`,
      );
      return 1;
    }
    if (write && earlier.length > 0) {
      process.stderr.write(
        `Still under an earlier key: ${earlier.join(", ")}. Start the stack again (docker compose up -d), which seals the certificates' keys, and run this again.\n`,
      );
      return 1;
    }
    if (earlier.length === 0 && ring.masters.size > 1) {
      process.stdout.write(
        "Nothing is left under an earlier key. Backup codes made before the change stop working once AUTH_ENCRYPTION_PREVIOUS_KEYS is emptied.\n",
      );
      if (report.trailBatches > 0) {
        process.stdout.write(
          `The ${String(report.trailBatches)} batches of the change trail already sent were signed with the key of their day: keep earlier keys in AUTH_ENCRYPTION_PREVIOUS_KEYS while tableurdb trail verify must check them.\n`,
        );
      }
    }
    return 0;
  } finally {
    await close();
  }
}

async function backupsRecord(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      name: { type: "string" },
      started: { type: "string" },
      failed: { type: "boolean", default: false },
      bytes: { type: "string" },
      encrypted: { type: "boolean", default: false },
    },
    strict: true,
  });
  const name = values.name?.trim() ?? "";
  if (name === "" || name.length > 200) {
    throw new UsageError("--name is required, 200 characters at most");
  }
  const startedAt = new Date(values.started ?? "");
  if (Number.isNaN(startedAt.getTime()) || startedAt.getTime() > Date.now()) {
    throw new UsageError("--started must be a past time, as ISO 8601");
  }
  const bytes = values.bytes === undefined ? null : strictInteger(values.bytes);
  if (bytes === undefined) {
    throw new UsageError("--bytes must be a whole number");
  }
  const url = databaseUrl();
  const { db, close } = createDb(url, { max: 1 });
  try {
    await recordBackup(
      db,
      {
        name,
        startedAt,
        succeeded: !values.failed,
        bytes,
        encrypted: values.encrypted,
      },
      { key: readEncryptionKey() },
    );
  } finally {
    await close();
  }
  process.stdout.write(
    `recorded ${name} as ${values.failed ? "failed" : "succeeded"}\n`,
  );
  return 0;
}

/** Prints the token of an instance that has no account yet. */
async function installToken(): Promise<number> {
  const { db, close } = createDb(databaseUrl(), { max: 1 });
  try {
    const made = await mintInstallToken(db);
    if (!made) {
      process.stderr.write(
        "This instance already has an account: its administrators add the others.\n",
      );
      return 1;
    }
    // To the terminal that asked, and nowhere else.
    process.stdout.write(
      `${made.token}\nWorks once, until ${made.expiresAt.toISOString()}.\n`,
    );
    return 0;
  } finally {
    await close();
  }
}

const RECOVERY_REFUSALS: Record<RecoveryRefusal, string> = {
  no_accounts:
    "This instance has no account yet: its first is made with the token of tableurdb install-token.",
  unknown_address:
    "No account has this address. Check it, or add --create <name> to make an administrator's account for it.",
  reserved_address:
    "This address is the one erased accounts take: name a person's address.",
  provider_account:
    "The account of this address has no password: its identity provider signs it in. Name another address with --create <name>; the administrator made can put the provider right.",
};

const RECOVERY_CHANGES: Record<RecoveryChange, string> = {
  created: "The account was made, as an administrator.",
  admin: "The account is now an administrator.",
  enabled: "The account is enabled again.",
  factors: "Its second factors were removed: it enrols one again.",
  addresses: "Sign-in is allowed from any address again.",
};

/** One account made an active administrator, with a link to its password. */
async function adminRecover(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      email: { type: "string" },
      create: { type: "string" },
      "clear-factors": { type: "boolean", default: false },
      "any-address": { type: "boolean", default: false },
    },
    strict: true,
  });
  // Loaded here: the health check runs this file every few seconds, and
  // has no use for passwords and mail.
  const { recoverAdministrator, RecoveryRefused, recoveryInputSchema } =
    await import("./auth/admin-recovery.js");
  const { resetLinkUrl } = await import("./auth/security-mail.js");
  const input = recoveryInputSchema.safeParse({
    email: values.email?.trim(),
    create: values.create,
    clearFactors: values["clear-factors"],
    anyAddress: values["any-address"],
  });
  if (!input.success) {
    throw new UsageError(
      input.error.issues[0]?.path[0] === "create"
        ? "--create takes the account's name: letters and digits first, 80 characters at most"
        : "--email takes the account's address",
    );
  }
  // Read before anything is changed: the link is of no use without it.
  const address = publicUrl(process.env, Number(process.env.PORT ?? "4000"));
  const { db, close } = createDb(databaseUrl(), { max: 1 });
  try {
    const done = await recoverAdministrator(db, input.data);
    const lines = done.changed.map((change) => RECOVERY_CHANGES[change]);
    if (lines.length === 0) {
      lines.push("The account already was an active administrator.");
    }
    if (done.addressRanges > 0) {
      lines.push(
        `Sign-in is allowed from ${String(done.addressRanges)} address ${done.addressRanges === 1 ? "range" : "ranges"} only: run this again with --any-address if yours is outside.`,
      );
    }
    // To the terminal that asked, and nowhere else.
    process.stdout.write(
      `${lines.join("\n")}\nSet its password, once, before ${done.link.expiresAt.toISOString()}:\n${resetLinkUrl(address, done.link.token)}\n`,
    );
    return 0;
  } catch (error) {
    if (error instanceof RecoveryRefused) {
      process.stderr.write(`${RECOVERY_REFUSALS[error.reason]}\n`);
      return 1;
    }
    throw error;
  } finally {
    await close();
  }
}

/**
 * Runs one script the way an automation does (ADR 0099): the process of
 * its own, its permissions, the interpreter. Nothing of the instance is
 * read or written.
 */
async function scriptsCheck(): Promise<number> {
  const runner = new ScriptRunner();
  try {
    const { output } = await runner.run(
      "return input.six * 7;",
      { six: 6 },
      () => Promise.reject(new Error("nothing to ask")),
    );
    if (output !== 42) throw new Error("the script answered something else");
    process.stdout.write("A script ran apart from this process.\n");
    return 0;
  } catch (error) {
    process.stderr.write(
      `Scripts cannot run here: ${message(error)}. The script's process needs to start beside this one, with Node's permission model.\n`,
    );
    return 1;
  } finally {
    runner.close();
  }
}

/** Made-up bases on an instance nobody uses, and how to sign in to them. */
async function demo(): Promise<number> {
  const password = secretFromEnv(process.env, "DEMO_PASSWORD");
  if (!password) {
    throw new UsageError("DEMO_PASSWORD or DEMO_PASSWORD_FILE is required");
  }
  const address = publicUrl(process.env, Number(process.env.PORT ?? "4000"));
  const { fillDemo, DEMO_PEOPLE } = await import("./demo/fill.js");
  const { db, close } = createDb(databaseUrl(), { max: 2 });
  try {
    if ((await fillDemo(db, password)) === "in_use") {
      process.stderr.write(
        "This instance has accounts of its own: nothing was changed.\n",
      );
      return 1;
    }
    process.stdout.write(
      `
TableurDB is ready: ${address}
Your browser warns once: the certificate is this instance's own.

  ${DEMO_PEOPLE.owner.email}         owns the sample bases
  ${DEMO_PEOPLE.editor.email}       writes on them
  ${DEMO_PEOPLE.commenter.email}    comments on them
  ${DEMO_PEOPLE.contributor.email}  adds rows to two of them
  ${DEMO_PEOPLE.approver.email}     gives a second approval
  ${DEMO_PEOPLE.validator.email}    locks and approves rows
  ${DEMO_PEOPLE.reader.email}       reads them, less some fields and rows
  password: ${password}
${
  process.env.DEMO_MAIL_URL
    ? `\nMail the instance sends is caught at ${process.env.DEMO_MAIL_URL}\n`
    : ""
}
To remove all of it: docker compose -p tableurdb-demo down --volumes
`,
    );
    return 0;
  } finally {
    await close();
  }
}

/** Every command but `health` alone, which `cli.ts` answers itself. */
export async function main(argv: string[]): Promise<number> {
  const [group, command, ...rest] = argv;
  try {
    // Files may be moved to a store on the other side of it.
    if (group === "storage") useOutboundProxy(readOutboundProxy(process.env));
    if (group === "storage" && command === "migrate") {
      return await migrate(rest, readFileSettings());
    }
    if (group === "storage" && command === "sweep") {
      return await sweep(rest, readFileSettings());
    }
    if (group === "version" || group === "--version") {
      return version(command === undefined ? rest : [command, ...rest]);
    }
    if (group === "settings" && command === "check") {
      return await settingsCheck(rest);
    }
    if (group === "database" && command === "prepare") {
      return await databasePrepare(rest);
    }
    if (group === "trail" && command === "verify") {
      return await trailVerify(rest);
    }
    if (group === "database" && command === "indexes") {
      return await databaseIndexes(rest);
    }
    if (group === "tls" && command === "services") {
      return await tlsServices(rest);
    }
    if (group === "tls" && command === "reset") {
      return await tlsReset(rest);
    }
    if (group === "keys" && command === "new") {
      return keysNew(rest);
    }
    if (group === "keys" && (command === "status" || command === "rotate")) {
      parseArgs({ args: rest, options: {}, strict: true });
      return await keys(command === "rotate");
    }
    if (group === "backups" && command === "record") {
      return await backupsRecord(rest);
    }
    if (group === "install-token" && command === undefined) {
      return await installToken();
    }
    if (group === "admin" && command === "recover") {
      return await adminRecover(rest);
    }
    if (group === "trash" && command === "recover-links") {
      return await trashRecoverLinks(rest);
    }
    if (group === "scripts" && command === "check") {
      parseArgs({ args: rest, options: {}, strict: true });
      return await scriptsCheck();
    }
    if (group === "demo" && command === undefined) {
      return await demo();
    }
    if (group === undefined || group === "help" || group === "--help") {
      process.stdout.write(USAGE);
      return 0;
    }
    throw new UsageError(`Unknown command: ${argv.join(" ")}`);
  } catch (error) {
    if (error instanceof UsageError || parseError(error)) {
      process.stderr.write(`${error.message}\n\n${usageFor(argv)}`);
      return 2;
    }
    process.stderr.write(`${message(error)}\n`);
    return 1;
  }
}
