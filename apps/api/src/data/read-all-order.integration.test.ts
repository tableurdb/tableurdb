/**
 * A table read whole in the order of its groups and sorts, against a real
 * database: the rows, and their order, are those its pages give one by one,
 * though it is put in order once.
 */
import { randomBytes } from "node:crypto";
import type { ReadSpec } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { readAll } from "./data-ops.js";
import { loadEngine } from "./engine.js";
import { readPage, rowPlace } from "./rows.js";
import { addColumn, insertBase, insertTable } from "./schema-ops.js";

const suffix = randomBytes(6).toString("hex");
const ROWS = 2_300;
const FIELDS = ["title", "team", "size", "twice"];

type Order = Omit<ReadSpec, "limit" | "offset" | "after" | "fields">;

describe("a table read whole in an order of its own", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let tableId = "";

  const engineOf = async () =>
    (await loadEngine(db, tableId, () => true)).engine;

  const whole = async (within: Database, order: Order, max?: number) => {
    const rows: Record<string, unknown>[] = [];
    const pages: number[] = [];
    await readAll(
      within,
      await engineOf(),
      FIELDS,
      (page) => {
        rows.push(...page);
        pages.push(page.length);
      },
      order,
      max,
    );
    return { rows, pages };
  };

  const byPages = async (order: Order) => {
    const engine = await engineOf();
    const rows: Record<string, unknown>[] = [];
    for (let offset = 0; ; offset += 1_000) {
      const page = await readPage(
        db,
        engine,
        { ...order, fields: FIELDS, limit: 1_000, offset },
        { total: false, groups: "none" },
      );
      rows.push(...page.rows);
      if (page.rows.length < 1_000) return rows;
    }
  };

  beforeAll(async () => {
    const created = await createTestDatabase("read_all_order");
    db = created.db;
    close = created.close;
    const { id: owner } = await db
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.org`, displayName: "Olive" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const { id: baseId } = await insertBase(db, owner, { name: "Stock" });
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Boxes",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "team", label: "Team", fieldType: "text" },
          { name: "size", label: "Size", fieldType: "number" },
        ],
      })
    ).id;
    await addColumn(db, owner, tableId, {
      name: "twice",
      label: "Twice",
      fieldType: "formula",
      formulaSource: "{size} * 2",
    });
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    await withAudit(db, { userId: owner, tableId, source: "web" }, (tx) =>
      sql
        .raw(
          `insert into "${physicalName}" ("title", "team", "size")
           select 'box ' || i, (array['North', 'South', null])[i % 3 + 1], i % 7
             from generate_series(1, ${String(ROWS)}) i`,
        )
        .execute(tx),
    );
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it.each<[string, Order]>([
    ["a sort that leaves many together", { sort: [desc("size")] }],
    ["groups, then a sort", { groupBy: [asc("team")], sort: [desc("size")] }],
    ["a sort by a formula", { sort: [asc("twice"), desc("title")] }],
    ["the newest first", { newestFirst: true }],
    [
      "a filter and a search",
      {
        filter: {
          conjunction: "and",
          conditions: [{ column: "team", op: "is", value: "North" }],
        },
        search: "box 1",
        sort: [desc("title")],
      },
    ],
  ])("gives its pages' rows, in their order: %s", async (_, order) => {
    const { rows, pages } = await whole(db, order);
    expect(rows).toEqual(await byPages(order));
    expect(rows.length).toBeGreaterThan(300);
    expect(Math.max(...pages)).toBeLessThanOrEqual(1_000);
  });

  it.each<[string, Order]>([
    ["as they were made", {}],
    ["a sort that leaves many together", { sort: [desc("size")] }],
    ["groups, then a sort", { groupBy: [asc("team")], sort: [desc("size")] }],
    ["a sort by a formula", { sort: [asc("twice"), desc("title")] }],
    ["a search", { search: "box 1", sort: [desc("title")] }],
  ])("places a row where its pages give it: %s", async (_, order) => {
    const engine = await engineOf();
    const rows = await byPages(order);
    for (const at of [0, 1, 417, rows.length - 1]) {
      const id = String(rows[at]?.id);
      expect(
        await rowPlace(db, engine, { ...order, limit: 1 }, id),
        String(at),
      ).toBe(at);
    }
  });

  it("places no row the read leaves out, and gives up on one too long to find", async () => {
    const engine = await engineOf();
    const [first] = await byPages({ search: "box 2" });
    const id = String(first?.id);
    const read = { search: "nothing like it", limit: 1 };
    expect(await rowPlace(db, engine, read, id)).toBeNull();
    // Held by another transaction, as long as a large table would take.
    const table = sql.table(engine.table.physicalName);
    const slow = await db.transaction().execute(async (tx) => {
      await sql`lock table ${table} in access exclusive mode`.execute(tx);
      const asked = performance.now();
      const place = await rowPlace(db, engine, { limit: 1 }, id);
      return { place, waited: performance.now() - asked };
    });
    expect(slow.place).toBeUndefined();
    expect(slow.waited).toBeGreaterThan(1_500);
    expect(slow.waited).toBeLessThan(10_000);
  });

  it("says that a view keeps no row", async () => {
    const { rows, pages } = await whole(db, {
      search: "nothing like it",
      sort: [asc("title")],
    });
    expect(rows).toEqual([]);
    expect(pages).toEqual([0]);
  });

  it("reads one table whole while another read of the same transaction goes on", async () => {
    const order = { sort: [asc("title")] };
    const engine = await engineOf();
    const inner: number[] = [];
    let outer = 0;
    await db.transaction().execute((tx) =>
      readAll(
        tx,
        engine,
        FIELDS,
        async (page) => {
          outer += page.length;
          inner.push((await whole(tx, order)).rows.length);
        },
        order,
      ),
    );
    expect(outer).toBe(ROWS);
    expect(inner).toEqual([ROWS, ROWS, ROWS]);
  });

  it("refuses one row past the ceiling, and leaves its transaction usable", async () => {
    const order = { sort: [asc("title")] };
    await db.transaction().execute(async (tx) => {
      await expect(whole(tx, order, ROWS - 1)).rejects.toMatchObject({
        code: "too_many_rows",
      });
      expect((await whole(tx, order, ROWS)).rows).toHaveLength(ROWS);
      expect((await whole(tx, order)).rows).toHaveLength(ROWS);
    });
  });
});

function asc(column: string) {
  return { column, direction: "asc" as const };
}

function desc(column: string) {
  return { column, direction: "desc" as const };
}
