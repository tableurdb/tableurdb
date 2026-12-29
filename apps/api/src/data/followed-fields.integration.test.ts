/**
 * A field that tells when, or by whom, chosen fields of a row last changed
 * (ADR 0274), through the life of a table: made, changed, deleted, put
 * back, copied, and read from a restore point.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ColumnDefinition, madeNames } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DiskStore } from "../files/index.js";
import { createTestDatabase } from "../test-database.js";
import { duplicateTable } from "./data-ops.js";
import { loadEngine } from "./engine.js";
import { stampsOf } from "./field-stamps.js";
import { addRelation } from "./relations.js";
import { makeRestorePoint, restoreFromPoint } from "./restore-points.js";
import {
  deleteRows,
  insertRows,
  readPage,
  restoreRows,
  updateRows,
} from "./rows.js";
import {
  addColumn,
  insertBase,
  insertTable,
  purgeColumn,
  updateColumn,
} from "./schema-ops.js";
import { restoreColumn, trashColumn } from "./trash.js";

const columns: ColumnDefinition[] = [
  { name: "name", label: "Name", fieldType: "text" },
  { name: "price", label: "Price", fieldType: "number" },
  { name: "stage", label: "Stage", fieldType: "text" },
];
const moved: ColumnDefinition = {
  name: "moved",
  label: "Moved",
  fieldType: "last_modified_time",
  config: { watch: ["price", "stage"] },
};
const mover: ColumnDefinition = {
  name: "mover",
  label: "Mover",
  fieldType: "last_modified_by",
  config: { watch: ["price"] },
};

describe("a field that follows others", () => {
  let db: Database;
  let files: DiskStore;
  let close: (() => Promise<void>) | undefined;
  let ada = "";
  let sam = "";
  let baseId = "";
  let tableId = "";

  const tableOf = (id = tableId) =>
    db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  const context = async (userId: string) => {
    const { physicalName } = await tableOf();
    return { userId, tableId, physicalName, baseId, reason: null, source: "t" };
  };
  const rowsOf = async (id = tableId) => {
    const { engine } = await loadEngine(db, id, () => true);
    return (await readPage(db, engine, { limit: 100 }, { total: false })).rows;
  };
  const row = async (id: string) =>
    (await rowsOf()).find((item) => item.id === id);
  const add = async (values: Record<string, string>) => {
    const { engine } = await loadEngine(db, tableId, () => true);
    const [id = ""] = await insertRows(db, engine, await context(ada), [
      values,
    ]);
    return id;
  };
  const write = async (
    userId: string,
    rowId: string,
    values: Record<string, string | null>,
  ) => {
    const { engine } = await loadEngine(db, tableId, () => true);
    await updateRows(db, engine, await context(userId), [{ rowId, values }]);
  };
  const columnId = async (name: string) =>
    (
      await db
        .selectFrom("dataColumns")
        .select("id")
        .where("tableId", "=", tableId)
        .where("name", "=", name)
        .executeTakeFirstOrThrow()
    ).id;
  const change = async (name: string, config: Record<string, unknown>) =>
    updateColumn(db, ada, await tableOf(), { name, config });

  beforeAll(async () => {
    const created = await createTestDatabase("followed_fields");
    db = created.db;
    close = created.close;
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-")));
    [ada = "", sam = ""] = (
      await db
        .insertInto("users")
        .values(
          ["Ada", "Sam"].map((displayName) => ({
            email: `${displayName}@example.org`.toLowerCase(),
            displayName,
          })),
        )
        .returning("id")
        .execute()
    ).map((person) => person.id);
  });

  beforeEach(async () => {
    baseId = (await insertBase(db, ada, { name: "Orders" })).id;
    tableId = (
      await insertTable(db, ada, {
        baseId,
        name: "Orders",
        columns: [...columns, moved, mover],
      })
    ).id;
  });

  afterAll(async () => {
    await close?.();
  });

  it("tells their last change, where the row's own date moves with any", async () => {
    await addColumn(db, ada, tableId, {
      name: "any",
      label: "Any",
      fieldType: "last_modified_time",
    });
    const id = await add({ name: "Acme", price: "10" });
    const made = await row(id);
    expect(made?.moved).toBe(made?.any);
    expect(made?.mover).toBe(ada);
    await write(sam, id, { name: "Acme Ltd" });
    const renamed = await row(id);
    expect(renamed?.any).not.toBe(made?.any);
    expect(renamed).toMatchObject({ moved: made?.moved, mover: ada });
    await write(sam, id, { price: "12" });
    const priced = await row(id);
    expect(priced?.moved).toBe(priced?.any);
    expect(priced?.mover).toBe(sam);
  });

  it("is added to rows that have no date yet, and takes another choice", async () => {
    const id = await add({ price: "10" });
    await addColumn(db, ada, tableId, { ...moved, name: "late", label: "L" });
    expect((await row(id))?.late).toBeNull();
    await write(sam, id, { price: "11" });
    const first = (await row(id))?.late;
    expect(first).not.toBeNull();

    await change("late", { watch: ["name"] });
    await write(sam, id, { price: "12" });
    expect((await row(id))?.late).toBe(first);
    await write(sam, id, { name: "Acme" });
    expect((await row(id))?.late).not.toBe(first);

    // The whole row again: its own date, and no column left behind.
    await change("late", {});
    expect((await stampsOf(db, tableId)).map((stamp) => stamp.column)).toEqual([
      "tableurdb_at_moved",
      "tableurdb_by_mover",
    ]);
    await write(sam, id, { stage: "Won" });
    const last = await row(id);
    expect(last?.late).toBe(last?.moved);
  });

  it("refuses to follow a field that is not there, or that the row does not hold", async () => {
    await addColumn(db, ada, tableId, {
      name: "double",
      label: "Double",
      fieldType: "formula",
      formulaSource: "{Price} * 2",
    });
    const following = (watch: string[]) =>
      addColumn(db, ada, tableId, {
        ...moved,
        name: "other",
        label: "Other",
        config: { watch },
      });
    await expect(following(["gone"])).rejects.toMatchObject({
      code: "unknown_column",
    });
    await expect(following(["price", "double"])).rejects.toMatchObject({
      code: "field_not_followed",
    });
    await expect(following(["moved"])).rejects.toMatchObject({
      code: "field_not_followed",
    });
    await expect(change("moved", { watch: ["gone"] })).rejects.toMatchObject({
      code: "unknown_column",
    });
    await expect(
      insertTable(db, ada, {
        baseId,
        name: "Refused",
        columns: [{ ...moved, config: { watch: ["later"] } }],
      }),
    ).rejects.toMatchObject({ code: "unknown_column" });
  });

  it("holds the fields it follows, and misses nothing while in the trash", async () => {
    const id = await add({ price: "10" });
    const table = await tableOf();
    await expect(trashColumn(db, ada, table, "price")).rejects.toMatchObject({
      code: "column_in_use",
      detail: "Moved, Mover",
    });
    const mover = await columnId("mover");
    await trashColumn(db, ada, table, "mover");
    await write(sam, id, { price: "11" });
    await restoreColumn(db, ada, mover);
    expect((await row(id))?.mover).toBe(sam);

    // Deleted for good, its column goes; the other's stays.
    await trashColumn(db, ada, table, "mover");
    await purgeColumn(db, ada, mover);
    expect((await stampsOf(db, tableId)).map((stamp) => stamp.column)).toEqual([
      "tableurdb_at_moved",
    ]);
    await write(sam, id, { price: "12" });
  });

  it("does not come back without a field it followed", async () => {
    const table = await tableOf();
    const [movedId, moverId] = [
      await columnId("moved"),
      await columnId("mover"),
    ];
    await trashColumn(db, ada, table, "moved");
    await trashColumn(db, ada, table, "mover");
    const price = await columnId("price");
    await trashColumn(db, ada, table, "price");
    await expect(restoreColumn(db, ada, moverId)).rejects.toMatchObject({
      code: "unknown_column",
    });
    await purgeColumn(db, ada, price);
    await expect(restoreColumn(db, ada, movedId)).rejects.toMatchObject({
      code: "unknown_column",
    });
    // The rows are still written: what is gone is no longer looked at.
    const id = await add({ name: "Acme" });
    await write(sam, id, { stage: "Won" });
  });

  it("keeps the fields someone could not see when they change the others", async () => {
    await updateColumn(db, ada, await tableOf(), {
      name: "moved",
      config: { watch: ["name"] },
      hidden: ["price"],
    });
    const { config } = await db
      .selectFrom("dataColumns")
      .select("config")
      .where("id", "=", await columnId("moved"))
      .executeTakeFirstOrThrow();
    expect(config).toEqual({ watch: ["name", "price"] });
  });

  it("follows a link to one row, and refuses one to several", async () => {
    const link = await addRelation(db, ada, {
      tableId,
      label: "Parent",
      kind: "one_to_many",
      targetTableId: tableId,
    });
    const several = await addRelation(db, ada, {
      tableId,
      label: "Others",
      kind: "many_to_many",
      targetTableId: tableId,
    });
    await expect(
      change("moved", { watch: [several.name] }),
    ).rejects.toMatchObject({ code: "field_not_followed" });
    await change("moved", { watch: [link.name] });
    const id = await add({ price: "10" });
    expect((await row(id))?.moved).toBeNull();

    // A copy follows its own link, with the dates of the rows it copies.
    const copy = await duplicateTable(db, ada, await tableOf(), {
      name: "Copy",
      withData: true,
    });
    const [stamp] = await stampsOf(db, copy.id);
    expect(stamp).toMatchObject({ fields: [link.name] });
    expect((await rowsOf(copy.id)).map((item) => item.moved)).toEqual([null]);
  });

  it("keeps the dates and the authors of a table's copy, and of a deleted row put back", async () => {
    const id = await add({ price: "10" });
    await write(sam, id, { price: "11" });
    await write(ada, id, { name: "Acme" });
    const held = await row(id);
    const copy = await duplicateTable(db, ada, await tableOf(), {
      name: "Copy",
      withData: true,
    });
    expect(await rowsOf(copy.id)).toMatchObject([
      { moved: held?.moved, mover: sam },
    ]);

    await deleteRows(db, await context(ada), [id]);
    const { engine } = await loadEngine(db, tableId, () => true);
    await restoreRows(db, engine, await context(ada), [id]);
    expect(await row(id)).toMatchObject({ moved: held?.moved, mover: sam });
  });

  it("comes back from a restore point as it was", async () => {
    const id = await add({ price: "10" });
    await write(sam, id, { price: "11" });
    const held = await row(id);
    const point = await makeRestorePoint(
      { db, files, maxRows: 1_000 },
      { userId: ada, baseId },
    );
    await write(ada, id, { price: "12" });
    const { baseId: back } = await restoreFromPoint(
      { db, files, maxRows: 1_000, maxFileBytes: 1_000, names: madeNames() },
      { userId: ada, restorePointId: point.id },
    );
    const table = await db
      .selectFrom("dataTables")
      .select("id")
      .where("baseId", "=", back)
      .executeTakeFirstOrThrow();
    expect(await rowsOf(table.id)).toMatchObject([
      { price: "11", moved: held?.moved, mover: sam },
    ]);
  });
});
