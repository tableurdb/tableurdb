/**
 * Formulas against a real database. A chain of them, each reading the one
 * before: fifteen levels are computed, and the sixteenth is refused when
 * it is saved, with its reason, instead of being kept and reading blank.
 * And what a comparison to `BLANK()` says: what `IS_BLANK` says, so that a
 * zero is a number like any other; a box is blank until it is ticked; any
 * other comparison with a blank stays blank.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { loadEngine } from "./engine.js";
import { insertRows, readPage } from "./rows.js";
import { addColumn, insertBase, insertTable } from "./schema-ops.js";

const suffix = randomBytes(6).toString("hex");

/** Of a row that holds zero, of one that is filled, of one left blank. */
const FORMULAS: ReadonlyArray<[formula: string, values: unknown[]]> = [
  ["{Stock} = BLANK()", [false, false, true]],
  ["BLANK() = {Stock}", [false, false, true]],
  ["{Stock} <> BLANK()", [true, true, false]],
  [
    'IF({Stock} = BLANK(), "missing", "counted")',
    ["counted", "counted", "missing"],
  ],
  [
    'SWITCH({Stock}, BLANK(), "missing", 0, "none", "some")',
    ["none", "some", "missing"],
  ],
  ["{Name} = BLANK()", [false, false, true]],
  ["{Day} <> BLANK()", [true, true, false]],
  // Unticked, ticked, never touched.
  ["{Paid} = BLANK()", [true, false, true]],
  ["BLANK() = 0", [false, false, false]],
  ["BLANK() = BLANK()", [true, true, true]],
  ["{Stock} = 0", [true, false, null]],
  ["{Stock} > BLANK()", [null, null, null]],
];

describe("formulas in a database", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let ownerId = "";
  let tableId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("formula_chain");
    db = created.db;
    close = created.close;
    const owner = await db
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.org`, displayName: "Owner" })
      .returning("id")
      .executeTakeFirstOrThrow();
    ownerId = owner.id;
    const base = await insertBase(db, ownerId, { name: `Chain ${suffix}` });
    tableId = (
      await insertTable(db, ownerId, {
        baseId: base.id,
        name: "Steps",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "start", label: "Start", fieldType: "number" },
        ],
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  const add = (level: number) =>
    addColumn(db, ownerId, tableId, {
      name: `f${String(level)}`,
      label: `F${String(level)}`,
      fieldType: "formula",
      formulaSource:
        level === 1 ? "{Start} + 1" : `{F${String(level - 1)}} + 1`,
    });

  it("keeps fifteen levels and refuses the sixteenth, with its reason", async () => {
    for (let level = 1; level <= 15; level += 1) {
      await add(level);
    }
    await expect(add(16)).rejects.toMatchObject({ code: "formula_too_large" });
    // Nothing of the refused field was kept, and the table reads.
    const { engine } = await loadEngine(db, tableId, () => true);
    expect(engine.table.columns.map((column) => column.name)).not.toContain(
      "f16",
    );
    const page = await readPage(db, engine, { limit: 5 }, { total: true });
    expect([page.rows, page.total]).toEqual([[], 0]);
  });

  it("makes no table whose formulas would not compile, and one whose do", async () => {
    const baseId = (
      await db
        .selectFrom("dataTables")
        .select("baseId")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow()
    ).baseId;
    const chain = (levels: number) =>
      Array.from({ length: levels }, (_, index) => ({
        name: `g${String(index + 1)}`,
        label: `G${String(index + 1)}`,
        fieldType: "formula" as const,
        formulaSource: index === 0 ? "{Start} + 1" : `{G${String(index)}} + 1`,
      }));
    const made = (name: string, levels: number) =>
      insertTable(db, ownerId, {
        baseId,
        name,
        columns: [
          { name: "start", label: "Start", fieldType: "number" },
          ...chain(levels),
        ],
      });
    const tables = async () =>
      (
        await db
          .selectFrom("dataTables")
          .select("name")
          .where("baseId", "=", baseId)
          .execute()
      ).map((table) => table.name);
    await expect(made("Too deep", 16)).rejects.toMatchObject({
      code: "formula_too_large",
    });
    expect(await tables()).not.toContain("Too deep");
    await made("Deep enough", 15);
    expect(await tables()).toContain("Deep enough");
  });

  it("names the field that weighs most in a formula too long to keep", async () => {
    const formula = (name: string, label: string, formulaSource: string) =>
      addColumn(db, ownerId, tableId, {
        name,
        label,
        fieldType: "formula",
        formulaSource,
      });
    const sqrts = (times: number, inner: string) =>
      "SQRT(".repeat(times) + inner + ")".repeat(times);
    await formula("heavy", "Heavy", sqrts(14, "{Start}"));
    await formula("light", "Light", "{Start} * 2");
    // Kept, and read, each on its own.
    await formula("both", "Both", "{Heavy} + {Light}");
    await expect(
      formula("over", "Over", sqrts(4, "{Light} + {Heavy}")),
    ).rejects.toMatchObject({ code: "formula_too_large", detail: "Heavy" });
  });

  it("compares to a blank as IS_BLANK asks, a zero included", async () => {
    const base = await insertBase(db, ownerId, { name: `Blanks ${suffix}` });
    const items = await insertTable(db, ownerId, {
      baseId: base.id,
      name: "Items",
      columns: [
        { name: "name", label: "Name", fieldType: "text" },
        { name: "stock", label: "Stock", fieldType: "number" },
        { name: "day", label: "Day", fieldType: "date" },
        { name: "paid", label: "Paid", fieldType: "boolean" },
        ...FORMULAS.map(([formulaSource], index) => ({
          name: `f${String(index)}`,
          label: `F${String(index)}`,
          fieldType: "formula" as const,
          formulaSource,
        })),
      ],
    });
    const { engine } = await loadEngine(db, items.id, () => true);
    await insertRows(
      db,
      engine,
      {
        userId: ownerId,
        tableId: items.id,
        physicalName: engine.table.physicalName,
        baseId: base.id,
        reason: null,
        source: "app",
      },
      [
        { name: "Nut", stock: "0", day: "2026-01-02", paid: false },
        { name: "Bolt", stock: "5", day: "2026-01-02", paid: true },
        {},
      ],
    );
    const { rows } = await readPage(db, engine, { limit: 5 }, { total: false });
    expect(
      FORMULAS.map(([formula], index) => [
        formula,
        rows.map((row) => row[`f${String(index)}`]),
      ]),
    ).toEqual(FORMULAS);
  });
});
