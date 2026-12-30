/**
 * A large native table's total read from PostgreSQL's statistics (ADR
 * 0005), against a real database: taken before the table grew, they may
 * say fewer rows than a page has already passed. The total said is never
 * below the rows read up to the end of the page.
 */
import { randomBytes } from "node:crypto";
import { keyRing } from "../auth/key-ring.js";
import { runStatement, type Database } from "@tableurdb/db";
import { sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadBindings } from "../auth/access.js";
import { listRecords } from "../public-api/operations.js";
import { ReadBudget, ReadMemory } from "../read-budget.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { loadEngine } from "./engine.js";
import { inOneSnapshot, readPage, readTransaction } from "./rows.js";
import { insertBase, insertTable } from "./schema-ops.js";

const suffix = randomBytes(6).toString("hex");

describe("the estimated total of a large table", () => {
  let db: Database;
  let asOwner: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let tableId = "";
  let physical = "";

  async function grow(from: number, to: number) {
    await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
      sql
        .raw(
          `insert into "${physical}" ("k") select 'k' || i from generate_series(${String(from + 1)}, ${String(to)}) i`,
        )
        .execute(tx),
    );
  }

  async function page(offset: number, exact = false) {
    const { engine } = await loadEngine(db, tableId, () => true);
    return readPage(
      db,
      engine,
      { offset, limit: 100 },
      { total: true, ...(exact ? { countUpTo: Infinity } : {}) },
    );
  }

  beforeAll(async () => {
    const created = await createTestDatabase("estimated_total");
    db = created.db;
    asOwner = created.owner.db;
    close = created.close;
    owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.org`, displayName: "Olive" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const baseId = (await insertBase(db, owner, { name: "Stock" })).id;
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Items",
        columns: [{ name: "k", label: "K", fieldType: "text" }],
      })
    ).id;
    physical = (
      await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow()
    ).physicalName;
    // Statistics taken at 10,500 rows, then left as they are while the
    // table grows: autovacuum would otherwise catch up within a minute.
    await sql
      .raw(`alter table "${physical}" set (autovacuum_enabled = false)`)
      .execute(asOwner);
    await grow(0, 10_500);
    await sql.raw(`analyze "${physical}"`).execute(asOwner);
    await grow(10_500, 12_000);
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("says at least the rows a page has reached, past stale statistics", async () => {
    const first = await page(0);
    expect(first.totalEstimated).toBe(true);
    expect(first.total).toBeLessThan(12_000);
    const last = await page(11_900);
    expect(last.rows).toHaveLength(100);
    expect(last).toMatchObject({ total: 12_000, totalEstimated: true });
  });

  it("says no more rows than a page past the end has skipped", async () => {
    const { total } = await page(0);
    // The statistics', not the offset: nothing says the table goes so far.
    expect(await page(1_000_000)).toMatchObject({
      rows: [],
      total,
      totalEstimated: true,
    });
    expect(await page(1_000_000, true)).toMatchObject({
      total: 12_000,
      totalEstimated: false,
    });
  });

  it("is counted for the first rows of each group: the statistics say the whole table's", async () => {
    const { engine } = await loadEngine(db, tableId, () => true);
    expect(
      await readPage(
        db,
        engine,
        {
          groupBy: [{ column: "k", direction: "asc" }],
          firstOfGroups: 3,
          limit: 100,
        },
        { total: true, groups: "none" },
      ),
    ).toMatchObject({ total: 12_000, totalEstimated: false });
  });

  it("is counted for the rows behind a figure, which are a part of the table", async () => {
    const { engine } = await loadEngine(db, tableId, () => true);
    const groups = [{ column: "k", keys: ["k1", "k2", "k3"] }];
    expect(
      await readPage(
        db,
        engine,
        { behind: { groups }, limit: 2 },
        { total: true },
      ),
    ).toMatchObject({ total: 3, totalEstimated: false });
  });

  it("is counted for a program that reads by the total, and said when it is not", async () => {
    const deps = {
      db,
      bus: recordingBus().bus,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
    const person = {
      id: owner,
      email: `owner-${suffix}@example.org`,
      displayName: "Olive",
      isAdmin: false,
      isSupport: false,
      isAuditor: false,
      instanceRoles: [],
    };
    const bindings = await loadBindings(db, owner);
    const list = async (query: Record<string, unknown>) => {
      const { records, ...said } = await listRecords(
        deps,
        { user: person, bindings },
        tableId,
        { limit: "1000", ...query },
      );
      return { read: records.length, ...said };
    };
    // The statistics say 10,500: a reader who stopped there lost the rest.
    expect(await list({})).toEqual({
      read: 1000,
      total: 12_000,
      totalEstimated: false,
      offset: 0,
      next: expect.any(String) as string,
    });
    let read = 0;
    for (let total = 1; read < total;) {
      const page = await list({ offset: String(read) });
      read += page.read;
      total = page.total;
    }
    expect(read).toBe(12_000);
    // Past a million by its statistics, a table is not counted unasked.
    const says = async (rows: number) => {
      await sql`select pg_restore_relation_stats('schemaname', 'public', 'relname', ${physical}::text, 'reltuples', ${rows}::real)`.execute(
        asOwner,
      );
    };
    await says(2_000_000);
    try {
      expect(await list({})).toMatchObject({
        total: 2_000_000,
        totalEstimated: true,
      });
      for (const exactTotal of ["true", true]) {
        expect(await list({ exactTotal })).toMatchObject({
          total: 12_000,
          totalEstimated: false,
        });
      }
      await expect(list({ exactTotal: "yes" })).rejects.toMatchObject({
        code: "invalid_query",
        detail: "exactTotal",
      });
    } finally {
      await says(10_500);
    }
  });

  it("keeps the page, and the transaction it is read in, when its count runs past the time limit", async () => {
    const { engine } = await loadEngine(db, tableId, () => true);
    // The count's place is taken by a statement the server stops as it
    // stops one past the read's limit, brought down to 20 ms for it alone.
    type Query = (this: pg.Client, ...sent: unknown[]) => unknown;
    const query = Object.getOwnPropertyDescriptor(pg.Client.prototype, "query")
      ?.value as Query;
    let counts = 0;
    const asked: string[] = [];
    const stopping: Query = function (...sent) {
      const [first] = sent;
      const text =
        typeof first === "string"
          ? first
          : ((first as { text?: string }).text ?? "");
      asked.push(text);
      if (!/count\(\*\)/.test(text)) return query.apply(this, sent);
      counts += 1;
      return (async () => {
        await query.call(this, "set local statement_timeout = '20ms'");
        return query.call(this, "select pg_sleep(2)");
      })();
    };
    const stopped = vi
      .spyOn(pg.Client.prototype, "query")
      .mockImplementation(stopping);
    try {
      const alone = await page(0, true);
      expect(alone.rows).toHaveLength(100);
      // The statistics' count, taken before the table grew to 12,000.
      expect(alone.totalEstimated).toBe(true);
      expect(alone.total).toBeLessThan(12_000);
      // Nothing follows the count in the page's own transaction, which
      // opened with its limit: no savepoint is paid for.
      expect(asked).toContain("begin; set local statement_timeout = '15s'");
      expect(asked.filter((text) => /savepoint/.test(text))).toEqual([]);
      expect(asked.at(-1)).toBe("commit");
      asked.length = 0;
      // Read with other pages in one snapshot, it leaves them their
      // transaction: the next one still answers.
      const next = await inOneSnapshot(db, engine, async (within) => {
        const counted = await readPage(
          within,
          engine,
          { offset: 0, limit: 100 },
          { total: true, countUpTo: Infinity },
        );
        expect(counted.totalEstimated).toBe(true);
        return readPage(
          within,
          engine,
          { offset: 100, limit: 100 },
          { total: false },
        );
      });
      expect(next.rows).toHaveLength(100);
      expect(asked.filter((text) => /savepoint/.test(text))).toEqual([
        "savepoint page_total",
        "rollback to savepoint page_total",
      ]);
      // Both counts were asked for, and stopped.
      expect(counts).toBe(2);
    } finally {
      stopped.mockRestore();
    }
  });

  it("keeps the page when its groups run past the time limit, for who does without them", async () => {
    const { engine } = await loadEngine(db, tableId, () => true);
    type Query = (this: pg.Client, ...sent: unknown[]) => unknown;
    const query = Object.getOwnPropertyDescriptor(pg.Client.prototype, "query")
      ?.value as Query;
    // As above, for the groups' statement, read by a cursor under a budget.
    const slowing: Query = function (...sent) {
      const cursor = sent[0] as { text?: string; values?: unknown[] };
      const text = typeof sent[0] === "string" ? sent[0] : cursor.text;
      if (!/ group by /.test(text ?? "")) return query.apply(this, sent);
      const limited = query.call(this, "set local statement_timeout = '20ms'");
      if (typeof sent[0] === "string") {
        return (limited as Promise<unknown>).then(() =>
          query.call(this, "select pg_sleep(2)"),
        );
      }
      cursor.text = "select pg_sleep(2)";
      cursor.values = [];
      return query.apply(this, sent);
    };
    const slow = vi
      .spyOn(pg.Client.prototype, "query")
      .mockImplementation(slowing);
    const grouped = (within: Database, groupsInTime: boolean, budget?: true) =>
      readPage(
        within,
        engine,
        { limit: 100, groupBy: [{ column: "k", direction: "asc" }] },
        {
          total: true,
          countUpTo: Infinity,
          groups: "starts",
          groupsInTime,
          ...(budget
            ? { budget: new ReadBudget(new ReadMemory(1e9), 1e9) }
            : {}),
        },
      );
    try {
      for (const budget of [undefined, true] as const) {
        const page = await grouped(db, true, budget);
        expect(page.rows).toHaveLength(100);
        expect(page.groups).toEqual([]);
        // The count that follows still answers, and so does a transaction
        // that holds other reads.
        expect(page).toMatchObject({ total: 12_000, totalEstimated: false });
        const shared = await inOneSnapshot(db, engine, (within) =>
          grouped(within, true, budget),
        );
        expect(shared).toMatchObject({ total: 12_000, groups: [] });
        // Asked for without that, they are owed.
        await expect(grouped(db, false, budget)).rejects.toMatchObject({
          code: "read_timeout",
        });
      }
    } finally {
      slow.mockRestore();
    }
  });

  it("reads under its own time limit, which ends with its transaction", async () => {
    const { engine } = await loadEngine(db, tableId, () => true);
    const limit = (rows: Record<string, unknown>[]) =>
      rows[0]?.statement_timeout;
    const show = { text: "show statement_timeout", values: [] };
    const within = await readTransaction(db, engine, async (run) =>
      limit(await run(show)),
    );
    expect(within).toBe("15s");
    // Outside it the pool's own limit holds again: the pool gives next
    // the connection given back last, the read's.
    expect(limit(await runStatement(db, show))).toBe("1min");
  });

  it("says the rows a page shorter than its limit ends with, as they are", async () => {
    const short = await page(11_950);
    expect(short.rows).toHaveLength(50);
    expect(short).toMatchObject({ total: 12_000, totalEstimated: false });
    // An empty page past them says nothing of how many came before it.
    const past = await page(12_100);
    expect(past.rows).toHaveLength(0);
    expect(past.totalEstimated).toBe(true);
  });

  it("counts exactly when asked, whatever the statistics say", async () => {
    expect(await page(0, true)).toMatchObject({
      total: 12_000,
      totalEstimated: false,
    });
  });
});
