/**
 * An import read from its file as it is written (ADR 0064): batches after
 * batches, the lines of the file in what it reports, options found before
 * the first row, and a key that finds a row this import wrote earlier.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  carriesGuard,
  IMPORTED_TYPES,
  type ImportFormat,
  isListType,
  madeNames,
  peopleByName,
} from "@tableurdb/core";
import ExcelJS from "exceljs";
import { exportWriter } from "../data-transfer.js";
import { readImportFile, scanImportFile } from "../import-file.js";
import { onDisk } from "../import-file.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import { type AuditTx, withAudit } from "./audit-context.js";
import { lockColumnPositions } from "./column-lock.js";
import type { TableRow } from "./engine.js";
import { addOptions } from "./field-options.js";
import { importIntoTable } from "./import-commit.js";
import { newTableColumns } from "./import-options.js";
import { rowsSource, type ImportSource } from "./import-request.js";
import { openStep, settledOrWaiting } from "./races.test-helpers.js";
import { transitionRow } from "./rows.js";
import { setMemberRole } from "./members.js";
import { insertBase, insertTable, updateColumn } from "./schema-ops.js";

const suffix = randomBytes(6).toString("hex");

type KeyType = (typeof IMPORTED_TYPES)[number];

describe("an import read as it is written", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let member = "";
  let baseId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("streamed-import");
    db = created.db;
    close = created.close;
    const person = await db
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.com`, displayName: "Owner" })
      .returning("id")
      .executeTakeFirstOrThrow();
    owner = person.id;
    baseId = (await insertBase(db, owner, { name: "Imports" })).id;
    const other = await db
      .insertInto("users")
      .values({ email: `member-${suffix}@example.com`, displayName: "Member" })
      .returning("id")
      .executeTakeFirstOrThrow();
    member = other.id;
    await setMemberRole(db, owner, { baseId, userId: member, role: "editor" });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  async function table(name: string, unique = false) {
    const { id } = await insertTable(db, owner, {
      baseId,
      name,
      columns: [
        { label: "Code", fieldType: "text", unique },
        { label: "Qty", fieldType: "number" },
        {
          label: "Stage",
          fieldType: "single_select",
          config: { options: [{ name: "Open", color: "gray" }] },
        },
      ],
    });
    return db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  }

  /** The file read from disk in batches of `batch`, as the job reads it. */
  function fileSource(path: string, batch: number) {
    return async (): Promise<ImportSource> => {
      const { shape } = await scanImportFile(
        "csv",
        path,
        1_000_000,
        madeNames(),
      );
      return {
        headers: shape.headers,
        total: shape.total,
        batches: () => readImportFile(shape, path, batch, 1_000_000),
        guarded: true,
      };
    };
  }

  it("writes batch after batch, finds a key it wrote, and names the lines it refused", async () => {
    const target = await table("Stock");
    // 1,200 lines: K-7 again near the end, a blank line, and a bad number
    // past the second batch. Stages "Closed" and "Held" are not options yet.
    const lines = Array.from({ length: 1_200 }, (_, index) => {
      const n = index + 1;
      if (n === 1_100) return "K-7,99,Held";
      if (n === 600) return "";
      if (n === 1_050) return "K-1050,lots,Open";
      return `K-${n},${n},${n % 2 === 0 ? "Closed" : "open"}`;
    });
    const progress: Array<[number, number]> = [];
    const result = await onDisk(
      `Code,Qty,Stage,Note\n${lines.join("\n")}\n`,
      async (path) =>
        importIntoTable(db, {
          userId: owner,
          table: target,
          source: await fileSource(path, 500)(),
          mapping: [
            { source: 0, column: "code" },
            { source: 1, column: "qty" },
            { source: 2, column: "stage" },
            { source: 3, create: { label: "Note", fieldType: "text" } },
          ],
          upsertSource: 0,
          addOptions: true,
          canManage: true,
          eventKey: `import:stream-${suffix}`,
          onProgress: async (done, total) => {
            progress.push([done, total]);
          },
        }),
    );
    expect(result).toMatchObject({
      inserted: 1_197,
      updated: 1,
      failed: 1,
      createdColumns: 1,
    });
    // The header is line 1: line 1,051 of the file holds row 1,050.
    expect(result.errors).toEqual([
      { line: 1_051, column: "Qty", value: "lots", message: "Invalid value" },
    ]);
    expect(progress).toEqual([
      [0, 1_199],
      [500, 1_199],
      [1_000, 1_199],
      [1_199, 1_199],
    ]);
    const physical = target.physicalName;
    const rows = await db
      .selectFrom(physical as never)
      .select(["code" as never, "qty" as never, "stage" as never])
      .where("code" as never, "in", ["K-7", "K-8"] as never)
      .orderBy("code" as never)
      .execute();
    // The key written in the first batch was found again in the third.
    expect(rows).toEqual([
      { code: "K-7", qty: "99", stage: "Held" },
      { code: "K-8", qty: "8", stage: "Closed" },
    ]);
    const stage = await db
      .selectFrom("dataColumns")
      .select("config")
      .where("tableId", "=", target.id)
      .where("name", "=", "stage")
      .executeTakeFirstOrThrow();
    // Options found by reading the file once, before the first row: a
    // value in another case is the same option.
    expect(
      (stage.config as { options: Array<{ name: string }> }).options.map(
        (option) => option.name,
      ),
    ).toEqual(["Open", "Closed", "Held"]);
  });

  /** A whole file read by both passes and written into `target`. */
  async function importFile(
    target: Awaited<ReturnType<typeof table>>,
    format: ImportFormat,
    bytes: Buffer | string,
    options: {
      mapping: Parameters<typeof importIntoTable>[1]["mapping"];
      upsertSource?: number;
      stripTextGuard?: boolean;
      batch?: number;
      people?: ReturnType<typeof peopleByName>;
    },
  ) {
    return onDisk(bytes, async (path) => {
      const { shape } = await scanImportFile(
        format,
        path,
        1_000_000,
        madeNames(),
      );
      return importIntoTable(db, {
        userId: owner,
        table: target,
        source: {
          headers: shape.headers,
          total: shape.total,
          batches: () =>
            readImportFile(shape, path, options.batch ?? 500, 1_000_000),
          guarded: carriesGuard(format),
        },
        mapping: options.mapping,
        ...(options.upsertSource === undefined
          ? {}
          : { upsertSource: options.upsertSource }),
        ...(options.stripTextGuard ? { stripTextGuard: true } : {}),
        ...(options.people ? { people: options.people } : {}),
        timeZone: "Europe/Paris",
        addOptions: true,
        canManage: true,
        eventKey: `import:faithful-${randomBytes(4).toString("hex")}`,
      });
    });
  }

  function stored(
    target: Awaited<ReturnType<typeof table>>,
    columns: readonly string[],
  ) {
    return db
      .selectFrom(target.physicalName as never)
      .select(columns as never)
      .orderBy("tableurdb_created_at" as never)
      .orderBy("id" as never)
      .execute() as Promise<Array<Record<string, unknown>>>;
  }

  const CODE_QTY = [
    { source: 0, column: "code" },
    { source: 1, column: "qty" },
  ];

  it("makes no field and adds no option for one who may no longer change the table's fields", async () => {
    // Asked of the job when it runs: the role may have gone since the
    // request was taken.
    const target = await table("Kept");
    const fields = async () =>
      (
        await db
          .selectFrom("dataColumns")
          .select(["name", "config"])
          .where("tableId", "=", target.id)
          .where("deletedAt", "is", null)
          .orderBy("position")
          .execute()
      ).map((column) => [
        column.name,
        (
          column.config as { options?: Array<{ name: string }> } | null
        )?.options?.map((option) => option.name) ?? null,
      ]);
    const rows = async () =>
      (
        await sql<{ code: string; stage: string | null }>`
          select code, stage from ${sql.table(target.physicalName)} order by code
        `.execute(db)
      ).rows;
    const before = await fields();
    const run = (
      mapping: Parameters<typeof importIntoTable>[1]["mapping"],
      canManage: boolean,
    ) =>
      importIntoTable(db, {
        userId: owner,
        table: target,
        source: rowsSource(
          ["Code", "Stage", "Note"],
          [
            ["A", "Open", "kept"],
            ["B", "Closed", "kept"],
          ],
        ),
        mapping,
        addOptions: true,
        canManage,
        eventKey: `import:manage-${suffix}-${String(canManage)}`,
      });

    await expect(
      run(
        [
          { source: 0, column: "code" },
          { source: 2, create: { label: "Note", fieldType: "text" } },
        ],
        false,
      ),
    ).rejects.toMatchObject({ code: "access_denied" });
    expect(await rows()).toEqual([]);

    const plain = await run(
      [
        { source: 0, column: "code" },
        { source: 1, column: "stage" },
      ],
      false,
    );
    expect(plain).toMatchObject({ inserted: 1, failed: 1, createdColumns: 0 });
    expect(await fields()).toEqual(before);
    expect(await rows()).toEqual([{ code: "A", stage: "Open" }]);

    // Its twin, who may: the option is added and the line written.
    const managed = await run(
      [
        { source: 0, column: "code" },
        { source: 1, column: "stage" },
      ],
      true,
    );
    expect(managed).toMatchObject({ inserted: 2, failed: 0 });
    expect((await fields()).find(([name]) => name === "stage")).toEqual([
      "stage",
      ["Open", "Closed"],
    ]);
  });

  it("keeps the option somebody added while its file was read", async () => {
    const target = await table("Shared list");
    const source = rowsSource(
      ["Code", "Stage"],
      [
        ["A", "Open"],
        ["B", "Closed"],
      ],
    );
    let read = 0;
    await importIntoTable(db, {
      userId: owner,
      table: target,
      source: {
        ...source,
        batches: async function* () {
          read += 1;
          if (read === 1) {
            await addOptions(db, owner, target, {
              name: "stage",
              options: ["Waiting"],
            });
          }
          yield* source.batches();
        },
      },
      mapping: [
        { source: 0, column: "code" },
        { source: 1, column: "stage" },
      ],
      addOptions: true,
      canManage: true,
      eventKey: `import:shared-${suffix}`,
    });
    const { config } = await db
      .selectFrom("dataColumns")
      .select("config")
      .where("tableId", "=", target.id)
      .where("name", "=", "stage")
      .executeTakeFirstOrThrow();
    expect(
      (config as { options: Array<{ name: string }> }).options.map(
        (option) => option.name,
      ),
    ).toEqual(["Open", "Waiting", "Closed"]);
  });

  it("makes a select from the file's values, in a table that exists and in one made for the file", async () => {
    const file = () =>
      rowsSource(
        ["Code", "Kind", "Tags"],
        [
          ["A", "Big", "red, blue"],
          ["B", "Small", "blue"],
          ["C", "big", ""],
        ],
      );
    const mapping = [
      { source: 1, create: { label: "Kind", fieldType: "single_select" } },
      { source: 2, create: { label: "Tags", fieldType: "multi_select" } },
    ] as const;
    const optionsOf = async (tableId: string) =>
      Object.fromEntries(
        (
          await db
            .selectFrom("dataColumns")
            .select(["label", "config"])
            .where("tableId", "=", tableId)
            .where("label", "in", ["Kind", "Tags"])
            .execute()
        ).map((column) => [
          column.label,
          (column.config as { options: Array<{ name: string }> }).options.map(
            (option) => option.name,
          ),
        ]),
      );
    const cells = async (physicalName: string, kind: string, tags: string) =>
      (
        await sql<{ kind: string | null; tags: string[] | null }>`
          select ${sql.ref(kind)} as kind, ${sql.ref(tags)} as tags
            from ${sql.table(physicalName)} order by tableurdb_seq
        `.execute(db)
      ).rows.map((row) => [row.kind, row.tags]);
    const expected = [
      ["Big", ["red", "blue"]],
      ["Small", ["blue"]],
      ["Big", null],
    ];

    // Made by the import in a table that exists.
    const target = await table("Sorted");
    const into = await importIntoTable(db, {
      userId: owner,
      table: target,
      source: file(),
      mapping: [{ source: 0, column: "code" }, ...mapping],
      addOptions: false,
      canManage: true,
      eventKey: `import:selects-${suffix}`,
    });
    expect(into).toMatchObject({ inserted: 3, failed: 0, createdColumns: 2 });
    expect(await optionsOf(target.id)).toEqual({
      Kind: ["Big", "Small"],
      Tags: ["red", "blue"],
    });
    const names = Object.fromEntries(
      (
        await db
          .selectFrom("dataColumns")
          .select(["label", "name"])
          .where("tableId", "=", target.id)
          .execute()
      ).map((column) => [column.label, column.name]),
    );
    expect(
      await cells(target.physicalName, names.Kind ?? "", names.Tags ?? ""),
    ).toEqual(expected);

    // Made with the table, as the request does before the job reads the
    // file: the first option it held goes.
    const { id } = await insertTable(db, owner, {
      baseId,
      name: "Made for the file",
      columns: newTableColumns([...mapping]),
    });
    const made = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    const created = (
      await db
        .selectFrom("dataColumns")
        .select("name")
        .where("tableId", "=", id)
        .orderBy("position")
        .execute()
    ).map((column) => column.name);
    expect(await optionsOf(id)).toEqual({ Kind: ["Option"], Tags: ["Option"] });
    await importIntoTable(db, {
      userId: owner,
      table: made,
      source: file(),
      mapping: [...mapping],
      addOptions: false,
      canManage: true,
      created,
      eventKey: `import:made-${suffix}`,
    });
    expect(await optionsOf(id)).toEqual({
      Kind: ["Big", "Small"],
      Tags: ["red", "blue"],
    });
    expect(
      await cells(made.physicalName, created[0] ?? "", created[1] ?? ""),
    ).toEqual(expected);
  });

  describe("a list made for the file, used before the file was read", () => {
    /** Imports into a table made for the file; `meanwhile`, as it is read. */
    const importedInto = async (
      name: string,
      meanwhile: (made: TableRow) => Promise<unknown>,
    ) => {
      const mapping = [
        { source: 0, create: { label: "Code", fieldType: "text" } },
        { source: 1, create: { label: "Stage", fieldType: "single_select" } },
      ] as const;
      const { id } = await insertTable(db, owner, {
        baseId,
        name,
        columns: newTableColumns([...mapping]),
      });
      const made = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      const source = rowsSource(
        ["Code", "Stage"],
        [
          ["A", "Open"],
          ["B", "Shut"],
        ],
      );
      let read = 0;
      const result = await importIntoTable(db, {
        userId: owner,
        table: made,
        source: {
          ...source,
          batches: async function* () {
            read += 1;
            yield* source.batches();
            if (read === 1) await meanwhile(made);
          },
        },
        mapping: [...mapping],
        addOptions: false,
        canManage: true,
        created: ["code", "stage"],
        eventKey: `import:${name}-${suffix}`,
      });
      const { config } = await db
        .selectFrom("dataColumns")
        .select("config")
        .where("tableId", "=", id)
        .where("name", "=", "stage")
        .executeTakeFirstOrThrow();
      const { rows } = await sql<{ code: string; stage: string | null }>`
        select code, stage from ${sql.table(made.physicalName)} order by code
      `.execute(db);
      return {
        failed: result.failed,
        options: (config as { options: Array<{ name: string }> }).options.map(
          (option) => option.name,
        ),
        rows: rows.map((row) => [row.code, row.stage]),
      };
    };
    const byHand = (made: TableRow, stage: string) => (tx: AuditTx) =>
      sql`insert into ${sql.table(made.physicalName)} (code, stage)
          values ('0', ${stage})`.execute(tx);
    /** A change not ended yet, which ends once the import waits for it. */
    const underWay = async (
      made: TableRow,
      work: (tx: AuditTx) => Promise<unknown>,
    ) => {
      const context = { userId: owner, tableId: made.id };
      const { release } = await openStep(db, context, work);
      const never = new Promise(() => undefined);
      void settledOrWaiting(db, never).then(release, release);
    };
    const lines = [
      ["A", "Open"],
      ["B", "Shut"],
    ];

    it("keeps the option somebody added, and the row that holds it", async () => {
      expect(
        await importedInto("Added to", async (made) => {
          await addOptions(db, owner, made, {
            name: "stage",
            options: ["Theirs"],
          });
          await withAudit(
            db,
            { userId: owner, tableId: made.id },
            byHand(made, "Theirs"),
          );
        }),
      ).toEqual({
        failed: 0,
        options: ["Option", "Theirs", "Open", "Shut"],
        rows: [["0", "Theirs"], ...lines],
      });
    });

    it("keeps the one saved just ahead of those of the file", async () => {
      const theirs = { options: [{ name: "Theirs", color: "blue" }] };
      expect(
        await importedInto("Just ahead", (made) =>
          underWay(made, async (tx) => {
            await lockColumnPositions(tx, made.id);
            await tx
              .updateTable("dataColumns")
              .set({ config: theirs })
              .where("tableId", "=", made.id)
              .where("name", "=", "stage")
              .execute();
          }),
        ),
      ).toEqual({
        failed: 0,
        options: ["Theirs", "Open", "Shut"],
        rows: lines,
      });
    });

    it("keeps the first one where a row was given it, or the list a default", async () => {
      expect(
        await importedInto("Given", (made) =>
          underWay(made, byHand(made, "Option")),
        ),
      ).toEqual({
        failed: 0,
        options: ["Option", "Open", "Shut"],
        rows: [["0", "Option"], ...lines],
      });
      const first = { name: "Option", color: "gray" };
      expect(
        await importedInto("By default", (made) =>
          updateColumn(db, owner, made, {
            name: "stage",
            config: { options: [first], defaultValue: "Option" },
          }),
        ),
      ).toEqual({
        failed: 0,
        options: ["Option", "Open", "Shut"],
        rows: lines,
      });
    });

    it("goes without the first one where nobody used it", async () => {
      expect(await importedInto("Left alone", () => Promise.resolve())).toEqual(
        { failed: 0, options: ["Open", "Shut"], rows: lines },
      );
    });
  });

  /**
   * Twenty rows, imported again by their key with another quantity, while
   * `meanwhile` does something to the sixth once the keys are read: its
   * line is the file's seventh, the header being line 1.
   */
  async function importedWhile(
    name: string,
    meanwhile: (target: TableRow) => Promise<unknown>,
  ) {
    const target = await table(name);
    const csv = (qty: number) =>
      `Code,Qty\n${Array.from({ length: 20 }, (_, index) => `k${String(index)},${String(qty)}`).join("\n")}\n`;
    await importFile(target, "csv", csv(1), { mapping: CODE_QTY });
    const result = await onDisk(csv(2), async (path) =>
      importIntoTable(db, {
        userId: owner,
        table: target,
        source: await fileSource(path, 500)(),
        mapping: CODE_QTY,
        upsertSource: 0,
        addOptions: true,
        canManage: true,
        eventKey: `import:${name}-${suffix}`,
        onProgress: async (done) => {
          if (done === 0) await meanwhile(target);
        },
      }),
    );
    expect(result).toMatchObject({ inserted: 0, updated: 19, failed: 1 });
    return { target, errors: result.errors };
  }

  it("refuses the line of a row deleted while it imports, and writes the others", async () => {
    const { target, errors } = await importedWhile("Gone", (gone) =>
      withAudit(db, { userId: owner, tableId: gone.id, source: "test" }, (tx) =>
        sql`delete from ${sql.table(gone.physicalName)} where code = 'k5'`.execute(
          tx,
        ),
      ),
    );
    expect(errors).toMatchObject([{ line: 7, code: "no_row" }]);
    expect(
      (await stored(target, ["code", "qty"])).map((row) => String(row.qty)),
    ).toEqual(Array.from({ length: 19 }, () => "2"));
  });

  it("refuses the lines whose value another row holds, and writes the others", async () => {
    const target = await table("Once", true);
    await importFile(target, "csv", "Code,Qty\nu7,0\n", { mapping: CODE_QTY });
    // u7 is the table's already; line 902 gives again what line 3 gave.
    const lines = Array.from({ length: 1_200 }, (_, index) =>
      index === 900 ? "u1,2" : `u${String(index)},1`,
    );
    let writes = 0;
    const result = await onDisk(
      `Code,Qty\n${lines.join("\n")}\n`,
      async (path) =>
        importIntoTable(db, {
          userId: owner,
          table: target,
          source: await fileSource(path, 500)(),
          mapping: CODE_QTY,
          addOptions: true,
          canManage: true,
          eventKey: `import:once-${suffix}`,
          onWritten: () => {
            writes += 1;
          },
        }),
    );
    expect(result).toMatchObject({ inserted: 1_198, failed: 2 });
    expect(result.errors).toMatchObject([
      { line: 9, column: "Code", value: "u7", code: "value_duplicate" },
      { line: 902, column: "Code", value: "u1", code: "value_duplicate" },
    ]);
    expect(await stored(target, ["code"])).toHaveLength(1_199);
    // A line is found by halves: some ten writes each, not five hundred.
    expect(writes).toBeLessThan(30);

    // A line that changes a row is held to it too: 0 is u7's quantity.
    const byQty = await importFile(target, "csv", "Code,Qty\nu2,0\nfresh,3\n", {
      mapping: CODE_QTY,
      upsertSource: 1,
    });
    expect(byQty).toMatchObject({ inserted: 1, updated: 0, failed: 1 });
    expect(byQty.errors).toMatchObject([
      { line: 2, column: "Code", code: "value_duplicate" },
    ]);
  });

  it("refuses the line of a row locked while it imports, and writes the others", async () => {
    const { errors } = await importedWhile("Locked", async (target) => {
      const row = (await stored(target, ["id", "code"])).find(
        ({ code }) => code === "k5",
      );
      for (const transitionKey of ["submit", "lock"]) {
        await transitionRow(db, {
          userId: owner,
          role: "owner",
          table: target,
          rowId: String(row?.id),
          transitionKey,
        });
      }
    });
    expect(errors).toMatchObject([{ line: 7, code: "row_locked" }]);
  });

  it("refuses a NUL on its line and writes every other row", async () => {
    const target = await table("Nul");
    const lines = Array.from({ length: 1_500 }, (_, index) =>
      index === 699 ? "r\0x,1" : `r${index},1`,
    );
    const result = await importFile(
      target,
      "csv",
      `Code,Qty\n${lines.join("\n")}\n`,
      { mapping: CODE_QTY },
    );
    expect(result).toMatchObject({ inserted: 1_499, failed: 1 });
    expect(result.errors).toEqual([
      {
        line: 701,
        column: "Code",
        value: "r\u2400x",
        message: "Invalid value",
      },
    ]);
    expect(await stored(target, ["code"])).toHaveLength(1_499);
  });

  it("refuses a NUL in a list's value without losing the import", async () => {
    const target = await table("NulOption");
    const result = await importFile(
      target,
      "csv",
      "Code,Stage\nA,Open\nB,Bad\0\nC,New\n",
      {
        mapping: [
          { source: 0, column: "code" },
          { source: 1, column: "stage" },
        ],
      },
    );
    expect(result).toMatchObject({ inserted: 2, failed: 1 });
    expect(result.errors[0]?.line).toBe(3);
  });

  it("refuses a document that spells a NUL on its line", async () => {
    const { id } = await insertTable(db, owner, {
      baseId,
      name: "Documents",
      columns: [{ label: "Doc", fieldType: "json" }],
    });
    const target = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    const result = await importFile(
      target,
      "json",
      '[{"Doc":{"a":1}},{"Doc":{"a":"x\\u0000"}},{"Doc":{"a":2}}]',
      { mapping: [{ source: 0, column: "doc" }] },
    );
    expect(result).toMatchObject({ inserted: 2, failed: 1 });
    expect(result.errors[0]?.line).toBe(3);
  });

  it("writes Windows-1252 and UTF-8 alike, with no replacement mark", async () => {
    const cp1252 = await table("Cp1252");
    const utf8 = await table("Utf8");
    const mapping = [{ source: 0, column: "code" }];
    await importFile(
      cp1252,
      "csv",
      Buffer.from("Code\nH\xe9l\xe8ne\n", "latin1"),
      { mapping },
    );
    await importFile(utf8, "csv", "Code\nHélène\n", { mapping });
    expect(await stored(cp1252, ["code"])).toEqual([{ code: "Hélène" }]);
    expect(await stored(utf8, ["code"])).toEqual([{ code: "Hélène" }]);
  });

  it("keeps a JSON number exact and refuses one past a double on its line", async () => {
    const target = await table("Exact");
    const result = await importFile(
      target,
      "json",
      '[{"Code":12345678901234567890,"Qty":12345678901234567890},' +
        '{"Code":"b","Qty":0.1234567890123456789},' +
        '{"Code":1e400,"Qty":1},{"Code":"d","Qty":1e400}]',
      { mapping: CODE_QTY },
    );
    expect(result).toMatchObject({ inserted: 2, failed: 2 });
    expect(result.errors.map((error) => error.line)).toEqual([4, 5]);
    const rows = await stored(target, ["code", "qty"]);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { code: "12345678901234567890", qty: "12345678901234567890" },
        { code: "b", qty: "0.1234567890123456789" },
      ]),
    );
  });

  it("says which lines a repeated key replaced, in a batch and across two", async () => {
    const target = await table("Repeats");
    const lines = ["A,100", "B,5", "A,200", "C,1", "C,2", "A,300"];
    const result = await importFile(
      target,
      "csv",
      `Code,Qty\n${lines.join("\n")}\n`,
      { mapping: CODE_QTY, upsertSource: 0, batch: 2 },
    );
    expect(result).toMatchObject({ failed: 0, replaced: 3 });
    expect(result.replacedLines).toEqual([
      { line: 2, by: 4, key: "A" },
      { line: 5, by: 6, key: "C" },
      { line: 4, by: 7, key: "A" },
    ]);
    const rows = await stored(target, ["code", "qty"]);
    const qty = (code: string) => rows.find((row) => row.code === code)?.qty;
    expect(qty("A")).toBe("300");
    expect(qty("C")).toBe("2");
    expect(qty("B")).toBe("5");
  });

  it("refuses a line whose key several rows hold, and writes none of them", async () => {
    const target = await table("Shared");
    await importFile(target, "csv", "Code,Qty\nA,1\nA,2\nB,3\n", {
      mapping: CODE_QTY,
    });
    const result = await importFile(
      target,
      "csv",
      "Code,Qty\nA,9\nB,4\nC,5\n",
      { mapping: CODE_QTY, upsertSource: 0 },
    );
    expect(result).toMatchObject({ inserted: 1, updated: 1, failed: 1 });
    expect(result.errors).toMatchObject([
      { line: 2, column: "Code", value: "A", code: "key_shared" },
    ]);
    const rows = await stored(target, ["code", "qty"]);
    expect(
      rows.map(({ code, qty }) => `${String(code)}=${String(qty)}`).sort(),
    ).toEqual(["A=1", "A=2", "B=4", "C=5"]);
  });

  async function keyedBy(name: string, fieldType: KeyType) {
    const { id } = await insertTable(db, owner, {
      baseId,
      name,
      columns: [
        {
          label: "Key",
          fieldType,
          ...(isListType(fieldType)
            ? {
                config: {
                  options: ["Open", "Shut", "Red", "Blue"].map((option) => ({
                    name: option,
                    color: "gray",
                  })),
                },
              }
            : {}),
        },
        { label: "Qty", fieldType: "number" },
      ],
    });
    return db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  }

  /** Two values of each type a key may have, written one way then another. */
  const SPELLED: Record<
    KeyType,
    [first: [string, string], again: [string, string]]
  > = {
    text: [
      ["A-1", "007"],
      ["A-1", "007"],
    ],
    long_text: [
      ["one", "two"],
      ["one", "two"],
    ],
    number: [
      ["12.50", "1000"],
      ["12.5", "1e3"],
    ],
    boolean: [
      ["yes", "no"],
      ["true", "0"],
    ],
    date: [
      ["2027-01-04", "1850-05-05"],
      ["2027-01-04", "1850-05-05"],
    ],
    datetime: [
      ["2027-01-04 08:00", "2027-01-04T08:00:00.5Z"],
      ["2027-01-04T07:00:00Z", "2027-01-04T09:00:00.500+01:00"],
    ],
    single_select: [
      ["Open", "Shut"],
      ["open", "Shut"],
    ],
    multi_select: [
      ["Red, Blue", "Red"],
      ["red,blue", "Red"],
    ],
    email: [
      ["a@example.org", "b@example.org"],
      ["a@example.org", "b@example.org"],
    ],
    url: [
      ["https://example.org/a", "https://example.org/b"],
      ["https://example.org/a", "https://example.org/b"],
    ],
    phone: [
      ["01 23", "0000"],
      ["01 23", "0000"],
    ],
    color: [
      ["#ff0000", "#00ff00"],
      ["#F00", "#00FF00"],
    ],
    place: [
      ["48.85,2.35", "0,0"],
      ["48.850000, 2.350000", "0.0, 0.0"],
    ],
    json: [
      ['{"a": 1, "b": [2]}', "[1]"],
      ['{"b":[2.0],"a":1}', "[1.0]"],
    ],
    rating: [
      ["3", "5"],
      ["★★★", "5"],
    ],
    duration: [
      ["1:30", "0:45"],
      ["1:30:00", "0:45:00"],
    ],
    user: [
      ["Owner", "Member"],
      ["owner", " MEMBER "],
    ],
  };

  it.each(IMPORTED_TYPES)(
    "finds a row by its %s, however the file writes it",
    async (fieldType) => {
      const [first, again] = SPELLED[fieldType];
      const people = peopleByName([
        { id: owner, displayName: "Owner" },
        { id: member, displayName: "Member" },
      ]);
      const quoted = (cell: string) => `"${cell.replaceAll('"', '""')}"`;
      const bring = (
        target: Awaited<ReturnType<typeof table>>,
        cells: readonly string[],
      ) =>
        importFile(
          target,
          "csv",
          `Key,Qty\n${cells.map((cell) => `${quoted(cell)},1`).join("\n")}\n`,
          {
            mapping: [
              { source: 0, column: "key" },
              { source: 1, column: "qty" },
            ],
            upsertSource: 0,
            batch: 3,
            people,
          },
        );
      // A file against the rows another one added.
      const target = await keyedBy(`Found by ${fieldType}`, fieldType);
      expect(await bring(target, first)).toMatchObject({
        inserted: 2,
        failed: 0,
      });
      expect(await bring(target, again)).toMatchObject({
        inserted: 0,
        updated: 0,
        unchanged: 2,
        failed: 0,
      });
      // A file against itself, in a batch and across two.
      const once = await keyedBy(`Once by ${fieldType}`, fieldType);
      expect(await bring(once, [...first, ...again])).toMatchObject({
        inserted: 2,
        replaced: 2,
        failed: 0,
      });
      expect(await stored(once, ["id"])).toHaveLength(2);
    },
  );

  it("finds a number that a program sent with a zero at its end", async () => {
    const target = await table("Programs");
    await importFile(target, "csv", "Code,Qty\n,0\n", { mapping: CODE_QTY });
    await withAudit(
      db,
      { userId: owner, tableId: target.id, source: "test" },
      (tx) =>
        sql`update ${sql.table(target.physicalName)} set qty = 12.50`.execute(
          tx,
        ),
    );
    expect(
      await importFile(target, "csv", "Code,Qty\nA,12.5\n", {
        mapping: CODE_QTY,
        upsertSource: 1,
      }),
    ).toMatchObject({ inserted: 0, updated: 1 });
  });

  it("leaves alone the rows that hold what the file says", async () => {
    const target = await table("Unchanged");
    const history = async () => {
      const { count } = await db
        .selectFrom("auditEvents")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .where("tableId", "=", target.id)
        .where("recordId", "is not", null)
        .executeTakeFirstOrThrow();
      return Number(count);
    };
    const mapping = [...CODE_QTY, { source: 2, column: "stage" }];
    const bring = (...lines: string[]) =>
      importFile(target, "csv", `Code,Qty,Stage\n${lines.join("\n")}\n`, {
        mapping,
        upsertSource: 0,
        batch: 2,
      });
    await bring("A,1,Open", "B,2.50,", "C,3,Open", "D,,");
    const before = await history();
    // The same numbers written otherwise, an empty cell, an option's case.
    expect(
      await bring("A,1.0,open", "B,2.5,", "C,4,Open", "D,,"),
    ).toMatchObject({ inserted: 0, updated: 1, unchanged: 3, failed: 0 });
    expect(await history()).toBe(before + 1);
    // Emptying a cell is a change; bringing the file again is none.
    expect(await bring("A,,Open", "B,2.5,")).toMatchObject({
      updated: 1,
      unchanged: 1,
    });
    expect(await bring("A,,Open", "B,2.5,")).toMatchObject({
      updated: 0,
      unchanged: 2,
    });
    expect(await history()).toBe(before + 2);
  });

  it("reports nothing replaced when no key repeats", async () => {
    const target = await table("NoRepeat");
    const result = await importFile(target, "csv", "Code,Qty\nA,1\nB,2\n", {
      mapping: CODE_QTY,
      upsertSource: 0,
    });
    expect(result).toMatchObject({ replaced: 0, replacedLines: [] });
  });

  it("takes off an export's apostrophe in checked fields, and in a text only when told", async () => {
    const file = "Code,Qty\n'-reste,'-5\n";
    const kept = await table("GuardKept");
    await importFile(kept, "csv", file, { mapping: CODE_QTY });
    expect(await stored(kept, ["code", "qty"])).toEqual([
      { code: "'-reste", qty: "-5" },
    ]);
    const stripped = await table("GuardStripped");
    await importFile(stripped, "csv", file, {
      mapping: CODE_QTY,
      stripTextGuard: true,
    });
    expect(await stored(stripped, ["code", "qty"])).toEqual([
      { code: "-reste", qty: "-5" },
    ]);
  });

  it("reads an option an export guarded, and adds no option with its apostrophe", async () => {
    const target = await table("GuardOption");
    const result = await importFile(
      target,
      "csv",
      "Code,Stage\nA,'-late\nB,'-late\n",
      {
        mapping: [
          { source: 0, column: "code" },
          { source: 1, column: "stage" },
        ],
      },
    );
    expect(result).toMatchObject({ inserted: 2, failed: 0 });
    expect(await stored(target, ["stage"])).toEqual([
      { stage: "-late" },
      { stage: "-late" },
    ]);
  });

  it("counts a formula with no stored value, and keeps its row", async () => {
    const target = await table("Formulas");
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("S");
    sheet.addRow(["Code", "Qty"]);
    sheet.addRow(["A", 1]);
    sheet.addRow([{ formula: "1+1" }, { formula: "2+2" }]);
    const result = await importFile(
      target,
      "xlsx",
      Buffer.from(await workbook.xlsx.writeBuffer()),
      { mapping: CODE_QTY },
    );
    expect(result).toMatchObject({ inserted: 2, failed: 0, emptyFormulas: 2 });
    const rows = await stored(target, ["code", "qty"]);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { code: "A", qty: "1" },
        { code: null, qty: null },
      ]),
    );
  });

  it("takes a JSON list as its items, an option holding a comma kept whole", async () => {
    const { id } = await insertTable(db, owner, {
      baseId,
      name: "Marks",
      columns: [
        { label: "K", fieldType: "text" },
        {
          label: "M",
          fieldType: "multi_select",
          config: {
            options: ["one", "a,b", "semi;colon"].map((name) => ({
              name,
              color: "gray",
            })),
          },
        },
      ],
    });
    const target = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    const file = JSON.stringify([
      { K: "plain", M: ["one"] },
      { K: "comma", M: ["one", "a,b"] },
      { K: "semi", M: ["semi;colon"] },
      { K: "new", M: ["fresh, two"] },
    ]);
    const result = await importFile(target, "json", file, {
      mapping: [
        { source: 0, column: "k" },
        { source: 1, column: "m" },
      ],
    });
    expect(result).toMatchObject({ inserted: 4, failed: 0 });
    const rows = await stored(target, ["k", "m"]);
    expect(Object.fromEntries(rows.map((row) => [row.k, row.m]))).toEqual({
      plain: ["one"],
      comma: ["one", "a,b"],
      semi: ["semi;colon"],
      new: ["fresh, two"],
    });
    const { config } = await db
      .selectFrom("dataColumns")
      .select("config")
      .where("tableId", "=", id)
      .where("name", "=", "m")
      .executeTakeFirstOrThrow();
    // One option added, as the file wrote it, and none made of its pieces.
    expect(
      (config as { options: Array<{ name: string }> }).options.map(
        (option) => option.name,
      ),
    ).toEqual(["one", "a,b", "semi;colon", "fresh, two"]);
  });

  it("gives back what its own CSV and workbook wrote: an option holding a separator or a quote, a text behind the guard", async () => {
    const options = ["one", "a,b", "semi;colon", '"quoted"', "=x", "'=x"];
    const rows = [
      { t: "=x", m: ["a,b", "one"], s: "=x" },
      { t: "'=x", m: ["semi;colon"], s: "'=x" },
      { t: "''-1+1", m: ['"quoted"', "=x"], s: "a,b" },
      { t: "'-5", m: ["'=x"], s: '"quoted"' },
      { t: "-5", m: ["=x", "'=x"], s: "one" },
      { t: "'plain", m: ["a,b", "semi;colon", '"quoted"'], s: "semi;colon" },
      { t: " padded ", m: ["'=x", "one"], s: "'=x" },
    ];
    const columns = (
      [
        ["t", "T", "text"],
        ["m", "M", "multi_select"],
        ["s", "S", "single_select"],
      ] as const
    ).map(([name, label, fieldType]) => ({
      id: name,
      name,
      label,
      fieldType,
      config: {},
    }));
    const folder = await mkdtemp(join(tmpdir(), "tableurdb-export-back-"));
    try {
      for (const format of ["csv", "xlsx"] as const) {
        const path = join(folder, `export.${format}`);
        const writer = exportWriter(format, path, "Back", columns, new Map());
        await writer.add(rows.map((row, at) => ({ id: String(at), ...row })));
        await writer.finish();
        const { id } = await insertTable(db, owner, {
          baseId,
          name: `Back ${format}`,
          columns: [
            { label: "T", fieldType: "text" },
            ...(["M", "S"] as const).map((label) => ({
              label,
              fieldType:
                label === "M"
                  ? ("multi_select" as const)
                  : ("single_select" as const),
              config: {
                options: options.map((name) => ({ name, color: "gray" })),
              },
            })),
          ],
        });
        const target = await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", id)
          .executeTakeFirstOrThrow();
        const result = await importFile(target, format, await readFile(path), {
          mapping: [
            { source: 0, column: "t" },
            { source: 1, column: "m" },
            { source: 2, column: "s" },
          ],
          // Asked for a CSV, whose texts the export guarded; a
          // workbook's are as they were.
          stripTextGuard: format === "csv",
        });
        expect(result, format).toMatchObject({ inserted: 7, failed: 0 });
        // Written in one statement: their order is the ids'.
        const byText = (
          a: Record<string, unknown>,
          b: Record<string, unknown>,
        ) => (String(a.t) < String(b.t) ? -1 : 1);
        expect(
          (await stored(target, ["t", "m", "s"])).sort(byText),
          format,
        ).toEqual([...rows].sort(byText));
        // No option made of the pieces of another.
        const added = await db
          .selectFrom("dataColumns")
          .select("config")
          .where("tableId", "=", id)
          .where("name", "in", ["m", "s"])
          .execute();
        for (const { config } of added) {
          const names = (config as { options?: Array<{ name: string }> })
            .options;
          if (names) {
            expect(
              names.map((option) => option.name),
              format,
            ).toEqual(options);
          }
        }
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("says what was committed before a failure", async () => {
    const target = await table("Stopped");
    const written: Array<{ inserted: number; updated: number }> = [];
    async function* stopping() {
      await Promise.resolve();
      yield [{ line: 2, cells: ["A", "1"] }];
      throw new Error("the disk went away");
    }
    await expect(
      importIntoTable(db, {
        userId: owner,
        table: target,
        source: {
          headers: ["Code", "Qty"],
          total: 2,
          batches: stopping,
        },
        mapping: CODE_QTY,
        addOptions: true,
        canManage: true,
        eventKey: `import:stopped-${suffix}`,
        onWritten: (counts) => written.push(counts),
      }),
    ).rejects.toThrow("the disk went away");
    expect(written.at(-1)).toEqual({ inserted: 1, updated: 0 });
  });
});
