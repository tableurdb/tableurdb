import { describe, expect, it } from "vitest";
import { accentPattern } from "../accents";
import { AppError } from "../errors";
import type {
  DateMode,
  FilterCondition,
  FilterGroup,
  WithinMode,
} from "../filter";
import { MYSQL, POSTGRES, type SqlDialect } from "./dialect";
import { ORACLE } from "./dialect-oracle";
import { SQLSERVER } from "./dialect-sqlserver";
import {
  compileCondition,
  compileFilter,
  compileSearch,
  type ColumnRef,
  type FilterCheck,
} from "./filter-sql";
import { SqlParams } from "./params";

function compile(op: "is" | "is_within", mode: DateMode | WithinMode) {
  const params = new SqlParams();
  const sql = compileCondition(
    {
      params,
      d: POSTGRES,
      tz: params.bind("Europe/Paris"),
      weekStart: undefined,
      columns: new Map<string, ColumnRef>([
        ["due", { name: "due", kind: "date" }],
      ]),
    },
    { column: "due", op, value: { mode } },
  );
  return { sql, values: params.values };
}

const today = "(now() at time zone $1)::date";
const startOf = (unit: string) => `date_trunc('${unit}', ${today})::date`;
const between = (from: string, to: string) =>
  `(q."due" >= ${from} and q."due" < ${to})`;
/** A month or a year from `from`, as PostgreSQL adds one. */
const after = (from: string, unit: string) =>
  `(${from} + interval '1 ${unit}')::date`;
const before = (from: string, unit: string) =>
  `(${from} - interval '1 ${unit}')::date`;

describe("a date condition's calendar periods, compiled", () => {
  it.each([
    ["this_week", startOf("week"), `(${startOf("week")} + 7)`],
    [
      "last_week",
      `(${startOf("week")} + -7)`,
      `((${startOf("week")} + -7) + 7)`,
    ],
    ["next_week", `(${startOf("week")} + 7)`, `((${startOf("week")} + 7) + 7)`],
    ["this_month", startOf("month"), after(startOf("month"), "month")],
    [
      "last_month",
      before(startOf("month"), "month"),
      after(before(startOf("month"), "month"), "month"),
    ],
    [
      "next_month",
      after(startOf("month"), "month"),
      after(after(startOf("month"), "month"), "month"),
    ],
    ["this_year", startOf("year"), after(startOf("year"), "year")],
    [
      "last_year",
      before(startOf("year"), "year"),
      after(before(startOf("year"), "year"), "year"),
    ],
    [
      "next_year",
      after(startOf("year"), "year"),
      after(after(startOf("year"), "year"), "year"),
    ],
  ] as const)("%s starts and ends where its unit does", (mode, from, to) => {
    expect(compile("is", mode)).toEqual({
      sql: between(from, to),
      values: ["Europe/Paris"],
    });
  });

  it.each(["this_week", "this_month", "this_year"] as const)(
    "within %s compiles to the same period",
    (mode) => {
      expect(compile("is_within", mode).sql).toBe(compile("is", mode).sql);
    },
  );

  it("within next_month is a month from today, not the month after this one", () => {
    expect(compile("is_within", "next_month").sql).not.toBe(
      compile("is", "next_month").sql,
    );
  });
});

describe("the conditions a rule keeps rows by, compiled", () => {
  const columns = new Map<string, ColumnRef>([
    ["region", { name: "region", kind: "text" }],
    ["amount", { name: "amount", kind: "number" }],
    ["paid", { name: "paid", kind: "boolean" }],
    ["day", { name: "day", kind: "date" }],
    ["at", { name: "at", kind: "datetime" }],
    ["owner", { name: "owner", kind: "user" }],
    ["team", { name: "team", kind: "users" }],
    ["tags", { name: "tags", kind: "options" }],
    ["their_tags", { name: "their_tags", kind: "array", elem: "text" }],
    [
      "their_owners",
      { name: "their_owners", kind: "array", elem: "text", people: true },
    ],
  ]);
  const run = (condition: FilterCondition) => {
    const params = new SqlParams();
    const sql = compileCondition(
      {
        params,
        d: POSTGRES,
        tz: params.bind("UTC"),
        weekStart: undefined,
        columns,
        me: "u-1",
      },
      condition,
    );
    return { sql, values: params.values.slice(1) };
  };
  const today = "(now() at time zone $1)::date";
  const list = "array(select jsonb_array_elements_text($2::text::jsonb))";

  it("keeps the rows a list names, or the others, `me` a word in a text", () => {
    expect(
      run({ column: "region", op: "is_any_of", value: ["north", "me"] }),
    ).toEqual({
      sql: `(q."region" = any(${list}))`,
      values: [JSON.stringify(["north", "me"])],
    });
    expect(
      run({ column: "region", op: "is_none_of", value: ["north"] }),
    ).toEqual({
      sql: `(q."region" is null or not (q."region" = any(${list})))`,
      values: [JSON.stringify(["north"])],
    });
  });

  it("reads `me` as the reader in a field of people, looked up or not", () => {
    const bound = (column: string, op: FilterCondition["op"]) =>
      run({ column, op, value: ["me"] }).values;
    expect(bound("owner", "is_any_of")).toEqual(['["u-1"]']);
    expect(bound("team", "has_any_of")).toEqual(['["u-1"]']);
    expect(bound("their_owners", "has_none_of")).toEqual(['["u-1"]']);
    expect(bound("tags", "has_any_of")).toEqual(['["me"]']);
    expect(bound("their_tags", "has_none_of")).toEqual(['["me"]']);
  });

  it("reads an empty check box as unchecked, and skips what is no answer", () => {
    expect(run({ column: "paid", op: "is", value: true }).sql).toBe(
      `(coalesce(q."paid", false) = true)`,
    );
    expect(run({ column: "paid", op: "is", value: false }).sql).toBe(
      `(coalesce(q."paid", false) = false)`,
    );
    expect(run({ column: "paid", op: "is", value: "yes" }).sql).toBeNull();
    expect(run({ column: "amount", op: "is", value: "  " }).sql).toBeNull();
  });

  it("refuses an operator its field's kind does not take", () => {
    expect(() => run({ column: "amount", op: "contains", value: "1" })).toThrow(
      AppError,
    );
    expect(() =>
      run({ column: "region", op: "is_between", value: ["a", "b"] }),
    ).toThrow(AppError);
    // A check box is only "is": "is not" would read as "is".
    expect(() => run({ column: "paid", op: "is_not", value: true })).toThrow(
      AppError,
    );
  });

  it("counts days from today, both ends where they fall", () => {
    expect(run({ column: "day", op: "is", value: { mode: "today" } })).toEqual({
      sql: `(q."day" >= ${today} and q."day" < (${today} + 1))`,
      values: [],
    });
    const ago = `(${today} + -$2::int)`;
    expect(
      run({ column: "day", op: "is", value: { mode: "days_ago", days: 3 } }),
    ).toEqual({
      sql: `(q."day" >= ${ago} and q."day" < (${ago} + 1))`,
      values: [3],
    });
    expect(
      run({
        column: "day",
        op: "is_within",
        value: { mode: "past_days", days: 3 },
      }),
    ).toEqual({
      sql: `(q."day" >= ${ago} and q."day" < (${today} + 1))`,
      values: [3],
    });
    expect(
      run({
        column: "day",
        op: "is_within",
        value: { mode: "next_days", days: 3 },
      }),
    ).toEqual({
      sql: `(q."day" >= ${today} and q."day" < ((${today} + $2::int) + 1))`,
      values: [3],
    });
    expect(
      run({ column: "day", op: "is_within", value: { mode: "next_month" } })
        .sql,
    ).toBe(
      `(q."day" >= ${today} and q."day" < ((${today} + interval '1 month')::date + 1))`,
    );
    // "Today" is no span to be within.
    expect(
      run({ column: "day", op: "is_within", value: { mode: "today" } }).sql,
    ).toBeNull();
  });

  it("counts hours and minutes from now, on the instant itself", () => {
    const at = (op: FilterCondition["op"], value: FilterCondition["value"]) =>
      run({ column: "at", op, value });
    expect(at("is_before", { mode: "now" })).toEqual({
      sql: `(q."at" < now())`,
      values: [],
    });
    expect(at("is_after", { mode: "now" }).sql).toBe(`(q."at" > now())`);
    const past = at("is_within", { mode: "past_minutes", minutes: 30 });
    expect(past.sql).toMatch(
      /^\(q\."at" >= .*make_interval\(mins => \$2::int\).* and q\."at" <= now\(\)\)$/,
    );
    expect(past.values).toEqual([-30]);
    const next = at("is_within", { mode: "next_hours", hours: 2 });
    expect(next.sql).toMatch(
      /^\(q\."at" >= now\(\) and q\."at" <= .*make_interval\(hours => \$2::int\)/,
    );
    expect(next.values).toEqual([2]);
    expect(at("is_before", { mode: "hours_ago", hours: 2 }).values).toEqual([
      -2,
    ]);
    // The reader's zone has no part in it: only days are read in one.
    expect(past.sql).not.toContain("$1");
  });

  it("reads no clock where there is none, nor a window without its number", () => {
    const none = (
      column: string,
      op: FilterCondition["op"],
      value: FilterCondition["value"],
    ) => run({ column, op, value }).sql;
    expect(none("day", "is_before", { mode: "now" })).toBeNull();
    expect(
      none("day", "is_within", { mode: "past_hours", hours: 2 }),
    ).toBeNull();
    expect(none("at", "is", { mode: "now" })).toBeNull();
    expect(none("at", "is_within", { mode: "now" })).toBeNull();
    expect(none("at", "is_after", { mode: "past_hours", hours: 2 })).toBeNull();
    expect(none("at", "is_within", { mode: "past_hours" })).toBeNull();
    expect(
      none("at", "is_within", { mode: "past_hours", minutes: 2 }),
    ).toBeNull();
  });

  it("asks for no day after the calendar's last", () => {
    const last = { mode: "exact", date: "9999-12-31" } as const;
    const sql = (op: string, value: unknown = last) =>
      run({ column: "day", op, value } as FilterCondition).sql;
    expect(sql("is")).toBe(`(q."day" >= $2::date and q."day" is not null)`);
    expect(sql("is_after")).toBe("(1 = 0)");
    expect(sql("is_on_or_before")).toBe(`(q."day" is not null)`);
    expect(sql("is_before")).toBe(`(q."day" < $2::date)`);
    expect(sql("is", "9999-12-31")).toBe(sql("is"));
    expect(sql("is", { mode: "exact", date: "9999-12-30" })).toContain("+ 1");
  });

  it("bounds a span by its ends, a blank one open, a date and time by its day", () => {
    expect(
      run({ column: "amount", op: "is_between", value: ["2", ""] }),
    ).toEqual({ sql: `(q."amount" >= $2::numeric)`, values: ["2"] });
    expect(
      run({ column: "amount", op: "is_between", value: ["", ""] }).sql,
    ).toBeNull();
    expect(run({ column: "amount", op: "is_between" }).sql).toBeNull();
    expect(
      run({ column: "amount", op: "is_between", value: "" }).sql,
    ).toBeNull();
    expect(
      run({ column: "amount", op: "is_between", value: null }).sql,
    ).toBeNull();
    expect(
      run({
        column: "day",
        op: "is_between",
        value: ["2026-01-01T10:00", "2026-01-31"],
      }),
    ).toEqual({
      sql: `(q."day" >= $2::date and q."day" <= $3::date)`,
      values: ["2026-01-01", "2026-01-31"],
    });
    const local = `(q."at" at time zone $1)::date`;
    expect(
      run({
        column: "at",
        op: "is_between",
        value: ["2026-01-01", "2026-01-31"],
      }).sql,
    ).toBe(`(${local} >= $2::date and ${local} <= $3::date)`);
  });
});

describe("a condition whose value its field cannot use", () => {
  const columns = new Map<string, ColumnRef>([
    ["region", { name: "region", kind: "text" }],
    ["amount", { name: "amount", kind: "number" }],
    ["paid", { name: "paid", kind: "boolean" }],
    ["day", { name: "day", kind: "date" }],
    ["tags", { name: "tags", kind: "options" }],
  ]);
  const context = (check?: FilterCheck) => {
    const params = new SqlParams();
    return {
      params,
      d: POSTGRES,
      tz: params.bind("UTC"),
      weekStart: undefined,
      columns,
      ...(check ? { check } : {}),
    };
  };
  const group = (...conditions: FilterGroup["conditions"]): FilterGroup => ({
    conjunction: "and",
    conditions,
  });
  const north: FilterCondition = { column: "region", op: "is", value: "north" };
  // The cases a row rule was found to keep every row with.
  const blank: FilterCondition[] = [
    { column: "region", op: "is", value: "" },
    { column: "region", op: "is" },
    { column: "tags", op: "has_any_of", value: [] },
    { column: "amount", op: "is_between", value: ["", ""] },
    { column: "day", op: "is", value: { mode: "exact" } },
  ];
  const unheld: FilterCondition[] = [
    { column: "amount", op: "is", value: "abc" },
    { column: "amount", op: "gt", value: "ten" },
    { column: "paid", op: "is", value: "true" },
    { column: "day", op: "is", value: "not a date" },
    { column: "day", op: "is_within", value: { mode: "today" } },
    { column: "region", op: "contains", value: true },
    { column: "amount", op: "is_between", value: ["1", "ten"] },
  ];
  const refusal = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return error instanceof AppError ? [error.code, error.detail] : error;
    }
    return "kept";
  };

  it("is left out of a view's filter, blank or not", () => {
    for (const condition of [...blank, ...unheld]) {
      const sql = compileCondition(context(), condition);
      // A range keeps the end that reads.
      if (condition.op === "is_between" && sql !== null) {
        expect(sql).not.toContain("<=");
      } else {
        expect(sql).toBeNull();
      }
    }
    expect(compileFilter(context(), group(...blank))).toBeNull();
  });

  it("is read when it is a number typed with a comma, which reads one way", () => {
    const ctx = context("values");
    const priced = { column: "amount", op: "is", value: "370,5" } as const;
    expect(compileCondition(ctx, priced)).not.toBeNull();
    expect(ctx.params.values).toContain("370.5");
    // `1,234` is a thousand and more, or a little over one.
    expect(
      refusal(() =>
        compileCondition(context("values"), { ...priced, value: "1,234" }),
      ),
    ).toEqual(["invalid_filter", "amount"]);
  });

  it("is refused from a request's filter unless it is blank", () => {
    for (const condition of blank) {
      expect(compileCondition(context("values"), condition)).toBeNull();
    }
    for (const condition of unheld) {
      expect(
        refusal(() => compileCondition(context("values"), condition)),
      ).toEqual(["invalid_filter", condition.column]);
    }
    expect(
      compileCondition(context("values"), {
        column: "amount",
        op: "is_between",
        value: ["1", ""],
      }),
    ).toContain(">=");
  });

  it("is refused from a row rule, blank or not, alone or beside a good one", () => {
    for (const condition of [...blank, ...unheld]) {
      expect(
        refusal(() => compileFilter(context("rule"), group(north, condition))),
      ).toEqual(["invalid_filter", condition.column]);
    }
    expect(compileFilter(context("rule"), group(north))).toContain("lower(");
  });

  it("leaves no group of a row rule without a condition", () => {
    expect(refusal(() => compileFilter(context("rule"), group()))).toEqual([
      "invalid_filter",
      undefined,
    ]);
    expect(
      refusal(() =>
        compileFilter(
          context("rule"),
          group(north, { conjunction: "or", conditions: [] }),
        ),
      ),
    ).toEqual(["invalid_filter", undefined]);
    expect(compileFilter(context(), group())).toBeNull();
  });
});

describe("a stored condition its field no longer reads as written", () => {
  const columns = new Map<string, ColumnRef>([
    ["status", { name: "status", kind: "text", options: ["Open", "Done"] }],
    ["tags", { name: "tags", kind: "options", options: ["red", "blue"] }],
    // A client's list of states, on an engine without arrays (ADR 0133).
    [
      "stage",
      { name: "stage", kind: "array", elem: "text", options: ["new", "won"] },
    ],
    // A lookup whose field went: it reads as empty.
    ["owner", { name: "owner", kind: "text", error: "unknown_column" }],
  ]);
  const compileAs = (
    check: FilterCheck | undefined,
    condition: FilterCondition,
    d: SqlDialect = POSTGRES,
  ) => {
    const params = new SqlParams();
    return compileCondition(
      {
        params,
        ...(check ? { check } : {}),
        d,
        tz: params.bind("UTC"),
        weekStart: undefined,
        columns,
      },
      condition,
    );
  };
  // Each would keep every row once its option is renamed or removed.
  const excluding: Array<[FilterCondition, SqlDialect]> = [
    [{ column: "status", op: "is_not", value: "Secret" }, POSTGRES],
    [{ column: "status", op: "is_not", value: "Secret" }, MYSQL],
    [{ column: "status", op: "is_none_of", value: ["Open", "Secret"] }, MYSQL],
    [{ column: "tags", op: "has_none_of", value: ["secret"] }, POSTGRES],
    [{ column: "stage", op: "has_none_of", value: ["lost"] }, MYSQL],
    // Only "is not" reads without case: these compare as written, and
    // "open" keeps no "Open" out.
    [{ column: "status", op: "is_none_of", value: ["open"] }, POSTGRES],
    [{ column: "tags", op: "has_none_of", value: ["RED"] }, POSTGRES],
  ];

  it("is refused when it keeps out an option the field no longer has", () => {
    for (const [condition, d] of excluding) {
      expect(() => compileAs("values", condition, d)).toThrow(
        expect.objectContaining({ code: "invalid_filter" }),
      );
      expect(() => compileAs("rule", condition, d)).toThrow(AppError);
      // Unchecked, a request's own filter is read as it always was.
      expect(compileAs(undefined, condition, d)).toEqual(expect.any(String));
    }
  });

  it("is read when the options it keeps out are the field's, or it keeps fewer rows", () => {
    const kept: FilterCondition[] = [
      { column: "status", op: "is_not", value: "done" },
      { column: "status", op: "is_none_of", value: ["Open"] },
      { column: "tags", op: "has_none_of", value: ["red"] },
      { column: "status", op: "is", value: "Secret" },
      { column: "tags", op: "has_any_of", value: ["secret"] },
    ];
    for (const condition of kept) {
      expect(compileAs("values", condition)).toEqual(expect.any(String));
    }
  });

  it("is refused on a field that can no longer be read, whatever it asks", () => {
    for (const op of ["is_not", "is_empty", "not_contains"] as const) {
      const condition: FilterCondition = { column: "owner", op, value: "ada" };
      expect(() => compileAs("values", condition)).toThrow(
        expect.objectContaining({ code: "invalid_filter" }),
      );
      expect(compileAs(undefined, condition)).toEqual(expect.any(String));
    }
  });
});

describe("a rule's condition on the reader's attribute (ADR 0142)", () => {
  const columns = new Map<string, ColumnRef>([
    ["ward", { name: "ward", kind: "text" }],
    ["teams", { name: "teams", kind: "options" }],
    ["beds", { name: "beds", kind: "number" }],
  ]);
  const compileAs = (
    check: FilterCheck | undefined,
    condition: FilterCondition,
  ) => {
    const params = new SqlParams();
    return compileCondition(
      {
        params,
        ...(check ? { check } : {}),
        d: POSTGRES,
        tz: params.bind("UTC"),
        weekStart: undefined,
        columns,
      },
      condition,
    );
  };
  const ward = { attribute: "ward" };

  it("keeps no row while it still names the attribute: a reader without a value", () => {
    expect(compileAs("rule", { column: "ward", op: "is", value: ward })).toBe(
      "(1 = 0)",
    );
    expect(
      compileAs("rule", { column: "teams", op: "has_any_of", value: ward }),
    ).toBe("(1 = 0)");
  });

  it("is refused outside a rule, with an operator that keeps rows out, or on a number", () => {
    for (const [check, condition] of [
      ["values", { column: "ward", op: "is", value: ward }],
      [undefined, { column: "ward", op: "is", value: ward }],
      ["rule", { column: "ward", op: "is_not", value: ward }],
      ["rule", { column: "ward", op: "is_none_of", value: ward }],
      ["rule", { column: "teams", op: "has_none_of", value: ward }],
      ["rule", { column: "beds", op: "is", value: ward }],
    ] as const) {
      expect(() => compileAs(check, condition)).toThrow(AppError);
    }
  });
});

describe("a text compared by a part of it", () => {
  const compileText = (
    op: "contains" | "not_contains" | "starts_with" | "ends_with",
    value: string,
  ) => {
    const params = new SqlParams();
    const sql = compileCondition(
      {
        params,
        d: POSTGRES,
        tz: params.bind("UTC"),
        weekStart: undefined,
        columns: new Map<string, ColumnRef>([
          ["code", { name: "code", kind: "text" }],
        ]),
      },
      { column: "code", op, value },
    );
    return { sql, pattern: params.values.at(-1) };
  };

  it("takes the percent, the underscore and the backslash as themselves", () => {
    expect(compileText("contains", String.raw`50%_off\now`)).toEqual({
      sql: `(q."code" ilike $2 escape '\\')`,
      pattern: String.raw`%50\%\_off\\now%`,
    });
    expect(compileText("not_contains", "a_b").pattern).toBe(String.raw`%a\_b%`);
    // A text without them is the pattern itself.
    expect(compileText("contains", "north").pattern).toBe("%north%");
  });

  it("anchors a start at the start and an end at the end", () => {
    expect(compileText("starts_with", "AB%").pattern).toBe(String.raw`AB\%%`);
    expect(compileText("ends_with", "_01").pattern).toBe(String.raw`%\_01`);
    expect(compileText("starts_with", "north").pattern).toBe("north%");
    expect(compileText("ends_with", "north").pattern).toBe("%north");
  });
});

describe("a bracket in a text compared by a part of it", () => {
  const patternOn = (
    d: SqlDialect,
    op: "contains" | "starts_with" | "ends_with",
    value: string,
  ) => {
    const params = new SqlParams();
    compileCondition(
      {
        params,
        d,
        tz: params.bind("UTC"),
        weekStart: undefined,
        columns: new Map<string, ColumnRef>([
          ["code", { name: "code", kind: "text" }],
        ]),
      },
      { column: "code", op, value },
    );
    return params.values.at(-1);
  };

  it("is itself on SQL Server, where LIKE reads one as a set of characters", () => {
    expect(patternOn(SQLSERVER, "contains", "[ab]")).toBe(String.raw`%\[ab]%`);
    expect(patternOn(SQLSERVER, "starts_with", "[PUB] 50%")).toBe(
      String.raw`\[PUB] 50\%%`,
    );
    expect(patternOn(SQLSERVER, "ends_with", "x[^y]")).toBe(
      String.raw`%x\[^y]`,
    );
    const params = new SqlParams();
    compileSearch(
      {
        params,
        d: SQLSERVER,
        tz: params.bind("UTC"),
        weekStart: undefined,
        columns: new Map<string, ColumnRef>([
          ["code", { name: "code", kind: "text" }],
        ]),
      },
      "[1]",
    );
    expect(params.values.at(-1)).toBe(String.raw`%\[1]%`);
  });

  it("stays as it is where LIKE has no set, and Oracle refuses an escape before it", () => {
    for (const d of [POSTGRES, MYSQL, ORACLE]) {
      expect(patternOn(d, "contains", "[ab]"), d.name).toBe("%[ab]%");
    }
  });
});

describe("compileSearch", () => {
  const search = (
    text: string,
    columns: ReadonlyArray<[string, ColumnRef["kind"]]> = [
      ["name", "text"],
      ["age", "number"],
      ["admitted", "date"],
    ],
  ) => {
    const params = new SqlParams();
    const sql = compileSearch(
      {
        params,
        d: POSTGRES,
        tz: params.bind("UTC"),
        weekStart: undefined,
        columns: new Map(
          columns.map(([name, kind]): [string, ColumnRef] => [
            name,
            { name, kind },
          ]),
        ),
      },
      text,
    );
    return { sql, values: params.values.slice(1) };
  };
  const searched = (text: string) =>
    ["name", "age", "admitted"].filter((name) =>
      search(text).sql?.includes(`q."${name}"`),
    );

  it("leaves out a number or a day that could not hold the text", () => {
    expect(searched("fever")).toEqual(["name"]);
    expect(searched("12:30")).toEqual(["name"]);
    expect(searched('"3 %"')).toEqual(["name"]);
    // An exponent, NaN and Infinity are a number's own text.
    expect(searched("1e+20")).toEqual(["name", "age"]);
    expect(searched("nan")).toEqual(["name", "age"]);
    expect(searched("-Inf")).toEqual(["name", "age"]);
  });

  it("keeps every column a digit could be in", () => {
    expect(searched("2026")).toEqual(["name", "age", "admitted"]);
    expect(searched("2026-01")).toEqual(["name", "age", "admitted"]);
    expect(searched("12-24")).toEqual(["name", "age", "admitted"]);
    expect(searched("12.5")).toEqual(["name", "age"]);
    // Too little of a day to tell of one: it is in one day of three.
    expect(searched("11")).toEqual(["name", "age"]);
    expect(search("2026").sql).toContain(`trim_scale(q."age")::text`);
    expect(search("2026").sql).toContain(`to_char(q."admitted", 'YYYY-MM-DD')`);
  });

  it("looks for a decimal typed with a comma where a number is, and as typed elsewhere", () => {
    const { sql, values } = search("11,5");
    expect(searched("11,5")).toEqual(["name", "age"]);
    expect(values).toEqual(["11,5", "%11.5%"]);
    expect(sql).toContain(`trim_scale(q."age")::text ilike $3`);
    expect(searched("11,")).toEqual(["name", "age"]);
    // Not a decimal: a list, a text.
    expect(searched("1,2,3")).toEqual(["name"]);
    expect(searched("a,5")).toEqual(["name"]);
  });

  it("finds each word in a column of its own", () => {
    const { sql, values } = search("dupont 2026 dupont");
    expect(values).toEqual([accentPattern("dupont"), "2026", "%2026%"]);
    expect(sql).toBe(
      [
        `((q."name" ~* $2::text)`,
        ` and (q."name" ~* $3::text`,
        ` or trim_scale(q."age")::text ilike $4::text escape '\\'`,
        ` or to_char(q."admitted", 'YYYY-MM-DD') ilike $4::text escape '\\'))`,
      ].join(""),
    );
    // Between quotes, or a whole sentence: as written, in one column.
    expect(search('"jean paul"').values).toEqual([accentPattern("jean paul")]);
    const sentence = "a sentence of more than five words";
    expect(search(sentence).values).toEqual([accentPattern(sentence)]);
  });

  it("holds for no row, and binds nothing, when no column could hold the text", () => {
    const columns: Array<[string, ColumnRef["kind"]]> = [
      ["age", "number"],
      ["admitted", "date"],
    ];
    expect(search("fever", columns)).toEqual({
      sql: "(1 = 0)",
      values: [],
    });
    expect(search("42", columns).values).toEqual(["%42%"]);
    // One of the words is enough for that.
    expect(search("42 fever", columns)).toEqual({
      sql: "(1 = 0)",
      values: [],
    });
  });
});
