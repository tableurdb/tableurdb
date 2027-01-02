/**
 * An option renamed while rows are being written: none is left under the
 * name it had. A write under way ends first and its row follows; one checked
 * against the former list is refused; an import reads its fields again and
 * goes on.
 */
import { randomBytes } from "node:crypto";
import { AppError, type CellValue, type OptionRename } from "@tableurdb/core";
import type { Database, TableRow } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { runConversion } from "./conversion-job.js";
import { loadEngine } from "./engine.js";
import { importIntoTable } from "./import-commit.js";
import { type ImportSource, rowsSource } from "./import-request.js";
import { openStep, settledOrWaiting } from "./races.test-helpers.js";
import { insertRows, rowState, updateRows, type WriteContext } from "./rows.js";
import { insertBase, insertTable, updateColumn } from "./schema-ops.js";

const suffix = randomBytes(6).toString("hex");
const options = (...names: string[]) => ({
  options: names.map((name) => ({ name, color: "gray" })),
});

async function code(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return "ok";
}

describe("an option renamed while rows are being written", () => {
  let db: Database;
  /** The tables' owner's, who may give them a trigger. */
  let asOwner: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let baseId = "";
  let tables = 0;

  const newTable = async (): Promise<TableRow> => {
    tables += 1;
    const { id } = await insertTable(db, owner, {
      baseId,
      name: `Cases ${String(tables)}`,
      columns: [
        { name: "code", label: "Code", fieldType: "text", unique: true },
        {
          name: "state",
          label: "State",
          fieldType: "single_select",
          config: options("Open", "Secret"),
        },
        {
          name: "tags",
          label: "Tags",
          fieldType: "multi_select",
          config: options("Open", "Secret"),
        },
      ],
    });
    return db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  };
  const contextOf = (table: TableRow): WriteContext => ({
    userId: owner,
    tableId: table.id,
    physicalName: table.physicalName,
    baseId,
    reason: null,
    source: "test",
  });
  const engineOf = async (table: TableRow) =>
    (await loadEngine(db, table.id, () => true)).engine;
  const setOptions = (
    table: TableRow,
    name: string,
    names: string[],
    optionRenames: OptionRename[] = [],
  ) =>
    updateColumn(db, owner, table, {
      name,
      config: options(...names),
      ...(optionRenames.length > 0 ? { optionRenames } : {}),
    });
  const PRIVATE = [{ from: "Secret", to: "Private" }];
  const rename = (table: TableRow, name = "state") =>
    setOptions(table, name, ["Open", "Private"], PRIVATE);
  const held = async (table: TableRow) =>
    (
      await sql<{ code: string; state: string | null; tags: string[] | null }>`
        select code, state, tags from ${sql.table(table.physicalName)}
         order by code
      `.execute(db)
    ).rows;
  const statesOf = async (table: TableRow) =>
    (await held(table)).map(({ state }) => state);

  beforeAll(async () => {
    const created = await createTestDatabase("renamed_under_way");
    db = created.db;
    asOwner = created.owner.db;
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
    baseId = (await insertBase(db, owner, { name: "Renamed" })).id;
  });
  afterAll(async () => {
    await close?.();
  });

  it("waits for the write under way, whose row takes the new name", async () => {
    const table = await newTable();
    const write = await openStep(
      db,
      { userId: owner, tableId: table.id },
      (tx) =>
        sql`insert into ${sql.table(table.physicalName)} (code, state)
            values ('under way', 'Secret')`.execute(tx),
    );
    const renamed = rename(table);
    await settledOrWaiting(db, renamed);
    write.release();
    await write.done;
    await renamed;
    expect(await statesOf(table)).toEqual(["Private"]);
  });

  it("refuses a write checked before it, of a new row or of one there", async () => {
    const table = await newTable();
    const before = await engineOf(table);
    const context = contextOf(table);
    const [rowId = ""] = await insertRows(db, before, context, [
      { code: "first", state: "Open" },
    ]);
    await rename(table);
    await rename(table, "tags");
    const add = (values: Record<string, CellValue>) =>
      code(insertRows(db, before, context, [values]));
    const change = (values: Record<string, CellValue>) =>
      code(updateRows(db, before, context, [{ rowId, values }]));
    expect(await add({ code: "a", state: "Secret" })).toBe("field_changed");
    expect(await add({ code: "a", tags: ["Open", "Secret"] })).toBe(
      "field_changed",
    );
    expect(await change({ state: "Secret" })).toBe("field_changed");
    expect(await change({ tags: ["Secret"] })).toBe("field_changed");
    // What names no option of a former name goes in.
    expect(await add({ code: "b", state: "Open", tags: ["Open"] })).toBe("ok");
    expect(await change({ code: "second" })).toBe("ok");
    expect(await statesOf(table)).toEqual(["Open", "Open"]);
  });

  it("refuses one whose option took another's name, and one taken off the list", async () => {
    const table = await newTable();
    const before = await engineOf(table);
    const add = (value: string) =>
      code(
        insertRows(db, before, contextOf(table), [
          { code: randomBytes(4).toString("hex"), state: value },
        ]),
      );
    await setOptions(
      table,
      "state",
      ["Secret", "Open"],
      [
        { from: "Open", to: "Secret" },
        { from: "Secret", to: "Open" },
      ],
    );
    expect(await add("Open")).toBe("field_changed");
    expect(await add("Secret")).toBe("field_changed");
    const now = await engineOf(table);
    await setOptions(table, "state", ["Secret"]);
    expect(
      await code(
        insertRows(db, now, contextOf(table), [{ code: "z", state: "Open" }]),
      ),
    ).toBe("field_changed");
  });

  it("holds no write back for options added or put in another order", async () => {
    const table = await newTable();
    const before = await engineOf(table);
    await setOptions(table, "state", ["New", "Secret", "Open"]);
    expect(
      await code(
        insertRows(db, before, contextOf(table), [
          { code: "a", state: "Secret" },
        ]),
      ),
    ).toBe("ok");
  });

  it("is made once, a step asked meanwhile waiting until its end", async () => {
    const table = await newTable();
    const [rowId = ""] = await insertRows(
      db,
      await engineOf(table),
      contextOf(table),
      [{ code: "first", state: "Secret" }],
    );
    // The rename stops for `gate` once it has written its rows, and counts.
    const physical = sql.table(table.physicalName);
    await sql`create sequence renames_made`.execute(asOwner);
    await sql`
      create function rename_held() returns trigger
      language plpgsql security definer as $$
      begin
        perform nextval('renames_made');
        perform pg_advisory_xact_lock(311);
        return null;
      end $$
    `.execute(asOwner);
    await sql`
      create trigger rename_held after update on ${physical}
      for each statement execute function rename_held()
    `.execute(asOwner);
    const gate = await openStep(db, { userId: owner }, (tx) =>
      sql`select pg_advisory_xact_lock(311)`.execute(tx),
    );
    const renamed = rename(table);
    await settledOrWaiting(db, renamed);
    const state = rowState(db, table.physicalName, rowId);
    await settledOrWaiting(db, state, 2);
    gate.release();
    await gate.done;
    await renamed;
    expect(await state).toBe("draft");
    expect(await statesOf(table)).toEqual(["Private"]);
    const made = await sql<{ n: string }>`
      select last_value as n from renames_made
    `.execute(asOwner);
    expect(Number(made.rows[0]?.n)).toBe(1);
  });

  describe("with a long conversion of its list", () => {
    const TAGGED = { name: "state", fieldType: "multi_select" };
    /** Its job, `meanwhile` played once its values are being written. */
    const convert = async (
      table: TableRow,
      meanwhile: () => Promise<unknown>,
    ) => {
      const input = {
        ...TAGGED,
        tableId: table.id,
        config: options("Open", "Private"),
        optionRenames: PRIVATE,
      };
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
      await runConversion(db, {
        userId: owner,
        table,
        job: { id: job.id, input },
        progress: async () => {
          await meanwhile();
        },
        writesWhole: true,
      });
      await db.deleteFrom("jobs").where("id", "=", job.id).execute();
    };
    const filled = async () => {
      const table = await newTable();
      await insertRows(db, await engineOf(table), contextOf(table), [
        { code: "a", state: "Secret" },
        { code: "b", state: "Open" },
      ]);
      return table;
    };

    it("names no row before it ends, and leaves them as they were when it fails", async () => {
      const table = await filled();
      const seen: unknown[] = [];
      await expect(
        convert(table, async () => {
          seen.push(await statesOf(table));
          throw new AppError("job_cancelled");
        }),
      ).rejects.toMatchObject({ code: "job_cancelled" });
      expect(seen).toEqual([["Secret", "Open"]]);
      expect(await statesOf(table)).toEqual(["Secret", "Open"]);
      await db.deleteFrom("jobs").where("tableId", "=", table.id).execute();
      // Asked again, every row has the new name.
      await convert(table, () => Promise.resolve());
      expect(await statesOf(table)).toEqual([["Private"], ["Open"]]);
    });
  });

  describe("by an import", () => {
    /** Lines read by batches of two, `at` a batch something else happens. */
    const source = (
      lines: string[][],
      at: number,
      meanwhile: () => Promise<unknown>,
    ): ImportSource => {
      const whole = rowsSource(["Code", "State", "Tags"], lines);
      let done = false;
      return {
        ...whole,
        async *batches() {
          for await (const rows of whole.batches()) {
            for (let from = 0; from < rows.length; from += 2) {
              if (!done && from / 2 === at) {
                done = true;
                await meanwhile();
              }
              yield rows.slice(from, from + 2);
            }
          }
        },
      };
    };
    const LINES = [
      ["a", "Secret", "Secret, Open"],
      ["b", "Open", "Open"],
      ["c", "Secret", "Open"],
      ["d", "secret", "Secret"],
      ["e", "Open", ""],
      ["f", "Secret", "Secret"],
    ];
    const run = (
      table: TableRow,
      file: ImportSource,
      more: Partial<Parameters<typeof importIntoTable>[1]> = {},
    ) =>
      importIntoTable(db, {
        userId: owner,
        table,
        source: file,
        mapping: ["code", "state", "tags"].map((column, source) => ({
          source,
          column,
        })),
        addOptions: false,
        canManage: true,
        eventKey: `test:${randomBytes(4).toString("hex")}`,
        ...more,
      });
    const RENAMED = [
      "Private",
      "Open",
      "Private",
      "Private",
      "Open",
      "Private",
    ];
    const bothRenamed = async (table: TableRow) => {
      await rename(table);
      await rename(table, "tags");
    };

    it("goes on, every line under the name its option has now", async () => {
      const table = await newTable();
      const result = await run(
        table,
        source(LINES, 1, () => bothRenamed(table)),
      );
      expect(result).toMatchObject({ inserted: 6, failed: 0 });
      expect(await held(table)).toEqual([
        { code: "a", state: "Private", tags: ["Private", "Open"] },
        { code: "b", state: "Open", tags: ["Open"] },
        { code: "c", state: "Private", tags: ["Open"] },
        { code: "d", state: "Private", tags: ["Private"] },
        { code: "e", state: "Open", tags: null },
        { code: "f", state: "Private", tags: ["Private"] },
      ]);
    });

    it("goes on when the option is renamed while the file's own are looked for", async () => {
      const table = await newTable();
      // The file is read once first, for the options its list lacks.
      const lines = [...LINES, ["g", "Late", ""]];
      const result = await run(
        table,
        source(lines, 2, () => bothRenamed(table)),
        { addOptions: true },
      );
      expect(result).toMatchObject({ inserted: 7, failed: 0 });
      expect(await statesOf(table)).toEqual([...RENAMED, "Late"]);
      const { engine } = await loadEngine(db, table.id, () => true);
      expect(
        engine.table.columns
          .find(({ name }) => name === "state")
          ?.config.options?.map(({ name }) => name),
      ).toEqual(["Open", "Private", "Late"]);
    });

    it("finds its rows by key, and leaves alone those that say the same", async () => {
      const table = await newTable();
      await run(table, rowsSource(["Code", "State", "Tags"], LINES));
      // c and d, whose write learns of the new names, are written again.
      const result = await run(
        table,
        source([...LINES, ["a", "Open", ""]], 1, () => bothRenamed(table)),
        { upsertSource: 0 },
      );
      expect(result).toMatchObject({ inserted: 0, updated: 3, failed: 0 });
      expect(result.unchanged).toBe(4);
      expect(await statesOf(table)).toEqual(["Open", ...RENAMED.slice(1)]);
    });

    it("names the lines whose option was taken off the list, and keeps the others", async () => {
      const table = await newTable();
      const result = await run(
        table,
        source(LINES, 1, () => setOptions(table, "state", ["Open"])),
      );
      expect(result).toMatchObject({ inserted: 3, failed: 3 });
      expect(result.errors.map(({ line }) => line)).toEqual([4, 5, 7]);
      expect(await statesOf(table)).toEqual(["Secret", "Open", "Open"]);
    });

    it("stops when a field it fills has another type", async () => {
      const table = await newTable();
      expect(
        await code(
          run(
            table,
            source(LINES, 1, () =>
              updateColumn(db, owner, table, {
                name: "state",
                fieldType: "text",
              }),
            ),
          ),
        ),
      ).toBe("field_changed");
    });

    /** The table as someone reads it whose rule keeps one state from them. */
    const ruled = async (table: TableRow, not: string) => ({
      ...(await engineOf(table)),
      access: {
        hidden: () => false,
        readOnly: () => false,
        rowFilter: () => ({
          conjunction: "and" as const,
          conditions: [{ column: "state", op: "is_not" as const, value: not }],
        }),
      },
    });

    it("reads its author's row rule again with the fields", async () => {
      const table = await newTable();
      const lines = LINES.map(([name = "", , tags = ""]) => [
        name,
        "Open",
        tags,
      ]);
      lines.push(["g", "Secret", ""]);
      let not = "Secret";
      const result = await run(
        table,
        source(lines, 1, async () => {
          await rename(table, "tags");
          await rename(table);
          not = "Private";
        }),
        { rowScope: () => ruled(table, not) },
      );
      expect(result).toMatchObject({ inserted: 6, failed: 1 });
      expect(result.errors).toMatchObject([
        { line: 8, code: "row_outside_rule" },
      ]);
    });

    it("holds the rule's new name, on a field the file does not fill", async () => {
      const table = await newTable();
      await run(table, rowsSource(["Code", "State", "Tags"], LINES));
      let not = "Secret";
      const result = await run(
        table,
        source(
          LINES.map(([name = ""]) => [name, "", "Open"]),
          1,
          async () => {
            await rename(table);
            not = "Private";
          },
        ),
        {
          mapping: [
            { source: 0, column: "code" },
            { source: 2, column: "tags" },
          ],
          upsertSource: 0,
          rowScope: () => ruled(table, not),
        },
      );
      // c says what its row holds: it writes nothing, and learns nothing.
      expect(result).toMatchObject({ updated: 1, unchanged: 2, failed: 3 });
      expect(await held(table)).toEqual([
        { code: "a", state: "Private", tags: ["Secret", "Open"] },
        { code: "b", state: "Open", tags: ["Open"] },
        { code: "c", state: "Private", tags: ["Open"] },
        { code: "d", state: "Private", tags: ["Secret"] },
        { code: "e", state: "Open", tags: ["Open"] },
        { code: "f", state: "Private", tags: ["Secret"] },
      ]);
    });
  });
});
