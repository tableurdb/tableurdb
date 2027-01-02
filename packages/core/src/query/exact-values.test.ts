import { describe, expect, it } from "vitest";
import type { DialectName } from "./dialect";
import type { EngineColumn, EngineTable } from "./engine";
import { buildExactValues } from "./exact-values";

const column = (
  name: string,
  type: string,
  fieldType: EngineColumn["fieldType"] = "text",
): EngineColumn => ({
  id: name,
  name,
  label: name,
  fieldType,
  config: {},
  physical: { name, type, zone: "UTC" },
});

const table = (
  dialect: DialectName,
  columns: readonly EngineColumn[],
): EngineTable => ({
  id: "t",
  storage: "external",
  physicalName: "lines",
  columns: [column("id", "integer", "number"), ...columns],
  external: {
    sourceId: "s",
    dialect,
    schema: "app",
    name: "lines",
    key: ["id"],
  },
});

const asked = (
  dialect: DialectName,
  columns: readonly EngineColumn[],
  refused: readonly string[] = [],
  hidden: readonly string[] = [],
) =>
  buildExactValues(table(dialect, columns), ["1", "2"], {
    refused: new Set(refused),
    hidden: new Set(hidden),
  });

describe("what a row holds beside what its fields show", () => {
  it("is asked of Oracle's dates: the hour, the era, the zone, past a microsecond", () => {
    const found = asked("oracle", [
      column("due", "DATE", "date"),
      column("at", "TIMESTAMP(9)", "datetime"),
      column("sent", "TIMESTAMP(6) WITH TIME ZONE", "datetime"),
      column("read", "TIMESTAMP(6) WITH LOCAL TIME ZONE", "datetime"),
      column("label", "VARCHAR2(20)"),
    ]);
    expect(found?.names).toEqual(["due", "at", "sent", "read"]);
    expect(found?.values).toEqual(["1", "2"]);
    expect(found?.text).toContain(
      `case when t."due" <> trunc(t."due") or extract(year from t."due") < 1 then`,
    );
    expect(found?.text).toContain(`to_char(t."at", 'FF9') not like '%000'`);
    expect(found?.text).toContain(`to_char(t."sent", 'TZR') <> '+00:00'`);
    expect(found?.text).toContain(`t."read" at time zone '+00:00'`);
  });

  it("is asked of a ticked box on MySQL and MariaDB, and of an offset on SQL Server", () => {
    for (const dialect of ["mysql", "mariadb"] as const) {
      const found = asked(dialect, [
        column("open", "tinyint(1)", "boolean"),
        column("count", "tinyint(4)", "number"),
      ]);
      expect(found?.names).toEqual(["open"]);
      expect(found?.text).toContain(
        `case when t."open" not in (0, 1) then concat(t."open") end as "e0"`,
      );
    }
    const found = asked("sqlserver", [
      column("sent", "datetimeoffset(7)", "datetime"),
      column("made", "datetime2(7)", "datetime"),
    ]);
    expect(found?.names).toEqual(["sent"]);
    expect(found?.text).toContain(`datepart(tzoffset, t."sent") <> 0`);
  });

  it("is the whole of each value a field would not take back", () => {
    const number = (type: string) => [column("size", type, "number")];
    const text = (dialect: DialectName, type: string) =>
      asked(dialect, number(type), ["size"])?.text;
    expect(text("postgres", "double precision")).toContain(`(t."size")::text`);
    expect(text("mysql", "double")).toContain(`concat(t."size")`);
    expect(text("mariadb", "float")).toContain(`concat(t."size" + 0e0)`);
    expect(text("sqlserver", "float")).toContain(
      `convert(varchar(40), t."size", 3)`,
    );
    expect(text("oracle", "BINARY_DOUBLE")).toContain(`to_char(t."size")`);
    expect(text("oracle", "NUMBER")).toContain(`to_char(t."size", 'TM9')`);
  });

  it("says of a hidden field only that the row holds something in it", () => {
    const found = asked(
      "postgres",
      [column("price", "numeric", "number")],
      ["price"],
      ["price"],
    );
    expect(found?.names).toEqual(["price"]);
    expect(found?.text).toContain(
      `case when t."price" is not null then '1' end as "e0"`,
    );
    expect(found?.text).not.toContain(`(t."price")::text`);
  });

  it("is not asked where fields show all that their columns hold", () => {
    expect(asked("postgres", [column("due", "date", "date")])).toBeNull();
    expect(asked("mysql", [column("due", "date", "date")], ["due"])).toBeNull();
    expect(asked("sqlserver", [column("label", "text")], ["label"])).toBeNull();
    expect(asked("oracle", [column("label", "CLOB")], ["label"])).toBeNull();
  });

  it("is not asked of a table of TableurDB's own, nor of its own columns beside", () => {
    const { external: _, ...native } = table("postgres", []);
    expect(() =>
      buildExactValues({ ...native, storage: "native" }, ["1"], {
        refused: new Set(),
        hidden: new Set(),
      }),
    ).toThrow(expect.objectContaining({ code: "internal_error" }));
    const note = column("note", "text");
    const beside = {
      ...note,
      physical: { name: "note", type: "text", zone: "UTC", side: true },
    };
    expect(asked("postgres", [beside], ["note"], ["note"])).toBeNull();
  });
});
