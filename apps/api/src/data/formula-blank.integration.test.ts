/**
 * What a formula says of a blank, against a real database: a comparison to
 * `BLANK()` asks what `IS_BLANK` asks, so that a zero is a number like any
 * other; a box is blank until it is ticked; any other comparison with a
 * blank stays blank.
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

describe("a formula and a blank", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let ownerId = "";
  let tableId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("formula_blank");
    db = created.db;
    close = created.close;
    ownerId = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.org`, displayName: "Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const base = await insertBase(db, ownerId, { name: `Blanks ${suffix}` });
    tableId = (
      await insertTable(db, ownerId, {
        baseId: base.id,
        name: "Items",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "stock", label: "Stock", fieldType: "number" },
          { name: "day", label: "Day", fieldType: "date" },
          { name: "paid", label: "Paid", fieldType: "boolean" },
        ],
      })
    ).id;
    const { engine } = await loadEngine(db, tableId, () => true);
    await insertRows(
      db,
      engine,
      {
        userId: ownerId,
        tableId,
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
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("compares to a blank as IS_BLANK asks, a zero included", async () => {
    for (const [index, [formulaSource]] of FORMULAS.entries()) {
      await addColumn(db, ownerId, tableId, {
        name: `f${String(index)}`,
        label: `F${String(index)}`,
        fieldType: "formula",
        formulaSource,
      });
    }
    const { engine } = await loadEngine(db, tableId, () => true);
    const { rows } = await readPage(db, engine, { limit: 5 }, { total: false });
    expect(
      FORMULAS.map(([formula], index) => [
        formula,
        rows.map((row) => row[`f${String(index)}`]),
      ]),
    ).toEqual(FORMULAS);
  });
});
