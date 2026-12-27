import type pg from "pg";

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/** The role a native backup service signs in as, and dumps as. */
export const BACKUP_ROLE = "tableurdb_backup";

/**
 * What the backup service may do besides reading every table (ADR 0251).
 * On a machine without a container the socket names one account, so the
 * same role talks to the instance and dumps: it writes the service's own
 * rows and queues the job that says a backup ended, and nothing else.
 * Run by the owner at each start, after the migrations: a restored dump
 * carries no rights. Left alone when the role is not there.
 */
export async function grantBackupServiceRole(
  client: Pick<pg.PoolClient, "query">,
  role: string = BACKUP_ROLE,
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
  for (const statement of statements) await client.query(statement);
  const { rows } = await client.query<{ name: string }>(
    `select c.relname as name from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'graphile_worker' and c.relkind = 'r' and c.relrowsecurity
        and not exists (
          select 1 from pg_policy p
           where p.polrelid = c.oid and p.polname = 'tableurdb_backup'
        )`,
  );
  for (const { name } of rows) {
    await client.query(
      `create policy tableurdb_backup on graphile_worker."${name}" to ${who} using (true) with check (true)`,
    );
  }
}
