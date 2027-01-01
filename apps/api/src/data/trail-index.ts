/**
 * The indexes the trails' copy is read by (ADRs 0120, 0121, 0174), and the
 * sign-in trail's collectors (ADR 0175). A short trail got them from its
 * migration. A long one gets it here, beside the writes: a
 * migration runs in a transaction, where an index cannot be built that way,
 * and built otherwise it would hold every write until it ends.
 */
import { connectSession, type Database, KEEP_ALIVE } from "@tableurdb/db";
import pg from "pg";
import { SIGN_IN_INDEXES } from "../integrations/sign-in-feed.js";
import { indexesValid, TRAIL_INDEXES } from "../integrations/trail-shipping.js";

/** Every index a trail is read by, in the order its writes came. */
const INDEXES = { ...TRAIL_INDEXES, ...SIGN_IN_INDEXES };

/** Whether every index a trail is read by exists and can be used. */
export function trailsIndexed(db: Database): Promise<boolean> {
  return indexesValid(db, Object.keys(INDEXES));
}

const LOCK = "tableurdb.trail_index";
/** Opening the connection this work has to itself. */
const CONNECT_MS = 30_000;
/** The index of a very long trail, waits for running writes included. */
const BUILD_MS = 4 * 60 * 60 * 1000;

type Log = {
  info: (fields: object, message: string) => void;
  error: (fields: object, message: string) => void;
};

/**
 * Builds the index when it is missing or was left unusable by a build that
 * stopped, on a connection of its own. Several instances starting together
 * leave the work to the first.
 */
export async function buildTrailIndex(
  db: Database,
  connectionString: string,
  log: Log,
): Promise<void> {
  if (await trailsIndexed(db)) return;
  const client = new pg.Client({
    connectionString,
    application_name: "tableurdb-trail-index",
    connectionTimeoutMillis: CONNECT_MS,
    // A build says nothing until it ends: the system checks meanwhile
    // that its server is still there.
    ...KEEP_ALIVE,
  });
  client.on("error", (error: Error) => {
    log.error({ err: error }, "trail index connection failed");
  });
  await connectSession(client, { statementMs: BUILD_MS });
  try {
    const { rows } = await client.query<{ got: boolean }>(
      "select pg_try_advisory_lock(hashtext($1)) as got",
      [LOCK],
    );
    if (!rows[0]?.got) return;
    const valid = await client.query<{ name: string }>(
      `select c.relname as name from pg_index i
         join pg_class c on c.oid = i.indexrelid
        where c.relname = any($1::text[]) and i.indisvalid`,
      [Object.keys(INDEXES)],
    );
    for (const [name, { table, columns }] of Object.entries(INDEXES)) {
      if (valid.rows.some((row) => row.name === name)) continue;
      // One left unusable by a build that stopped is built again.
      await client.query(`drop index concurrently if exists "${name}"`);
      await client.query(
        `create index concurrently "${name}" on "${table}" ${columns}`,
      );
      log.info({ index: name }, "trail index built");
    }
  } finally {
    await client.end();
  }
}
