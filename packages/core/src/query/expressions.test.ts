import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import { parseFormula } from "../formula";
import { compileFormula, toCharPattern, type ExprContext } from "./expressions";
import {
  catalogFor,
  clients,
  CLIENTS_ID,
  orders,
} from "./fixtures.test-helpers";
import { MARIADB, MYSQL, POSTGRES, type SqlDialect } from "./dialect";
import { ORACLE } from "./dialect-oracle";
import { SQLSERVER } from "./dialect-sqlserver";
import type { EngineTable } from "./engine";
import { formulaLimits, type SourceLimit } from "./limits";
import { SqlParams } from "./params";

function compile(
  source: string,
  d: SqlDialect = POSTGRES,
  guardedJoins = false,
) {
  const params = new SqlParams();
  const limits = new Map<string, SourceLimit>();
  const ctx: ExprContext = {
    catalog: { ...catalogFor(), guardedJoins },
    d,
    params,
    tz: "$0::text",
    aliases: { next: 0 },
    limits,
  };
  const refs = orders.columns.map((column) => ({
    name: column.name,
    label: column.label,
  }));
  const typed = compileFormula(
    ctx,
    orders,
    "r",
    parseFormula(source, refs),
    [],
  );
  return { typed, values: params.values, limits: [...limits.values()] };
}

/** The code and detail of the failure `run` throws. */
function caught(run: () => unknown): { code: string; detail?: string } {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) {
      return { code: error.code, detail: error.detail };
    }
    throw error;
  }
  throw new Error("nothing thrown");
}

/** A SQL Server table, its numbers typed as the source declares them. */
/** A client's column read in a zone of its source's own. */
const zoned = {
  id: "at",
  name: "at",
  label: "At",
  fieldType: "datetime" as const,
  config: {},
  physical: { name: "at", type: "timestamp(6)", zone: "Europe/Paris" },
};

const ledger: EngineTable = {
  id: "l",
  storage: "external",
  physicalName: "x_l",
  external: {
    sourceId: "s",
    dialect: "sqlserver",
    schema: "dbo",
    name: "ledger",
    key: ["id"],
  },
  columns: [
    ["amount", "Amount", "decimal(14,2)"],
    ["qty", "Qty", "int"],
    ["wide", "Wide", "decimal(38,10)"],
  ].map(([name = "", label = "", type = ""]) => ({
    id: name,
    name,
    label,
    fieldType: "number" as const,
    config: {},
    physical: { name, type, zone: "UTC" },
  })),
};

function compileOn(d: SqlDialect, source: string, table: EngineTable = ledger) {
  const limits = new Map<string, SourceLimit>();
  const ctx: ExprContext = {
    catalog: {
      table,
      tables: new Map([[table.id, table]]),
      readable: () => true,
    },
    d,
    params: new SqlParams(),
    tz: "@p0",
    aliases: { next: 0 },
    limits,
  };
  const refs = table.columns.map(({ name, label }) => ({ name, label }));
  const typed = compileFormula(ctx, table, "r", parseFormula(source, refs), []);
  return { typed, limits: [...limits.values()] };
}

describe("compileFormula", () => {
  it("types and guards arithmetic, text, logic, and dates", () => {
    // Division rounds to 20 decimals on every engine (ADR 0005).
    expect(compile("{Price} / {Qty}").typed).toEqual({
      sql: `round(div((r."price") * 1000000000000000000000, nullif(r."qty", 0)) * 0.000000000000000000001, 20)`,
      kind: "number",
    });
    expect(compile('{Title} & " - " & {Status}').typed.kind).toBe("text");
    expect(compile("IF({Qty} > 2, 'big', BLANK())").typed.kind).toBe("text");
    expect(compile("IF({Qty} > 2, 1, 'x')").typed.kind).toBe("text");
    expect(compile("SQRT({Price})").typed.sql).toContain("case when");
    expect(compile("DATE_ADD({Due}, 3, 'days')").typed.kind).toBe("date");
    expect(compile("DATETIME_DIFF(TODAY(), {Due}, 'days')").typed.kind).toBe(
      "number",
    );
    expect(compile("{Client city}").typed).toMatchObject({
      kind: "array",
      elem: "text",
    });
    expect(compile("ARRAY_JOIN({Client}, '; ')").typed.kind).toBe("text");
    const formatted = compile("DATETIME_FORMAT({Due}, 'DD/MM/YYYY')");
    expect(formatted.values).toContain("DD/MM/YYYY");
  });

  it("runs what an engine computes differently, and says so", () => {
    expect(compile("SQRT({Price}) + 1").limits).toEqual([]);
    const mysql = compile("SQRT({Price}) + LOG({Qty}) * 2", MYSQL);
    expect(mysql.limits).toEqual([
      { code: "approximate", engine: "mysql", fn: "SQRT" },
      { code: "approximate", engine: "mysql", fn: "LOG" },
    ]);
    // Back to an exact decimal, to 15 significant digits.
    expect(mysql.typed.sql).toContain("decimal(65,30)");
    // MariaDB's derived tables cannot read the outer row: JSON_TABLE can.
    expect(compile("SQRT({Price})", MARIADB).typed.sql).toContain(
      "json_table(",
    );
    expect(compile("SQRT({Price})", MYSQL).typed.sql).not.toContain(
      "json_table(",
    );
  });

  it("finds an engine's limits where the formula writes them", () => {
    expect(formulaLimits("SQRT({a}) * 2", "postgres")).toEqual([]);
    expect(formulaLimits("sqrt({a}) * 2 / Power(2, 3)", "mariadb")).toEqual([
      { code: "approximate", engine: "mariadb", fn: "SQRT", from: 0, to: 4 },
      {
        code: "approximate",
        engine: "mariadb",
        fn: "POWER",
        from: 16,
        to: 21,
      },
    ]);
    // Precision depends on declared types: the server finds it.
    expect(formulaLimits("AVG({a}) / 2", "sqlserver")).toEqual([]);
    expect(formulaLimits("EXP({a})", "sqlserver")).toEqual([
      { code: "approximate", engine: "sqlserver", fn: "EXP", from: 0, to: 3 },
    ]);
  });

  it("follows SQL Server's decimals, and says where they round", () => {
    const amount = compileOn(SQLSERVER, "{Amount} / 3");
    // Widened to 20 decimals: T-SQL keeps 21 and the cast rounds.
    expect(amount.typed).toMatchObject({
      sql: 'cast(cast(r."amount" as decimal(32,20)) / nullif(cast(3 as decimal(1,0)), 0) as decimal(33,20))',
      digits: { p: 33, s: 20 },
    });
    expect(amount.limits).toEqual([]);
    expect(compileOn(SQLSERVER, "{Amount} * {Qty} + 1").limits).toEqual([]);
    expect(compileOn(SQLSERVER, "{Wide} * {Wide}").limits).toEqual([
      { code: "precision", engine: "sqlserver" },
    ]);
    expect(compileOn(SQLSERVER, "{Wide} / 7").limits).toEqual([
      { code: "precision", engine: "sqlserver" },
    ]);
    // Booleans are BIT values, conditions where T-SQL wants them.
    expect(compileOn(SQLSERVER, "{Qty} > 2").typed.sql).toBe(
      '(case when (cast(r."qty" as decimal(10,0)) > cast(2 as decimal(1,0))) then cast(1 as bit) when not ((cast(r."qty" as decimal(10,0)) > cast(2 as decimal(1,0)))) then cast(0 as bit) end)',
    );
  });

  it("computes a client's whole numbers as decimals, which INT would overflow", () => {
    const sql = (source: string) => compileOn(SQLSERVER, source).typed.sql;
    const qty = 'cast(r."qty" as decimal(10,0))';
    expect(sql("{Qty} * {Qty}")).toBe(`(${qty} * ${qty})`);
    expect(sql("ABS({Qty})")).toBe(`abs(${qty})`);
    // Two lengths are INT too, whatever they are read from.
    expect(sql('LEN("ab") * LEN("cd")')).toMatch(
      /then \(cast\(\(len\(.+?\) as decimal\(19,0\)\) \* \(len\(/,
    );
    // Its own decimals are left as they are.
    expect(sql("{Amount} * 2")).not.toContain('cast(r."amount"');
  });

  it("blanks a float no decimal of SQL Server holds, and keeps the row", () => {
    expect(compileOn(SQLSERVER, "POWER({Amount}, 9)").typed.sql).toContain(
      "case when abs(f.v) < 9.9e19 then",
    );
  });

  it("blanks a repeated text its engine would cut", () => {
    const sql = (d: SqlDialect) => compileOn(d, 'REPT("x", {Qty})').typed.sql;
    expect(sql(ORACLE)).toContain("lengthb(");
    for (const d of [MYSQL, SQLSERVER]) {
      expect(sql(d)).not.toContain("lengthb(");
    }
  });

  it("counts a list's texts as the numbers they are", () => {
    for (const d of [MYSQL, MARIADB, ORACLE, SQLSERVER]) {
      const { sql } = compileOn(d, 'SUM(TEXT_SPLIT("1,x", ","))').typed;
      expect(sql, d.name).toContain(
        d.name === "sqlserver" ? "openjson" : "json_table",
      );
    }
  });

  it("keeps PostgreSQL's numbers within what it holds, and no further", () => {
    const within = (sql: string) =>
      `nullif(greatest(nullif(least(${sql}, 1e65000), 1e65000), -1e65000), -1e65000)`;
    // A cell and a literal are small: their product is written as it was.
    expect(compile("{Price} * {Qty}").typed.sql).toBe(`(r."price" * r."qty")`);
    expect(compile("{Price} * 2").typed.sql).toBe(`(r."price" * $1::numeric)`);
    // What was computed is bounded, each operand written once.
    expect(compile("({Price} * {Qty}) * {Price}").typed.sql).toBe(
      `(${within(`(r."price" * r."qty")`)} * r."price")`,
    );
    expect(compile("({Price} + 1) / {Qty}").typed.sql).toContain(
      `round(div((${within(`(r."price" + $1::numeric)`)}) * 1000000000000000000000,`,
    );
    // The divisor is left alone: only a dividend makes a quotient large.
    expect(compile("{Price} / ({Qty} + 1)").typed.sql).not.toContain("1e65000");
    // Any exponent but a whole one goes through the exponential.
    const power = compile("POWER({Price}, {Qty})").typed.sql;
    expect(power).toContain(
      `when r."qty" <> trunc(r."qty", 0) and r."qty" * ln(abs(r."price")) > 5999.9 then null`,
    );
    expect(power).toContain("> 149000 then null");
    // The other engines compute in floating point, under their own ceiling.
    for (const d of [MYSQL, MARIADB, SQLSERVER]) {
      const elsewhere = compile("POWER({Price}, {Qty}) * {Price}", d).typed.sql;
      expect(elsewhere).not.toContain("5999.9");
      expect(elsewhere).not.toContain("1e65000");
    }
  });

  it("counts a date in a sum in days, and any other sum in numbers", () => {
    const sum = (source: string) => compile(source).typed;
    expect(sum("{Due} + 3")).toEqual(sum("DATE_ADD({Due}, 3, 'days')"));
    expect(sum("3 + {Due}")).toEqual(sum("{Due} + 3"));
    expect(sum("{Due} - 3").kind).toBe("date");
    expect(sum("NOW() + 1").kind).toBe("datetime");
    expect(sum("TODAY() - {Due}")).toEqual(
      sum("DATETIME_DIFF(TODAY(), {Due}, 'days')"),
    );
    expect(sum("{Due} - {Due} + 1").kind).toBe("number");
    // No sum of two dates, no date taken from a number, no product.
    for (const source of ["{Due} + {Due}", "3 - {Due}", "{Due} * 2"]) {
      expect(sum(source).kind, source).toBe("number");
    }
  });

  it("counts days and more on the reader's clock, hours and less as time", () => {
    for (const d of [POSTGRES, MYSQL, MARIADB, SQLSERVER, ORACLE]) {
      const clock = d.localTimestamp(`r."tableurdb_created_at"`, "$0::text");
      const sql = (source: string) => compile(source, d).typed.sql;
      for (const unit of ["years", "months", "weeks", "days"]) {
        const of = `${d.name} ${unit}`;
        expect(sql(`DATE_ADD({Created}, 1, "${unit}")`), of).toContain(clock);
        expect(sql(`DATETIME_DIFF({Created}, NOW(), "${unit}")`), of).toContain(
          clock,
        );
      }
      for (const unit of ["hours", "minutes", "seconds"]) {
        const of = `${d.name} ${unit}`;
        expect(sql(`DATE_ADD({Created}, 1, "${unit}")`), of).not.toContain(
          clock,
        );
        expect(
          sql(`DATETIME_DIFF({Created}, NOW(), "${unit}")`),
          of,
        ).not.toContain(clock);
      }
    }
  });

  it("names a date it moves once, however many moves there are", () => {
    const moved = (times: number, d: SqlDialect) =>
      compile(
        Array.from({ length: times }).reduce<string>(
          (inner) => `DATE_ADD(${inner}, 1, "days")`,
          "{Created}",
        ),
        d,
      ).typed.sql.length;
    for (const d of [POSTGRES, MYSQL, MARIADB, SQLSERVER, ORACLE]) {
      expect(moved(6, d), d.name).toBeLessThan(8 * moved(1, d));
    }
  });

  it("names a long date once in the text a format makes of it", () => {
    const written = (format: string, d: SqlDialect, date = "{Created}") =>
      compile(`DATETIME_FORMAT(${date}, "${format}")`, d).typed.sql;
    const moved = 'DATE_ADD({Created}, 1, "months")';
    for (const d of [ORACLE, SQLSERVER]) {
      // One part or seven, the date moved is written as often.
      const [year, whole] = ["YYYY", "YYYY-MM-DD HH:mm"].map(
        (format) => written(format, d, moved).split("ck.v").length,
      );
      expect(whole, d.name).toBeLessThanOrEqual(year ?? 0);
      // A field as it is stored, in a source's zone too, is read in place.
      expect(written("YYYY-MM-DD HH:mm", d), d.name).not.toContain("fd.v");
      const stored: EngineTable = { ...ledger, columns: [zoned] };
      expect(
        compileOn(d, 'DATETIME_FORMAT({At}, "YYYY-MM-DD HH:mm:ss")', stored)
          .typed.sql,
        d.name,
      ).not.toContain("fd.v");
    }
    // PostgreSQL writes a whole format at once.
    expect(written("YYYY-MM-DD HH:mm", POSTGRES, moved)).not.toContain("fd.v");
  });

  it("reads a unit as it is written, and no plural of a single letter", () => {
    const added = (unit: string) =>
      compile(`DATE_ADD({Due}, 1, "${unit}")`).typed.sql;
    expect(added("months")).toBe(added("month"));
    expect(added("m")).toBe(added("month"));
    expect(added("seconds")).toBe(added("s"));
    expect(added("mins")).toBe(added("minute"));
    expect(added("secs")).toBe(added("second"));
    expect(added("Days")).toBe(added("d"));
    // "ms" lost its s, and a millisecond was a month.
    for (const unit of ["ms", "ds", "hs", "x", "millisecond"]) {
      expect(() => added(unit), unit).toThrow(
        expect.objectContaining({ code: "invalid_unit" }),
      );
    }
    expect(() =>
      compile('DATETIME_DIFF("2024-03-01", "2024-01-01", "ms")'),
    ).toThrow(expect.objectContaining({ code: "invalid_unit", detail: "ms" }));
    expect(() => compile('IS_SAME("2024-01-01", "2024-01-02", "ms")')).toThrow(
      expect.objectContaining({ code: "invalid_unit" }),
    );
  });

  it("compares dates as dates, whatever writes them", () => {
    // Two texts compared by code point, where each names an instant.
    const before = compile(
      'IS_BEFORE("2024-01-01T23:00:00-05:00", "2024-01-02T01:00:00Z")',
    );
    expect(before.typed.kind).toBe("boolean");
    expect(before.typed.sql).toContain(" < ");
    expect(before.typed.sql).not.toContain('collate "C"');
    expect(before.values).toEqual(
      expect.arrayContaining(["2024-01-02 04:00:00", "2024-01-02 01:00:00"]),
    );
    // Two days stay days.
    expect(compile("IS_AFTER({Due}, {Due})").typed.sql).toBe(
      `(r."due" > r."due")`,
    );
    // The smallest and the largest of dates is a date, of instants an
    // instant; with a number they are numbers, as before.
    expect(compile('MAX("2024-01-01", "2024-06-01")').typed.kind).toBe("date");
    expect(compile('MIN({Due}, "2024-06-01")').typed.kind).toBe("date");
    expect(
      compile('MIN("2024-02-29T13:45:30Z", "2024-03-01T00:00:00Z")').typed.kind,
    ).toBe("datetime");
    expect(compile('MAX({Due}, "2024-03-01T00:00:00Z")').typed.kind).toBe(
      "datetime",
    );
    expect(compile("MIN({Due}, 5)").typed.kind).toBe("number");
    expect(compile('MAX({Title}, "2024-06-01")').typed.kind).toBe("number");
    // A text that names no date is no instant, however it is written.
    expect(compile('MAX("abc", "2024-06-01")').typed.kind).toBe("number");
    expect(compile('MIN({Due}, "soon")').typed.kind).toBe("number");
    for (const d of [MYSQL, MARIADB, SQLSERVER]) {
      expect(compile('MAX({Due}, "2024-03-01T00:00:00Z")', d).typed.kind).toBe(
        "datetime",
      );
    }
  });

  it("joins a chain of texts once, and guards the join only in a read that asks for it", () => {
    // One join for the chain, each part written once.
    expect(compile('{Title} & " " & {Title} & "!"').typed.sql).toMatch(
      /^concat\(r\."title", [^()]+, r\."title", [^()]+\)$/,
    );
    // Oracle raises past the bytes its text holds. A first read joins as
    // the other engines do: the guard writes every text again.
    for (const formula of [
      '{Title} & " " & {Title}',
      'CONCAT({Title}, "-", {Title})',
    ]) {
      expect(compile(formula, ORACLE).typed.sql).not.toContain("lengthb");
      // The read done again after the engine raised: the join is blank
      // where it is too long.
      expect(compile(formula, ORACLE, true).typed.sql).toMatch(
        /^\(case when not \(coalesce\(lengthb\(/,
      );
    }
    expect(compile("{Title} & {Title}", ORACLE, true).typed.sql).toContain(
      "lengthb(rpad('x', 4001, 'x')) > 4000",
    );
    // A longer chain adds its parts, and does not double what came before.
    const chain = (length: number) =>
      compile(Array.from({ length }, () => "{Title}").join(" & "), ORACLE, true)
        .typed.sql.length;
    expect(chain(16) - chain(8)).toBe(chain(24) - chain(16));
    // One part alone is no join, and the other engines have no such bound.
    expect(compile("{Title}", ORACLE, true).typed.sql).not.toContain("lengthb");
    for (const d of [POSTGRES, MYSQL, MARIADB, SQLSERVER]) {
      expect(compile("{Title} & {Title}", d, true).typed.sql).not.toContain(
        "case",
      );
    }
  });

  it("reads a JSON value of any length on SQL Server", () => {
    // JSON_VALUE and JSON_QUERY are both null past 4,000 characters, as on
    // a key that is not there: OPENJSON reads the value whole.
    const read = compile('JSON_EXTRACT({Title}, "$.a.b")', SQLSERVER);
    expect(read.typed.sql).toMatch(
      /^coalesce\(json_value\(.+\), json_query\(.+\), \(select j\.v from openjson\(.+\) with \(v nvarchar\(max\) '\$\."a"\."b"'\) j\)\)$/,
    );
    // The path is a text of the statement there: a quote in a key is doubled.
    expect(SQLSERVER.jsonExtract("x", [{ key: "it's" }], () => "$1")).toContain(
      `nvarchar(max) '$."it''s"'`,
    );
    // The other engines read it as before.
    expect(compile('JSON_EXTRACT({Title}, "$.a")').typed.sql).not.toContain(
      "openjson",
    );
  });

  it("refuses a formula whose SQL grows past its bound", () => {
    const nested = "SQRT(".repeat(30) + "{Price}" + ")".repeat(30);
    expect(() => compile(nested)).toThrow("Formula too large");
    // It reads no computed field: its own nesting makes it long.
    expect(caught(() => compile(nested))).toEqual({
      code: "formula_too_large",
      detail: undefined,
    });
  });

  it("names the computed field that weighs most where a formula grows past its bound", () => {
    const sqrts = (times: number, inner: string) =>
      "SQRT(".repeat(times) + inner + ")".repeat(times);
    const refs = [
      ...orders.columns.map(({ name, label }) => ({ name, label })),
      { name: "heavy", label: "Heavy" },
      { name: "light", label: "Light" },
    ];
    const formula = (id: string, name: string, source: string) => ({
      id,
      name,
      label: name === "heavy" ? "Heavy" : "Light",
      fieldType: "formula" as const,
      config: { expr: parseFormula(source, refs) },
    });
    const table: EngineTable = {
      ...orders,
      columns: [
        ...orders.columns,
        formula("o90", "heavy", sqrts(14, "{Price}")),
        formula("o91", "light", "{Qty} + 1"),
      ],
    };
    const run = (source: string) => {
      const ctx: ExprContext = {
        catalog: { ...catalogFor(), table },
        d: POSTGRES,
        params: new SqlParams(),
        tz: "$0::text",
        aliases: { next: 0 },
        limits: new Map(),
      };
      return compileFormula(ctx, table, "r", parseFormula(source, refs), []);
    };
    // Each alone, and both together once, are within it.
    expect(run("{Heavy} + {Light} + {Total}").sql.length).toBeLessThan(
      1_000_000,
    );
    // Past it, the field to shorten: not the one named first, nor a
    // stored one, nor a computed one that weighs less.
    expect(
      caught(() => run(sqrts(4, "{Light} + {Total} + {Heavy} + {Price}"))),
    ).toEqual({ code: "formula_too_large", detail: "Heavy" });
  });

  it("refuses dynamic units and patterns", () => {
    expect(() => compile("DATE_ADD({Due}, 1, {Title})")).toThrow(
      "Invalid formula",
    );
    expect(() => compile("DATE_ADD({Due}, 1, 'fortnight')")).toThrow(
      "Invalid unit",
    );
    expect(() => compile("DATETIME_FORMAT({Due}, {Title})")).toThrow(
      "Invalid formula",
    );
  });
});

describe("toCharPattern", () => {
  it("maps tokens and quotes literal text", () => {
    expect(toCharPattern("DD/MM/YYYY HH:mm")).toBe("DD/MM/YYYY HH24:MI");
    expect(toCharPattern('YYYY "Q" x')).toBe('YYYY "Q" "x"');
    expect(() => toCharPattern("")).toThrow("Invalid formula");
  });
});

describe("a lookup compared to a value of its elements", () => {
  it("tests membership for a boolean lookup, not the joined text", () => {
    const withAlert = {
      ...clients,
      columns: [
        ...clients.columns,
        {
          id: "c9",
          name: "alert",
          label: "Alert",
          fieldType: "boolean" as const,
          config: {},
        },
      ],
    };
    const table = {
      ...orders,
      columns: [
        ...orders.columns,
        {
          id: "o99",
          name: "alerts",
          label: "Alerts",
          fieldType: "lookup" as const,
          config: { relation: "client", target: "alert" },
        },
        {
          id: "o98",
          name: "flagged",
          label: "Flagged",
          fieldType: "formula" as const,
          config: {
            expr: parseFormula("{Alerts} = true", [
              { name: "alerts", label: "Alerts" },
            ]),
          },
        },
      ],
    };
    const params = new SqlParams();
    const ctx: ExprContext = {
      catalog: {
        ...catalogFor(),
        table,
        tables: new Map([[CLIENTS_ID, withAlert]]),
      },
      d: POSTGRES,
      params,
      tz: "$0::text",
      aliases: { next: 0 },
    };
    const col = table.columns.find((column) => column.name === "flagged");
    if (!col?.config.expr) throw new Error("missing formula");
    const typed = compileFormula(ctx, table, "r", col.config.expr, []);
    expect(typed.sql).toContain("exists (select 1 from unnest(");
    expect(typed.sql).toContain("is not distinct from");
    expect(typed.sql).not.toContain("string_agg");
  });
});

describe("a date read in a zone on MySQL and MariaDB", () => {
  // MariaDB holds some 2 MB for each subquery a statement names.
  it("writes a column, a bound value or a cast of one where it is used", () => {
    for (const d of [MYSQL, MARIADB]) {
      for (const [value, read] of [
        [`r."created"`, `cast(r."created" as datetime(6))`],
        [`$3`, `cast($3 as datetime(6))`],
        [`cast(r."due" as datetime(6))`, `cast(r."due" as datetime(6))`],
      ] as const) {
        const sql = d.localTimestamp(value, `'Europe/Paris'`, "Europe/Paris");
        expect(sql, d.name).toContain(
          `convert_tz(${read}, '+00:00', 'Europe/Paris')`,
        );
        expect(sql, d.name).not.toContain("select");
      }
    }
  });

  it("names anything else once a value", () => {
    const value = `date_add(r."created", interval 1 day)`;
    const zoned = (d: SqlDialect) =>
      d.localTimestamp(value, `'Europe/Paris'`, "Europe/Paris");
    expect(zoned(MARIADB)).toContain(
      `from json_table(json_array(${value}), '$[*]' columns (v datetime(6) path '$')) z)`,
    );
    expect(zoned(MYSQL)).toContain(`from (select ${value} as v) z)`);
    for (const d of [MYSQL, MARIADB]) {
      expect(zoned(d).split(value), d.name).toHaveLength(2);
    }
  });
});
