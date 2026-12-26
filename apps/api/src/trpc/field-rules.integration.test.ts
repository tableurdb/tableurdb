/**
 * A field's rules on its values (ADR 0141), through the real router on a
 * migrated database: a number's bounds and a short text's length and mask
 * refuse a write that misses them, saying the rule, and take one that
 * fits; a field's settings are held to them too.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { plainBrowsers } from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

/** The code and detail of a refusal, or "ok". */
async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
    return "ok";
  } catch (error) {
    const cause = (
      error as { cause?: { code?: string; detail?: string; field?: string } }
    ).cause;
    return {
      code: cause?.code,
      detail: cause?.detail,
      ...(cause?.field === undefined ? {} : { field: cause.field }),
    };
  }
}

describe("a field's rules on its values", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const page = plainBrowsers(() => db)();
  let token = "";
  let tableId = "";
  let billsId = "";
  let ownerId = "";

  const as = () => page.call({ authorization: `Bearer ${token}` });
  const insert = (values: Record<string, string | number | null>) =>
    as().rows.insertMany({ tableId, rows: [values] });

  beforeAll(async () => {
    const created = await createTestDatabase("field_rules");
    db = created.db;
    close = created.close;
    const owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.org`, displayName: "Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    ownerId = owner;
    await writeSettings(db, owner, { mfaScope: "admins" });
    token = (await createApiToken(db, owner, "owner", { days: 1 })).token;
    const baseId = (await insertBase(db, owner, { name: "Ward" })).id;
    billsId = (
      await insertTable(db, owner, {
        baseId,
        name: "Bills",
        columns: [{ name: "amount", label: "Amount", fieldType: "number" }],
      })
    ).id;
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Patients",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          {
            name: "age",
            label: "Age",
            fieldType: "number",
            config: { min: "0", max: "130" },
          },
          {
            name: "code",
            label: "Code",
            fieldType: "text",
            config: { mask: "AA-####" },
          },
          {
            name: "initials",
            label: "Initials",
            fieldType: "text",
            config: { maxLength: 3 },
          },
        ],
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("keeps what a formula reads when two fields share a label", async () => {
    await as().catalog.addColumn({
      tableId: billsId,
      name: "amount_2",
      label: "Amount 2",
      fieldType: "number",
    });
    await as().catalog.addColumn({
      tableId: billsId,
      name: "net",
      label: "Net",
      fieldType: "formula",
      formulaSource: "{Amount 2} - {Amount}",
    });
    // As two links of a client's tables were named before 0.26.1.
    await withAudit(db, { userId: ownerId }, (tx) =>
      tx
        .updateTable("dataColumns")
        .set({ label: "Amount" })
        .where("tableId", "=", billsId)
        .where("name", "=", "amount_2")
        .execute(),
    );
    const net = async () =>
      (await as().catalog.list())
        .flatMap((base) => base.tables)
        .find((table) => table.id === billsId)
        ?.columns.find((column) => column.name === "net");
    const reads = {
      op: "sub",
      left: { op: "col", name: "amount_2" },
      right: { op: "col", name: "amount" },
    };
    const made = await net();
    expect(made?.formula).toEqual(reads);
    expect(made?.formulaSource).toBe("{amount_2} - {amount}");
    // As the field's dialog saves it, its description alone changed.
    await as().catalog.updateColumn({
      tableId: billsId,
      name: "net",
      description: "What is left",
      formulaSource: made?.formulaSource ?? "",
    });
    expect((await net())?.formula).toEqual(reads);
  });

  it("takes a row whose values fit, the bounds themselves included", async () => {
    expect(
      await refusal(insert({ age: "130", code: "fr-0012", initials: "ÉLA" })),
    ).toBe("ok");
    expect(await refusal(insert({ age: 0, code: null }))).toBe("ok");
  });

  it("refuses a value past a rule, saying the rule, on a new row and a change", async () => {
    expect(await refusal(insert({ age: "130.5" }))).toEqual({
      code: "value_out_of_range",
      detail: "0 – 130",
      field: "age",
    });
    expect(await refusal(insert({ age: -1 }))).toMatchObject({
      code: "value_out_of_range",
    });
    expect(await refusal(insert({ code: "FR-12" }))).toEqual({
      code: "value_mismatch",
      detail: "AA-####",
      field: "code",
    });
    expect(await refusal(insert({ initials: "ABCD" }))).toEqual({
      code: "value_too_long",
      detail: "3",
      field: "initials",
    });
    const { rows } = await as().rows.read({ tableId, limit: 10 });
    const rowId = rows[0]?.id as string;
    expect(rowId).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      await refusal(
        as().rows.updateMany({
          tableId,
          updates: [{ rowId, values: { code: "12-ABCD" } }],
        }),
      ),
    ).toMatchObject({ code: "value_mismatch" });
  });

  it("holds a field's settings to its rules, and refuses the setting they replace", async () => {
    const add = (
      fieldType: "number" | "text",
      config: Record<string, unknown>,
    ) =>
      refusal(
        as().catalog.addColumn({
          tableId,
          name: `f_${randomBytes(3).toString("hex")}`,
          label: `F ${randomBytes(3).toString("hex")}`,
          fieldType,
          config,
        }),
      );
    expect(await add("number", { min: "1", max: "10" })).toBe("ok");
    expect(await add("text", { mask: "###", maxLength: 3 })).toBe("ok");
    for (const [fieldType, config] of [
      ["number", { min: "10", max: "1" }],
      ["number", { nonNegative: true }],
      ["text", { mask: "AA\\" }],
    ] as const) {
      expect(await add(fieldType, config)).toMatchObject({
        code: "invalid_column",
      });
    }
    expect(await add("number", { min: "0", defaultValue: -2 })).toMatchObject({
      code: "invalid_default",
    });
  });

  it("gives a required field its default on a row that says nothing of it", async () => {
    const baseId = (await insertBase(db, ownerId, { name: "Beds" })).id;
    const { id } = await insertTable(db, ownerId, {
      baseId,
      name: "Beds",
      columns: [
        { name: "name", label: "Name", fieldType: "text" },
        {
          name: "floor",
          label: "Floor",
          fieldType: "number",
          required: true,
          config: { defaultValue: 2 },
        },
        {
          name: "wing",
          label: "Wing",
          fieldType: "text",
          required: true,
        },
      ],
    });
    const add = (values: Record<string, string | number | null>) =>
      as().rows.insertMany({ tableId: id, rows: [values] });
    expect(await refusal(add({ name: "A", wing: "N" }))).toBe("ok");
    const { rows } = await as().rows.read({ tableId: id, limit: 10 });
    expect(rows).toMatchObject([{ name: "A", floor: "2", wing: "N" }]);
    // Said to be empty, or without a default, it is refused.
    expect(
      await refusal(add({ name: "B", wing: "N", floor: null })),
    ).toMatchObject({ code: "value_required", detail: "Floor" });
    expect(await refusal(add({ name: "C" }))).toMatchObject({
      code: "value_required",
      detail: "Wing",
    });
  });

  it("gives a new row a list's default as its options are now", async () => {
    const option = (name: string) => ({ name, color: "gray" });
    const name = `s_${randomBytes(3).toString("hex")}`;
    await as().catalog.addColumn({
      tableId,
      name,
      label: name,
      fieldType: "single_select",
      config: {
        options: [option("Open"), option("Done")],
        defaultValue: "Open",
      },
    });
    const update = (
      options: string[],
      defaultValue: string,
      optionRenames?: Array<{ from: string; to: string }>,
    ) =>
      refusal(
        as().catalog.updateColumn({
          tableId,
          name,
          config: { options: options.map(option), defaultValue },
          optionRenames,
        }),
      );
    const written = async () => {
      const { ids } = await insert({ name: "New" });
      const read = await as().rows.get({ tableId, rowIds: ids });
      const [row] = read.rows as Array<Record<string, unknown>>;
      return row?.[name];
    };
    expect(await written()).toBe("Open");
    expect(
      await update(["Opened", "Done"], "Open", [
        { from: "Open", to: "Opened" },
      ]),
    ).toBe("ok");
    expect(await written()).toBe("Opened");
    expect(await update(["Opened", "Done"], "Closed")).toMatchObject({
      code: "invalid_default",
    });
    expect(await update(["Done"], "Opened")).toBe("ok");
    expect(await written()).toBeNull();
  });

  it("keeps a date and an instant inside their bounds, and a day already stored", async () => {
    const born = `b_${randomBytes(3).toString("hex")}`;
    const seen = `s_${randomBytes(3).toString("hex")}`;
    await as().catalog.addColumn({
      tableId,
      name: born,
      label: "Born",
      fieldType: "date",
    });
    const { ids } = await insert({ [born]: "1990-05-05" });
    const rowId = ids[0];
    if (rowId === undefined) throw new Error("no row");
    expect(
      await refusal(
        as().catalog.updateColumn({
          tableId,
          name: born,
          config: { min: "2000-01-01", max: "2026-12-31" },
        }),
      ),
    ).toBe("ok");
    const kept = await as().rows.get({ tableId, rowIds: [rowId] });
    const [row] = kept.rows as Array<Record<string, unknown>>;
    expect(row?.[born]).toBe("1990-05-05");
    expect(
      await refusal(
        as().rows.updateMany({
          tableId,
          updates: [{ rowId: rowId, values: { [born]: "1999-12-31" } }],
        }),
      ),
    ).toEqual({
      code: "value_out_of_range",
      detail: "2000-01-01 – 2026-12-31",
      field: born,
    });
    expect(
      await refusal(
        as().rows.updateMany({
          tableId,
          updates: [{ rowId: rowId, values: { [born]: "2000-01-01" } }],
        }),
      ),
    ).toBe("ok");
    await as().catalog.addColumn({
      tableId,
      name: seen,
      label: "Seen",
      fieldType: "datetime",
      config: { min: "2026-01-01T00:00:00Z" },
    });
    expect(await refusal(insert({ [seen]: "2026-01-01T01:00:00+01:00" }))).toBe(
      "ok",
    );
    expect(
      await refusal(insert({ [seen]: "2026-01-01T00:30:00+01:00" })),
    ).toEqual({
      code: "value_out_of_range",
      detail: "≥ 2026-01-01T00:00:00Z",
      field: seen,
    });
    expect(
      await refusal(
        as().catalog.addColumn({
          tableId,
          name: `x_${randomBytes(3).toString("hex")}`,
          label: "Late",
          fieldType: "date",
          config: { min: "2026-12-31", max: "2026-01-01" },
        }),
      ),
    ).toMatchObject({ code: "invalid_column" });
  });
});
