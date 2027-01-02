import { describe, expect, it } from "vitest";
import type { DialectName } from "./dialect";
import type { EngineTable } from "./engine";
import { buildUntakenColumns, givenBack } from "./given-back";

/** What is bound, and the SQL around it. */
const back = (dialect: DialectName, type: string, text: string) => {
  const found = givenBack(dialect, { type }, text);
  return found && [found.bound, found.sql("$1")];
};

describe("a value given back as it was read", () => {
  it("is the text itself where its column reads the text it writes", () => {
    expect(back("postgres", "integer[]", "{1,2}")).toEqual(["{1,2}", "$1"]);
    expect(back("postgres", "bytea", "\\x00ff")).toEqual(["\\x00ff", "$1"]);
    expect(back("mysql", "time(3)", "26:30:00.125")).toEqual([
      "26:30:00.125",
      "$1",
    ]);
    expect(back("mariadb", "set('a','b')", "a,b")).toEqual(["a,b", "$1"]);
    expect(back("oracle", "JSON", '{"a":1}')).toEqual(['{"a":1}', "$1"]);
  });

  it("is made its column's own type elsewhere", () => {
    expect(back("mysql", "bit(8)", "00000101")).toEqual([
      "00000101",
      "cast(conv($1, 2, 10) as unsigned)",
    ]);
    expect(back("mysql", "binary(4)", "0x61620000")).toEqual([
      "61620000",
      "unhex($1)",
    ]);
    expect(back("sqlserver", "uniqueidentifier", "A0EEBC99")).toEqual([
      "A0EEBC99",
      "cast($1 as uniqueidentifier)",
    ]);
    expect(back("sqlserver", "time(7)", "09:30:00.1234567")).toEqual([
      "09:30:00.1234567",
      "cast($1 as time)",
    ]);
    expect(back("sqlserver", "varbinary(max)", "AP8=")).toEqual([
      "0x00ff",
      "convert(varbinary(max), $1, 1)",
    ]);
    expect(back("oracle", "RAW", "00FF")).toEqual(["00FF", "hextoraw($1)"]);
    expect(
      back("oracle", "INTERVAL DAY(2) TO SECOND(6)", "+01 02:03:04.500000"),
    ).toEqual(["+01 02:03:04.500000", "to_dsinterval($1)"]);
    expect(back("oracle", "INTERVAL YEAR(2) TO MONTH", "+01-02")).toEqual([
      "+01-02",
      "to_yminterval($1)",
    ]);
    expect(back("oracle", "DATE", "2027-01-04 10:11:12")).toEqual([
      "2027-01-04 10:11:12",
      "to_date($1, 'SYYYY-MM-DD HH24:MI:SS')",
    ]);
    expect(back("oracle", "DATE", "-0044-03-15 00:00:00")).toBeDefined();
    expect(
      back("oracle", "TIMESTAMP(3)", "-0044-03-15 12:00:00.000000000"),
    ).toEqual([
      "-0044-03-15 12:00:00.000000000",
      "to_timestamp($1, 'SYYYY-MM-DD HH24:MI:SS.FF9')",
    ]);
  });

  it("is a number past what a field holds, and an instant with its offset", () => {
    expect(back("mysql", "tinyint(1)", "5")).toEqual(["5", "$1"]);
    expect(back("mariadb", "double", "1e200")).toEqual(["1e200", "$1"]);
    expect(back("sqlserver", "float", "1.0000000000000001e+200")).toEqual([
      "1.0000000000000001e+200",
      "cast($1 as float)",
    ]);
    expect(
      back("sqlserver", "datetimeoffset(7)", "2027-01-04 10:11:12.1 +05:00"),
    ).toEqual(["2027-01-04 10:11:12.1 +05:00", "cast($1 as datetimeoffset)"]);
    const zoned = "'SYYYY-MM-DD HH24:MI:SS.FF9 TZR'";
    for (const zone of ["+05:00", "Europe/Paris", "Etc/GMT-3"]) {
      expect(
        back(
          "oracle",
          "TIMESTAMP(6) WITH TIME ZONE",
          `-0044-03-15 12:00:00.000000000 ${zone}`,
        )?.[1],
      ).toBe(`to_timestamp_tz($1, ${zoned})`);
    }
    expect(back("oracle", "BINARY_DOUBLE", "Nan")?.[1]).toBe(
      "to_binary_double($1)",
    );
    expect(back("oracle", "BINARY_FLOAT", "-Inf")?.[1]).toBe(
      "to_binary_float($1)",
    );
    expect(back("oracle", "NUMBER", "1E+100")?.[1]).toBe("to_number($1)");
  });

  it("is nothing where the text may be a part of the value", () => {
    const bytes = (count: number) => "AB".repeat(count);
    expect(back("mysql", "blob", `0x${bytes(999)}`)).toBeDefined();
    expect(back("mysql", "blob", `0x${bytes(1_000)}`)).toBeUndefined();
    expect(back("mysql", "varbinary(1000)", `0x${bytes(1_000)}`)).toBeDefined();
    expect(back("oracle", "BLOB", bytes(1_999))).toBeDefined();
    expect(back("oracle", "BLOB", bytes(2_000))).toBeUndefined();
    expect(back("oracle", "XMLTYPE", "x".repeat(999))).toBeDefined();
    expect(back("oracle", "XMLTYPE", "x".repeat(1_000))).toBeUndefined();
    expect(back("oracle", "VECTOR", "x".repeat(1_000))).toBeUndefined();
  });

  it("is nothing where the text leaves something out, or its type is unknown", () => {
    expect(back("mysql", "point", "POINT(1 2)")).toBeUndefined();
    expect(back("sqlserver", "geometry", "POINT (1 2)")).toBeUndefined();
    expect(back("sqlserver", "sql_variant", "7")).toBeUndefined();
    expect(back("sqlserver", "phone", "01")).toBeUndefined();
    expect(back("oracle", "ROWID", "AAAB")).toBeUndefined();
    expect(back("oracle", "DATE", "2027-01-04")).toBeUndefined();
    expect(
      back("oracle", "TIMESTAMP WITH TIME ZONE", "2027-01-04 10:11:12.000"),
    ).toBeUndefined();
  });

  it("is nothing where the text is not what its type writes", () => {
    expect(back("mysql", "bit(8)", "12")).toBeUndefined();
    expect(back("mysql", "double", "many")).toBeUndefined();
    expect(back("sqlserver", "float", "1,5")).toBeUndefined();
    expect(back("oracle", "NUMBER", "x")).toBeUndefined();
    expect(back("mysql", "blob", "61620000")).toBeUndefined();
    expect(back("mysql", "blob", "0xA")).toBeUndefined();
    expect(back("sqlserver", "image", "not base64")).toBeUndefined();
    expect(back("oracle", "RAW", "0xFF")).toBeUndefined();
    expect(back("oracle", "BLOB", "zz")).toBeUndefined();
  });
});

describe("the columns that take no value of this account", () => {
  const table = (dialect: DialectName): EngineTable => ({
    id: "t",
    storage: "external",
    physicalName: "lines",
    columns: [],
    external: {
      sourceId: "s",
      dialect,
      schema: "app",
      name: "lines",
      key: ["id"],
    },
  });

  it("are asked of its own catalog, the table bound", () => {
    for (const dialect of ["postgres", "sqlserver"] as const) {
      const asked = buildUntakenColumns(table(dialect));
      expect(asked.values).toEqual(['"app"."lines"']);
      expect(asked.text).toContain("$1");
    }
    for (const dialect of ["mysql", "mariadb", "oracle"] as const) {
      const asked = buildUntakenColumns(table(dialect));
      expect(asked.values).toEqual(["app", "lines"]);
      expect(asked.text).toContain("$2");
    }
  });

  it("are not asked of a table of TableurDB's own", () => {
    const { external: _, ...native } = table("postgres");
    expect(() => buildUntakenColumns({ ...native, storage: "native" })).toThrow(
      expect.objectContaining({ code: "internal_error" }),
    );
  });
});
