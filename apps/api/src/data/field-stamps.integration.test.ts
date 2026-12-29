import { randomBytes } from "node:crypto";
import {
  buildCreateTable,
  buildInsert,
  buildSetStamps,
  buildSetStatus,
  buildUpdate,
  type FieldStamp,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { runRows, withAudit } from "./audit-context.js";

const columns = [
  { name: "price", fieldType: "number" as const, config: {} },
  { name: "stage", fieldType: "text" as const, config: {} },
  {
    name: "tags",
    fieldType: "multi_select" as const,
    config: { options: [{ name: "new", color: "blue" as const }] },
  },
  { name: "paid", fieldType: "boolean" as const, config: {} },
];

const AT: FieldStamp = {
  column: "tableurdb_at_priced",
  keeps: "at",
  fields: ["price", "stage"],
};
const BY: FieldStamp = {
  column: "tableurdb_by_priced",
  keeps: "by",
  fields: ["price"],
};

describe("the last change of chosen fields, kept by the database", () => {
  let db: Database;
  let owner: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let table = "";
  let ada = "";
  let sam = "";

  const set = async (stamps: readonly FieldStamp[]) => {
    const { text, values } = buildSetStamps({ table, stamps });
    await owner.query(text, [...values]);
  };
  const write = async (
    userId: string,
    id: string,
    values: Record<string, unknown>,
    context: { keepRowState?: boolean } = {},
  ) => {
    await withAudit(db, { userId, tableId: userId, ...context }, (tx) =>
      runRows(tx, buildUpdate({ table, columns, id, values: values as never })),
    );
  };
  const add = async (values: Record<string, unknown>) => {
    const rows = await withAudit(db, { userId: ada, tableId: ada }, (tx) =>
      runRows(tx, buildInsert({ table, columns, values: values as never })),
    );
    return String(rows[0]?.id);
  };
  const held = async (id: string) =>
    (
      await owner.query<{ at: Date | null; by: string | null; row: Date }>(
        `select "tableurdb_at_priced" as at, "tableurdb_by_priced" as by,
                "tableurdb_updated_at" as row from "${table}" where id = $1`,
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    const created = await createTestDatabase("field_stamps");
    db = created.db;
    owner = created.owner.pool;
    close = created.close;
    const people = await db
      .insertInto("users")
      .values(
        ["Ada", "Sam"].map((displayName) => ({
          email: `${displayName}@example.org`.toLowerCase(),
          displayName,
        })),
      )
      .returning("id")
      .execute();
    [ada = "", sam = ""] = people.map((person) => person.id);
  });

  beforeEach(async () => {
    table = `t_${randomBytes(8).toString("hex")}`;
    for (const { text, values } of buildCreateTable({ table, columns })) {
      await owner.query(text, [...values]);
    }
  });

  afterAll(async () => {
    await close?.();
  });

  it("moves when a followed field changes, and not when another does", async () => {
    await set([AT, BY]);
    const id = await add({ price: "10" });
    const made = await held(id);
    expect(made).toMatchObject({ at: made?.row, by: ada });

    // Another field: the row changed, these fields did not.
    await write(sam, id, { tags: ["new"] });
    const after = await held(id);
    expect(after?.row.getTime()).toBeGreaterThan(made?.row.getTime() ?? 0);
    expect(after).toMatchObject({ at: made?.at, by: ada });

    // The same value again is no change.
    await write(sam, id, { price: "10" });
    expect(await held(id)).toMatchObject({ at: made?.at, by: ada });

    // One of two followed: the date moves, the author of the price stays.
    await write(sam, id, { stage: "Won" });
    const staged = await held(id);
    expect(staged).toMatchObject({ at: staged?.row, by: ada });
    await write(sam, id, { price: "12" });
    expect(await held(id)).toMatchObject({ by: sam });

    // Emptied is changed.
    await write(ada, id, { price: null });
    expect(await held(id)).toMatchObject({ by: ada });
  });

  it("says nothing of a row whose followed fields were never filled", async () => {
    await set([{ ...AT, fields: ["tags", "paid", "stage"] }, BY]);
    const id = await add({ price: null, tags: [], paid: false });
    expect(await held(id)).toMatchObject({ at: null, by: null });
    // An empty list for nothing, and a box unticked, are still empty.
    await write(sam, id, { tags: null, paid: null });
    expect(await held(id)).toMatchObject({ at: null });
    await write(sam, id, { paid: true });
    const ticked = await held(id);
    expect(ticked).toMatchObject({ at: ticked?.row });
  });

  it("leaves the rows there are without a date, and out of the trail", async () => {
    const id = await add({ price: "10" });
    const events = async () =>
      Number(
        (
          await owner.query<{ n: string }>(
            "select count(*) as n from audit_events where record_id = $1",
            [id],
          )
        ).rows[0]?.n,
      );
    const before = await events();
    await set([AT, BY]);
    expect(await held(id)).toMatchObject({ at: null, by: null });
    expect(await events()).toBe(before);
  });

  it("keeps the dates of a row put back, and of a row that changes status", async () => {
    await set([AT, BY]);
    const id = await add({ price: "10" });
    const made = await held(id);
    await write(sam, id, { price: "11" }, { keepRowState: true });
    expect(await held(id)).toMatchObject({ at: made?.at, by: ada });
    await withAudit(db, { userId: sam, tableId: sam, action: "submit" }, (tx) =>
      runRows(tx, buildSetStatus({ table, id, status: "submitted" })),
    );
    expect(await held(id)).toMatchObject({ at: made?.at, by: ada });
  });

  it("follows the list it is given: another choice, one less, none", async () => {
    await set([AT, BY]);
    const id = await add({ price: "10" });
    const made = await held(id);
    // Another choice keeps what is known already.
    await set([{ ...AT, fields: ["tags"] }, BY]);
    await write(sam, id, { stage: "Won" });
    expect(await held(id)).toMatchObject({ at: made?.at });
    await write(sam, id, { tags: ["new"] });
    expect((await held(id))?.at?.getTime()).toBeGreaterThan(
      made?.at?.getTime() ?? 0,
    );

    const stamps = async () =>
      (
        await owner.query<{ name: string }>(
          `select attname as name from pg_attribute
            where attrelid = $1::text::regclass and not attisdropped
              and attname ~ '^tableurdb_(at|by)_' order by 1`,
          [table],
        )
      ).rows.map((row) => row.name);
    await set([BY]);
    expect(await stamps()).toEqual(["tableurdb_by_priced"]);
    await set([]);
    expect(await stamps()).toEqual([]);
    await write(sam, id, { price: "12" });
  });

  it("refuses a name outside its prefix, and a field the table lacks", async () => {
    const refused = async (stamps: unknown) =>
      expect(
        owner.query("select tableurdb_set_stamps($1, $2)", [
          table,
          JSON.stringify(stamps),
        ]),
      ).rejects.toThrow(/Invalid column/);
    await refused([{ ...AT, column: "tableurdb_updated_at" }]);
    await refused([{ ...AT, column: "price" }]);
    await refused([{ ...AT, keeps: "by" }]);
    await refused([{ ...AT, fields: null }]);
    await refused([{ ...AT, fields: ["gone"] }]);
    await refused([{ ...AT, fields: ["price,stage"] }]);
    await refused([{ ...AT, fields: ["tableurdb_updated_at"] }]);
    await refused({ column: "tableurdb_at_priced" });
  });

  it("is not for a role the application did not name", async () => {
    const { rows } = await owner.query<{ open: boolean }>(
      `select exists (
         select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where p.proname = 'tableurdb_set_stamps' and a.grantee = 0
       ) as open`,
    );
    expect(rows[0]?.open).toBe(false);
  });
});
