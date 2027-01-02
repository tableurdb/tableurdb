import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import type { FieldType } from "../field-types";
import {
  buildConversionGuard,
  buildConversionMarks,
  buildConversionSwitch,
  buildConversionTempColumn,
  buildConversionUniqueIndex,
  buildCountRowsUpTo,
  buildCountValues,
  buildDropConversionGuard,
  buildLockForRowWrite,
  buildLockOutWriters,
  buildRenameConversionIndex,
  buildConversionOptions,
  buildConversionRead,
  buildConversionStamp,
  buildConversionWrite,
  buildDropConversionColumns,
  conversionZone,
  isConvertible,
  isMetadataConversion,
  isStoredAlike,
  storedFromJson,
} from "./conversion";

describe("what a conversion touches", () => {
  it("changes only the catalog where every value already fits", () => {
    expect(isMetadataConversion("email", "text")).toBe(true);
    expect(isMetadataConversion("text", "long_text")).toBe(true);
    expect(isMetadataConversion("rating", "number")).toBe(true);
    for (const [from, to] of [
      ["text", "single_select"],
      ["text", "url"],
      ["text", "email"],
      ["long_text", "text"],
      ["number", "rating"],
      ["number", "duration"],
      ["multi_select", "attachment"],
    ] as Array<[FieldType, FieldType]>) {
      expect([from, to, isMetadataConversion(from, to)]).toEqual([
        from,
        to,
        false,
      ]);
    }
    expect(isConvertible("attachment", "text")).toBe(false);
    expect(isStoredAlike("text", "url")).toBe(true);
    expect(isStoredAlike("text", "number")).toBe(false);
  });

  it("asks a zone between a day and an instant", () => {
    expect(conversionZone("date", "datetime")).toBe("required");
    expect(conversionZone("datetime", "date")).toBe("required");
    expect(conversionZone("text", "datetime")).toBe("used");
    expect(conversionZone("text", "number")).toBe("none");
  });
});

describe("a conversion's statements", () => {
  it("reads a batch in id order, an instant's day in the zone given", () => {
    const read = buildConversionRead({
      table: "t_x",
      column: "x",
      from: "datetime",
      to: "date",
      timeZone: "Europe/Paris",
      after: null,
      limit: 100,
    });
    expect(read.text).toContain(`"x" at time zone $3::text`);
    expect(read.text).toContain(`order by "id" limit $2::int`);
    expect(read.values).toEqual([null, 100, "Europe/Paris"]);
    expect(() =>
      buildConversionRead({
        table: "t_x",
        column: "x",
        from: "datetime",
        to: "date",
        after: null,
        limit: 100,
      }),
    ).toThrow("This conversion needs a time zone");
  });

  it("writes values bound, beside the field or in it", () => {
    const write = buildConversionWrite({
      table: "t_x",
      column: "x",
      to: "number",
      beside: true,
      marks: true,
      rows: [{ id: "i", value: "it's", changed: true }],
    });
    expect(write.text).toContain(`set "tableurdb_tmp_x" = `);
    expect(write.text).toContain(
      `"tableurdb_tmp_tableurdb_changed" = v."changed"`,
    );
    expect(write.text).not.toContain("it's");
    expect(
      buildConversionWrite({
        table: "t_x",
        column: "x",
        to: "url",
        beside: false,
        rows: [],
      }).text,
    ).toContain(`set "x" = `);
  });

  it("reads each stored type from JSON without raising on a bad document", () => {
    expect(storedFromJson("number", "j")).toContain("pg_input_is_valid");
    expect(storedFromJson("json", "j")).toContain("pg_input_is_valid");
    expect(storedFromJson("multi_select", "j")).toContain(
      "jsonb_array_elements_text",
    );
    expect(storedFromJson("relation_one_to_many", "j")).toContain("::uuid");
  });

  it("stamps only the rows marked, and takes its marks away", () => {
    expect(
      buildConversionStamp({ table: "t_x", after: null, limit: 10 }).text,
    ).toContain(`where "tableurdb_tmp_tableurdb_changed"`);
    expect(buildDropConversionColumns({ table: "t_x", column: "x" })).toEqual([
      {
        text: "select tableurdb_conversion_drop_columns($1::text, $2::text)",
        values: ["t_x", "x"],
      },
    ]);
  });

  it("refuses a job id that is not one", () => {
    expect(() => buildConversionGuard("t_x", "1'); drop table x; --")).toThrow(
      "Invalid job",
    );
  });

  it("takes a list's names from its items, and a select's whole", () => {
    expect(
      buildConversionOptions({
        table: "t_x",
        column: "x",
        from: "text",
        to: "multi_select",
        limit: 200,
      }).text,
    ).toContain("regexp_split_to_table");
    expect(
      buildConversionOptions({
        table: "t_x",
        column: "x",
        from: "single_select",
        to: "multi_select",
        limit: 200,
      }).text,
    ).not.toContain("regexp_split_to_table");
  });

  const options = (
    input: Partial<Parameters<typeof buildConversionOptions>[0]>,
  ) =>
    buildConversionOptions({
      table: "t_x",
      column: "x",
      from: "text",
      to: "multi_select",
      limit: 200,
      ...input,
    });

  it("takes each item of a list, a text's whole for one option, at most 1,000 names", () => {
    expect(
      options({ from: "multi_select", to: "single_select" }).text,
    ).toContain(`cross join lateral unnest("x")`);
    expect(options({ from: "text", to: "single_select" }).text).toContain(
      `cross join lateral (select "x")`,
    );
    expect(options({ from: "number", to: "multi_select" }).text).toContain(
      `cross join lateral (select trim_scale("x")::text)`,
    );
    expect(options({ limit: 1_000 }).values).toEqual([1_000]);
    expect(options({ limit: 1 }).values).toEqual([1]);
    for (const limit of [0, 1.5, 1_001]) {
      expect(() => options({ limit })).toThrow(
        expect.objectContaining({ code: "invalid_limit" }),
      );
    }
    expect(() => options({ from: "formula" })).toThrow(
      expect.objectContaining({ code: "invalid_conversion" }),
    );
  });
});

describe("what a conversion is asked to do", () => {
  const code = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      return error instanceof AppError ? error.code : error;
    }
    return "built";
  };
  const read = (input: Partial<Parameters<typeof buildConversionRead>[0]>) =>
    buildConversionRead({
      table: "t_x",
      column: "amount",
      from: "number",
      to: "text",
      after: null,
      limit: 100,
      ...input,
    });

  it("converts a type to another, never to itself", () => {
    expect(isConvertible("text", "text")).toBe(false);
    expect(conversionZone("datetime", "datetime")).toBe("none");
    expect(conversionZone("number", "text")).toBe("none");
    expect(conversionZone("datetime", "text")).toBe("none");
    expect(conversionZone("text", "date")).toBe("none");
    expect(conversionZone("text", "datetime")).toBe("used");
    expect(conversionZone("date", "text")).toBe("none");
  });

  it("reads only a field that holds values, for a type that takes them", () => {
    expect(code(() => read({}))).toBe("built");
    expect(code(() => read({ from: "formula" }))).toBe("invalid_conversion");
    expect(code(() => read({ to: "formula" }))).toBe("invalid_conversion");
    expect(code(() => read({ to: "autonumber" }))).toBe("invalid_conversion");
    expect(code(() => read({ column: 'x"; drop table t_y; --' }))).toBe(
      "invalid_column_name",
    );
    expect(code(() => read({ column: "tableurdb_seq" }))).toBe(
      "duplicate_column",
    );
    expect(code(() => read({ table: "T X" }))).toBe("invalid_table_name");
    for (const limit of [0, 1.5])
      expect(code(() => read({ limit }))).toBe("invalid_limit");
    expect(code(() => read({ limit: 1 }))).toBe("built");
  });

  it("reads each stored type as the cell's rule takes it", () => {
    const value = (from: FieldType, to: FieldType = "text") =>
      read({ column: "f", from, to }).text.split(' as "value"')[0];
    expect(value("number")).toBe('select "id", trim_scale("f")::text');
    expect(value("multi_select")).toBe('select "id", "f"');
    expect(value("boolean")).toBe('select "id", "f"');
    expect(value("text", "number")).toBe('select "id", "f"');
    expect(value("date")).toBe(`select "id", to_char("f", 'YYYY-MM-DD')`);
    expect(value("datetime")).toContain(`at time zone 'UTC'`);
    expect(read({ column: "f", from: "datetime" }).text).toContain(
      'as "instant"',
    );
    expect(read({ column: "f", from: "number" }).text).not.toContain(
      'as "instant"',
    );
    expect(code(() => read({ from: "datetime", to: "date" }))).toBe(
      "conversion_needs_time_zone",
    );
    expect(read({ from: "number", to: "text" }).values).toEqual([null, 100]);
    expect(value("json")).toBe('select "id", "f"::text');
    // Only an instant becoming a day asks a zone to read it.
    expect(code(() => read({ from: "text", to: "date" }))).toBe("built");
  });

  it("writes beside a field of the longest name, the rows bound", () => {
    const long = "f".repeat(63);
    const rows = [
      { id: "11111111-1111-4111-8111-111111111111", value: "1", changed: true },
    ];
    const beside = buildConversionWrite({
      table: "t_x",
      column: long,
      to: "text",
      beside: true,
      rows,
    });
    expect(beside.text).toContain(
      `set "${`tableurdb_tmp_${long}`.slice(0, 63)}" =`,
    );
    expect(beside.values).toEqual([JSON.stringify(rows)]);
    expect(
      code(() =>
        buildConversionWrite({
          table: "t_x",
          column: "tableurdb_seq",
          to: "text",
          beside: false,
          rows,
        }),
      ),
    ).toBe("duplicate_column");
  });

  it("reads a link's or a person's ids from JSON as ids", () => {
    expect(storedFromJson("relation_one_to_many", "v")).toBe(
      `(v #>> '{}')::uuid`,
    );
    expect(storedFromJson("user", "v")).toContain("i::uuid");
    expect(storedFromJson("text", "v")).toBe(`(v #>> '{}')`);
    expect(storedFromJson("multi_select", "v")).toBe(
      `(case when jsonb_typeof(v) = 'array' then array(select jsonb_array_elements_text(v)) end)`,
    );
  });

  it("stamps from where it stopped, guards with a job's id", () => {
    expect(
      buildConversionStamp({
        table: "t_x",
        after: "11111111-1111-4111-8111-111111111111",
        limit: 10,
      }).values,
    ).toEqual(["11111111-1111-4111-8111-111111111111", 10]);
    expect(
      code(() =>
        buildConversionGuard("t_x", "11111111-1111-4111-8111-111111111111"),
      ),
    ).toBe("built");
  });

  it("builds every other statement over a table and a field it checked", () => {
    const hostile = 'x"; drop table t_y; --';
    const onTable: Array<(table: string) => unknown> = [
      (table) => buildConversionMarks(table),
      (table) => buildDropConversionGuard(table),
      (table) => buildLockOutWriters(table),
      (table) => buildLockForRowWrite(table),
      (table) => buildCountRowsUpTo(table, 10),
      (table) => buildConversionStamp({ table, after: null, limit: 10 }),
    ];
    for (const build of onTable) {
      expect(code(() => build("t_x"))).toBe("built");
      expect(code(() => build(hostile))).toBe("invalid_table_name");
    }
    const onField: Array<(table: string, column: string) => unknown> = [
      (table, column) =>
        buildConversionTempColumn({ table, column, to: "text" }),
      (table, column) => buildConversionSwitch({ table, column }),
      (table, column) => buildDropConversionColumns({ table, column }),
      (table, column) => buildConversionUniqueIndex({ table, column }),
      (table, column) => buildRenameConversionIndex({ table, column }),
      (table, column) => buildCountValues({ table, column }),
    ];
    for (const build of onField) {
      expect(code(() => build("t_x", "amount"))).toBe("built");
      expect(code(() => build(hostile, "amount"))).toBe("invalid_table_name");
      expect(code(() => build("t_x", hostile))).toBe("invalid_column_name");
      expect(code(() => build("t_x", "tableurdb_seq"))).toBe(
        "duplicate_column",
      );
    }
    expect(
      code(() =>
        buildConversionTempColumn({
          table: "t_x",
          column: "amount",
          to: "formula",
        }),
      ),
    ).toBe("invalid_column");
    expect(buildLockOutWriters("t_x").text).toBe(
      'lock table "t_x" in exclusive mode',
    );
    expect(buildLockForRowWrite("t_x").text).toBe(
      'lock table "t_x" in row exclusive mode',
    );
    expect(buildCountRowsUpTo("t_x", 10).values).toEqual([10]);
    expect(buildConversionSwitch({ table: "t_x", column: "amount" })).toEqual([
      {
        text: "select tableurdb_conversion_switch($1::text, $2::text)",
        values: ["t_x", "amount"],
      },
    ]);
  });
});
