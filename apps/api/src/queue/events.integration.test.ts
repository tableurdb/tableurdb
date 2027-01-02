import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import type { TaskList } from "graphile-worker";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { encryptSecret } from "../auth/crypto.js";
import { withAudit } from "../data/audit-context.js";
import { grantMember } from "../data/members.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { readEnv } from "../env.js";
import {
  createRows,
  findLiveTable,
  insertNativeBatch,
  loadRowScope,
  updateRows,
} from "../services/rows.js";
import { loadBindings } from "../auth/access.js";
import { TASKS } from "./jobs.js";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiskStore } from "../files/index.js";
import { applicationPool, createTestDatabase } from "../test-database.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { transactionEvents } from "./row-events.js";
import { runJobs } from "./run-once.test-helpers.js";
import { taskGroups } from "./tasks.js";

const suffix = randomBytes(6).toString("hex");
const key = randomBytes(32);

const { bus } = recordingBus();

type QueuedJob = {
  task_identifier: string;
  payload: unknown;
  key: string;
  run_at: Date;
};

describe("row events in graphile-worker", () => {
  let database: Database;
  /** The trail's owner, who keeps what it writes, as a restore does. */
  let ownerDb: Database;
  let close: (() => Promise<void>) | undefined;
  let url = "";
  let pool: pg.Pool;
  let tasks: TaskList;
  let owner = "";
  let tableId = "";

  /** Jobs waiting in graphile-worker, with their payloads. */
  async function queued(task?: string): Promise<QueuedJob[]> {
    const result = await pool.query<QueuedJob>(
      `select j.task_identifier, p.payload, j.key, j.run_at
         from graphile_worker.jobs j
         join graphile_worker._private_jobs p on p.id = j.id
        where $1::text is null or j.task_identifier = $1::text`,
      [task ?? null],
    );
    return result.rows;
  }

  beforeAll(async () => {
    const created = await createTestDatabase("events");
    url = created.url;
    database = created.db;
    ownerDb = created.owner.db;
    close = created.close;
    pool = applicationPool(url, 4);

    const person = await database
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.com`, displayName: "Owner" })
      .returning("id")
      .executeTakeFirst();
    owner = person?.id ?? "";
    const baseId = (await insertBase(database, owner, { name: "Events" })).id;
    tableId = (
      await insertTable(database, owner, {
        baseId,
        name: "Tasks",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    const sealed = encryptSecret("secret", keyRing(key), "webhook");
    await withAudit(database, { userId: owner, tableId, source: "web" }, (tx) =>
      tx
        .insertInto("webhooks")
        .values({
          tableId,
          kind: "http",
          // A private address: every attempt fails, and is scheduled again.
          target: "https://127.0.0.1/hook",
          secretCiphertext: sealed.ciphertext,
          secretNonce: sealed.nonce,
          events: ["insert", "update", "delete", "import"],
          createdBy: owner,
        })
        .execute(),
    );

    const env = readEnv({
      DATABASE_URL: url,
      AUTH_ENCRYPTION_KEY: key.toString("base64"),
    });
    const groups = taskGroups({
      db: database,
      bus,
      env,
      files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-"))),
      log: () => undefined,
    });
    tasks = Object.assign(
      {},
      ...groups.map((group) => group.tasks),
    ) as TaskList;
  });

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  async function work(): Promise<void> {
    await runJobs(pool, tasks);
  }

  async function scope(id: string = tableId) {
    const table = await findLiveTable(database, id);
    if (!table) throw new Error("no table");
    return loadRowScope(
      database,
      { userId: owner, bindings: await loadBindings(database, owner) },
      table,
    );
  }

  it("queues one event job per committed write, and nothing for a rolled back one", async () => {
    await pool.query("delete from graphile_worker._private_jobs");
    const table = await scope();
    await expect(
      withAudit(
        database,
        { userId: owner, tableId, source: "web", events: { depth: 0 } },
        async (tx) => {
          await sql
            .raw(
              `insert into "${table.table.physicalName}" ("title") values ('lost')`,
            )
            .execute(tx);
          throw new Error("crash in the middle of the write");
        },
      ),
    ).rejects.toThrow("crash in the middle of the write");
    expect(await queued()).toEqual([]);

    const ids = await createRows(
      { db: database, bus, log: () => undefined },
      table,
      [{ values: { title: "A" } }, { values: { title: "B" } }],
      { source: "web" },
    );
    expect(ids).toHaveLength(2);
    const events = await queued(TASKS.rowEvents);
    expect(events).toHaveLength(1);
  });

  it("delivers each row of the transaction to the webhook, once", async () => {
    await work();
    const deliveries = await database
      .selectFrom("deliveries")
      .selectAll()
      .orderBy("createdAt", "asc")
      .execute();
    expect(deliveries).toHaveLength(2);
    for (const delivery of deliveries) {
      expect(delivery.status).toBe("pending");
      expect(delivery.event).toBe("insert");
    }
    // One failed against a private address, to be tried again. The other
    // either left beside it, or found the address left alone. Nothing else is
    // left to run: the event and its consumers are done.
    expect(deliveries.map((delivery) => delivery.attempts)).toContain(1);
    expect((await queued()).map((job) => job.key).sort()).toEqual(
      deliveries
        .map((delivery) =>
          delivery.inLine
            ? `webhook_line:${String(delivery.webhookId)}`
            : `delivery:${delivery.id}:${delivery.attempts}`,
        )
        .sort(),
    );
  });

  it("has the deliveries to an address left alone stand in line, moved by one job", async () => {
    await pool.query("delete from graphile_worker._private_jobs");
    await database.deleteFrom("deliveries").execute();
    const quietUntil = new Date(Date.now() + 30 * 60_000);
    const alone = (until: Date | null) =>
      database
        .updateTable("webhooks")
        .set({ failingSince: until && new Date(), quietUntil: until })
        .execute();
    await alone(quietUntil);
    const deps = { db: database, bus, log: () => undefined };
    await createRows(
      deps,
      await scope(),
      ["Later", "Later still"].map((title) => ({ values: { title } })),
      { source: "web" },
    );
    await work();
    const states = () =>
      database
        .selectFrom("deliveries")
        .select(["status", "attempts", "inLine"])
        .execute();
    const waits = { status: "pending", attempts: 0, inLine: true };
    expect(await states()).toEqual([waits, waits]);
    expect(await queued(TASKS.deliveryAttempt)).toEqual([]);
    const [job, ...others] = await queued(TASKS.webhookLine);
    expect(others).toEqual([]);
    expect(Number(job?.run_at)).toBeGreaterThan(Number(quietUntil));
    // Its turn comes: the first is tried, and the address left alone again.
    await alone(null);
    await pool.query("update graphile_worker._private_jobs set run_at = now()");
    await work();
    expect(
      (await states()).sort((one, other) => other.attempts - one.attempts),
    ).toEqual([{ status: "pending", attempts: 1, inLine: false }, waits]);
    expect(await queued(TASKS.webhookLine)).toHaveLength(1);
  });

  it("tells of an update by the fields it changed, and nothing of one that changed none", async () => {
    await pool.query("delete from graphile_worker._private_jobs");
    await database.deleteFrom("deliveries").execute();
    const table = await scope();
    const deps = { db: database, bus, log: () => undefined };
    const [id = ""] = await createRows(
      deps,
      table,
      [{ values: { title: "Same" } }],
      { source: "web" },
    );
    const write = (title: string) =>
      updateRows(deps, table, [{ rowId: id, values: { title } }], {
        source: "web",
      });
    await write("Same");
    await write("Other");
    await work();
    const told = await database
      .selectFrom("deliveries")
      .select(["event", "payload"])
      .where("rowId", "=", id)
      .orderBy("createdAt", "asc")
      .execute();
    expect(
      told.map((delivery) => [
        delivery.event,
        (delivery.payload as { changed: string[] | null }).changed,
      ]),
    ).toEqual([
      ["insert", null],
      ["update", ["title"]],
    ]);
    // Nor does the trail take a line whose two sides are the same.
    const kept = await sql<{ title: string }>`
      select new_value ->> 'title' as title from audit_events
       where action = 'update' and record_id = ${id}::uuid
    `.execute(database);
    expect(kept.rows).toEqual([{ title: "Other" }]);
  });

  it("sends one import event with the count of what committed", async () => {
    await pool.query("delete from graphile_worker._private_jobs");
    await database.deleteFrom("deliveries").execute();
    const table = await scope();
    for (const count of [500, 1000, 1200]) {
      await insertNativeBatch(
        database,
        table.engine,
        {
          userId: owner,
          tableId,
          physicalName: table.table.physicalName,
          baseId: table.table.baseId,
          reason: null,
          source: "import",
          events: {
            summary: {
              event: { tableId, event: "import", count, actorId: owner },
              key: "test-import",
              delayMs: 0,
            },
          },
        },
        [{ title: `batch ${String(count)}` }],
      );
    }
    const summaries = await queued(TASKS.rowEvents);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.payload).toMatchObject({
      event: { event: "import", count: 1200 },
    });
    await work();
    const deliveries = await database
      .selectFrom("deliveries")
      .selectAll()
      .where("event", "=", "import")
      .execute();
    expect(deliveries).toHaveLength(1);
  });

  it("hands a row event only to the consumers its table has", async () => {
    await pool.query("delete from graphile_worker._private_jobs");
    const baseId = (await scope()).table.baseId;
    const quietId = (
      await insertTable(database, owner, {
        baseId,
        name: "Quiet",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    const deps = { db: database, bus, log: () => undefined };
    await createRows(
      deps,
      await scope(quietId),
      [{ values: { title: "A" } }, { values: { title: "B" } }],
      { source: "web" },
    );
    await createRows(deps, await scope(), [{ values: { title: "C" } }], {
      source: "web",
    });
    expect(await queued(TASKS.rowEvents)).toHaveLength(2);
    // The events alone, so the jobs they queue stay to be counted.
    await runJobs(pool, { [TASKS.rowEvents]: tasks[TASKS.rowEvents] });
    // No webhook, no automation, no user field on Quiet: nothing for its
    // two rows. The other table has a webhook and nothing else.
    const left = await queued();
    expect(left.map((job) => job.task_identifier)).toEqual([
      TASKS.webhooksEvent,
    ]);
    expect(left[0]?.payload).toMatchObject({
      event: { tableId, event: "insert" },
    });
  });

  it("tells a person once of the rows one write gave them", async () => {
    const mate = await database
      .insertInto("users")
      .values({ email: `mate-${suffix}@example.com`, displayName: "Mate" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const baseId = (await insertBase(database, owner, { name: "Shared" })).id;
    const { id } = await insertTable(database, owner, {
      baseId,
      name: "Cases",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        {
          name: "who",
          label: "Owner",
          fieldType: "user",
          config: { multiple: true },
        },
      ],
    });
    await grantMember(database, owner, {
      baseId,
      email: `mate-${suffix}@example.com`,
      role: "viewer",
    });
    const table = await scope(id);
    const cases = (count: number) =>
      createRows(
        { db: database, bus, log: () => undefined },
        table,
        Array.from({ length: count }, (_, index) => ({
          values: { title: `Case ${String(index)}`, who: [mate.id] },
        })),
        { source: "web" },
      );
    await cases(3);
    const [one] = await cases(1);
    await work();
    expect(
      await database
        .selectFrom("notifications")
        .select(["rowId", "data"])
        .where("userId", "=", mate.id)
        .orderBy("createdAt")
        .execute(),
    ).toEqual([
      { rowId: null, data: { table: "Cases", column: "Owner", count: "3" } },
      { rowId: one, data: { table: "Cases", column: "Owner" } },
    ]);
  });

  it("tells of a row changed in the transaction that adds others, in the order written", async () => {
    const write = { db: database, bus, log: () => undefined };
    const [there = ""] = await createRows(
      write,
      await scope(),
      [{ values: { title: "there" } }],
      { source: "web" },
    );
    const { table } = await scope();
    const named = sql.table(table.physicalName);
    // Twenty in one statement: several fall in one millisecond, which their
    // entries' ids do not order.
    const added = await withAudit(
      database,
      { userId: owner, tableId, source: "web", events: { depth: 0 } },
      async (tx) => {
        const { rows: beside } = await sql<{ id: string }>`
          insert into ${named} (title)
          select 'beside ' || n from generate_series(1, 20) n returning id
        `.execute(tx);
        await sql`update ${named} set title = 'moved' where id = ${there}`.execute(
          tx,
        );
        return beside.map(({ id }) => id);
      },
    );
    const { rows } = await sql<{ xact: string }>`
      select xact_id::text as xact from audit_events
       where record_id = ${there} and action = 'update'
    `.execute(database);
    const told = await transactionEvents(
      database,
      { xact: rows[0]?.xact ?? "" },
      0,
    );
    expect(told.map(({ event, rowId }) => [event, rowId])).toEqual([
      ...added.map((id) => ["insert", id]),
      ["update", there],
    ]);
    await pool.query("delete from graphile_worker._private_jobs");
  });

  describe("on a cluster that counts its transactions again", () => {
    /** A write, and the number of the transaction it ran in. */
    const write = async (title: string) => {
      await pool.query("delete from graphile_worker._private_jobs");
      const [rowId] = await createRows(
        { db: database, bus, log: () => undefined },
        await scope(),
        [{ values: { title } }],
        { source: "web" },
      );
      const { rows } = await sql<{ xact: string }>`
        select xact_id::text as xact from audit_events
         where record_id = ${rowId}
      `.execute(database);
      return { rowId, xact: rows[0]?.xact ?? "" };
    };
    const delivered = async () =>
      (
        await sql<{ row: string }>`
          select payload ->> 'rowId' as row from deliveries
        `.execute(database)
      ).rows.map((delivery) => delivery.row);

    it("sends no event a restore brought with the same transaction's number", async () => {
      // A row of before the restore, whose own event went out long ago.
      const before = await write("before the restore");
      await work();
      const sent = await delivered();
      expect(sent).toContain(before.rowId);

      const after = await write("after the restore");
      await sql`
        insert into audit_events
          (user_id, action, table_id, record_id, old_value, new_value, source, occurred_at, xact_id)
        values (${owner}, 'update', ${tableId}, ${before.rowId},
          '{"title": "a"}', '{"title": "b"}', 'web',
          now() - interval '200 days', ${after.xact}::xid8)
      `.execute(ownerDb);
      await work();
      const now = await delivered();
      expect(now.filter((row) => row === after.rowId)).toHaveLength(1);
      expect(now.filter((row) => row === before.rowId)).toHaveLength(
        sent.filter((row) => row === before.rowId).length,
      );
    });

    it("queues its events beside a job a restore brought under the same number", async () => {
      await pool.query("delete from graphile_worker._private_jobs");
      const { table } = await scope();
      await withAudit(
        database,
        { userId: owner, tableId, source: "web", events: { depth: 0 } },
        async (tx) => {
          await sql`
            select graphile_worker.add_job(${TASKS.rowEvents}::text,
              '{"xact": "1", "depth": 0}'::json,
              job_key => 'row_events:' || pg_current_xact_id()::text)
          `.execute(tx);
          await sql`
            insert into ${sql.table(table.physicalName)} (title) values ('kept')
          `.execute(tx);
        },
      );
      expect(await queued(TASKS.rowEvents)).toHaveLength(2);
      await pool.query("delete from graphile_worker._private_jobs");
    });
  });
});
