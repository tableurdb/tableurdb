import type pg from "pg";

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * What the backup service may do besides reading every table (ADR 0251).
 * On a machine without a container the socket names one account, so the
 * same role talks to the instance and dumps: it writes the service's own
 * rows, and the queue, for the job that says a backup ended. A stack does
 * not ask for it: its service signs in as the application.
 * Run by the owner at each start, after the migrations: a restored dump
 * carries no rights. Left alone when the role is not there.
 */
export async function grantBackupServiceRole(
  client: Pick<pg.PoolClient, "query">,
  role: string,
): Promise<void> {
  if (!ROLE_NAME.test(role)) throw new Error("invalid role name");
  const found = await client.query<{ there: boolean }>(
    "select exists (select from pg_roles where rolname = $1) as there",
    [role],
  );
  if (!found.rows[0]?.there) return;
  const who = `"${role}"`;
  const statements = [
    `grant usage on schema public to ${who}`,
    `grant select on instance_settings to ${who}`,
    `grant select, insert, update on backup_service, backup_runs to ${who}`,
    `grant usage on schema graphile_worker to ${who}`,
    `grant all on all tables in schema graphile_worker to ${who}`,
    `grant all on all sequences in schema graphile_worker to ${who}`,
    `grant execute on all functions in schema graphile_worker to ${who}`,
  ];
  // The queue's tables have row security on: the role passes it, as it must
  // to dump them. A policy would name the role in every dump, and stop its
  // restore where the role is not there.
  for (const statement of statements) await client.query(statement);
}
