import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import type { CellValue } from "../cell-values";
import type { DialectName } from "./dialect";
import type { EngineColumn, EngineTable } from "./engine";
import {
  buildExternalDelete,
  buildExternalInsert,
  buildExternalLock,
  buildExternalUpdate,
  buildInsertedId,
  buildTriggerCheck,
  keyParam,
  keyValues,
  sameCell,
  type StoredColumn,
} from "./external-write";
import { SqlParams } from "./params";

function column(
  name: string,
  fieldType: EngineColumn["fieldType"],
  type: string,
  zone = "UTC",
): StoredColumn {
  return {
    id: name,
    name,
    label: name,
    fieldType,
    config: {},
    physical: { name, type, zone },
  };
}

function table(
  dialect: DialectName,
  key: string[],
  columns: StoredColumn[],
  tracked?: boolean,
): EngineTable {
  return {
    id: "t",
    storage: "external",
    physicalName: "x_t",
    external: {
      sourceId: "s",
      dialect,
      schema: "app",
      name: "lines",
      key,
      ...(tracked === undefined ? {} : { tracked }),
    },
    columns,
  };
}

const id = column("id", "number", "integer");

describe("keyValues", () => {
  it("reads one key column as the id itself", () => {
    expect(keyValues(table("postgres", ["id"], [id]), "1001")).toEqual([
      "1001",
    ]);
  });

  it("reads several as JSON, keeping a bigint's digits", () => {
    const pg = table("postgres", ["a", "b"], []);
    expect(keyValues(pg, '[9007199254740993, "A-\\"7"]')).toEqual([
      "9007199254740993",
      'A-"7',
    ]);
    const ms = table("sqlserver", ["a", "b"], []);
    expect(keyValues(ms, '{"k1":"x","k0":12.50}')).toEqual(["12.50", "x"]);
  });

  it("refuses an id that names no row", () => {
    const pg = table("postgres", ["a", "b"], []);
    for (const bad of ["[1]", "[1, 2, 3]", "[1, null]", "1, 2", "[1, 2] x", ""])
      expect(() => keyValues(pg, bad), bad).toThrow();
    expect(() => keyValues(table("postgres", [], []), "x")).toThrow(
      /primary key/,
    );
  });

  const refusal = (run: () => unknown): unknown => {
    try {
      run();
    } catch (error) {
      return error instanceof AppError ? error.code : error;
    }
    return "accepted";
  };

  it("refuses, as an id that names no row, every id it cannot read", () => {
    const pg = table("postgres", ["a", "b"], []);
    for (const bad of [
      '["a',
      '["a", "b',
      "[x1, 2]",
      '["a" "b"]',
      '["a", "b"x',
      '["a", "b"]]',
      "[]",
      "{}",
      '{"k0" "a", "k1": "b"}',
      '{"k0": "a" "k1": "b"}',
      "a, b",
    ]) {
      expect(
        refusal(() => keyValues(pg, bad)),
        bad,
      ).toBe("invalid_row_id");
    }
    const one = table("postgres", ["id"], [id]);
    expect(keyValues(one, "")).toEqual([""]);
    expect(keyValues(one, "A\t1\r\n")).toEqual(["A\t1\r\n"]);
    expect(refusal(() => keyValues(pg, ""))).toBe("invalid_row_id");
    expect(refusal(() => keyValues(one, "1".repeat(1_001)))).toBe(
      "invalid_row_id",
    );
    expect(keyValues(one, "1".repeat(1_000))).toEqual(["1".repeat(1_000)]);
    const ms = table("sqlserver", ["a", "b"], []);
    for (const bad of [
      '{"k0": "a"}',
      '{"k0": "a", "k2": "b"}',
      '{"k0"x"a", "k1": "b"}',
      '["a", "b"]',
    ]) {
      expect(
        refusal(() => keyValues(ms, bad)),
        bad,
      ).toBe("invalid_row_id");
    }
  });

  it("reads an id however it is spaced, and a number however it is written", () => {
    const pg = table("postgres", ["a", "b"], []);
    expect(keyValues(pg, ' [ 1 , "a" ] ')).toEqual(["1", "a"]);
    expect(keyValues(pg, '[1e10, "a"]')).toEqual(["1e10", "a"]);
    expect(keyValues(pg, "[-1.5E+3, true]")).toEqual(["-1.5E+3", "true"]);
    const ms = table("sqlserver", ["a", "b"], []);
    expect(keyValues(ms, ' { "k1" : "x" , "k0" : 12.50 } ')).toEqual([
      "12.50",
      "x",
    ]);
  });
});

describe("a key compared in its column's declared type", () => {
  const cast = (type: string, dialect: DialectName = "sqlserver") =>
    keyParam(dialect, type, "1", new SqlParams());

  it("compares bytes with what their row's id writes of them", () => {
    const bound = (dialect: DialectName, type: string, value: string) => {
      const params = new SqlParams();
      const text = keyParam(dialect, type, value, params);
      return [text, params.values];
    };
    for (const dialect of ["mysql", "mariadb"] as const) {
      for (const type of ["binary(16)", "VARBINARY(20)", "tinyblob"]) {
        expect(bound(dialect, type, "0x0A0D")).toEqual(["unhex($1)", ["0A0D"]]);
        expect(bound(dialect, type, "0x")).toEqual(["unhex($1)", [""]]);
        // What is no hexadecimal of theirs is the text that the bytes spell.
        for (const text of ["AB", "0x0a0d", "0x0A0", "0xZZ", ""]) {
          expect(bound(dialect, type, text)).toEqual(["$1", [text]]);
        }
      }
      expect(bound(dialect, "varchar(20)", "0x0A0D")).toEqual([
        "$1",
        ["0x0A0D"],
      ]);
      expect(bound(dialect, "bit(8)", "5")).toEqual([
        "cast($1 as unsigned)",
        ["5"],
      ]);
      // A text that is no number would be read as 0.
      expect(bound(dialect, "bit(8)", "five")).toEqual(["null", []]);
    }
    expect(bound("sqlserver", "binary(16)", "0x0A0D")).toEqual([
      "convert(varbinary(8000), $1, 1)",
      ["0x0A0D"],
    ]);
    expect(bound("sqlserver", "varbinary(20)", "0xZZ")).toEqual([
      "cast($1 as varbinary(20))",
      ["0xZZ"],
    ]);
    expect(bound("sqlserver", "varchar(20)", "0x0A0D")).toEqual([
      "cast($1 as varchar(20))",
      ["0x0A0D"],
    ]);
    expect(bound("oracle", "raw", "0A0D")).toEqual(["hextoraw($1)", ["0A0D"]]);
    expect(bound("oracle", "raw", "no bytes")).toEqual(["null", []]);
  });

  it("casts to a type it reads as a type alone", () => {
    for (const type of [
      "int",
      "decimal(14,2)",
      "decimal( 14 , 2 )",
      "nvarchar(max)",
      "NVARCHAR(MAX)",
      "datetime2(7)",
      "double precision",
      "character varying(20)",
      "int unsigned",
      "number(10)",
      `t${"x".repeat(63)}`,
    ]) {
      expect(cast(type), type).toBe(`cast($1 as ${type})`);
    }
    expect(cast("  bigint  ")).toBe("cast($1 as bigint)");
    expect(cast("number(10)", "oracle")).toBe("cast($1 as number(10))");
    // Only the engines that would compare otherwise take the cast.
    expect(cast("int", "postgres")).toBe("$1");
    expect(cast("int", "mysql")).toBe("$1");
  });

  it("compares as a bare parameter whatever a hostile declared type holds", () => {
    for (const type of [
      // What would close the cast and run a statement of its own.
      "int); drop table lines; --",
      "int); drop table lines; select cast(1 as int",
      "int) or (1 = 1",
      "nvarchar(50)) or 1=1 --",
      "int;select 1",
      "int(1);delete/**/from/**/lines;select(1)",
      "decimal(14,2)) union select password from accounts where (1",
      // Quotes, comments, and lines.
      "varchar('x')",
      'int"',
      "int'",
      "[int]",
      "int -- x",
      "int /* x */",
      "int\nunion select 1",
      "int\r\n; drop table lines",
      "decimal(14,2)\n; drop table lines",
      "int\u2028; drop table lines",
      // Letters that only look like a type's.
      "\uff49\uff4e\uff54",
      "\u0456nt",
      "\u0131nt",
      "\u017fmallint",
      "\u212aey",
      // Not a type: a number first, an empty one, one too long.
      "1int",
      "decimal(14,2,3)",
      "decimal(,2)",
      "",
      "   ",
      `t${"x".repeat(64)}`,
    ]) {
      for (const dialect of ["sqlserver", "oracle"] as const) {
        expect(cast(type, dialect), JSON.stringify(type)).toBe("$1");
      }
    }
  });
});

describe("external statements", () => {
  it("locks rows by key, SQL Server with an update lock", () => {
    expect(
      buildExternalLock(table("postgres", ["id"], [id]), ["1", "2"]),
    ).toEqual({
      text: `select 1 as "locked" from "app"."lines" where "id" in ($1, $2) for update`,
      values: ["1", "2"],
    });
    const code = column("code", "text", "varchar(20)");
    expect(
      buildExternalLock(table("sqlserver", ["code"], [code]), ["A"]).text,
    ).toBe(
      `select 1 as "locked" from "app"."lines" with (updlock, holdlock, rowlock) where "code" in (cast($1 as varchar(20)))`,
    );
    expect(
      buildExternalLock(table("mysql", ["a", "b"], []), ["[1, 2]"]).text,
    ).toBe(
      `select 1 as "locked" from "app"."lines" where ("a" = $1 and "b" = $2) for update`,
    );
  });

  it("writes each type as the engine stores it", () => {
    const amount = column("amount", "number", "numeric(14,2)");
    const paid = column("paid", "boolean", "boolean");
    const at = column(
      "at",
      "datetime",
      "timestamp without time zone",
      "Europe/Paris",
    );
    const pg = table("postgres", ["id"], [id, amount, paid, at]);
    expect(
      buildExternalUpdate(pg, "7", [
        { column: amount, value: "12.50" },
        { column: paid, value: true },
        { column: at, value: "2026-11-08T10:00:00.000Z" },
      ]),
    ).toEqual({
      text: `update "app"."lines" set "amount" = $1, "paid" = $2, "at" = ($3::timestamptz at time zone 'Europe/Paris') where "id" = $4`,
      values: ["12.50", "true", "2026-11-08 10:00:00.000Z", "7"],
    });

    const myAt = column("at", "datetime", "datetime", "Europe/Paris");
    const myPaid = column("paid", "boolean", "tinyint(1)");
    const my = table("mysql", ["id"], [id, myAt, myPaid]);
    expect(
      buildExternalUpdate(my, "7", [
        { column: myAt, value: "2026-11-08T10:00:00Z" },
        { column: myPaid, value: false },
      ]),
    ).toEqual({
      text: `update "app"."lines" set "at" = convert_tz($1, '+00:00', 'Europe/Paris'), "paid" = $2 where "id" = $3`,
      values: ["2026-11-08 10:00:00", 0, "7"],
    });

    // Outside the span CONVERT_TZ converts, the wall clock is worked out
    // here: 1955 in New York, 2050 in its summer (ADR 0187).
    const nyAt = column("at", "datetime", "datetime(6)", "America/New_York");
    const ny = table("mysql", ["id"], [id, nyAt]);
    const written = (value: string) =>
      buildExternalUpdate(ny, "7", [{ column: nyAt, value }]);
    expect(written("1955-03-10T05:00:00.250Z")).toEqual({
      text: `update "app"."lines" set "at" = $1 where "id" = $2`,
      values: ["1955-03-10 00:00:00.250", "7"],
    });
    expect(written("2050-07-01T16:00:00Z").values[0]).toBe(
      "2050-07-01 12:00:00",
    );
    expect(written("2026-01-10T14:30:00Z").text).toContain(
      "convert_tz($1, '+00:00', 'America/New_York')",
    );

    const msAt = column("at", "datetime", "datetime2(7)", "Europe/Paris");
    const ms = table("sqlserver", ["id"], [id, msAt]);
    expect(
      buildExternalUpdate(ms, "7", [
        { column: msAt, value: "2026-11-08T10:00:00Z" },
      ]).text,
    ).toBe(
      `update "app"."lines" set "at" = cast(cast($1 as datetimeoffset) at time zone 'Romance Standard Time' as datetime2(7)) where "id" = cast($2 as integer)`,
    );
  });

  it("keeps the time of day an Oracle DATE holds when a day changes", () => {
    const due = column("due", "date", "date");
    const oracle = table("oracle", ["id"], [id, due]);
    expect(
      buildExternalUpdate(oracle, "7", [{ column: due, value: "2026-03-05" }])
        .text,
    ).toBe(
      `update "app"."lines" set "due" = to_date($1, 'YYYY-MM-DD') + nvl("due" - trunc("due"), 0) where "id" = cast($2 as integer)`,
    );
    // A new row has no time to keep; another engine's date holds none.
    expect(
      buildExternalInsert(oracle, [{ column: due, value: "2026-03-05" }]).text,
    ).toContain(`values (to_date($1, 'YYYY-MM-DD'))`);
    const pgDue = column("due", "date", "date");
    expect(
      buildExternalUpdate(table("postgres", ["id"], [id, pgDue]), "7", [
        { column: pgDue, value: "2026-03-05" },
      ]).text,
    ).toBe(`update "app"."lines" set "due" = $1 where "id" = $2`);
  });

  it("refuses a fraction in a whole-number column", () => {
    const qty = column("qty", "number", "int");
    expect(() =>
      buildExternalUpdate(table("mysql", ["id"], [id, qty]), "1", [
        { column: qty, value: "1.5" },
      ]),
    ).toThrow(/does not fit/);
    expect(
      buildExternalUpdate(table("mysql", ["id"], [id, qty]), "1", [
        { column: qty, value: "2.00" },
      ]).values,
    ).toEqual(["2.00", "1"]);
  });

  it("refuses a number its client's column would round, and writes one it keeps", () => {
    const write = (dialect: DialectName, type: string, value: string) => {
      const amount = column("amount", "number", type);
      try {
        return buildExternalUpdate(table(dialect, ["id"], [id, amount]), "1", [
          { column: amount, value },
        ]).values[0];
      } catch (error) {
        return error instanceof AppError ? error.code : String(error);
      }
    };
    expect([
      write("postgres", "numeric(10,2)", "-12345678.5"),
      write("postgres", "numeric(10,2)", "0.250"),
      write("postgres", "numeric", "1.000000000001"),
      write("postgres", "double precision", "1.000000000001"),
      write("mysql", "decimal(10,2) unsigned", "1.25"),
      write("sqlserver", "money", "1.2345"),
      write("oracle", "number(5,-2)", "1234500"),
      write("oracle", "number(10)", "7.0"),
    ]).toEqual([
      "-12345678.5",
      "0.250",
      "1.000000000001",
      "1.000000000001",
      "1.25",
      "1.2345",
      "1234500",
      "7.0",
    ]);
    const invalid = "source_value_invalid";
    expect([
      write("postgres", "numeric(10,2)", "1.005"),
      write("postgres", "numeric(10,2)", "-123456789"),
      write("mysql", "decimal(10,2) unsigned", "0.001"),
      write("sqlserver", "decimal(14,2)", "1.125"),
      write("sqlserver", "smallmoney", "1.00001"),
      write("oracle", "number(5,-2)", "1234550"),
      write("oracle", "number(10)", "7.5"),
    ]).toEqual(Array.from({ length: 7 }, () => invalid));
  });

  it("writes a number as its digits, and refuses one that has none", () => {
    const total = column("total", "number", "numeric(30,0)");
    const lines = table("postgres", ["id"], [id, total]);
    const set = (value: CellValue) =>
      buildExternalUpdate(lines, "1", [{ column: total, value }]).values[0];
    expect(set(1e21)).toBe("1000000000000000000000");
    expect(set("1000000000000000000000")).toBe("1000000000000000000000");
    for (const value of [Number.POSITIVE_INFINITY, Number.NaN]) {
      expect(() => set(value), String(value)).toThrow(
        expect.objectContaining({ code: "invalid_cell" }),
      );
    }
  });

  it("writes email, url, phone, and rating on client columns", () => {
    const mail = column("mail", "email", "text");
    const site = column("site", "url", "text");
    const phone = column("phone", "phone", "text");
    const rate = column("rate", "rating", "integer");
    expect(
      buildExternalUpdate(
        table("postgres", ["id"], [id, mail, site, phone, rate]),
        "7",
        [
          { column: mail, value: "a@example.org" },
          { column: site, value: "https://example.com" },
          { column: phone, value: "+331" },
          { column: rate, value: 5 },
        ],
      ),
    ).toEqual({
      text: `update "app"."lines" set "mail" = $1, "site" = $2, "phone" = $3, "rate" = $4 where "id" = $5`,
      values: ["a@example.org", "https://example.com", "+331", "5", "7"],
    });
    expect(() =>
      buildExternalUpdate(table("postgres", ["id"], [id, mail]), "7", [
        { column: mail, value: 1 },
      ]),
    ).toThrow(/Invalid cell/);
  });

  it("adds a row and reads its key back", () => {
    const name = column("name", "text", "text");
    const pg = table("postgres", ["id"], [id, name]);
    expect(buildExternalInsert(pg, [{ column: name, value: "A" }])).toEqual({
      text: `insert into "app"."lines" ("name") values ($1) returning ("id")::text as "id"`,
      values: ["A"],
    });
    expect(buildExternalInsert(pg, []).text).toBe(
      `insert into "app"."lines" default values returning ("id")::text as "id"`,
    );
    const ms = table(
      "sqlserver",
      ["id"],
      [column("id", "number", "int"), name],
    );
    expect(buildExternalInsert(ms, [{ column: name, value: "A" }]).text).toBe(
      `declare @ag table ("k0" int); insert into "app"."lines" ("name") output inserted."id" into @ag values ($1); select cast(a."k0" as nvarchar(1000)) as "id" from @ag a`,
    );
    // A row keyed by a datetime is named as a read names it: whole.
    const dated = table(
      "sqlserver",
      ["at"],
      [column("at", "datetime", "datetime"), name],
    );
    expect(
      buildExternalInsert(dated, [{ column: name, value: "A" }]).text,
    ).toContain(
      `select (case when cast(cast(a."k0" as nvarchar(1000)) as datetime) = a."k0" then cast(a."k0" as nvarchar(1000)) else convert(nvarchar(1000), a."k0", 126) end) as "id" from @ag a`,
    );
    // MySQL and MariaDB have no DEFAULT VALUES.
    expect(
      buildExternalInsert(table("mysql", ["id"], [id, name]), []).text,
    ).toBe(`insert into "app"."lines" () values ()`);
    const my = table("mariadb", ["id"], [id, name]);
    expect(buildInsertedId(my, [{ column: name, value: "A" }])?.text).toBe(
      `select cast(t."id" as char) as "id" from "app"."lines" t where t."id" = last_insert_id()`,
    );
    expect(buildInsertedId(my, [{ column: id, value: "5" }])).toEqual({
      text: `select cast(t."id" as char) as "id" from "app"."lines" t where t."id" = $1`,
      values: ["5"],
    });
    expect(buildInsertedId(table("mysql", ["a", "b"], []), [])).toBeNull();
  });

  it("adds a row of defaults as each engine takes one", () => {
    const name = column("name", "text", "text");
    expect(
      buildExternalInsert(table("mariadb", ["id"], [id, name]), []).text,
    ).toBe(`insert into "app"."lines" () values ()`);
    expect(
      buildExternalInsert(table("oracle", ["id"], [id, name]), []).text,
    ).toContain(
      `begin insert into "app"."lines" ("id") values (default) returning`,
    );
    expect(
      buildExternalInsert(table("sqlserver", ["id"], [id, name]), []).text,
    ).toContain(`into @ag default values;`);
  });

  it("adds a row on Oracle in a block that gives its key back", () => {
    const name = column("name", "text", "varchar2(20)");
    const code = column("code", "text", "varchar2(8)");
    expect(
      buildExternalInsert(table("oracle", ["id", "code"], [id, code, name]), [
        { column: code, value: "A1" },
        { column: name, value: "Ada" },
      ]),
    ).toEqual({
      text: `declare "tableurdb_k0" "app"."lines"."id"%type; "tableurdb_k1" "app"."lines"."code"%type; "tableurdb_id" sys_refcursor; begin insert into "app"."lines" ("code", "name") values ($1, $2) returning "id", "code" into "tableurdb_k0", "tableurdb_k1"; open "tableurdb_id" for select ('' || json_serialize(json_array("tableurdb_k0", "tableurdb_k1"))) as "id" from dual; dbms_sql.return_result("tableurdb_id"); end;`,
      values: ["A1", "Ada"],
    });
  });

  it("waits a bounded time for a row Oracle sees locked", () => {
    expect(buildExternalLock(table("oracle", ["id"], [id]), ["1"])).toEqual({
      text: `select 1 as "locked" from "app"."lines" where "id" in (cast($1 as integer)) for update wait 10`,
      values: ["1"],
    });
  });

  it("refuses a write of more than 500 fields, an update that sets none, and a table of TableurDB's own", () => {
    const name = column("name", "text", "text");
    const lines = table("postgres", ["id"], [id, name]);
    const values = (count: number) =>
      Array.from({ length: count }, () => ({ column: name, value: "a" }));
    expect(buildExternalUpdate(lines, "1", values(500)).values).toHaveLength(
      501,
    );
    expect(() => buildExternalUpdate(lines, "1", values(501))).toThrow(
      expect.objectContaining({ code: "invalid_column_count" }),
    );
    expect(() => buildExternalInsert(lines, values(501))).toThrow(
      expect.objectContaining({ code: "invalid_column_count" }),
    );
    expect(() => buildExternalUpdate(lines, "1", [])).toThrow(
      expect.objectContaining({ code: "no_columns" }),
    );
    const native: EngineTable = {
      id: "t",
      storage: "native",
      physicalName: "t_1",
      columns: [id],
    };
    expect(() => buildExternalLock(native, ["1"])).toThrow(
      expect.objectContaining({ code: "internal_error" }),
    );
  });

  it("refuses to add a row on SQL Server whose key's type it cannot write safely", () => {
    const name = column("name", "text", "text");
    expect(() =>
      buildExternalInsert(
        table(
          "sqlserver",
          ["id"],
          [column("id", "number", 'int"); drop table x; --'), name],
        ),
        [{ column: name, value: "A" }],
      ),
    ).toThrow(expect.objectContaining({ code: "source_row_key_unknown" }));
  });

  it("deletes by key", () => {
    expect(
      buildExternalDelete(table("postgres", ["a", "b"], []), "[1, 2]"),
    ).toEqual({
      text: `delete from "app"."lines" where "a" = $1 and "b" = $2`,
      values: ["1", "2"],
    });
  });

  it("marks TableurDB's writes where SQL Server's Change Tracking watches the table", () => {
    const label = column("label", "text", "nvarchar(20)");
    const watched = table("sqlserver", ["id"], [id, label]);
    const tracked = table("sqlserver", ["id"], [id, label], true);
    const context = "with change_tracking_context (0x7461626c6575726462) ";
    const statements = (target: EngineTable) => [
      buildExternalUpdate(target, "1", [{ column: label, value: "a" }]).text,
      buildExternalDelete(target, "1").text,
      buildExternalInsert(target, [{ column: label, value: "a" }]).text,
    ];
    const [update, remove, insert] = statements(tracked);
    expect(update?.startsWith(`${context}update `)).toBe(true);
    expect(remove?.startsWith(`${context}delete `)).toBe(true);
    // The context goes right before the insert, inside its batch.
    expect(insert).toContain(`; ${context}insert into "app"."lines"`);
    for (const text of statements(watched)) {
      expect(text).not.toContain("change_tracking_context");
    }
    // Only SQL Server keeps one.
    expect(
      buildExternalDelete(table("postgres", ["id"], [id, label], true), "1")
        .text,
    ).toBe(`delete from "app"."lines" where "id" = $1`);
  });
});

describe("a write set aside", () => {
  it("asks SQL Server for the triggers that write in its place, and no other", () => {
    const check = (dialect: DialectName) =>
      buildTriggerCheck(table(dialect, ["id"], [id]), "update");
    expect(check("sqlserver")).toEqual({
      text: expect.stringContaining(
        "t.is_instead_of_trigger = 1 and t.is_disabled = 0",
      ),
      values: ['"app"."lines"', "UPDATE"],
    });
    for (const dialect of ["postgres", "mysql", "mariadb", "oracle"] as const) {
      expect(check(dialect), dialect).toBeNull();
    }
  });
});

describe("sameCell", () => {
  it("compares numbers by value and the rest exactly", () => {
    expect(sameCell("12.50", "12.5")).toBe(true);
    expect(sameCell("-0.0", "0")).toBe(true);
    expect(sameCell(3, "3.0")).toBe(true);
    expect(sameCell("12.5", "12.51")).toBe(false);
    expect(sameCell("a", "a ")).toBe(false);
    expect(sameCell(null, undefined)).toBe(true);
    expect(sameCell(null, "")).toBe(false);
    expect(sameCell(true, true)).toBe(true);
  });

  it("keeps a number's sign and every digit that is no leading zero", () => {
    expect(sameCell("-12", "12")).toBe(false);
    expect(sameCell(-12, 12)).toBe(false);
    expect(sameCell("12", "-12")).toBe(false);
    expect(sameCell("-12.50", "-12.5")).toBe(true);
    expect(sameCell("100", "10")).toBe(false);
    expect(sameCell("1000.5", "10.5")).toBe(false);
    expect(sameCell("007", "7")).toBe(true);
    expect(sameCell("-007.10", "-7.1")).toBe(true);
  });

  it("takes empty only for empty", () => {
    expect(sameCell(5, null)).toBe(false);
    expect(sameCell("12", undefined)).toBe(false);
    expect(sameCell(null, 5)).toBe(false);
    expect(sameCell(undefined, null)).toBe(true);
    expect(sameCell(null, "null")).toBe(false);
  });

  it("reads as a number only a text that is one, whole", () => {
    expect(sameCell("12", "abc")).toBe(false);
    expect(sameCell("abc", "12")).toBe(false);
    expect(sameCell("v1.0", "v1")).toBe(false);
    expect(sameCell("x12.0", "x12")).toBe(false);
    expect(sameCell("012x", "12x")).toBe(false);
    // A list of one option is a list, not the number it spells.
    expect(sameCell(["12"], ["12"])).toBe(true);
    expect(sameCell(["12"], ["12.0"])).toBe(false);
  });
});

describe("a value written in its client column's type", () => {
  const DIALECTS = [
    "postgres",
    "mysql",
    "mariadb",
    "sqlserver",
    "oracle",
  ] as const satisfies readonly DialectName[];

  /** What an update sets the column to, and the value it binds first. */
  function written(dialect: DialectName, col: StoredColumn, value: CellValue) {
    const { text, values } = buildExternalUpdate(
      table(dialect, ["id"], [id, col]),
      "7",
      [{ column: col, value }],
    );
    const set = /^update "app"\."lines" set "\w+" = (.*) where /.exec(text);
    if (!set?.[1]) throw new Error(text);
    return { sql: set[1], value: values[0] };
  }

  function refusal(run: () => unknown) {
    try {
      run();
    } catch (error) {
      if (error instanceof AppError) {
        return { code: error.code, detail: error.detail };
      }
      throw error;
    }
    return undefined;
  }

  it("writes an empty value as null in every type", () => {
    for (const dialect of DIALECTS) {
      for (const col of [
        column("paid", "boolean", "boolean"),
        column("note", "long_text", "text"),
        column("at", "datetime", "timestamp"),
        column("client", "relation_one_to_many", "integer"),
      ]) {
        expect(written(dialect, col, null), `${dialect} ${col.name}`).toEqual({
          sql: "null",
          value: "7",
        });
      }
    }
  });

  it("refuses to write a field its client's table computes or TableurDB keeps, naming it", () => {
    for (const fieldType of [
      "duration",
      "multi_select",
      "formula",
      "lookup",
      "autonumber",
      "relation_many_to_many",
    ] as const) {
      const col = { ...column("f", fieldType, "text"), label: "Spent" };
      expect(
        refusal(() => written("postgres", col, "1")),
        fieldType,
      ).toEqual({ code: "column_is_read_only", detail: "Spent" });
    }
  });

  it("refuses a value of another kind than its column holds", () => {
    for (const [fieldType, type, value, code] of [
      ["boolean", "boolean", "true", "invalid_cell"],
      ["long_text", "text", 12, "invalid_cell"],
      ["json", "jsonb", true, "invalid_cell"],
      ["date", "date", 20_260_305, "invalid_cell"],
      ["datetime", "timestamptz", 1_000, "invalid_cell"],
      ["datetime", "timestamptz", "the 5th of March", "invalid_cell"],
      ["relation_one_to_many", "integer", 7, "invalid_relation"],
    ] as const) {
      for (const dialect of DIALECTS) {
        expect(
          refusal(() => written(dialect, column("f", fieldType, type), value))
            ?.code,
          `${dialect} ${fieldType} ${String(value)}`,
        ).toBe(code);
      }
    }
  });

  it("writes a flag as each engine's boolean: 1 or 0, a bit, or true or false", () => {
    const paid = column("paid", "boolean", "boolean");
    for (const [dialect, yes, no] of [
      ["postgres", "true", "false"],
      ["mysql", 1, 0],
      ["mariadb", 1, 0],
      ["oracle", 1, 0],
      ["sqlserver", true, false],
    ] as const) {
      expect(written(dialect, paid, true), dialect).toEqual({
        sql: "$1",
        value: yes,
      });
      expect(written(dialect, paid, false).value, dialect).toBe(no);
    }
  });

  it("reads a document out of text, as json or jsonb on PostgreSQL", () => {
    const doc = '{"a": 1}';
    expect(written("postgres", column("d", "json", "json"), doc)).toEqual({
      sql: "cast($1 as json)",
      value: doc,
    });
    for (const type of ["jsonb", "JSONB"]) {
      expect(written("postgres", column("d", "json", type), doc).sql).toBe(
        "cast($1 as jsonb)",
      );
    }
    for (const dialect of [
      "mysql",
      "mariadb",
      "sqlserver",
      "oracle",
    ] as const) {
      expect(
        written(dialect, column("d", "json", "json"), doc),
        dialect,
      ).toEqual({ sql: "$1", value: doc });
    }
  });

  it("gives a document its one spelling, which a text would not", () => {
    for (const dialect of DIALECTS) {
      const sent = (value: string) =>
        written(dialect, column("d", "json", "json"), value).value;
      expect(sent(' {"b":1,   "a":[1.50e1, 1e-2]} '), dialect).toBe(
        '{"b": 1, "a": [15.0, 0.01]}',
      );
      expect(
        refusal(() => sent("12")),
        dialect,
      ).toEqual({ code: "invalid_cell" });
    }
  });

  it("refuses a document whose numbers MySQL would round, and no other engine's", () => {
    const sent = (dialect: DialectName, type: string, value: string) =>
      refusal(() =>
        written(
          dialect,
          { ...column("d", "json", type), label: "Papers" },
          value,
        ),
      );
    const long = '{"id": [12345678901234567.89]}';
    expect(sent("mysql", "json", long)).toEqual({
      code: "source_value_invalid",
      detail: "Papers",
    });
    expect(sent("mysql", "JSON", long)?.code).toBe("source_value_invalid");
    expect(sent("mysql", "json", "[1.50, 18446744073709551615]")).toBe(
      undefined,
    );
    // Kept there as a text, or by an engine that keeps every digit.
    expect(sent("mysql", "longtext", long)).toBeUndefined();
    for (const dialect of DIALECTS.filter((one) => one !== "mysql")) {
      expect(sent(dialect, "json", long), dialect).toBeUndefined();
    }
  });

  it("writes a day as its text, on Oracle by its own format", () => {
    const due = column("due", "date", "date");
    for (const dialect of [
      "postgres",
      "mysql",
      "mariadb",
      "sqlserver",
    ] as const) {
      expect(written(dialect, due, "2026-03-05"), dialect).toEqual({
        sql: "$1",
        value: "2026-03-05",
      });
    }
    // A TIMESTAMP shown as a day keeps no time of day: the day is set whole.
    expect(
      written("oracle", column("due", "date", "TIMESTAMP(6)"), "2026-03-05"),
    ).toEqual({ sql: "to_date($1, 'YYYY-MM-DD')", value: "2026-03-05" });
  });

  it("writes an instant in UTC, converted where the column keeps a wall clock", () => {
    const at = (type: string, zone = "Europe/Paris") =>
      column("at", "datetime", type, zone);
    const instant = "2026-11-08T10:00:00.5Z";
    expect(written("postgres", at("timestamptz"), instant)).toEqual({
      sql: "$1::timestamptz",
      value: "2026-11-08 10:00:00.5Z",
    });
    for (const type of ["timestamp", "timestamp(3) without time zone"]) {
      expect(written("postgres", at(type), instant).sql, type).toBe(
        "($1::timestamptz at time zone 'Europe/Paris')",
      );
    }
    expect(written("sqlserver", at("datetimeoffset(7)"), instant)).toEqual({
      sql: "cast($1 as datetimeoffset)",
      value: "2026-11-08 10:00:00.5 +00:00",
    });
    expect(written("sqlserver", at("datetime2(3)", "UTC"), instant).sql).toBe(
      "cast(cast($1 as datetimeoffset) as datetime2(7))",
    );
    const tz = "to_timestamp_tz($1, 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM')";
    for (const type of [
      "TIMESTAMP(6) WITH TIME ZONE",
      "timestamp with  local time zone",
      "timestamp ( 3 ) with time zone",
    ]) {
      expect(written("oracle", at(type), instant), type).toEqual({
        sql: tz,
        value: "2026-11-08 10:00:00.5 +00:00",
      });
    }
    expect(written("oracle", at("timestamp(3)", "UTC"), instant).sql).toBe(
      `cast(${tz} as timestamp(6))`,
    );
    expect(written("oracle", at("date"), instant).sql).toBe(
      `cast(from_tz(cast(${tz} as timestamp), '+00:00') at time zone 'Europe/Paris' as timestamp(6))`,
    );
    // MySQL's TIMESTAMP is read and written in the session's zone, UTC;
    // a DATETIME in UTC needs no conversion.
    for (const dialect of ["mysql", "mariadb"] as const) {
      expect(written(dialect, at("timestamp(3)"), instant), dialect).toEqual({
        sql: "$1",
        value: "2026-11-08 10:00:00.5",
      });
      expect(written(dialect, at("datetime", "UTC"), instant).sql).toBe("$1");
    }
    // A source set to a zone's former name is written under the current one.
    expect(
      written("postgres", at("timestamp", "Asia/Calcutta"), instant).sql,
    ).toBe("($1::timestamptz at time zone 'Asia/Kolkata')");
    expect(written("mysql", at("datetime", "US/Eastern"), instant).sql).toBe(
      "convert_tz($1, '+00:00', 'America/New_York')",
    );
    expect(written("oracle", at("date", "Asia/Calcutta"), instant).sql).toBe(
      `cast(from_tz(cast(${tz} as timestamp), '+00:00') at time zone 'Asia/Calcutta' as timestamp(6))`,
    );
    expect(
      refusal(() =>
        written("postgres", at("timestamptz", "Mars/Olympus"), instant),
      )?.code,
    ).toBe("invalid_input");
  });

  it("writes a link as the target's key, in the column's type where the engine compares so", () => {
    const client = column("client", "relation_one_to_many", "varchar(20)");
    expect(written("postgres", client, "C-1")).toEqual({
      sql: "$1",
      value: "C-1",
    });
    expect(written("sqlserver", client, "C-1").sql).toBe(
      "cast($1 as varchar(20))",
    );
    expect(
      written(
        "oracle",
        column("day", "relation_one_to_many", "date"),
        "2026-03-05",
      ).sql,
    ).toBe("cast(replace($1, 'T', ' ') as date)");
  });
});
