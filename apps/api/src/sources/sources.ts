/**
 * Declaring sources (ADR 0026, 0139): instance administrators only, on an
 * allowed host, signed in with a dedicated account over verified TLS by
 * default, or without TLS when that source opts in. A source is saved
 * only once a connection to it succeeded.
 */
import type { KeyRing } from "../auth/key-ring.js";
import {
  AppError,
  sameDocument,
  type SourceInput,
  type SourceUpdate,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { decryptSecret, encryptSecret } from "../auth/crypto.js";
import { withAudit } from "../data/audit-context.js";
import { assertAsRead, assertOpenedAt } from "../data/over-others.js";
import { isForeignKeyViolation } from "../data/pg-error.js";
import { isUniqueViolation } from "../data/schema-ops.js";
import { checkPostgres } from "./postgres.js";
import { checkMysql } from "./mysql.js";
import { checkSqlServer } from "./sqlserver.js";
import { introspectSqlServer } from "./sqlserver-schema.js";
import { checkOracle } from "./oracle.js";
import { introspectOracle } from "./oracle-schema.js";
import { introspectMysql } from "./mysql-schema.js";
import { introspectPostgres } from "./postgres-schema.js";
import { keyHeldOf } from "./kept-rows.js";
import { exactly } from "./table-scope.js";
import { assertCertificates } from "../tls/certificate.js";
import type {
  SourceCheck,
  SourceConnection,
  SourceListing,
  SourceSettings,
  SourceTable,
  TableName,
  TableScope,
} from "./types.js";
import { connectionAllowsPlaintext } from "./types.js";
import { plaintextColumn, setRelaxation } from "../relaxations.js";

export type SourceDeps = {
  db: Database;
  key: KeyRing;
  settings: SourceSettings;
};

type SourceRow = Awaited<ReturnType<typeof loadSource>>;

/** A source as administrators see it: never its password. */
function publicSource(row: SourceRow) {
  return {
    id: row.id,
    name: row.name,
    engine: row.engine,
    host: row.host,
    port: row.port,
    database: row.database,
    username: row.username,
    tlsCa: row.tlsCa,
    allowPlaintext: row.allowPlaintext,
    connectionLimit: row.connectionLimit,
    queryTimeoutMs: row.queryTimeoutMs,
    timeZone: row.timeZone,
    sideSchema: row.sideSchema,
    replicaHost: row.replicaHost,
    replicaPort: row.replicaPort,
    replicaDatabase: row.replicaDatabase,
    replicaUsername: row.replicaUsername,
    replicaCheckedAt: row.replicaCheckedAt,
    replicaServerVersion: row.replicaServerVersion,
    serverVersion: row.serverVersion,
    checkedAt: row.checkedAt,
    passwordChangedAt: row.passwordChangedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function loadSource(db: Database, id: string) {
  const row = await db
    .selectFrom("sources")
    .selectAll()
    .select(plaintextColumn)
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) throw new AppError("unknown_source");
  return row;
}

export async function listSources(db: Database) {
  const rows = await db
    .selectFrom("sources")
    .selectAll()
    .select(plaintextColumn)
    .orderBy("name")
    .execute();
  return rows.map(publicSource);
}

/** Connects as every later read will, or says why it cannot. */
export async function checkConnection(
  settings: SourceSettings,
  source: SourceConnection,
  /** The side schema to look for there too (ADR 0032). */
  sideSchema?: string | null,
): Promise<SourceCheck> {
  if (!settings.allows(source.host)) {
    throw new AppError("source_host_not_allowed", source.host);
  }
  if (source.tlsCa) assertCertificates(source.tlsCa);
  const options = {
    allowPlaintext: connectionAllowsPlaintext(settings, source),
    sideSchema,
  };
  switch (source.engine) {
    case "postgres":
      return checkPostgres(source, options);
    case "mysql":
    case "mariadb":
      return checkMysql(source, options);
    case "sqlserver":
      return checkSqlServer(source, options);
    case "oracle":
      return checkOracle(source, options);
  }
}

function connectionOf(input: SourceInput): SourceConnection {
  return {
    engine: input.engine,
    host: input.host,
    port: input.port,
    database: input.database,
    username: input.username,
    password: input.password,
    tlsCa: input.allowPlaintext ? null : (input.tlsCa ?? null),
    allowPlaintext: input.allowPlaintext,
    queryTimeoutMs: input.queryTimeoutMs,
  };
}

/**
 * Connection used for an optional read replica. Null when no replica host
 * is set. Port and database fall back to the primary; credentials fall
 * back to the primary password when the replica password is empty.
 */
export function replicaConnectionOf(
  input: SourceInput,
): SourceConnection | null {
  const host = input.replicaHost?.trim();
  if (!host) return null;
  const password =
    input.replicaPassword && input.replicaPassword.length > 0
      ? input.replicaPassword
      : input.password;
  return {
    engine: input.engine,
    host,
    port: input.replicaPort ?? input.port,
    database: input.replicaDatabase?.trim() || input.database,
    username: input.replicaUsername?.trim() || input.username,
    password,
    tlsCa: input.allowPlaintext ? null : (input.tlsCa ?? null),
    allowPlaintext: input.allowPlaintext,
    queryTimeoutMs: input.queryTimeoutMs,
  };
}

/**
 * Tries the primary, and the read replica when one is declared. A side
 * schema that is not ready is said and refuses nothing: its database's
 * administrator may make it after the source is saved.
 */
export async function testSource(
  deps: SourceDeps,
  input: SourceInput,
): Promise<SourceCheck> {
  const checked = await checkConnection(
    deps.settings,
    connectionOf(input),
    input.sideSchema,
  );
  const replica = replicaConnectionOf(input);
  if (!replica) return checked;
  const replicaChecked = await checkConnection(deps.settings, replica);
  return { ...checked, replicaServerVersion: replicaChecked.serverVersion };
}

/**
 * The replica's own password, sealed, when one was typed. Without one the
 * columns stay as they are: null reads the primary's password.
 */
function replicaSecret(
  deps: SourceDeps,
  replica: SourceConnection | null,
  typed: string | null | undefined,
) {
  if (!replica || !typed) return {};
  const sealed = encryptSecret(typed, deps.key, "source");
  return {
    replicaPasswordCiphertext: sealed.ciphertext,
    replicaPasswordNonce: sealed.nonce,
  };
}

/**
 * A side schema holds the side tables of fields already added (ADR 0032):
 * it cannot change, or go, while one of them is kept there.
 */
async function assertSideSchemaFree(db: Database, sourceId: string) {
  const held = await db
    .selectFrom("dataColumns as c")
    .innerJoin("dataTables as t", "t.id", "c.tableId")
    .select("c.id")
    .where("t.sourceId", "=", sourceId)
    .where("c.externalSide", "=", true)
    .where("c.externalControlPlane", "=", false)
    .limit(1)
    .executeTakeFirst();
  if (held) throw new AppError("source_side_in_use");
}

export async function createSource(
  deps: SourceDeps,
  actorId: string,
  input: SourceInput,
  /** Where the administrator acts from, for the sign-in trail. */
  ip?: string,
) {
  const checked = await testSource(deps, input);
  const sealed = encryptSecret(input.password, deps.key, "source");
  const replica = replicaConnectionOf(input);
  const now = new Date();
  try {
    const row = await withAudit(
      deps.db,
      { userId: actorId, source: "web" },
      async (tx) => {
        const created = await tx
          .insertInto("sources")
          .values({
            name: input.name,
            engine: input.engine,
            host: input.host,
            port: input.port,
            database: input.database,
            username: input.username,
            passwordCiphertext: sealed.ciphertext,
            passwordNonce: sealed.nonce,
            tlsCa: input.allowPlaintext ? null : (input.tlsCa ?? null),
            connectionLimit: input.connectionLimit,
            queryTimeoutMs: input.queryTimeoutMs,
            timeZone: input.timeZone,
            sideSchema: input.sideSchema ?? null,
            replicaHost: replica?.host ?? null,
            replicaPort: replica?.port ?? null,
            replicaDatabase: input.replicaDatabase ?? null,
            replicaUsername: input.replicaUsername ?? null,
            serverVersion: checked.serverVersion,
            checkedAt: now,
            replicaServerVersion: checked.replicaServerVersion ?? null,
            replicaCheckedAt: replica ? now : null,
            createdBy: actorId,
            ...replicaSecret(deps, replica, input.replicaPassword),
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        await setRelaxation(
          tx,
          { id: actorId, ip },
          { key: "source.plaintext", sourceId: created.id },
          input.allowPlaintext,
        );
        return { ...created, allowPlaintext: input.allowPlaintext };
      },
    );
    return publicSource(row);
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("source_already_exists");
    throw error;
  }
}

/**
 * A stored password goes only where it went before: to another engine,
 * host or port, or in clear, it is typed again, and a replica's when its
 * own address changes. Whoever manages a source never reads its password,
 * and would otherwise send it to an address of theirs.
 */
function assertPasswordStaysWhereItWent(
  row: SourceRow,
  next: SourceInput,
  patch: SourceUpdate,
): void {
  const protocol =
    next.engine !== row.engine || (next.allowPlaintext && !row.allowPlaintext);
  if (
    (protocol || next.host !== row.host || next.port !== row.port) &&
    !patch.password
  ) {
    throw new AppError("source_password_required");
  }
  const replicaMoved =
    Boolean(next.replicaHost) &&
    (protocol ||
      next.replicaHost !== row.replicaHost ||
      (next.replicaPort ?? null) !== row.replicaPort);
  // Its password: its own, typed, or the primary's typed when it has none.
  if (
    replicaMoved &&
    !patch.replicaPassword &&
    (row.replicaPasswordCiphertext !== null || !patch.password)
  ) {
    throw new AppError("source_password_required");
  }
}

/**
 * A source as it would be once changed, what the change leaves out read as
 * stored, its passwords included: refused where they may not go.
 */
async function changedSource(
  deps: SourceDeps,
  row: SourceRow,
  patch: SourceUpdate,
): Promise<SourceInput> {
  const password =
    patch.password ??
    decryptSecret(
      row.passwordCiphertext,
      row.passwordNonce,
      deps.key,
      "source",
    );
  const storedReplicaPassword = () =>
    row.replicaPasswordCiphertext && row.replicaPasswordNonce
      ? decryptSecret(
          row.replicaPasswordCiphertext,
          row.replicaPasswordNonce,
          deps.key,
          "source",
        )
      : null;
  // A replica without a password of its own uses the primary's, the new
  // one included when it changes.
  const replicaPassword =
    (patch.replicaPassword || undefined) ?? storedReplicaPassword() ?? password;
  const next: SourceInput = {
    name: patch.name ?? row.name,
    engine: patch.engine ?? row.engine,
    host: patch.host ?? row.host,
    port: patch.port ?? row.port,
    database: patch.database ?? row.database,
    username: patch.username ?? row.username,
    password,
    tlsCa: patch.tlsCa === undefined ? row.tlsCa : patch.tlsCa,
    allowPlaintext: patch.allowPlaintext ?? row.allowPlaintext,
    connectionLimit: patch.connectionLimit ?? row.connectionLimit,
    queryTimeoutMs: patch.queryTimeoutMs ?? row.queryTimeoutMs,
    timeZone: patch.timeZone ?? row.timeZone,
    sideSchema:
      patch.sideSchema === undefined ? row.sideSchema : patch.sideSchema,
    replicaHost:
      patch.replicaHost === undefined ? row.replicaHost : patch.replicaHost,
    replicaPort:
      patch.replicaPort === undefined ? row.replicaPort : patch.replicaPort,
    replicaDatabase:
      patch.replicaDatabase === undefined
        ? row.replicaDatabase
        : patch.replicaDatabase,
    replicaUsername:
      patch.replicaUsername === undefined
        ? row.replicaUsername
        : patch.replicaUsername,
    replicaPassword,
  };
  assertPasswordStaysWhereItWent(row, next, patch);
  if ((next.sideSchema ?? null) !== row.sideSchema) {
    await assertSideSchemaFree(deps.db, row.id);
  }
  return next;
}

/** Connects as a source would once changed, and saves nothing of it. */
export async function testSourceChange(
  deps: SourceDeps,
  patch: SourceUpdate,
): Promise<SourceCheck> {
  const row = await loadSource(deps.db, patch.id);
  return testSource(deps, await changedSource(deps, row, patch));
}

/**
 * Changes a source. Its connection is checked again with the new values;
 * a password left out stays the stored one, and is replaced only whole. A
 * new address takes it typed again.
 */
export async function updateSource(
  deps: SourceDeps,
  actorId: string,
  patch: SourceUpdate,
  /** Where the administrator acts from, for the sign-in trail. */
  ip?: string,
) {
  const row = await loadSource(deps.db, patch.id);
  const next = await changedSource(deps, row, patch);
  await assertOpenedAt(row, patch.opened, async () =>
    sameDocument(next, await changedSource(deps, row, { id: row.id })),
  );
  const checked = await testSource(deps, next);
  const replica = replicaConnectionOf(next);
  const sealed = patch.password
    ? encryptSecret(patch.password, deps.key, "source")
    : undefined;
  const now = new Date();
  try {
    const updated = await withAudit(
      deps.db,
      { userId: actorId, source: "web" },
      async (tx) => {
        const held = await tx
          .selectFrom("sources")
          .select("updatedAt")
          .where("id", "=", patch.id)
          .forUpdate()
          .executeTakeFirst();
        if (!held) throw new AppError("unknown_source");
        // Connecting took seconds: nobody saved another meanwhile.
        assertAsRead(held, row);
        const changed = await tx
          .updateTable("sources")
          .set({
            name: next.name,
            engine: next.engine,
            host: next.host,
            port: next.port,
            database: next.database,
            username: next.username,
            tlsCa: next.allowPlaintext ? null : (next.tlsCa ?? null),
            connectionLimit: next.connectionLimit,
            queryTimeoutMs: next.queryTimeoutMs,
            timeZone: next.timeZone,
            sideSchema: next.sideSchema ?? null,
            replicaHost: replica?.host ?? null,
            replicaPort: replica?.port ?? null,
            replicaDatabase: next.replicaDatabase ?? null,
            replicaUsername: next.replicaUsername ?? null,
            serverVersion: checked.serverVersion,
            checkedAt: now,
            replicaServerVersion: checked.replicaServerVersion ?? null,
            replicaCheckedAt: replica ? now : null,
            updatedAt: now,
            ...(sealed
              ? {
                  passwordCiphertext: sealed.ciphertext,
                  passwordNonce: sealed.nonce,
                  passwordChangedAt: now,
                }
              : {}),
            ...(replica
              ? replicaSecret(deps, replica, patch.replicaPassword || undefined)
              : {
                  replicaPasswordCiphertext: null,
                  replicaPasswordNonce: null,
                }),
          })
          .where("id", "=", patch.id)
          .returningAll()
          .executeTakeFirstOrThrow();
        await setRelaxation(
          tx,
          { id: actorId, ip },
          { key: "source.plaintext", sourceId: changed.id },
          next.allowPlaintext,
        );
        return { ...changed, allowPlaintext: next.allowPlaintext };
      },
    );
    return publicSource(updated);
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("source_already_exists");
    throw error;
  }
}

/** The decrypted connection of a saved source, for the server's own use. */
function storedConnection(deps: SourceDeps, row: SourceRow): SourceConnection {
  return {
    engine: row.engine,
    host: row.host,
    port: row.port,
    database: row.database,
    username: row.username,
    password: decryptSecret(
      row.passwordCiphertext,
      row.passwordNonce,
      deps.key,
      "source",
    ),
    tlsCa: row.tlsCa,
    allowPlaintext: row.allowPlaintext,
    queryTimeoutMs: row.queryTimeoutMs,
  };
}

type ListingOptions = {
  /**
   * The schema of a base held in the source (ADR 0090). MySQL and MariaDB
   * read the tables of one database at a time, and that schema is one.
   */
  home?: string | undefined;
  scope?: TableScope;
};

/**
 * The tables and views a source's account may read, and their columns, and
 * whether there were more than one list keeps. `scope` narrows the look.
 * One whose columns the server gives none of is not read: MySQL and MariaDB
 * still list a view whose table is gone.
 */
export async function listSourceTables(
  deps: SourceDeps,
  id: string,
  options: ListingOptions = {},
): Promise<SourceListing> {
  const { tables, truncated } = await introspect(deps, id, options);
  return {
    tables: tables.filter((table) => table.columns.length > 0),
    truncated,
  };
}

async function introspect(
  deps: SourceDeps,
  id: string,
  { home, scope }: ListingOptions,
): Promise<SourceListing> {
  const row = await loadSource(deps.db, id);
  const stored = storedConnection(deps, row);
  const connection =
    home && (stored.engine === "mysql" || stored.engine === "mariadb")
      ? { ...stored, database: home }
      : stored;
  if (!deps.settings.allows(connection.host)) {
    throw new AppError("source_host_not_allowed", connection.host);
  }
  const connect = {
    allowPlaintext: connectionAllowsPlaintext(deps.settings, connection),
  };
  switch (connection.engine) {
    case "postgres":
      return introspectPostgres(connection, connect, scope);
    case "mysql":
    case "mariadb":
      return introspectMysql(connection, connect, scope);
    case "sqlserver":
      return introspectSqlServer(connection, connect, scope);
    case "oracle":
      return introspectOracle(connection, connect, scope);
  }
}

/** A source's tables, up to what one list keeps. */
export async function sourceTables(
  deps: SourceDeps,
  id: string,
  home?: string,
): Promise<SourceTable[]> {
  return (await listSourceTables(deps, id, { home })).tables;
}

/** Names one statement asks for: SQL Server takes 2,100 parameters. */
const NAMES_PER_LOOK = 400;

/**
 * The tables named, as the account sees them now, whatever a list would
 * have kept. A table it cannot read, or that is gone, is simply not there.
 */
export async function namedSourceTables(
  deps: SourceDeps,
  id: string,
  names: readonly TableName[],
  home?: string,
): Promise<SourceTable[]> {
  const distinct = [
    ...new Map(
      names.map((item) => [`${item.schema}\0${item.name}`, item]),
    ).values(),
  ];
  const found: SourceTable[] = [];
  for (let at = 0; at < distinct.length; at += NAMES_PER_LOOK) {
    const only = distinct.slice(at, at + NAMES_PER_LOOK);
    const { tables } = await listSourceTables(deps, id, {
      home,
      scope: { only },
    });
    found.push(...exactly(tables, only));
  }
  return found;
}

type Exposure = {
  baseId: string;
  tableId: string;
  /** The writes an administrator enabled there (ADR 0006). */
  writes: { update: boolean; insert: boolean; delete: boolean };
  /** Why its rows go by no key, while something is kept under one (ADR 0312). */
  keyHeld: ReturnType<typeof keyHeldOf>;
  /** How changes made elsewhere are watched (ADR 0031), if they are. */
  watch: {
    method: "column" | "change_tracking";
    column: string | null;
    intervalSeconds: number;
    checkedAt: Date | null;
    changedAt: Date | null;
    changes: number;
    errorCode: string | null;
  } | null;
  /** Read from a copy refreshed every `intervalMinutes` (ADR 0034). */
  sync: {
    intervalMinutes: number;
    syncedAt: Date | null;
    rows: number | null;
    durationMs: number | null;
    changes: number;
    errorCode: string | null;
    syncMode: "full" | "incremental";
    changeColumn: string | null;
    lastFullAt: Date | null;
    fullEvery: number;
  } | null;
};

/** Where each table of a source shows, by `schema.name`. */
export async function exposedIn(
  db: Database,
  sourceId: string,
): Promise<Map<string, Exposure[]>> {
  const rows = await db
    .selectFrom("dataTables as t")
    .leftJoin("externalWatches as w", "w.tableId", "t.id")
    .leftJoin("externalSyncs as y", "y.tableId", "t.id")
    .select([
      "t.id",
      "t.baseId",
      "t.externalSchema",
      "t.externalName",
      "t.externalUpdate",
      "t.externalInsert",
      "t.externalDelete",
      "t.externalFormerKey",
      "t.externalKeyHeld",
      "w.method",
      "w.columnName",
      "w.intervalSeconds",
      "w.checkedAt",
      "w.changedAt",
      "w.changes",
      "w.errorCode",
      "y.intervalMinutes as syncInterval",
      "y.syncedAt",
      "y.rowCount",
      "y.durationMs",
      "y.changes as syncChanges",
      "y.errorCode as syncError",
      "y.syncMode",
      "y.changeColumn",
      "y.lastFullAt",
      "y.fullEvery",
    ])
    .where("t.sourceId", "=", sourceId)
    .where("t.deletedAt", "is", null)
    .execute();
  const found = new Map<string, Exposure[]>();
  for (const row of rows) {
    const key = `${row.externalSchema ?? ""}.${row.externalName ?? ""}`;
    found.set(key, [
      ...(found.get(key) ?? []),
      {
        baseId: row.baseId,
        tableId: row.id,
        writes: {
          update: row.externalUpdate,
          insert: row.externalInsert,
          delete: row.externalDelete,
        },
        keyHeld: keyHeldOf(row),
        // How changes made elsewhere are told, and what the last check found.
        watch: row.method
          ? {
              method: row.method,
              column: row.columnName,
              intervalSeconds: row.intervalSeconds ?? 30,
              checkedAt: row.checkedAt,
              changedAt: row.changedAt,
              changes: row.changes ?? 0,
              errorCode: row.errorCode,
            }
          : null,
        // Read from a copy refreshed on a schedule (ADR 0034).
        sync:
          row.syncInterval !== null
            ? {
                intervalMinutes: row.syncInterval,
                syncedAt: row.syncedAt,
                rows: row.rowCount === null ? null : Number(row.rowCount),
                durationMs: row.durationMs,
                changes: row.syncChanges ?? 0,
                errorCode: row.syncError,
                syncMode:
                  row.syncMode === "incremental" ? "incremental" : "full",
                changeColumn: row.changeColumn,
                lastFullAt: row.lastFullAt,
                fullEvery: row.fullEvery ?? 24,
              }
            : null,
      },
    ]);
  }
  return found;
}

/** Connects to a saved source again, and records what it found. */
export async function recheckSource(deps: SourceDeps, id: string) {
  const row = await loadSource(deps.db, id);
  const primary = storedConnection(deps, row);
  const checked = await checkConnection(deps.settings, primary, row.sideSchema);
  const now = new Date();
  let replicaServerVersion: string | null = null;
  if (row.replicaHost && row.replicaPort) {
    const replicaPassword =
      row.replicaPasswordCiphertext && row.replicaPasswordNonce
        ? decryptSecret(
            row.replicaPasswordCiphertext,
            row.replicaPasswordNonce,
            deps.key,
            "source",
          )
        : primary.password;
    const replicaChecked = await checkConnection(deps.settings, {
      engine: primary.engine,
      host: row.replicaHost,
      port: row.replicaPort,
      database: row.replicaDatabase ?? primary.database,
      username: row.replicaUsername ?? primary.username,
      password: replicaPassword,
      tlsCa: primary.tlsCa,
      allowPlaintext: primary.allowPlaintext,
      queryTimeoutMs: primary.queryTimeoutMs,
    });
    replicaServerVersion = replicaChecked.serverVersion;
  }
  // A check changes no setting: it is not a catalog change to audit.
  await deps.db
    .updateTable("sources")
    .set({
      serverVersion: checked.serverVersion,
      checkedAt: now,
      replicaServerVersion,
      replicaCheckedAt: row.replicaHost ? now : null,
    })
    .where("id", "=", id)
    .execute();
  return { ...checked, replicaServerVersion };
}

export async function deleteSource(
  deps: SourceDeps,
  actorId: string,
  id: string,
): Promise<void> {
  let removed: Array<{ id: string }>;
  try {
    removed = await withAudit(
      deps.db,
      { userId: actorId, source: "web" },
      (tx) =>
        tx.deleteFrom("sources").where("id", "=", id).returning("id").execute(),
    );
  } catch (error) {
    // Tables of the source are still exposed, in a base or its trash.
    if (isForeignKeyViolation(error)) {
      throw new AppError("source_in_use", { cause: error });
    }
    throw error;
  }
  if (removed.length === 0) throw new AppError("unknown_source");
}
