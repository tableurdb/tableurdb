/**
 * A connection of the instance (mail, a sign-in provider, a collector) is
 * one row, saved whole: its secret goes only with the address it was typed
 * for. Saving one asks the other end first, which takes seconds, so it is
 * written only where it is still as it was read (ADR 0311).
 */
import type { Database, Tx } from "@tableurdb/db";
import { sql } from "kysely";
import { assertAsRead } from "../data/over-others.js";

type Connection =
  | "instanceSmtp"
  | "instanceOidc"
  | "instanceSaml"
  | "instanceGithub"
  | "instanceSyslog"
  | "instanceSiem";

export function writeConnection<T>(
  db: Database,
  table: Connection,
  read: { updatedAt: Date } | null | undefined,
  write: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(async (tx) => {
    // The first of them has no row to hold.
    await sql`select pg_advisory_xact_lock(hashtext(${table}))`.execute(tx);
    const now = await tx
      .selectFrom(table)
      .select("updatedAt")
      .where("id", "=", true)
      .forUpdate()
      .executeTakeFirst();
    assertAsRead(now, read);
    return write(tx);
  });
}
