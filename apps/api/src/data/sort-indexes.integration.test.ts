/**
 * The indexes a view's sort is read by (ADR 0195), on a real database and
 * as the role the application signs in as: built when a view sorts by a
 * field, walked by the product's own read in place of a sort, dropped when
 * no view needs them; a large table's left to the tables' owner.
 */
import { randomBytes, randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  buildReadRows,
  sortIndexName,
  type RowSort,
  type ViewConfig,
} from "@tableurdb/core";
import { type Database, runStatement } from "@tableurdb/db";
import { sql } from "kysely";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findLiveTable } from "../services/rows.js";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { loadEngine } from "./engine.js";
import {
  addColumn,
  insertBase,
  insertTable,
  updateColumn,
} from "./schema-ops.js";
import {
  buildSortIndexes,
  MAX_SORT_INDEXES,
  queueSortIndexes,
  runSortIndexes,
  sortIndexesWaiting,
  syncSortIndexes,
} from "./sort-indexes.js";
import { createView, loadView, trashView, updateView } from "./views.js";
import { ownerOf } from "./views.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const ROWS = 2_000;

describe("the indexes a view's sort is read by", () => {
  let db: Database;
  let asOwner: Database;
  let ownerUrl = "";
  let ownerPool: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let tableId = "";
  let physical = "";
  let viewId = "";
  let baseId = "";

  const failures: unknown[] = [];
  const sync = (inlineBytes?: number) =>
    syncSortIndexes(db, {
      tableIds: [tableId],
      ...(inlineBytes === undefined ? {} : { inlineBytes }),
      log: (error) => failures.push(error),
    });

  /** The sort indexes the table has, and whether each is usable. */
  async function indexes(): Promise<Record<string, boolean>> {
    const { rows } = await sql<{ name: string; valid: boolean }>`
      select c.relname as name, x.indisvalid as valid
        from pg_index x join pg_class c on c.oid = x.indexrelid
       where x.indrelid = ${physical}::regclass and c.relname ~ '^s[ad]_'`.execute(
      db,
    );
    return Object.fromEntries(rows.map((row) => [row.name, row.valid]));
  }

  /**
   * How PostgreSQL reads a page of the product's own read deep in the
   * table, told to sort only when nothing else gives the order.
   */
  async function plan(sort: RowSort): Promise<string> {
    const { engine } = await loadEngine(db, tableId, () => true);
    const read = buildReadRows(engine, {
      limit: 100,
      offset: 1_500,
      sort: [sort],
    });
    return db.transaction().execute(async (tx) => {
      await sql`set local enable_seqscan = off`.execute(tx);
      await sql`set local enable_sort = off`.execute(tx);
      const rows = await runStatement<{ "QUERY PLAN": string }>(tx, {
        text: `explain ${read.text}`,
        values: read.values,
      });
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
  }

  /**
   * The page is found by walking the index, with nothing sorted before it:
   * the 100 rows it holds may be put in order again once found, which the
   * outer query does for an order on an expression (a text, a checkbox).
   */
  function expectWalked(read: string, sort: RowSort) {
    const lines = read.split("\n");
    const limit = lines.findIndex((line) => /\bLimit\b/.test(line));
    expect(lines[limit + 1]).toContain(`Index Scan using ${nameOf(sort)}`);
    expect(lines.slice(limit).join("\n")).not.toContain("Sort Key");
  }

  async function sortBy(config: ViewConfig) {
    const { engine } = await loadEngine(db, tableId, () => true);
    await updateView(db, engine, ownerOf(owner), await loadView(db, viewId), {
      config,
    });
  }

  const nameOf = (sort: RowSort) => sortIndexName(physical, sort);

  beforeAll(async () => {
    const created = await createTestDatabase("sort_indexes");
    db = created.db;
    asOwner = created.owner.db;
    ownerUrl = created.owner.url;
    ownerPool = created.owner.pool;
    close = created.close;
    owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.org`, displayName: "Olive" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Ward" })).id;
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Patients",
        columns: [
          { name: "patient", label: "Patient", fieldType: "text" },
          { name: "age", label: "Age", fieldType: "number" },
          { name: "admitted", label: "Admitted", fieldType: "date" },
          { name: "seen", label: "Seen", fieldType: "datetime" },
          { name: "fasting", label: "Fasting", fieldType: "boolean" },
          { name: "code", label: "Code", fieldType: "text" },
          {
            name: "ward",
            label: "Ward",
            fieldType: "single_select",
            config: {
              options: [
                { name: "North", color: "blue" },
                { name: "South", color: "green" },
              ],
            },
          },
        ],
      })
    ).id;
    physical = (
      await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow()
    ).physicalName;
    await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
      sql
        .raw(
          `insert into "${physical}" ("patient", "age", "admitted", "seen", "fasting", "code", "ward")
           select case when i % 50 = 0 then '' else 'P-' || ((i * 7919) % ${String(ROWS)}) end,
                  case when i % 40 = 0 then null else (i * 31) % 97 end,
                  date '2026-01-01' + (i % 365),
                  timestamptz '2026-01-01 00:00:00+00' + i * interval '17 minutes',
                  i % 3 = 0,
                  (i % 10)::text,
                  case when i % 2 = 0 then 'North' else 'South' end
             from generate_series(1, ${String(ROWS)}) i`,
        )
        .execute(tx),
    );
    await sql.raw(`analyze "${physical}"`).execute(asOwner);
    const view = await db
      .selectFrom("views")
      .select("id")
      .where("tableId", "=", tableId)
      .executeTakeFirstOrThrow();
    viewId = view.id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("is asked for when a view sorts by a field, a few seconds later", async () => {
    await sortBy({ sort: [{ column: "patient", direction: "asc" }] });
    const jobs = await sql<{ runAt: Date }>`
      select run_at as "runAt" from graphile_worker.jobs
       where key = ${`sort_indexes:${tableId}`}`.execute(db);
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0]?.runAt.getTime()).toBeGreaterThan(Date.now());
    // A second change puts it off rather than adding another.
    await sortBy({ sort: [{ column: "patient", direction: "asc" }] });
    const again = await sql`
      select 1 from graphile_worker.jobs
       where key = ${`sort_indexes:${tableId}`}`.execute(db);
    expect(again.rows).toHaveLength(1);
    // The start asks for every table's, once however many times it starts.
    await queueSortIndexes(db);
    await queueSortIndexes(db);
    const all = await sql`
      select 1 from graphile_worker.jobs
       where key = 'sort_indexes:all'`.execute(db);
    expect(all.rows).toHaveLength(1);
    await sql`select graphile_worker.remove_job('sort_indexes:all')`.execute(
      db,
    );
  });

  it.each<RowSort>([
    { column: "patient", direction: "asc" },
    { column: "patient", direction: "desc" },
    { column: "age", direction: "asc" },
    { column: "age", direction: "desc" },
    { column: "admitted", direction: "desc" },
    { column: "seen", direction: "asc" },
    { column: "fasting", direction: "desc" },
  ])(
    "builds the index of $column $direction, and a page is read in its order",
    async (sort) => {
      await sortBy({ sort: [sort] });
      expect(await sync()).toMatchObject({ built: 1, failed: 0 });
      expect(await indexes()).toEqual({ [nameOf(sort)]: true });
      expectWalked(await plan(sort), sort);
      expect(failures).toEqual([]);
    },
  );

  it("builds one for the last change of chosen fields, gone with its column", async () => {
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    await addColumn(db, owner, tableId, {
      name: "moved",
      label: "Moved",
      fieldType: "last_modified_time",
      config: { watch: ["age"] },
    });
    const sort = { column: "moved", direction: "asc" } as const;
    const kept = { ...sort, column: "tableurdb_at_moved" };
    await sortBy({ sort: [sort] });
    expect(await sync()).toMatchObject({ built: 1, failed: 0 });
    expect(await indexes()).toEqual({ [nameOf(kept)]: true });
    expectWalked(await plan(sort), kept);
    // The row's own date again, which takes none.
    await updateColumn(db, owner, table, { name: "moved", config: {} });
    expect(await indexes()).toEqual({});
    expect(await sync()).toMatchObject({ built: 0, failed: 0 });
    // Following again, its column is a new one: the index is asked for.
    const jobs = sql`graphile_worker._private_jobs`;
    await sql`delete from ${jobs}`.execute(db);
    await updateColumn(db, owner, table, {
      name: "moved",
      config: { watch: ["age"] },
    });
    const asked = await sql`select 1 from ${jobs}`.execute(db);
    expect(asked.rows).toHaveLength(1);
    expect(await sync()).toMatchObject({ built: 1, failed: 0 });
    await updateColumn(db, owner, table, { name: "moved", config: {} });
  });

  it("reads the same rows, in the same order, with the index as without it", async () => {
    const sort = { column: "patient", direction: "asc" } as const;
    await sortBy({ sort: [sort] });
    await sync();
    const { engine } = await loadEngine(db, tableId, () => true);
    const read = buildReadRows(engine, {
      limit: 300,
      offset: 1_000,
      sort: [sort],
    });
    const ids = async (indexed: boolean) =>
      db.transaction().execute(async (tx) => {
        await sql
          .raw(`set local enable_indexscan = ${indexed ? "on" : "off"}`)
          .execute(tx);
        await sql
          .raw(`set local enable_bitmapscan = ${indexed ? "on" : "off"}`)
          .execute(tx);
        return (await runStatement<{ id: string }>(tx, read)).map((r) => r.id);
      });
    const walked = await ids(true);
    expect(walked).toHaveLength(300);
    expect(walked).toEqual(await ids(false));
  });

  it("lets a text of any length be written where a view sorts by it", async () => {
    const sort = { column: "patient", direction: "asc" } as const;
    await sortBy({ sort: [sort] });
    await sync();
    expect(Object.keys(await indexes())).toEqual([nameOf(sort)]);
    // Four bytes a character, none of which compresses: past what an index of
    // the whole text would hold.
    const long = Array.from({ length: 4_000 }, () =>
      String.fromCodePoint(0x20000 + randomInt(40_000)),
    ).join("");
    const write = (text: string) =>
      withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
        sql`insert into ${sql.table(physical)} ("patient") values (${text})`.execute(
          tx,
        ),
      );
    await write(long);
    await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
      sql`delete from ${sql.table(physical)} where "patient" = ${long}`.execute(
        tx,
      ),
    );
    expectWalked(await plan(sort), sort);
  });

  it("is made again by the upgrade that stopped indexing whole texts", async () => {
    const text = { column: "patient", direction: "asc" } as const;
    const number = { column: "age", direction: "desc" } as const;
    await sortBy({ sort: [text] });
    await sync();
    await sql.raw(`drop index "${nameOf(text)}"`).execute(asOwner);
    await sql
      .raw(
        `create index "${nameOf(text)}" on "${physical}" (lower(nullif("patient", '')), "tableurdb_position", "tableurdb_seq")`,
      )
      .execute(asOwner);
    await sql`select tableurdb_create_sort_index(${physical}, 'age', 'desc')`.execute(
      asOwner,
    );
    const migration = await readFile(
      new URL(
        "../../../../packages/db/migrations/0002_sorted_text.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await sql.raw(migration).execute(asOwner);
    expect(await indexes()).toEqual({ [nameOf(number)]: true });
    expect(await sync()).toMatchObject({ built: 1, dropped: 1, failed: 0 });
    expectWalked(await plan(text), text);
  });

  it("takes a view's first group before its sort", async () => {
    await sortBy({
      groupBy: [{ column: "admitted", direction: "asc" }],
      sort: [{ column: "age", direction: "desc" }],
    });
    await sync();
    expect(Object.keys(await indexes())).toEqual([
      nameOf({ column: "admitted", direction: "asc" }),
    ]);
  });

  it("builds none for a field ordered otherwise, and drops the one no view sorts by", async () => {
    await sortBy({ sort: [{ column: "ward", direction: "asc" }] });
    expect(await sync()).toMatchObject({ built: 0, dropped: 1, failed: 0 });
    expect(await indexes()).toEqual({});
    await sortBy({ sort: [] });
    expect(await sync()).toMatchObject({ built: 0, dropped: 0 });
  });

  it("keeps the index of a view another keeps, and drops it with the last", async () => {
    const sort = { column: "code", direction: "asc" } as const;
    await sortBy({ sort: [sort] });
    const { engine } = await loadEngine(db, tableId, () => true);
    const other = await createView(db, engine, owner, {
      tableId,
      name: "Codes",
      viewType: "grid",
      config: { sort: [sort] },
      ownerId: owner,
    });
    await sortBy({ sort: [] });
    await sync();
    expect(Object.keys(await indexes())).toEqual([nameOf(sort)]);
    await trashView(db, owner, await loadView(db, other.id));
    expect(await sync()).toMatchObject({ dropped: 1 });
    expect(await indexes()).toEqual({});
  });

  it(`keeps ${String(MAX_SORT_INDEXES)} on a table at most, those most views sort by`, async () => {
    const { engine } = await loadEngine(db, tableId, () => true);
    const sorts: RowSort[] = [
      "patient",
      "age",
      "admitted",
      "seen",
      "fasting",
    ].flatMap((column) => [
      { column, direction: "asc" as const },
      { column, direction: "desc" as const },
    ]);
    const made: string[] = [];
    for (const [index, sort] of sorts.entries()) {
      made.push(
        (
          await createView(db, engine, owner, {
            tableId,
            name: `By ${String(index)}`,
            viewType: "grid",
            config: { sort: [sort] },
            ownerId: owner,
          })
        ).id,
      );
    }
    // The last sort, twice: it is kept whatever its name.
    const last = sorts[sorts.length - 1] as RowSort;
    await sortBy({ sort: [last] });
    await sync();
    const kept = Object.keys(await indexes());
    expect(kept).toHaveLength(MAX_SORT_INDEXES);
    expect(kept).toContain(nameOf(last));
    for (const id of made) await trashView(db, owner, await loadView(db, id));
    await sortBy({ sort: [] });
    await sync();
    expect(await indexes()).toEqual({});
  });

  it("builds again an index a build left unusable", async () => {
    const sort = { column: "patient", direction: "desc" } as const;
    // A unique index on values that repeat: the build fails, and leaves
    // its index there, unusable, under the name the sort's takes.
    await sql
      .raw(
        `create unique index concurrently "${nameOf(sort)}" on "${physical}" ("code")`,
      )
      .execute(asOwner)
      .catch(() => undefined);
    expect(await indexes()).toEqual({ [nameOf(sort)]: false });
    await sortBy({ sort: [sort] });
    expect(await sync()).toMatchObject({ dropped: 1, built: 1, failed: 0 });
    expect(await indexes()).toEqual({ [nameOf(sort)]: true });
    expectWalked(await plan(sort), sort);
  });

  it("leaves the work to a run under way, and comes again after it", async () => {
    await sortBy({ sort: [{ column: "seen", direction: "desc" }] });
    await sql`select graphile_worker.remove_job(${`sort_indexes:${tableId}`})`.execute(
      db,
    );
    const holder = await ownerPool.connect();
    try {
      await holder.query(
        "select pg_advisory_lock(hashtext('tableurdb.sort_indexes'))",
      );
      const told: string[] = [];
      expect(
        await runSortIndexes(
          db,
          tableId,
          (error) => failures.push(error),
          (_f, m) => told.push(m),
        ),
      ).toMatchObject({ busy: true, built: 0 });
      expect(told).toEqual([]);
      const queued = await sql`
        select 1 from graphile_worker.jobs
         where key = ${`sort_indexes:${tableId}`}`.execute(db);
      expect(queued.rows).toHaveLength(1);
      // The hour's run does not come again: the next hour's does it.
      await sql`select graphile_worker.remove_job(${`sort_indexes:${tableId}`})`.execute(
        db,
      );
      expect(
        await runSortIndexes(db, undefined, (error) => failures.push(error)),
      ).toMatchObject({ busy: true });
      const none = await sql`
        select 1 from graphile_worker.jobs
         where task_identifier = 'sort_indexes'`.execute(db);
      expect(none.rows).toHaveLength(0);
    } finally {
      await holder.query(
        "select pg_advisory_unlock(hashtext('tableurdb.sort_indexes'))",
      );
      holder.release();
    }
    const told: string[] = [];
    expect(
      await runSortIndexes(
        db,
        tableId,
        (error) => failures.push(error),
        (_f, m) => told.push(m),
      ),
    ).toMatchObject({ busy: false, built: 1 });
    expect(told).toEqual(["sort indexes in step with the views"]);
  });

  it("leaves a table too large to build on while its writes wait to the tables' owner", async () => {
    const sort = { column: "age", direction: "asc" } as const;
    await sortBy({ sort: [sort] });
    expect(await sync(0)).toMatchObject({ built: 0, waiting: 1 });
    expect(await sortIndexesWaiting(db, 0)).toBe(1);
    // Under the ceiling, the task builds it: nothing waits for the owner.
    expect(await sortIndexesWaiting(db)).toBe(0);
    const told: string[] = [];
    await buildSortIndexes(db, ownerUrl, {
      info: (_fields, message) => told.push(message),
      error: (fields) => failures.push(fields),
    });
    expect(told).toEqual(["sort index built"]);
    expect(await indexes()).toMatchObject({ [nameOf(sort)]: true });
    expect(await sortIndexesWaiting(db, 0)).toBe(0);
    expect(await sync(0)).toMatchObject({ built: 0, waiting: 0, dropped: 0 });
    expect(failures).toEqual([]);
  });

  it("converts a field a view is sorted by, and indexes its new column", async () => {
    const sort = { column: "code", direction: "desc" } as const;
    await sortBy({ sort: [sort] });
    await sync();
    expect(await indexes()).toEqual({ [nameOf(sort)]: true });
    // What the views' changes queued is done: the conversion queues its own.
    await sql`select graphile_worker.remove_job(${`sort_indexes:${tableId}`})`.execute(
      db,
    );
    const table = await findLiveTable(db, tableId);
    if (!table) throw new Error("no table");
    await updateColumn(db, owner, table, { name: "code", fieldType: "number" });
    // The column is a new one: its index went with the old.
    expect(await indexes()).toEqual({});
    const queued = await sql`
      select 1 from graphile_worker.jobs
       where key = ${`sort_indexes:${tableId}`}`.execute(db);
    expect(queued.rows).toHaveLength(1);
    expect(await sync()).toMatchObject({ built: 1, failed: 0 });
    expectWalked(await plan(sort), sort);
  });

  it("builds and drops only the indexes of the table it is asked for", async () => {
    const rooms = (
      await insertTable(db, owner, {
        baseId,
        name: "Rooms",
        columns: [{ name: "room", label: "Room", fieldType: "text" }],
      })
    ).id;
    const table = await findLiveTable(db, rooms);
    if (!table) throw new Error("no table");
    const { engine } = await loadEngine(db, rooms, () => true);
    const sort = { column: "room", direction: "asc" } as const;
    const [view] = await db
      .selectFrom("views")
      .select("id")
      .where("tableId", "=", rooms)
      .execute();
    await updateView(
      db,
      engine,
      ownerOf(owner),
      await loadView(db, view?.id ?? ""),
      {
        config: { sort: [sort] },
      },
    );
    const roomIndexes = async () =>
      (
        await sql<{ name: string }>`
          select c.relname as name
            from pg_index x join pg_class c on c.oid = x.indexrelid
           where x.indrelid = ${table.physicalName}::regclass
             and c.relname ~ '^s[ad]_'`.execute(db)
      ).rows.map((row) => row.name);
    // Another table's run leaves this one's to its own.
    await sync();
    expect(await roomIndexes()).toEqual([]);
    expect(
      await syncSortIndexes(db, {
        tableIds: [rooms],
        log: (error) => failures.push(error),
      }),
    ).toMatchObject({ built: 1, dropped: 0, failed: 0 });
    expect(await roomIndexes()).toEqual([
      sortIndexName(table.physicalName, sort),
    ]);
    await sync();
    expect(await roomIndexes()).toEqual([
      sortIndexName(table.physicalName, sort),
    ]);
    expect(failures).toEqual([]);
  });
});
