import {
  createDb,
  DatabaseFromBefore,
  DatabaseNewer,
  DatabaseUnreachable,
  grantRuntimeRole,
  MigrationFailed,
  migrateDb,
  migrationNames,
} from "@tableurdb/db";
import { sql } from "kysely";
import pg from "pg";
import { randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "./auth/crypto.js";
import { keyRing } from "./auth/key-ring.js";
import {
  assertPrepared,
  assertSessionConnection,
  DatabaseNotPrepared,
  markServed,
  PooledConnection,
  signsInAsOwner,
} from "./database-start.js";
import type { Env } from "./env.js";
import { notifyMigrationFailure } from "./notify/migrate.js";
import { migrateQueue } from "./queue/worker.js";
import { createTestDatabase } from "./test-database.js";

describe("what a process checks of its database at the start", () => {
  let application: pg.Pool;
  let owner: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let ownerUrl = "";
  let applicationUrl = "";

  beforeAll(async () => {
    const created = await createTestDatabase("database_start");
    application = created.pool;
    owner = created.owner.pool;
    ownerUrl = created.owner.url;
    applicationUrl = created.url;
    close = created.close;
  });

  afterAll(async () => {
    await close?.();
  });

  it("tells the owner from the role that owns nothing", async () => {
    expect(await signsInAsOwner(owner)).toBe(true);
    expect(await signsInAsOwner(application)).toBe(false);
  });

  it("writes down once, as the application's role, that it serves", async () => {
    const { db, close: end } = createDb(applicationUrl, { max: 1 });
    try {
      await markServed(db, new Date("2026-12-31T08:00:00Z"));
      await markServed(db, new Date("2027-01-01T08:00:00Z"));
      const { rows } = await owner.query<{ value: string }>(
        "select value from instance_settings where key = 'servedSince'",
      );
      expect(rows).toEqual([{ value: "2026-12-31T08:00:00.000Z" }]);
    } finally {
      await end();
    }
    // The restore asks for that row, and takes it out of what it restores.
    const restore = await readFile(
      fileURLToPath(
        new URL("../../../scripts/restore-switch.sh", import.meta.url),
      ),
      "utf8",
    );
    expect(
      restore.match(/instance_settings WHERE key = 'servedSince'/g),
    ).toHaveLength(2);
  });

  it("takes connections that keep their session", async () => {
    await expect(assertSessionConnection(application)).resolves.toBeUndefined();
    // The connection that listened goes back to the pool listening to nothing.
    const { rows } = await application.query<{ channels: string }>(
      "select count(*) as channels from pg_listening_channels()",
    );
    expect(rows[0]?.channels).toBe("0");
  });

  it("refuses connections where what one sends does not reach another", async () => {
    // Behind a pooler that lends a server for each transaction, the sender
    // is lent a session the listener is not on: as here, where it is lent
    // one of another database, whose notices never reach this one.
    const elsewhere = new URL(ownerUrl);
    elsewhere.pathname = "/postgres";
    const other = new pg.Pool({
      connectionString: elsewhere.toString(),
      max: 1,
    });
    let lent = 0;
    const pooler = {
      connect: () =>
        (lent += 1) === 1 ? application.connect() : other.connect(),
    };
    try {
      await expect(assertSessionConnection(pooler, 500)).rejects.toThrow(
        PooledConnection,
      );
    } finally {
      await other.end();
    }
  });

  it("takes a database at this version", async () => {
    await expect(assertPrepared(application)).resolves.toBeUndefined();
  });

  it("gives the pool no connection whose limits the migrations lifted", async () => {
    const { pool, close: end } = createDb(ownerUrl, { max: 1 });
    try {
      const limits = async () =>
        (
          await pool.query<{ limits: string }>(
            "select concat_ws(' ', current_setting('statement_timeout'), current_setting('lock_timeout')) as limits",
          )
        ).rows[0]?.limits;
      expect(await limits()).toBe("1min 15s");
      await migrateDb(pool);
      expect(await limits()).toBe("1min 15s");
    } finally {
      await end();
    }
  });

  it("refuses one a migration behind, and says what to run", async () => {
    const { rows } = await owner.query<{ name: string; checksum: string }>(
      "delete from schema_migrations where name = (select max(name) from schema_migrations) returning name, checksum",
    );
    try {
      await expect(assertPrepared(application)).rejects.toThrow(
        DatabaseNotPrepared,
      );
      await expect(assertPrepared(application)).rejects.toThrow(
        /tableurdb database prepare/,
      );
    } finally {
      await owner.query(
        "insert into schema_migrations (name, checksum) values ($1, $2)",
        [rows[0]?.name, rows[0]?.checksum],
      );
    }
  });

  it("says the same to a role that `prepare` has given nothing yet", async () => {
    const { rows } = await application.query<{ me: string }>(
      "select quote_ident(current_user) as me",
    );
    const me = rows[0]?.me ?? "";
    await owner.query(`revoke select on schema_migrations from ${me}`);
    try {
      await expect(assertPrepared(application)).rejects.toThrow(
        DatabaseNotPrepared,
      );
    } finally {
      await owner.query(`grant select on schema_migrations to ${me}`);
    }
    await expect(assertPrepared(application)).resolves.toBeUndefined();
  });

  it("says the same on an empty database where the role may make nothing", async () => {
    const empty = new URL(applicationUrl);
    empty.pathname = "/postgres";
    const pool = new pg.Pool({ connectionString: empty.toString(), max: 1 });
    const { db, close: leave } = createDb(empty.toString());
    const logged: string[] = [];
    const said = vi.spyOn(console, "error").mockReturnValue();
    try {
      expect(await signsInAsOwner(pool)).toBe(false);
      await expect(assertPrepared(pool)).rejects.toThrow(DatabaseNotPrepared);
      // No channel is kept there: the failure is told, and nothing thrown
      // in its place.
      await expect(
        notifyMigrationFailure(db, new Error("refused"), {
          key: keyRing(randomBytes(32)),
          log: (_error, message) => logged.push(message),
          env: {} as Env,
        }),
      ).resolves.toBeUndefined();
      expect(said).toHaveBeenCalledWith(
        "database migration failed",
        expect.anything(),
      );
      expect(logged).toContain("the channels could not be told");
    } finally {
      said.mockRestore();
      await pool.end();
      await leave();
    }
  });

  // What tells the failure reads the tables as the migrations before left
  // them: one that failed may come before the column a later one adds.
  it("tells the channels at once, whichever migration failed", async () => {
    const name = `told_${randomBytes(6).toString("hex")}`;
    await owner.query(`create database "${name}"`);
    const own = new URL(ownerUrl);
    own.pathname = `/${name}`;
    const { db, pool, close: leave } = createDb(own.toString());
    const applied = await mkdtemp(join(tmpdir(), "tableurdb-migrations-"));
    const shipped = fileURLToPath(
      new URL("../../../packages/db/migrations", import.meta.url),
    );
    const key = keyRing(randomBytes(32));
    const said = vi.spyOn(console, "error").mockReturnValue();
    const logged: unknown[] = [];
    const told: string[] = [];
    try {
      const names = await migrationNames();
      for (const [at, migration] of names.entries()) {
        if (at === 1) {
          const quiet = () => undefined;
          await migrateQueue(own.toString(), {
            error: quiet,
            warn: quiet,
            info: quiet,
            debug: quiet,
          });
          const secrets = encryptSecret(
            JSON.stringify({ secret: "a-long-enough-secret" }),
            key,
            "notify",
          );
          await db
            .insertInto("instanceIntegrations")
            .values({
              provider: "webhook",
              name: "Starts",
              config: JSON.stringify({
                url: "https://hooks.example.org/start",
              }),
              events: JSON.stringify(["migration.failed"]),
              secretsCiphertext: secrets.ciphertext,
              secretsNonce: secrets.nonce,
            })
            .execute();
        }
        if (at > 0) {
          // A channel is told so much in a while: each failure is its first.
          await db.deleteFrom("deliveries").execute();
          await db
            .updateTable("instanceIntegrations")
            .set({ rateSent: 0 })
            .execute();
          await notifyMigrationFailure(
            db,
            new MigrationFailed(migration, [], new Error("refused")),
            {
              key,
              env: { PUBLIC_URL: "https://grid.example.org" } as Env,
              log: (error) => logged.push([migration, error]),
              send: ({ body }) => {
                const event = JSON.parse(body ?? "{}") as {
                  fields: { migration: string };
                };
                told.push(event.fields.migration);
                return Promise.resolve({ status: 204, body: "" });
              },
            },
          );
        }
        const file = `${migration}.sql`;
        await copyFile(join(shipped, file), join(applied, file));
        await migrateDb(pool, applied);
      }
      expect(logged).toEqual([]);
      expect(told).toEqual(names.slice(1));
    } finally {
      said.mockRestore();
      await leave();
      await owner.query(`drop database "${name}"`);
      await rm(applied, { recursive: true });
    }
  });

  // The application's role checks, the owner's migrator refuses: the same.
  const starts = () => [
    () => assertPrepared(application),
    () => migrateDb(owner),
  ];

  it("refuses one a newer version brought further, whoever signs in", async () => {
    await owner.query(
      "insert into schema_migrations (name, checksum) values ('9999_from_a_newer_version', 'x')",
    );
    try {
      for (const start of starts()) {
        await expect(start()).rejects.toThrow(DatabaseNewer);
        await expect(start()).rejects.toThrow(/9999_from_a_newer_version/);
      }
    } finally {
      await owner.query(
        "delete from schema_migrations where name = '9999_from_a_newer_version'",
      );
    }
    await expect(assertPrepared(application)).resolves.toBeUndefined();
  });

  it("refuses one made before 0.32.0, whoever signs in", async () => {
    await owner.query(
      "update schema_migrations set name = '0000_identity_catalog' where name = '0000_schema'",
    );
    try {
      for (const start of starts()) {
        await expect(start()).rejects.toThrow(DatabaseFromBefore);
      }
    } finally {
      await owner.query(
        "update schema_migrations set name = '0000_schema' where name = '0000_identity_catalog'",
      );
    }
    await expect(assertPrepared(application)).resolves.toBeUndefined();
  });

  it("refuses one whose migration changed after it ran, whoever signs in", async () => {
    const { rows } = await owner.query<{ name: string; checksum: string }>(
      "select name, checksum from schema_migrations order by name desc limit 1",
    );
    const [last] = rows;
    await owner.query(
      "update schema_migrations set checksum = 'changed' where name = $1",
      [last?.name],
    );
    try {
      for (const start of starts()) {
        await expect(start()).rejects.toThrow(/changed after it was applied/);
      }
    } finally {
      await owner.query(
        "update schema_migrations set checksum = $2 where name = $1",
        [last?.name, last?.checksum],
      );
    }
    await expect(assertPrepared(application)).resolves.toBeUndefined();
  });

  it("gives no application rights to a role that owns the tables", async () => {
    const { rows } = await owner.query<{ me: string }>(
      "select current_user as me",
    );
    await expect(grantRuntimeRole(owner, rows[0]?.me ?? "")).rejects.toThrow(
      /owns the tables/,
    );
  });

  it("tells a connection the server refused from a statement it refused", async () => {
    const wrong = new URL(applicationUrl);
    wrong.password = "not-the-password";
    const refused = createDb(wrong.toString());
    const reached = createDb(applicationUrl);
    try {
      const signIn: unknown = await sql`select 1`.execute(refused.db).then(
        () => null,
        (error: unknown) => error,
      );
      expect(signIn).toBeInstanceOf(DatabaseUnreachable);
      const statement: unknown = await sql`select * from no_such_table`
        .execute(reached.db)
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(statement).toMatchObject({ code: "42P01" });
      expect(statement).not.toBeInstanceOf(DatabaseUnreachable);
    } finally {
      await refused.close();
      await reached.close();
    }
  });
});
