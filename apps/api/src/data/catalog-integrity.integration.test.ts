/**
 * Catalog rules that live in the database: one role on an object, an
 * address that ignores case, a file and a folder that outlive the
 * account that touched them, and the pool's own limits.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  copyFile,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createDb,
  migrateDb,
  MigrationFailed,
  migrationNames,
  UpgradeRefused,
  type Database,
} from "@tableurdb/db";
import { sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { insertBase, isUniqueViolation } from "./schema-ops.js";

const suffix = randomBytes(6).toString("hex");

describe("catalog integrity", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";

  beforeAll(async () => {
    const created = await createTestDatabase("catalog");
    db = created.db;
    close = created.close;
    const person = await db
      .insertInto("users")
      .values({
        email: `owner-${suffix}@example.com`,
        displayName: "Owner",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    owner = person.id;
  });

  afterAll(async () => {
    await close?.();
  });

  it("names the application pool and ends an idle transaction", async () => {
    const found = await sql<{ app: string; idleOk: boolean }>`
      select current_setting('application_name') as app,
        current_setting('idle_in_transaction_session_timeout')::interval
          = interval '60 seconds' as idle_ok
    `.execute(db);
    expect(found.rows[0]).toEqual({ app: "tableurdb-api", idleOk: true });
  });

  it("compiles no statement to machine code, where the server would", async () => {
    const jit = sql<{ jit: string }>`select current_setting('jit') as jit`;
    expect((await jit.execute(db)).rows).toEqual([{ jit: "off" }]);
    // The same server, signed in without the application's settings.
    const plain = new pg.Client({ connectionString: inject("adminUrl") });
    await plain.connect();
    try {
      const { rows } = await plain.query(
        "select current_setting('jit') as jit",
      );
      expect(rows).toEqual([{ jit: "on" }]);
    } finally {
      await plain.end();
    }
  });

  it("refuses a second address that differs only by case", async () => {
    await db
      .insertInto("users")
      .values({
        email: `Ada-${suffix}@example.com`,
        displayName: "Ada",
      })
      .execute();
    await expect(
      db
        .insertInto("users")
        .values({
          email: `ada-${suffix}@example.com`,
          displayName: "Ada again",
        })
        .execute(),
    ).rejects.toSatisfy(isUniqueViolation);
  });

  it("refuses a second role for the same person on the same object", async () => {
    const { id: baseId } = await insertBase(db, owner, { name: "Ledger" });
    await expect(
      db.transaction().execute(async (tx) => {
        await sql`
          select set_config('tableurdb.user_id', ${owner}, true),
            set_config('tableurdb.source', 'web', true)
        `.execute(tx);
        await tx
          .insertInto("attributions")
          .values({
            userId: owner,
            role: "editor",
            scope: "base",
            scopeId: baseId,
          })
          .execute();
      }),
    ).rejects.toSatisfy(isUniqueViolation);
  });

  it("refuses a second role for the same group on the same object", async () => {
    const { id: baseId } = await insertBase(db, owner, { name: "Shared" });
    const group = await withAudit(
      db,
      { userId: owner, source: "web" },
      async (tx) =>
        tx
          .insertInto("groups")
          .values({ displayName: `Crew ${suffix}` })
          .returning("id")
          .executeTakeFirstOrThrow(),
    );
    const binding = {
      groupId: group.id,
      role: "viewer" as const,
      scope: "base" as const,
      scopeId: baseId,
    };
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx.insertInto("attributions").values(binding).execute(),
    );
    await expect(
      withAudit(db, { userId: owner, source: "web" }, (tx) =>
        tx
          .insertInto("attributions")
          .values({ ...binding, role: "editor" })
          .execute(),
      ),
    ).rejects.toSatisfy(isUniqueViolation);
  });

  it("keeps a file and a folder mark when the account goes", async () => {
    const guest = await db
      .insertInto("users")
      .values({
        email: `guest-${suffix}@example.com`,
        displayName: "Guest",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const { id: baseId } = await insertBase(db, owner, { name: "Files" });
    const table = await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("dataTables")
        .values({
          baseId,
          name: "Lines",
          physicalName: `t_${suffix}`,
        })
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
    const key = `files/${suffix}`;
    await db
      .insertInto("attachments")
      .values({
        key,
        tableId: table.id,
        filename: "note.txt",
        mime: "text/plain",
        size: 1,
        createdBy: guest.id,
      })
      .execute();
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("tableFolders")
        .values({
          baseId,
          name: "Kept",
          deletedBy: guest.id,
        })
        .execute(),
    );

    await db.deleteFrom("users").where("id", "=", guest.id).execute();

    const file = await db
      .selectFrom("attachments")
      .select(["key", "createdBy"])
      .where("key", "=", key)
      .executeTakeFirst();
    expect(file).toEqual({ key, createdBy: null });
    const folder = await db
      .selectFrom("tableFolders")
      .select("deletedBy")
      .where("baseId", "=", baseId)
      .where("name", "=", "Kept")
      .executeTakeFirstOrThrow();
    expect(folder.deletedBy).toBeNull();
  });

  it("indexes the trails an erasure rewrites, a webhook's table and one role per subject", async () => {
    const found = await sql<{ name: string }>`
      select indexname as name from pg_indexes
      where schemaname = 'public'
        and indexname in (
          'external_writes_user',
          'external_status_events_user',
          'row_signatures_user',
          'attachments_created_by',
          'webhooks_table_idx',
          'attributions_person',
          'attributions_of_group',
          'users_email_lower',
          'users_email'
        )
    `.execute(db);
    expect(found.rows.map((row) => row.name).sort()).toEqual([
      "attachments_created_by",
      "attributions_of_group",
      "attributions_person",
      "external_status_events_user",
      "external_writes_user",
      "row_signatures_user",
      "users_email",
      "users_email_lower",
      "webhooks_table_idx",
    ]);
  });

  it("draws a sign-up request id as a time-ordered uuid", async () => {
    const row = await db
      .insertInto("signupRequests")
      .values({
        email: `request-${suffix}@example.com`,
        displayName: "Request",
        passwordHash: "hash",
        tokenHash: `token-${suffix}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    expect(row.id[14]).toBe("7");
  });
});

/** A database that holds nothing, not even the record of a migration. */
async function emptyDatabase() {
  const adminUrl = inject("adminUrl");
  const name = `catalog_upgrade_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return createDb(url.toString());
}

/** A folder of migrations written for one test. */
async function migrationsOf(files: Record<string, string>): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "migrations-"));
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(folder, name), text);
  }
  return folder;
}

/** The migrations the database says it ran, in order. */
async function appliedTo(db: Database): Promise<string[]> {
  const applied = await sql<{ name: string }>`
    select name from schema_migrations order by name
  `.execute(db);
  return applied.rows.map((row) => row.name);
}

const MIGRATIONS = fileURLToPath(
  new URL("../../../../packages/db/migrations/", import.meta.url),
);

/** The migration files a version shipped: those before `next`, in order. */
async function filesBefore(next: string): Promise<string[]> {
  const files = await readdir(MIGRATIONS);
  return files.filter((file) => file.endsWith(".sql") && file < next).sort();
}

/**
 * Each released version, with the number of the first migration it did not
 * have, and a digest of those it had. A release adds its line: the next
 * free number, and the digest this test gives.
 */
const RELEASED = [
  [
    "0.32.0",
    "0002",
    "4361d1d9794dc9dcc202e546398ce26684d274a8d50ffd4dcba7e0224e1889b9",
  ],
  [
    "0.33.0",
    "0003",
    "ca47b39f263777aa9b9e7a7f6efbb24c4d7f59f1542177f8ccaec2d4ee29d6ee",
  ],
  [
    "0.34.0",
    "0004",
    "e1177fdd669b5d281aafd218c548186e85fcedd37755a61b67ad12c0312f3997",
  ],
  [
    "0.35.0",
    "0005",
    "806586ebbec72cb2a33c3d298f4ef3811406871c2bb308b22116982db3c5d335",
  ],
  [
    "0.35.1",
    "0006",
    "911f03982741230a85da99a9ad4644a5769518c8a493af1fc96cb69373e48ce4",
  ],
  [
    "0.35.2",
    "0009",
    "04883c008f569666e413a7259a893eef95b0cb8ddb0df2e7cc3bb082e198022c",
  ],
  [
    "0.36.0",
    "0012",
    "32356146b06958dcdda3ed6b5cb0c28fdfbd93312a487f3cc232982506ded56b",
  ],
  [
    "0.37.0",
    "0013",
    "c679a4acc1bf6cb9b07bd4fb5864b348bb22edb29ba687f8f8544b43eaaa8b0d",
  ],
  [
    "0.38.0",
    "0016",
    "efa73cacd429251a423e6a6ebabdd30690173d7152788322a16930c1fea1f36d",
  ],
  [
    "0.39.0",
    "0020",
    "0c74c02cec920a6cfc146e8eb7ec9d32d2e721f53328e292eb64dcf6b9e1beda",
  ],
  [
    "0.40.0",
    "0028",
    "3ac3304df5d5a13456a4c503948f91b2109b6bef64c8e7b6c55c3334b9233b40",
  ],
  [
    "0.41.0",
    "0031",
    "66103cbe2139635db5bf6e6465ed12b2d57df386a29d39c968758edba8837e8b",
  ],
  [
    "0.42.0",
    "0035",
    "241c846929e9daba9c6a738001bdb1d53a4467590af0897648871ad8bca91763",
  ],
  [
    "0.43.0",
    "0048",
    "ee7f29de8a5da7eb62a40b31f88ab7624df7b4842b5dd8a50892044cb59463c7",
  ],
  [
    "0.44.0",
    "0053",
    "77b507913ff104e79bd3ad38ed5bd4d4d7e2aef57d324a52f81f69818a8fa81b",
  ],
] as const;

describe("an upgrade from each released version", () => {
  // Every instance recorded what it ran, and refuses to start on a file
  // that says something else: a change goes in a migration of its own.
  it.each(RELEASED)(
    "leaves the migrations of %s as they were",
    async (_version, next, digest) => {
      const hash = createHash("sha256");
      for (const file of await filesBefore(next)) {
        hash.update(`${file}\0`);
        hash.update(await readFile(join(MIGRATIONS, file)));
        hash.update("\0");
      }
      expect(hash.digest("hex")).toBe(digest);
    },
  );

  // From any release, not only from the last: the migrations since it run
  // on its catalog, and no check refuses it without a reason.
  it.each(RELEASED)(
    "runs the migrations since %s on the catalog it left",
    async (_version, next) => {
      const { db, pool, close } = await emptyDatabase();
      const earlier = await mkdtemp(join(tmpdir(), "migrations-"));
      try {
        for (const file of await filesBefore(next)) {
          await copyFile(join(MIGRATIONS, file), join(earlier, file));
        }
        const known = await migrationNames();
        expect(await migrateDb(pool, earlier)).toEqual(
          known.filter((name) => name < next),
        );
        expect(await migrateDb(pool)).toEqual(
          known.filter((name) => name >= next),
        );
        expect(await appliedTo(db)).toEqual(known);
      } finally {
        await close();
        await rm(earlier, { recursive: true, force: true });
      }
    },
  );
});

// 0033 keeps beside the date of an automation's last run how that run went.
it("an upgrade says how each automation's last run went, and nothing for one that never ran", async () => {
  const { db, pool, close } = await emptyDatabase();
  const earlier = await mkdtemp(join(tmpdir(), "migrations-"));
  try {
    for (const file of await filesBefore("0033")) {
      await copyFile(join(MIGRATIONS, file), join(earlier, file));
    }
    await migrateDb(pool, earlier);
    await db.transaction().execute(async (tx) => {
      // The automations alone, without their table nor the trail.
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`
        insert into automations (table_id, name, trigger, actions)
        select gen_random_uuid(), name, '{}', '[]'
          from unnest(array['Failed since', 'Never ran']) as name
      `.execute(tx);
      await sql`
        insert into automation_runs (automation_id, status, trigger, depth, started_at)
        select a.id, r.status::automation_run_status, 'manual', 0, r.at::timestamptz
          from automations a,
               (values ('success', '2026-12-01'), ('failed', '2026-12-03'),
                       ('skipped', '2026-12-02')) as r (status, at)
         where a.name = 'Failed since'
      `.execute(tx);
    });
    await migrateDb(pool);
    const { rows } = await sql`
      select name, last_run_status as status from automations order by name
    `.execute(db);
    expect(rows).toEqual([
      { name: "Failed since", status: "failed" },
      { name: "Never ran", status: null },
    ]);
  } finally {
    await close();
    await rm(earlier, { recursive: true, force: true });
  }
});

// 0035 names why a webhook was switched off, 0036 the row a run waits on, and
// 0045 leaves its name to a dashboard until it is deleted.
it("an upgrade keeps a webhook switched off, a run that waits and a dashboard as they were", async () => {
  const { db, pool, close } = await emptyDatabase();
  const earlier = await mkdtemp(join(tmpdir(), "migrations-"));
  try {
    for (const file of await filesBefore("0035")) {
      await copyFile(join(MIGRATIONS, file), join(earlier, file));
    }
    await migrateDb(pool, earlier);
    await db.transaction().execute(async (tx) => {
      // These lines alone, without what they belong to nor the trail.
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`
        insert into webhooks (table_id, kind, target, secret_ciphertext, secret_nonce,
                              events, name, active, failure_count, disabled_reason)
        select gen_random_uuid(), 'http', 'https://hooks.example.org', '', '', '["insert"]',
               w.name, w.active, w.failures, w.reason
          from (values ('Off', false, 10, 'Ten calls failed in a row'),
                       ('On', true, 3, null)) as w (name, active, failures, reason)
      `.execute(tx);
      await sql`
        with run as (
          insert into automation_runs (automation_id, row_id, status, trigger)
          values (gen_random_uuid(), '42', 'waiting', 'manual')
          returning id, automation_id
        )
        insert into automation_waits (run_id, automation_id, step_id, resume_at,
                                      context_ciphertext, context_nonce)
        select id, automation_id, gen_random_uuid(), now() + interval '3 days', '', ''
          from run
      `.execute(tx);
      await sql`
        insert into dashboards (base_id, name) values (gen_random_uuid(), 'Sales')
      `.execute(tx);
    });
    await migrateDb(pool);
    const { rows: webhooks } = await sql`
      select name, active, disabled_reason as reason, failing_since as since
        from webhooks order by name
    `.execute(db);
    expect(webhooks).toEqual([
      { name: "Off", active: false, reason: "failing", since: null },
      { name: "On", active: true, reason: null, since: null },
    ]);
    const { rows: waits } = await sql`
      select row_id as row, met, place from automation_waits
    `.execute(db);
    expect(waits).toEqual([{ row: "42", met: false, place: null }]);
    const { rows: dashboards } = await sql`
      select name, deleted_at as deleted from dashboards
    `.execute(db);
    expect(dashboards).toEqual([{ name: "Sales", deleted: null }]);
  } finally {
    await close();
    await rm(earlier, { recursive: true, force: true });
  }
});

// 0048 names the fields a calendar's address says, and 0052 the key a client's
// table had: an address and a table of before have neither.
it("an upgrade keeps a calendar's address and a client's table as they were", async () => {
  const { db, pool, close } = await emptyDatabase();
  const earlier = await mkdtemp(join(tmpdir(), "migrations-"));
  try {
    for (const file of await filesBefore("0048")) {
      await copyFile(join(MIGRATIONS, file), join(earlier, file));
    }
    await migrateDb(pool, earlier);
    await db.transaction().execute(async (tx) => {
      // These lines alone, without what they belong to nor the trail.
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`
        insert into delegated_accesses (kind, author_id, name, secret_hash, view_id)
        values ('feed', gen_random_uuid(), 'Deliveries', 'made-up', gen_random_uuid())
      `.execute(tx);
      await sql`
        insert into data_tables (base_id, name, physical_name, storage, source_id,
                                 external_schema, external_name, external_key)
        select gen_random_uuid(), t.name, lower(t.name), 'external', gen_random_uuid(),
               'shop', lower(t.name), t.key::jsonb
          from (values ('Orders', '["id"]'), ('Logs', '[]')) as t (name, key)
      `.execute(tx);
    });
    await migrateDb(pool);
    const { rows: feeds } = await sql`
      select name, place_field as place, said_fields as said, revoked_at as revoked
        from delegated_accesses
    `.execute(db);
    expect(feeds).toEqual([
      { name: "Deliveries", place: null, said: null, revoked: null },
    ]);
    const { rows: tables } = await sql`
      select name, external_key as key, external_former_key as former,
             external_key_held as held
        from data_tables order by name
    `.execute(db);
    expect(tables).toEqual([
      { name: "Logs", key: [], former: null, held: null },
      { name: "Orders", key: ["id"], former: null, held: null },
    ]);
  } finally {
    await close();
    await rm(earlier, { recursive: true, force: true });
  }
});

// 0034 reads in the change trail the names of the fields deleted for good.
it("an upgrade keeps the names its tables' fields had, and lets no other take them", async () => {
  const { db, pool, close } = await emptyDatabase();
  const earlier = await mkdtemp(join(tmpdir(), "migrations-"));
  try {
    for (const file of await filesBefore("0034")) {
      await copyFile(join(MIGRATIONS, file), join(earlier, file));
    }
    await migrateDb(pool, earlier);
    const { rows: people } = await sql<{ id: string }>`
      insert into users (email, display_name)
      values ('owner@example.org', 'Owner') returning id
    `.execute(db);
    const actor = people[0]?.id ?? "";
    const { rows: tables } = await withAudit(db, { userId: actor }, (tx) =>
      sql<{ id: string }>`
        with place as (
          insert into workspaces (name) values ('Office') returning id
        ),
        base as (
          insert into bases (name, workspace_id)
          select 'Desk', id from place returning id
        )
        insert into data_tables (base_id, name, physical_name)
        select base.id, name, 'data_' || replace(gen_random_uuid()::text, '-', '')
          from base, (values ('Kept'), ('Gone')) as t (name)
        returning id
      `.execute(tx),
    );
    const [kept = "", gone = ""] = tables.map((table) => table.id);
    const add = (tableId: string, names: string[]) =>
      withAudit(db, { userId: actor, tableId }, (tx) =>
        sql`
          insert into data_columns (table_id, name, physical_name, label, field_type)
          select ${tableId}::uuid, name, name, name, 'text'
            from jsonb_array_elements_text(${JSON.stringify(names)}::jsonb) as name
        `.execute(tx),
      );
    const drop = (tableId: string, name: string) =>
      withAudit(db, { userId: actor, tableId }, (tx) =>
        sql`delete from data_columns where table_id = ${tableId} and name = ${name}`.execute(
          tx,
        ),
      );
    await add(kept, ["title", "salary", "twice", "again"]);
    await add(gone, ["title"]);
    // Renamed is not deleted; made again and still there, it is a field's.
    await withAudit(db, { userId: actor, tableId: kept }, (tx) =>
      sql`update data_columns set label = 'Name' where name = 'title'`.execute(
        tx,
      ),
    );
    await drop(kept, "salary");
    await drop(kept, "again");
    await add(kept, ["again"]);
    await drop(kept, "twice");
    await add(kept, ["twice"]);
    await drop(kept, "twice");
    await drop(gone, "title");
    await withAudit(db, { userId: actor }, (tx) =>
      sql`delete from data_tables where id = ${gone}`.execute(tx),
    );
    await migrateDb(pool);

    const former = async () =>
      (
        await sql<{ id: string; name: string }>`
          select table_id as id, name from former_fields order by name
        `.execute(db)
      ).rows;
    expect(await former()).toEqual([
      { id: kept, name: "salary" },
      { id: kept, name: "twice" },
    ]);
    await expect(add(kept, ["salary"])).rejects.toThrow(/deleted field/);
    // From now on, the deletion itself keeps it.
    await drop(kept, "again");
    expect((await former()).map((field) => field.name)).toEqual([
      "again",
      "salary",
      "twice",
    ]);
    // A table deleted for good leaves none.
    await withAudit(db, { userId: actor }, (tx) =>
      sql`delete from data_tables where id = ${kept}`.execute(tx),
    );
    expect(await former()).toEqual([]);
  } finally {
    await close();
    await rm(earlier, { recursive: true, force: true });
  }
});

// 0034 takes out of each table's circuit the fields its catalog lost.
it("an upgrade leaves a circuit no field deleted for good, and each other one in its place", async () => {
  const { db, pool, close } = await emptyDatabase();
  const earlier = await mkdtemp(join(tmpdir(), "migrations-"));
  try {
    for (const file of await filesBefore("0034")) {
      await copyFile(join(MIGRATIONS, file), join(earlier, file));
    }
    await migrateDb(pool, earlier);
    await db.transaction().execute(async (tx) => {
      // The circuit and two fields alone, one in the trash.
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`
        with grid as (select gen_random_uuid() as id),
        fields as (
          insert into data_columns
            (table_id, name, physical_name, label, field_type, position, deleted_at)
          select id, name, name, name, 'text', 0, gone::timestamptz
            from grid, (values ('live', null), ('trashed', '2026-12-01')) as f (name, gone)
        ),
        circuit as (
          insert into status_circuits (table_id, key, name)
          select id, 'custom', 'Review' from grid returning id
        ),
        states as (
          insert into status_states (circuit_id, key, label, writable_fields)
          select circuit.id, s.key, s.key, s.fields::text[]
            from circuit, (values
              ('any', null), ('none', '{}'), ('lost', '{purged}'),
              ('some', '{trashed,purged,live}')
            ) as s (key, fields)
          returning id, circuit_id, key
        )
        insert into status_transitions
          (circuit_id, from_state_id, to_state_id, key, label, require_fields)
        select a.circuit_id, a.id, b.id, 'step', 'Step', '{purged,trashed,live}'
          from states a, states b where a.key = 'any' and b.key = 'some'
      `.execute(tx);
    });
    await migrateDb(pool);
    const states = await sql`
      select s.key, s.writable_fields as fields from status_states s
        join status_circuits c on c.id = s.circuit_id
       where c.table_id is not null order by s.key
    `.execute(db);
    expect(states.rows).toEqual([
      { key: "any", fields: null },
      { key: "lost", fields: [] },
      { key: "none", fields: [] },
      { key: "some", fields: ["trashed", "live"] },
    ]);
    const steps = await sql`
      select t.require_fields as fields from status_transitions t
        join status_circuits c on c.id = t.circuit_id
       where c.table_id is not null
    `.execute(db);
    expect(steps.rows).toEqual([{ fields: ["trashed", "live"] }]);
  } finally {
    await close();
    await rm(earlier, { recursive: true, force: true });
  }
});

// 0035 says why a webhook is off by a word of its own.
it("an upgrade keeps off a webhook that had stopped, and says why it had", async () => {
  const { db, pool, close } = await emptyDatabase();
  const earlier = await mkdtemp(join(tmpdir(), "migrations-"));
  try {
    for (const file of await filesBefore("0035")) {
      await copyFile(join(MIGRATIONS, file), join(earlier, file));
    }
    await migrateDb(pool, earlier);
    await db.transaction().execute(async (tx) => {
      // The webhooks alone, without their table nor the trail.
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`
        insert into webhooks (table_id, name, kind, target, events, active,
               secret_ciphertext, secret_nonce, failure_count, disabled_reason)
        select gen_random_uuid(), name, 'http', 'https://hooks.example.org/in',
               '["insert"]', active, '', '', failures, reason
          from (values ('Failing', true, 3, null),
                       ('Stopped', false, 10, 'Too many failed deliveries'),
                       ('Switched off', false, 0, null))
               as w (name, active, failures, reason)
      `.execute(tx);
    });
    await migrateDb(pool);
    const { rows } = await sql`
      select name, active, disabled_reason as reason, failing_since as since
        from webhooks order by name
    `.execute(db);
    expect(rows).toEqual([
      { name: "Failing", active: true, reason: null, since: null },
      { name: "Stopped", active: false, reason: "failing", since: null },
      { name: "Switched off", active: false, reason: null, since: null },
    ]);
  } finally {
    await close();
    await rm(earlier, { recursive: true, force: true });
  }
});

// A migration may refuse a database (ADR 0106): it asks before any
// pending migration runs, so that a refusal changes nothing.
describe("a migration that asks before it runs", () => {
  const first = {
    "0000_things.sql": "create table things (id int primary key);",
  };
  const next = {
    ...first,
    "0001_more.sql": "alter table things add column label text;",
    "0002_fewer.sql": "alter table things drop column id;",
    "0002_fewer.check.sql": `
      do $$ begin
        if exists (select 1 from things) then
          raise exception 'Empty the things first';
        end if;
      end $$;`,
  };

  it("refuses before the first pending migration, then runs them all", async () => {
    const { db, pool, close } = await emptyDatabase();
    const [before, after] = await Promise.all([
      migrationsOf(first),
      migrationsOf(next),
    ]);
    try {
      expect(await migrateDb(pool, before)).toEqual(["0000_things"]);
      await sql`insert into things values (1)`.execute(db);

      const refused = await migrateDb(pool, after).catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(UpgradeRefused);
      expect((refused as UpgradeRefused).migration).toBe("0002_fewer");
      expect((refused as UpgradeRefused).message).toContain(
        "before anything was changed: Empty the things first",
      );
      // Not even the migration before the one that asked.
      expect(await appliedTo(db)).toEqual(["0000_things"]);
      // The version before starts on it again.
      expect(await migrateDb(pool, before)).toEqual([]);

      await sql`delete from things`.execute(db);
      expect(await migrateDb(pool, after)).toEqual(["0001_more", "0002_fewer"]);
    } finally {
      await close();
      await rm(before, { recursive: true, force: true });
      await rm(after, { recursive: true, force: true });
    }
  });

  it("names a migration that fails as it runs, and what the upgrade kept before it", async () => {
    const { db, pool, close } = await emptyDatabase();
    const [before, after] = await Promise.all([
      migrationsOf(first),
      migrationsOf({
        ...first,
        "0001_more.sql": "alter table things add column label text;",
        "0002_again.sql": "create table things (id int);",
      }),
    ]);
    try {
      await migrateDb(pool, before);
      const failed = await migrateDb(pool, after).catch(
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(MigrationFailed);
      expect(failed).toMatchObject({
        migration: "0002_again",
        kept: ["0001_more"],
        cause: { code: "42P07" },
      });
      expect(await appliedTo(db)).toEqual(["0000_things", "0001_more"]);

      // Started again as it is: nothing of this upgrade is left to keep.
      const again = await migrateDb(pool, after).catch(
        (error: unknown) => error,
      );
      expect(again).toMatchObject({ migration: "0002_again", kept: [] });
    } finally {
      await close();
      await rm(before, { recursive: true, force: true });
      await rm(after, { recursive: true, force: true });
    }
  });

  it("asks nothing of a database that holds nothing", async () => {
    const { pool, close } = await emptyDatabase();
    // Asked, the check would fail: its table is not made yet.
    const folder = await migrationsOf(next);
    try {
      expect(await migrateDb(pool, folder)).toEqual([
        "0000_things",
        "0001_more",
        "0002_fewer",
      ]);
    } finally {
      await close();
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("refuses a check that writes", async () => {
    const { db, pool, close } = await emptyDatabase();
    const [before, after] = await Promise.all([
      migrationsOf(first),
      migrationsOf({
        ...first,
        "0001_more.sql": "alter table things add column label text;",
        "0001_more.check.sql": "insert into things values (2);",
      }),
    ]);
    try {
      await migrateDb(pool, before);
      await expect(migrateDb(pool, after)).rejects.toBeInstanceOf(
        UpgradeRefused,
      );
      const rows = await sql`select id from things`.execute(db);
      expect(rows.rows).toEqual([]);
      expect(await appliedTo(db)).toEqual(["0000_things"]);
    } finally {
      await close();
      await rm(before, { recursive: true, force: true });
      await rm(after, { recursive: true, force: true });
    }
  });
});
