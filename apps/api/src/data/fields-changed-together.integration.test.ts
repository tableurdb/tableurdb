/**
 * Two changes of one table's fields asked at the same moment are made one
 * after the other, each planned on what the one before left: a rule that
 * either alone would keep is kept by both.
 */
import { randomBytes } from "node:crypto";
import {
  AppError,
  type ColumnDefinition,
  REMOVED_FIELD,
} from "@tableurdb/core";
import type { Database, TableRow } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { lockColumnPositions } from "./column-lock.js";
import { insertComputed } from "./computed.js";
import { runConversion } from "./conversion-job.js";
import { addOptions } from "./field-options.js";
import { publicFailure } from "./pg-error.js";
import { openStep, settledOrWaiting } from "./races.test-helpers.js";
import { addRelation } from "./relations.js";
import {
  addColumn,
  insertBase,
  insertTable,
  purgeColumn,
  setPrimaryColumn,
  updateColumn,
} from "./schema-ops.js";
import { restoreColumn, trashColumn } from "./trash.js";

const suffix = randomBytes(6).toString("hex");

async function code(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return "ok";
}

describe("two changes of a table's fields at once", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let baseId = "";
  let tables = 0;

  const newTable = async (...columns: ColumnDefinition[]) => {
    tables += 1;
    const { id } = await insertTable(db, owner, {
      baseId,
      name: `Fields ${String(tables)}`,
      columns,
    });
    return db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  };
  const text = (label: string): ColumnDefinition => ({
    label,
    fieldType: "text",
  });
  const fieldsOf = (table: TableRow) =>
    db
      .selectFrom("dataColumns")
      .select(["id", "name", "label", "isPrimary", "isUnique", "config"])
      .where("tableId", "=", table.id)
      .where("deletedAt", "is", null)
      .orderBy("position")
      .execute();
  const change = (table: TableRow, input: Parameters<typeof updateColumn>[3]) =>
    code(updateColumn(db, owner, table, input));
  const trash = (table: TableRow, name: string) =>
    code(trashColumn(db, owner, table, name));

  /**
   * Both asked while another change of the fields is not over: each has read
   * all it reads before its turn, and goes on once that one ends.
   */
  const together = async (
    table: TableRow,
    first: () => Promise<string>,
    second: () => Promise<string>,
  ) => {
    const other = await openStep(
      db,
      { userId: owner, tableId: table.id },
      async (tx) => {
        await lockColumnPositions(tx, table.id);
        await sql`lock table data_columns in share row exclusive mode`.execute(
          tx,
        );
      },
    );
    const one = first();
    await settledOrWaiting(db, one);
    const two = second();
    await settledOrWaiting(db, two, 2);
    other.release();
    await other.done;
    return Promise.all([one, two]);
  };

  /** A conversion as its job runs it; `meanwhile`, once it has begun. */
  const convert = async (
    table: TableRow,
    asked: Record<string, unknown>,
    meanwhile: () => Promise<unknown> = () => Promise.resolve(),
  ) => {
    const input = { ...asked, tableId: table.id };
    const job = await db
      .insertInto("jobs")
      .values({
        kind: "convert_column",
        userId: owner,
        baseId,
        tableId: table.id,
        status: "running",
        input,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    let begun = false;
    return runConversion(db, {
      userId: owner,
      table,
      job: { id: job.id, input },
      progress: async () => {
        if (begun) return;
        begun = true;
        await meanwhile();
      },
      writesWhole: true,
    });
  };

  beforeAll(async () => {
    const created = await createTestDatabase("fields_together");
    db = created.db;
    close = created.close;
    owner = (
      await db
        .insertInto("users")
        .values({
          email: `owner-${suffix}@example.org`,
          displayName: "Owner",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Together" })).id;
  });
  afterAll(async () => {
    await close?.();
  });

  it("keeps an option added while its field is renamed, whichever is first", async () => {
    const list: ColumnDefinition = {
      label: "State",
      fieldType: "single_select",
      config: { options: [{ name: "Open", color: "gray" }] },
    };
    const add = (table: TableRow) => () =>
      code(
        addOptions(db, owner, table, { name: "state", options: ["Closed"] }),
      );
    const rename = (table: TableRow) => () =>
      change(table, { name: "state", label: "Stage" });
    for (const order of [0, 1]) {
      const table = await newTable(text("Name"), list);
      const asked = [add(table), rename(table)] as const;
      const [first, second] = order === 0 ? asked : [asked[1], asked[0]];
      expect(await together(table, first, second)).toEqual(["ok", "ok"]);
      const field = (await fieldsOf(table)).find(
        ({ name }) => name === "state",
      );
      expect(field).toMatchObject({
        label: "Stage",
        config: { options: [{ name: "Open" }, { name: "Closed" }] },
      });
    }
  });

  it("gives one name to one field: renamed, added, linked, looked up or brought back", async () => {
    const other = await newTable(text("Name"));
    const table = await newTable(text("Name"), text("A"), text("B"), text("C"));
    const link = await addRelation(db, owner, {
      tableId: table.id,
      label: "Other",
      kind: "many_to_many",
      targetTableId: other.id,
    });
    const labels = async () => (await fieldsOf(table)).map((f) => f.label);
    const rename = (name: string, label: string) => () =>
      change(table, { name, label });
    expect(
      await together(table, rename("a", "Same"), rename("b", "Same")),
    ).toEqual(["ok", "column_already_exists"]);
    expect(
      await together(table, rename("b", "New"), () =>
        code(addColumn(db, owner, table.id, text("New"))),
      ),
    ).toEqual(["ok", "column_already_exists"]);
    expect(
      await together(table, rename("b", "Seen"), () =>
        code(
          insertComputed(
            db,
            owner,
            {
              tableId: table.id,
              label: "Seen",
              relation: link.name,
              target: "name",
            },
            () => true,
          ),
        ),
      ),
    ).toEqual(["ok", "column_already_exists"]);
    // A link and a field brought back take the name that is free beside it.
    expect(
      await together(table, rename("b", "Linked"), () =>
        code(
          addRelation(db, owner, {
            tableId: table.id,
            label: "Linked",
            kind: "one_to_many",
            targetTableId: other.id,
          }),
        ),
      ),
    ).toEqual(["ok", "ok"]);
    const gone = (await fieldsOf(table)).find(({ name }) => name === "c");
    expect(await trash(table, "c")).toBe("ok");
    expect(
      await together(table, rename("b", "C"), () =>
        code(restoreColumn(db, owner, gone?.id ?? "")),
      ),
    ).toEqual(["ok", "ok"]);
    const left = await labels();
    expect(new Set(left).size).toBe(left.length);
    expect(left).toEqual(["Name", "Same", "C", "C (2)", "Other", "Linked 2"]);
  });

  it("keeps a field that names the rows", async () => {
    const table = await newTable(text("Name"), text("Code"), text("Note"));
    const primary = async () =>
      (await fieldsOf(table)).filter((f) => f.isPrimary).map((f) => f.name);
    expect(
      await together(
        table,
        () => code(setPrimaryColumn(db, owner, table.id, "code")),
        () => trash(table, "code"),
      ),
    ).toEqual(["ok", "ok"]);
    expect(await primary()).toEqual(["name"]);
    expect(
      await together(
        table,
        () => trash(table, "note"),
        () => code(setPrimaryColumn(db, owner, table.id, "note")),
      ),
    ).toEqual(["ok", "unknown_column"]);
    expect(await primary()).toEqual(["name"]);

    const last = await newTable(text("Name"), text("Code"), {
      label: "Done",
      fieldType: "boolean",
    });
    expect(
      await together(
        last,
        () => trash(last, "name"),
        () => trash(last, "code"),
      ),
    ).toEqual(["ok", "primary_field_needed"]);
    expect((await fieldsOf(last)).map((f) => [f.name, f.isPrimary])).toEqual([
      ["code", true],
      ["done", false],
    ]);
  });

  it("makes a field of unique values once, asked twice", async () => {
    const table = await newTable(text("Name"), text("Code"));
    const unique = () => change(table, { name: "code", unique: true });
    expect(await together(table, unique, unique)).toEqual(["ok", "ok"]);
    expect((await fieldsOf(table)).map((f) => f.isUnique)).toEqual([
      false,
      true,
    ]);
  });

  it("follows no field deleted at that moment", async () => {
    const stamp = (...fields: string[]) => ({
      label: "Changed",
      fieldType: "last_modified_time" as const,
      config: { watch: fields },
    });
    const table = await newTable(text("Name"), text("Code"), text("Note"));
    await addColumn(db, owner, table.id, stamp("code"));
    expect(
      await together(
        table,
        () => trash(table, "note"),
        () => change(table, { name: "changed", config: { watch: ["note"] } }),
      ),
    ).toEqual(["ok", "unknown_column"]);
    expect(
      await together(
        table,
        () => change(table, { name: "changed", config: { watch: ["name"] } }),
        () => trash(table, "name"),
      ),
    ).toEqual(["ok", "column_in_use"]);
  });

  it("waits for a linked table where it changes its fields, or is read there", async () => {
    const list: ColumnDefinition = {
      label: "State",
      fieldType: "single_select",
      config: { options: [{ name: "Open", color: "gray" }] },
    };
    const tasks = await newTable(text("Name"), text("Code"), list);
    const teams = await newTable(text("Name"), text("Note"));
    const link = await addRelation(db, owner, {
      tableId: teams.id,
      label: "Tasks",
      kind: "many_to_many",
      targetTableId: tasks.id,
    });
    const computed = (
      input: Omit<Parameters<typeof insertComputed>[2], "tableId" | "relation">,
    ) =>
      code(
        insertComputed(
          db,
          owner,
          { ...input, tableId: teams.id, relation: link.name },
          () => true,
        ),
      );
    // A field is not deleted under the lookup that is being made of it.
    expect(
      await together(
        teams,
        () => computed({ label: "Codes", target: "code" }),
        () => trash(tasks, "code"),
      ),
    ).toEqual(["ok", "column_in_use"]);
    // The other side of a link takes a name that is free there.
    expect(
      await together(
        teams,
        () => change(teams, { name: "note", label: "Team" }),
        () =>
          code(
            addRelation(db, owner, {
              tableId: tasks.id,
              label: "Team",
              kind: "many_to_many",
              targetTableId: teams.id,
              twoWay: true,
              inverseLabel: "Team",
            }),
          ),
      ),
    ).toEqual(["ok", "ok"]);
    expect((await fieldsOf(teams)).map((f) => f.label)).toEqual([
      "Name",
      "Team",
      "Tasks",
      "Codes",
      "Team 2",
    ]);
    // An option renamed stays named in a count of it that changes meanwhile.
    const filter = (option: string) => ({
      conjunction: "and" as const,
      conditions: [{ column: "state", op: "is" as const, value: option }],
    });
    expect(
      await computed({
        label: "Left",
        target: "name",
        fn: "count",
        filter: filter("Open"),
      }),
    ).toBe("ok");
    // Held on the last field it follows, with the count written already.
    const button = await addColumn(db, owner, tasks.id, {
      label: "Start",
      fieldType: "button",
      config: {
        button: {
          label: "Start",
          action: "open_url",
          url: "https://example.org",
          when: filter("Open"),
        },
      },
    });
    const held = await openStep(db, { userId: owner }, (tx) =>
      tx
        .selectFrom("dataColumns")
        .select("id")
        .where("id", "=", button.id)
        .forUpdate()
        .execute(),
    );
    const renamed = change(tasks, {
      name: "state",
      config: { options: [{ name: "To do", color: "gray" }] },
      optionRenames: [{ from: "Open", to: "To do" }],
    });
    await settledOrWaiting(db, renamed);
    const labelled = change(teams, { name: "left", label: "Left to do" });
    await settledOrWaiting(db, labelled, 2);
    held.release();
    await held.done;
    expect(await Promise.all([renamed, labelled])).toEqual(["ok", "ok"]);
    expect(
      (await fieldsOf(teams)).find(({ name }) => name === "left"),
    ).toMatchObject({
      label: "Left to do",
      config: { filter: filter("To do") },
    });
  });

  it("keeps the settings of a count that change while what it counts is deleted for good", async () => {
    const tasks = await newTable(text("Name"), text("Code"));
    const teams = await newTable(text("Name"));
    const link = await addRelation(db, owner, {
      tableId: teams.id,
      label: "Tasks",
      kind: "many_to_many",
      targetTableId: tasks.id,
    });
    const count = await insertComputed(
      db,
      owner,
      {
        tableId: teams.id,
        label: "Codes",
        relation: link.name,
        target: "code",
        fn: "count",
      },
      () => true,
    );
    const counted = (await fieldsOf(tasks)).find(({ name }) => name === "code");
    await withAudit(db, { userId: owner, tableId: tasks.id }, (tx) =>
      tx
        .updateTable("dataColumns")
        .set({ deletedAt: new Date() })
        .where("id", "=", counted?.id ?? "")
        .execute(),
    );
    const setting = await openStep(
      db,
      { userId: owner, tableId: teams.id },
      async (tx) => {
        await lockColumnPositions(tx, teams.id);
        await tx
          .updateTable("dataColumns")
          .set({
            config: sql`config || '{"number": {"precision": 2}}'::jsonb`,
          })
          .where("id", "=", count.id)
          .execute();
      },
    );
    const purged = purgeColumn(db, owner, counted?.id ?? "");
    await settledOrWaiting(db, purged);
    setting.release();
    await setting.done;
    await purged;
    expect(
      (await fieldsOf(teams)).find(({ id }) => id === count.id)?.config,
    ).toMatchObject({ target: REMOVED_FIELD, number: { precision: 2 } });
  });

  it("converts a field as the change before leaves it, and lets none in meanwhile", async () => {
    const open = { name: "Open", color: "gray" };
    const closed = { name: "Closed", color: "green" };
    const table = await newTable(text("Name"), text("Code"), {
      label: "State",
      fieldType: "single_select",
      config: { options: [open] },
    });
    const input = { name: "state", fieldType: "multi_select" };
    const before = await openStep(
      db,
      { userId: owner, tableId: table.id },
      async (tx) => {
        await lockColumnPositions(tx, table.id);
        await tx
          .updateTable("dataColumns")
          .set({ config: { options: [open, closed] } })
          .where("tableId", "=", table.id)
          .where("name", "=", "state")
          .execute();
      },
    );
    const converted = convert(table, input);
    await settledOrWaiting(db, converted);
    before.release();
    await before.done;
    await converted;
    expect(
      (await fieldsOf(table)).find(({ name }) => name === "state"),
    ).toMatchObject({ config: { options: [open, closed] } });
    // Its job is not over: the table's fields stay as they are.
    const late = { name: "state", options: ["Late"] };
    expect(
      await Promise.all([
        code(setPrimaryColumn(db, owner, table.id, "code")),
        code(addOptions(db, owner, table, late)),
        trash(table, "code"),
      ]),
    ).toEqual(["table_converting", "table_converting", "table_converting"]);
  });

  it("gives a converted field the name that is still free once its values are written", async () => {
    const other = await newTable(text("Name"));
    const table = await newTable(text("Name"), text("Price"));
    await convert(
      table,
      { name: "price", label: "Amount", fieldType: "number" },
      async () => {
        await addColumn(db, owner, table.id, text("amount"));
        await addRelation(db, owner, {
          tableId: table.id,
          label: "Amount 2",
          kind: "one_to_many",
          targetTableId: other.id,
        });
      },
    );
    expect((await fieldsOf(table)).map((f) => [f.name, f.label])).toEqual([
      ["name", "Name"],
      ["price", "Amount 3"],
      ["amount", "amount"],
      ["amount_2", "Amount 2"],
    ]);
    // Left alone, it takes the one it was asked.
    await db.deleteFrom("jobs").where("tableId", "=", table.id).execute();
    await convert(table, { name: "price", label: "Cost", fieldType: "text" });
    expect((await fieldsOf(table))[1]).toMatchObject({ label: "Cost" });
  });

  it("says that another change holds it up, to who waits for it too long", async () => {
    const table = await newTable(text("Name"));
    const under = await openStep(
      db,
      { userId: owner, tableId: table.id },
      (tx) => lockColumnPositions(tx, table.id),
    );
    const label = { name: "name", label: "Title" };
    // One connection of the pool, which waits less than it does.
    const failure = await db.connection().execute(async (one) => {
      await sql`set lock_timeout = '200ms'`.execute(one);
      try {
        return await updateColumn(one, owner, table, label).catch(
          (error: unknown) => publicFailure(error),
        );
      } finally {
        await sql`set lock_timeout = '15s'`.execute(one);
      }
    });
    expect(failure).toMatchObject({ code: "database_busy", status: 503 });
    under.release();
    await under.done;
    expect((await fieldsOf(table))[0]).toMatchObject({ label: "Name" });
    expect(await change(table, label)).toBe("ok");
    expect((await fieldsOf(table))[0]).toMatchObject({ label: "Title" });
  });

  it("leaves a field its type under a rule of rows made meanwhile that reads it", async () => {
    const table = await newTable(text("Name"), {
      label: "Paid",
      fieldType: "boolean",
    });
    expect(
      await code(
        convert(table, { name: "paid", fieldType: "text" }, () =>
          addColumn(db, owner, table.id, {
            label: "Is paid",
            fieldType: "formula",
            formula: { op: "col", name: "paid" },
            config: { check: true },
          }),
        ),
      ),
    ).toBe("row_check_in_use");
    const [, field] = await db
      .selectFrom("dataColumns")
      .select("fieldType")
      .where("tableId", "=", table.id)
      .orderBy("position")
      .execute();
    expect(field?.fieldType).toBe("boolean");
  });
});
