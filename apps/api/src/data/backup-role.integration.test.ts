/**
 * What the backup service's role may do on a machine without a container
 * (ADR 0251): read the settings it needs, write the service's rows, queue
 * the job that says a backup ended, and change no table of a base.
 */
import { randomBytes } from "node:crypto";
import { grantBackupServiceRole } from "@tableurdb/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { main } from "../cli-commands.js";
import { createTestDatabase, RUNTIME_ROLE } from "../test-database.js";

const ROLE = `backup_${randomBytes(6).toString("hex")}`;

describe("the role the backup service signs in as", () => {
  let close: () => Promise<void>;
  let owner: pg.Pool;
  let url: string;
  let backup: pg.Client;

  beforeAll(async () => {
    const created = await createTestDatabase("backup_role");
    close = created.close;
    owner = created.owner.pool;
    url = created.owner.url;
    await owner.query(
      `create role ${ROLE} login inherit bypassrls password '${ROLE}'`,
    );
    await owner.query(`grant pg_read_all_data to ${ROLE}`);
    await grantBackupServiceRole(owner, ROLE);
    await grantBackupServiceRole(owner, ROLE);
    const address = new URL(url);
    address.username = ROLE;
    address.password = ROLE;
    backup = new pg.Client({ connectionString: address.toString() });
    await backup.connect();
  }, 120_000);

  afterAll(async () => {
    await backup.end();
    await owner.query(`revoke pg_read_all_data from ${ROLE}`);
    await owner.query(`drop owned by ${ROLE}`);
    await owner.query(`drop role if exists ${ROLE}`);
    await close();
  });

  it("reads the schedule and writes what the service and Administration say", async () => {
    await expect(
      backup.query("select key from instance_settings"),
    ).resolves.toBeTruthy();
    await backup.query(
      "update backup_service set seen_at = now(), running_since = null",
    );
    await backup.query(
      `insert into backup_runs (name, started_at, origin, succeeded, encrypted)
       values ('tableurdb-test', now(), 'person', true, false)`,
    );
    await backup.query(
      "select graphile_worker.add_job(identifier => 'backup_ended', payload => '{}'::json)",
    );
  });

  it("changes no table of a base, and does not own the store", async () => {
    await expect(
      backup.query("update users set display_name = display_name"),
    ).rejects.toThrow(/permission denied/);
    await expect(backup.query("delete from backup_runs")).rejects.toThrow(
      /permission denied/,
    );
    const { rows } = await backup.query<{ owns: boolean }>(
      "select tableurdb_role_owns_store(current_user) as owns",
    );
    expect(rows[0]?.owns).toBe(false);
  });

  it("leaves no trace of itself in a dump, which another stack restores", async () => {
    // A right is left out of a restore; a policy is not, and names its role.
    const { rows } = await owner.query<{ named: string }>(
      `select p.polname as named from pg_policy p
        where to_regrole($1)::oid = any(p.polroles)`,
      [ROLE],
    );
    expect(rows).toEqual([]);
  });

  it("is given its writes by `database prepare` when it is named, and only then", async () => {
    // The dump role of a stack, whose service signs in as the application:
    // it reads everything and changes nothing (ADR 0160).
    const dumps = "tableurdb_backup";
    await owner.query(`create role ${dumps}`);
    const writes = async () => {
      const { rows } = await owner.query<{ writes: boolean }>(
        `select has_table_privilege($1, 'backup_runs', 'insert')
             or has_table_privilege($1, 'graphile_worker._private_jobs', 'insert') as writes`,
        [dumps],
      );
      return rows[0]?.writes;
    };
    vi.stubEnv("DATABASE_URL", url);
    const said = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const prepare = ["database", "prepare", "--role", RUNTIME_ROLE];
      expect(await main(prepare)).toBe(0);
      expect(await writes()).toBe(false);
      expect(await main([...prepare, "--backup-role", dumps])).toBe(0);
      expect(await writes()).toBe(true);
    } finally {
      said.mockRestore();
      vi.unstubAllEnvs();
      await owner.query(`drop owned by ${dumps}`);
      await owner.query(`drop role ${dumps}`);
    }
  });

  it("is given its writes by every machine that prepares the database at once", async () => {
    vi.stubEnv("DATABASE_URL", url);
    const said = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const prepare = [
      ...["database", "prepare"],
      ...["--role", RUNTIME_ROLE, "--backup-role", ROLE],
    ];
    try {
      for (let round = 0; round < 3; round += 1) {
        // As on a database just restored, whose policies are to be made.
        await owner.query(
          `do $$ declare t text; begin
             for t in select c.relname from pg_policy p join pg_class c on c.oid = p.polrelid
                       where p.polname = 'tableurdb_runtime' loop
               execute format('drop policy tableurdb_runtime on graphile_worker.%I', t);
             end loop; end $$`,
        );
        const ended = await Promise.all(
          Array.from({ length: 3 }, () => main(prepare)),
        );
        expect(ended).toEqual([0, 0, 0]);
      }
    } finally {
      said.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("leaves a database whose dump role is not there", async () => {
    await expect(
      grantBackupServiceRole(owner, "tableurdb_backup_absent"),
    ).resolves.toBeUndefined();
  });
});
