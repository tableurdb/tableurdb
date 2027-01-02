import { type Database, DatabaseUnreachable } from "@tableurdb/db";
import { sql } from "kysely";

/**
 * Does `work` while one session of the database holds the lock named `key`,
 * and answers what it did; nothing, at once, where another holds it. The lock
 * keeps a connection of the pool for as long as the work lasts, which `work`
 * is given, and goes with it when the process stops, or when the database
 * ends that session: what the work did by then is answered all the same.
 */
export async function whileHeld<Result>(
  db: Database,
  key: string,
  work: (conn: Database) => Promise<Result>,
): Promise<{ result: Result } | undefined> {
  return db.connection().execute(async (conn) => {
    const { rows } = await sql<{ locked: boolean }>`
      select pg_try_advisory_lock(hashtext(${key})) as "locked"
    `.execute(conn);
    if (!rows[0]?.locked) return undefined;
    try {
      return { result: await work(conn) };
    } finally {
      await sql`select pg_advisory_unlock(hashtext(${key}))`
        .execute(conn)
        .catch((error: unknown) => {
          // The lock went with the session.
          if (!(error instanceof DatabaseUnreachable)) throw error;
        });
    }
  });
}
