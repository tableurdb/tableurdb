import {
  createDb,
  DatabaseFromBefore,
  DatabaseNewer,
  MigrationFailed,
  PostgresTooOld,
  UpgradeRefused,
} from "@tableurdb/db";
import {
  databaseOwnerIsSuperuser,
  databaseRoleIsSuperuser,
  hasAccounts,
} from "./admin.js";
import { promoteListedAdmins } from "./auth/listed-administrators.js";
import { passkeysEligible } from "./auth/relying-party.js";
import { BUILD, describeBuild } from "./build-info.js";
import {
  assertPrepared,
  assertSessionConnection,
  DatabaseNotPrepared,
  markServed,
  migrateStore,
  NoDatabaseConnection,
  PooledConnection,
  signsInAsOwner,
} from "./database-start.js";
import {
  authorityNotRead,
  databasePasswordHint,
  isLoopback,
  readEnv,
  SettingRefused,
} from "./env.js";
import { createFileStore } from "./files/index.js";
import { removeLeftFolders } from "./files/local-folder.js";
import { loggedError, loggedFields } from "./logged-error.js";
import { processLog } from "./process-log.js";
import { metricsBearer } from "./notify/metrics-token.js";
import { PgBus } from "./realtime/bus.js";
import { createApp } from "./server.js";
import {
  databaseFullCounted,
  databaseUnreachableCounted,
  storageUnavailableCounted,
  registerDatabaseReachableGauge,
  registerDatabaseSizeGauge,
  registerPoolGauge,
  registerQueueGauge,
  watchQueries,
} from "./observability.js";
import { registerSourceLoadWriter } from "./source-load.js";
import {
  applyTracing,
  savedTracing,
  stopCurrentTracing,
} from "./notify/tracing.js";
import { buildFileIndexes, fileIndexesMissing } from "./data/file-indexes.js";
import {
  buildSortIndexes,
  queueSortIndexes,
  sortIndexesWaiting,
} from "./data/sort-indexes.js";
import { buildTrailIndex, trailsIndexed } from "./data/trail-index.js";
import { useOutboundProxy } from "./outbound/proxy.js";
import { loadTls, TlsKeyUnreadable } from "./tls/authority.js";
import { listeningText } from "./tls/listener.js";

/**
 * A start refused for what its operator can correct: its sentence alone,
 * and a code that says it failed. No stack to read after it, nor what a
 * driver or the system said, which may quote a value.
 */
function refuseStart(sentence: string): never {
  console.error(sentence);
  process.exit(1);
}

console.info(`${describeBuild(BUILD)}: starting`);
const env = (() => {
  try {
    return readEnv();
  } catch (error) {
    if (error instanceof SettingRefused) refuseStart(error.message);
    throw error;
  }
})();
const ignored = authorityNotRead(process.env);
if (ignored) console.warn(ignored);
useOutboundProxy(env.OUTBOUND_PROXY);
// HTTPS only (ADR 0029): the operator's certificate, or one from the
// instance's own authority, made at the first start. First of all: a key
// that opens nothing stops here, before the database is changed under it.
const tls = await loadTls(env, (message) => {
  console.warn(message);
}).catch((error: unknown) => {
  if (error instanceof TlsKeyUnreadable || error instanceof SettingRefused) {
    refuseStart(error.message);
  }
  throw error;
});
const { db, pool, close } = createDb(env.DATABASE_URL, {
  max: env.DATABASE_POOL_MAX,
  onError: (error) => {
    console.error("database connection failed", loggedError(error));
    processLog.rememberFailure("database connection failed", error);
  },
  onUnreachable: databaseUnreachableCounted,
  onFull: databaseFullCounted,
});
// Row writes queue their events in graphile-worker: its schema comes with
// the migrations. A role of its own finds them done (ADR 0119).
let ownsTables: boolean;
try {
  await assertSessionConnection(pool);
  ownsTables = await signsInAsOwner(pool);
  if (ownsTables) {
    await migrateStore(pool, env.DATABASE_URL, {
      error: (meta, message) => console.error(message, loggedFields(meta)),
      warn: (meta, message) => console.warn(message, loggedFields(meta)),
      info: () => undefined,
      debug: () => undefined,
    });
  } else {
    await assertPrepared(pool);
  }
} catch (error) {
  // Nothing was asked of this server: there is nothing to tell it either.
  if (
    error instanceof PostgresTooOld ||
    error instanceof DatabaseFromBefore ||
    error instanceof DatabaseNewer ||
    error instanceof DatabaseNotPrepared ||
    error instanceof PooledConnection
  ) {
    refuseStart(error.message);
  }
  // Not even a connection: the server cannot be told either, and asking
  // it would end on a stack of its own.
  if (error instanceof NoDatabaseConnection) {
    refuseStart(
      databasePasswordHint(process.env, error.cause) ?? error.message,
    );
  }
  const { notifyMigrationFailure } = await import("./notify/migrate.js");
  await notifyMigrationFailure(db, error, {
    key: env.AUTH_ENCRYPTION_KEY,
    log: (failure, message) => console.error(message, loggedError(failure)),
    env,
  });
  // A refusal, or a migration named, has just said what to do: no stack
  // to read after it, nor what PostgreSQL said, which may quote a value.
  if (error instanceof UpgradeRefused || error instanceof MigrationFailed) {
    process.exit(1);
  }
  throw error;
}
const listedAdmins = await promoteListedAdmins(db, env.ADMIN_EMAILS);
if (listedAdmins.listed > 0) {
  console.info(
    `ADMIN_EMAILS lists ${String(listedAdmins.listed)} addresses: ${String(listedAdmins.promoted)} accounts made administrators now, the others when they sign up.`,
  );
}
// An earlier stack's role still works: told, and left to the operator.
if (await databaseRoleIsSuperuser(db)) {
  console.warn(
    "TableurDB signs in to PostgreSQL as a superuser. It works, but a fault in the application would then reach the whole server: docs/operations.md, A stack made before the role was limited.",
  );
} else if (await databaseOwnerIsSuperuser(db)) {
  console.warn(
    "The role that owns TableurDB's tables in PostgreSQL is a superuser, as a volume made before the role was limited keeps it. It works, but a fault in a function it owns would then reach the whole server: docs/operations.md, A stack made before the role was limited.",
  );
} else if (ownsTables) {
  console.warn(
    "TableurDB signs in to PostgreSQL as the role that owns its tables. It works, but that account could rewrite the change trail and signed rows. The operations guide says how to give the application a role of its own.",
  );
}
// A folder that cannot be written stops the start: better than failing
// on the first upload. A remote S3 service may come up later.
const files = createFileStore(env, {
  onUnavailable: storageUnavailableCounted,
});
if (files.driver === "disk") {
  await files.check().catch((error: unknown) => {
    const { code } = loggedError(error);
    refuseStart(
      `The folder STORAGE_PATH names cannot be written${code ? ` (${code})` : ""}: give the account TableurDB runs as the right to write there, or room, or name another folder.`,
    );
  });
}

// Realtime goes through PostgreSQL: the required stack is PostgreSQL and
// TableurDB (ADR 0009).
const bus = new PgBus(pool, env.DATABASE_URL, (error, message) => {
  console.error(message, loggedError(error));
  processLog.rememberFailure(message, error);
});
await bus.start();

// Spans go to the operator's collector, when one is named (ADR 0018, 0092).
const savedTraces = env.OTEL_EXPORTER_OTLP_ENDPOINT
  ? undefined
  : await savedTracing(db, env.AUTH_ENCRYPTION_KEY).catch(() => undefined);
await applyTracing({
  endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT ?? savedTraces?.endpoint,
  headers: env.OTEL_EXPORTER_OTLP_HEADERS ?? savedTraces?.headers,
  lookup: savedTraces?.lookup,
  serviceName: env.OTEL_SERVICE_NAME,
  version: BUILD.version,
});
registerQueueGauge(db);
registerPoolGauge(pool);
registerSourceLoadWriter(db);
registerDatabaseSizeGauge(db);
registerDatabaseReachableGauge(db);
// Read while the database answers: a first scrape during an outage still
// has the saved token to check.
await metricsBearer(db, env);
watchQueries(pool);
const app = await createApp({ env, db, files, bus, tls });
// A process that died part way removed none of its working folders.
await removeLeftFolders().catch((error: unknown) => {
  app.log.warn({ err: error }, "could not remove left working folders");
});
if (tls.authority) {
  app.log.info(
    {
      fingerprint: tls.authority.fingerprint,
      names: tls.authority.names,
      download: `${env.PUBLIC_URL}/tls/authority.crt`,
    },
    "TLS: the instance's own authority signs the certificate. Install it once on each workstation, after checking its SHA-256 fingerprint, and browsers trust TableurDB without a warning.",
  );
}
if (
  new URL(env.PUBLIC_URL).protocol === "http:" &&
  isLoopback(new URL(env.PUBLIC_URL).hostname)
) {
  app.log.warn(
    "PUBLIC_URL is a plain HTTP address on this machine: the development server's. The API itself serves HTTPS.",
  );
}
if (env.PROXY_ALLOW_PLAINTEXT) {
  app.log.warn(
    { proxies: env.TRUSTED_PROXIES },
    "TABLEURDB_PROXY_ALLOW_PLAINTEXT is on: the proxies named may forward in clear, and whoever reads the network between them and this instance reads passwords and rows. Keep them on this machine or on the stack's own network.",
  );
}
if (!passkeysEligible(env.PUBLIC_URL)) {
  app.log.warn(
    {
      publicUrl: env.PUBLIC_URL,
    },
    "PUBLIC_URL is an IP address: HTTPS and TOTP work; passkeys need a DNS hostname (or localhost) in PUBLIC_URL that people open. Put the IP in TLS_NAMES if it must stay on the certificate (ADR 0029).",
  );
}
if (!(await hasAccounts(db))) {
  // The command prints the token; this line never does.
  app.log.info(
    "No account yet. The first one administers the instance and takes a token: run `tableurdb install-token` where the instance runs.",
  );
}
if (files.driver === "s3") {
  await files.check().catch((error: unknown) => {
    app.log.warn({ err: error }, "object storage bucket check failed");
  });
}
await markServed(db, new Date());
await app.listen({
  port: env.PORT,
  host: "0.0.0.0",
  listenTextResolver: listeningText,
});

// Beside the requests, and only once: a build stopped halfway is taken up
// at the next start. It takes the tables' owner: a role of its own says
// what is missing, since a file is still served correctly, only more slowly.
if (ownsTables) {
  void buildFileIndexes(db, env.DATABASE_URL, app.log).catch(
    (error: unknown) => {
      app.log.error({ err: error }, "file index build failed");
    },
  );
  void buildTrailIndex(db, env.DATABASE_URL, app.log).catch(
    (error: unknown) => {
      app.log.error({ err: error }, "trail index build failed");
    },
  );
  void buildSortIndexes(db, env.DATABASE_URL, app.log).catch(
    (error: unknown) => {
      app.log.error({ err: error }, "sort index build failed");
    },
  );
} else {
  void trailsIndexed(db)
    .then((indexed) => {
      if (indexed) return;
      app.log.warn(
        "a trail lacks the index its copy to the collectors is read by: run `tableurdb database indexes` as the tables' owner (under Compose: docker compose run --rm indexes)",
      );
    })
    .catch((error: unknown) => {
      app.log.error({ err: error }, "trail index check failed");
    });
  void fileIndexesMissing(db)
    .then((missing) => {
      if (missing === 0) return;
      app.log.warn(
        { missing },
        "file fields lack their index: run `tableurdb database indexes` as the tables' owner (under Compose: docker compose run --rm indexes)",
      );
    })
    .catch((error: unknown) => {
      app.log.error({ err: error }, "file index check failed");
    });
  // Those an upgrade dropped or left to make, on tables small enough: now
  // rather than at the task's next hour.
  void queueSortIndexes(db).catch((error: unknown) => {
    app.log.error({ err: error }, "sort indexes not asked for");
  });
  void sortIndexesWaiting(db)
    .then((waiting) => {
      if (waiting === 0) return;
      app.log.warn(
        { waiting },
        "views of large tables are sorted without the index they are read by: run `tableurdb database indexes` as the tables' owner (under Compose: docker compose run --rm indexes)",
      );
    })
    .catch((error: unknown) => {
      app.log.error({ err: error }, "sort index check failed");
    });
}

let shuttingDown = false;
const shutdown = async (reason: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ reason }, "shutting down");
  // A close that never ends (a request held open, a database that does
  // not answer) must not keep the process: the supervisor starts another.
  const force = setTimeout(() => {
    app.log.error("shutdown timed out; exiting");
    process.exit(1);
  }, 20_000);
  force.unref();
  try {
    await app.close();
    await stopCurrentTracing();
    await bus.close();
    await close();
  } finally {
    clearTimeout(force);
  }
};

process.on("SIGINT", () => {
  void shutdown("SIGINT").finally(() => process.exit(0));
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM").finally(() => process.exit(0));
});
process.on("unhandledRejection", (error) => {
  app.log.error({ err: error }, "unhandled rejection");
  void shutdown("unhandledRejection").finally(() => process.exit(1));
});
process.on("uncaughtException", (error) => {
  app.log.error({ err: error }, "uncaught exception");
  void shutdown("uncaughtException").finally(() => process.exit(1));
});
