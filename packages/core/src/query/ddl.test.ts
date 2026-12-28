import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import {
  buildAddColumn,
  buildAddForeignKeyColumn,
  buildCreateJunction,
  buildCreateTable,
  buildDropColumn,
  buildDropIndexConcurrently,
  buildDropSortIndex,
  buildDropTable,
  buildDropUniqueIndex,
  buildFileIndex,
  buildFileIndexStates,
  buildForeignKeyIndex,
  buildSetDefault,
  buildSortIndex,
  buildSortIndexConcurrently,
  buildSortIndexTarget,
  buildTableBytes,
  buildUniqueIndex,
  indexName,
  sortIndexName,
} from "./ddl";

describe("what changes a table's structure", () => {
  it("asks the owner for a table, with its stored fields only", () => {
    const statements = buildCreateTable({
      table: "t_orders",
      columns: [
        { name: "title", fieldType: "text" },
        { name: "tags", fieldType: "multi_select" },
        { name: "total", fieldType: "formula" },
      ],
    });
    expect(statements).toHaveLength(1);
    expect(statements[0]?.text).toBe(
      "select tableurdb_create_table($1::text, $2::text)",
    );
    expect(statements[0]?.values[0]).toBe("t_orders");
    expect(JSON.parse(String(statements[0]?.values[1]))).toEqual([
      { name: "title", fieldType: "text" },
      { name: "tags", fieldType: "multi_select" },
    ]);
  });

  it("adds a field empty, and refuses reserved or computed columns", () => {
    const added = buildAddColumn({
      table: "t_x",
      column: { name: "note", fieldType: "text" },
    });
    expect(added.text).toBe(
      "select tableurdb_add_column($1::text, $2::text, $3::text, $4::text)",
    );
    expect(added.values).toEqual(["t_x", "note", "text", null]);
    expect(() =>
      buildAddColumn({
        table: "t_x",
        column: { name: "tableurdb_x", fieldType: "text" },
      }),
    ).toThrow("Duplicate column");
    expect(() =>
      buildAddColumn({
        table: "t_x",
        column: { name: "f", fieldType: "formula" },
      }),
    ).toThrow("Invalid column");
  });

  it("asks the owner for a junction, and refuses a bad name", () => {
    const statements = buildCreateJunction({
      junction: "j_links",
      leftTable: "t_left",
      rightTable: "t_right",
    });
    expect(statements).toHaveLength(1);
    expect(statements[0]?.values).toEqual(["j_links", "t_left", "t_right"]);
    expect(() =>
      buildCreateJunction({
        junction: "Bad-Name",
        leftTable: "t_left",
        rightTable: "t_right",
      }),
    ).toThrow("Invalid table name");
  });

  it("indexes a link's foreign key column", () => {
    const table = "t_0123456789abcdef0123456789abcdef";
    expect(buildForeignKeyIndex({ table, column: "project" }).values).toEqual([
      table,
      "project",
    ]);
    // The name the database computes too (`tableurdb_index_name`).
    expect(indexName(table, "project", "ix")).toBe(
      "ix_0123456789abcdef_f4bd82be",
    );
    expect(() =>
      buildForeignKeyIndex({ table, column: "tableurdb_seq" }),
    ).toThrow();
    expect(() =>
      buildForeignKeyIndex({ table: "Bad-Name", column: "project" }),
    ).toThrow("Invalid table name");
  });

  it("keeps a concurrent index a statement: no function can run one", () => {
    expect(
      buildFileIndex({ table: "t_x", column: "files", concurrently: true })
        .text,
    ).toContain("create index concurrently if not exists");
    expect(buildFileIndex({ table: "t_x", column: "files" }).text).toBe(
      "select tableurdb_create_file_index($1::text, $2::text)",
    );
  });
});

describe("the names a change of structure is built on", () => {
  const code = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      return error instanceof AppError ? error.code : error;
    }
    return "built";
  };
  const hostile = 'x"; drop table t_y; --';
  const text = { fieldType: "text" as const };
  const asc = (column: string) => ({ column, direction: "asc" as const });

  // Each takes a field of the user's: a field of the system's is refused.
  const onUserFields: Array<
    [string, (table: string, column: string) => unknown]
  > = [
    [
      "a table",
      (table, name) =>
        buildCreateTable({ table, columns: [{ name, ...text }] }),
    ],
    [
      "a field",
      (table, name) => buildAddColumn({ table, column: { name, ...text } }),
    ],
    [
      "a default",
      (table, name) =>
        buildSetDefault({
          table,
          column: { name, ...text },
          defaultValue: "x",
        }),
    ],
    ["a unique index", (table, column) => buildUniqueIndex({ table, column })],
    [
      "a link field",
      (table, column) =>
        buildAddForeignKeyColumn({ table, column, targetTable: "t_z" }),
    ],
    [
      "a link's index",
      (table, column) => buildForeignKeyIndex({ table, column }),
    ],
    ["a file index", (table, column) => buildFileIndex({ table, column })],
    [
      "a file index beside the writes",
      (table, column) => buildFileIndex({ table, column, concurrently: true }),
    ],
    ["a sort index", (table, column) => buildSortIndex(table, asc(column))],
    [
      "a sort index's target",
      (table, column) => buildSortIndexTarget(table, asc(column)),
    ],
  ];

  it.each(onUserFields)(
    "%s: refuses a name no table takes, by its code",
    (_, build) => {
      expect(code(() => build("t_x", "note"))).toBe("built");
      expect(code(() => build(hostile, "note"))).toBe("invalid_table_name");
      expect(code(() => build("t_x", hostile))).toBe("invalid_column_name");
      expect(code(() => build("t_x", "tableurdb_seq"))).toBe(
        "duplicate_column",
      );
    },
  );

  it("refuses a bad name where a field or a table is dropped", () => {
    expect(code(() => buildDropColumn({ table: "t_x", column: "note" }))).toBe(
      "built",
    );
    expect(
      code(() => buildDropColumn({ table: hostile, column: "note" })),
    ).toBe("invalid_table_name");
    expect(code(() => buildDropColumn({ table: "t_x", column: hostile }))).toBe(
      "invalid_column_name",
    );
    expect(
      code(() => buildDropUniqueIndex({ table: "t_x", column: "note" })),
    ).toBe("built");
    expect(
      code(() => buildDropUniqueIndex({ table: hostile, column: "note" })),
    ).toBe("invalid_table_name");
    expect(
      code(() => buildDropUniqueIndex({ table: "t_x", column: hostile })),
    ).toBe("invalid_column_name");
    expect(code(() => buildDropTable("t_x"))).toBe("built");
    expect(code(() => buildDropTable(hostile))).toBe("invalid_table_name");
    expect(code(() => buildDropSortIndex("t_x", "sa_x_00000000"))).toBe(
      "built",
    );
    expect(code(() => buildDropSortIndex(hostile, "sa_x_00000000"))).toBe(
      "invalid_table_name",
    );
    expect(code(() => buildDropSortIndex("t_x", hostile))).toBe(
      "invalid_identifier",
    );
    expect(code(() => buildDropIndexConcurrently("ix_x"))).toBe("built");
    expect(code(() => buildDropIndexConcurrently(hostile))).toBe(
      "invalid_identifier",
    );
    expect(
      code(() =>
        buildAddForeignKeyColumn({
          table: "t_x",
          column: "link",
          targetTable: hostile,
        }),
      ),
    ).toBe("invalid_table_name");
    expect(code(() => buildFileIndexStates(hostile))).toBe(
      "invalid_table_name",
    );
    expect(code(() => buildTableBytes(["t_x", hostile]))).toBe(
      "invalid_table_name",
    );
  });

  it("builds a table of up to 500 fields, each named once", () => {
    const fields = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        name: `f${String(index)}`,
        ...text,
      }));
    expect(
      code(() => buildCreateTable({ table: "t_x", columns: fields(500) })),
    ).toBe("built");
    expect(
      code(() => buildCreateTable({ table: "t_x", columns: fields(501) })),
    ).toBe("invalid_column_count");
    expect(
      code(() =>
        buildCreateTable({
          table: "t_x",
          columns: [
            { name: "a", ...text },
            { name: "a", ...text },
          ],
        }),
      ),
    ).toBe("duplicate_column");
  });

  it("refuses a default no number can be", () => {
    const column = { name: "amount", fieldType: "number" as const };
    for (const value of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(
        code(() =>
          buildSetDefault({ table: "t_x", column, defaultValue: value }),
        ),
      ).toBe("invalid_default");
    }
    expect(
      buildSetDefault({ table: "t_x", column, defaultValue: 2.5 }).values[3],
    ).toBe("2.5");
  });

  it("binds a default, and refuses one with a nul", () => {
    const column = { name: "note", fieldType: "text" as const };
    expect(
      buildSetDefault({ table: "t_x", column, defaultValue: "a'b" }).values,
    ).toEqual(["t_x", "note", "text", "a'b"]);
    expect(
      code(() =>
        buildSetDefault({ table: "t_x", column, defaultValue: "a\u0000" }),
      ),
    ).toBe("invalid_default");
  });

  it("clears a default as none, and gives none to a computed field", () => {
    expect(
      buildSetDefault({
        table: "t_x",
        column: { name: "note", ...text },
        defaultValue: null,
      }).values,
    ).toEqual(["t_x", "note", "text", null]);
    const total = { name: "total", fieldType: "formula" as const };
    expect(
      code(() =>
        buildSetDefault({ table: "t_x", column: total, defaultValue: 1 }),
      ),
    ).toBe("invalid_column");
    expect(
      code(() =>
        buildSetDefault({ table: "t_x", column: total, defaultValue: null }),
      ),
    ).toBe("built");
  });

  it("names a sort index by its direction, and asks the owner what it is built on", () => {
    expect(sortIndexName("t_orders", asc("note"))).toBe(
      indexName("t_orders", "note", "sa"),
    );
    expect(
      sortIndexName("t_orders", { column: "note", direction: "desc" }),
    ).toBe(indexName("t_orders", "note", "sd"));
    expect(buildSortIndexTarget("t_orders", asc("note"))).toEqual({
      text: 'select tableurdb_sort_index_target($1::text, $2::text, $3::text) as "target"',
      values: ["t_orders", "note", "asc"],
    });
  });

  it("builds a sort index beside the writes only on a table of its own schema", () => {
    const built = buildSortIndexConcurrently(
      "sa_x_00000000",
      "ON public.t_x USING btree (note)",
    );
    expect(built.text).toBe(
      'create index concurrently if not exists "sa_x_00000000" ON public.t_x USING btree (note)',
    );
    for (const target of [
      "ON pg_catalog.pg_class (oid)",
      "; drop table t_x",
      " ON public.t_x (note)",
    ]) {
      expect(
        code(() => buildSortIndexConcurrently("sa_x_00000000", target)),
      ).toBe("invalid_identifier");
    }
    expect(
      code(() => buildSortIndexConcurrently(hostile, "ON public.t_x (note)")),
    ).toBe("invalid_identifier");
  });
});
