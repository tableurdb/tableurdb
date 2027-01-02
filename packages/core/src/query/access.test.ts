import { describe, expect, it } from "vitest";
import type { FilterGroup } from "../filter";
import { parseFormula } from "../formula";
import type { WeekStart } from "../week";
import type { EngineAccess, EngineCatalog, EngineTable } from "./engine";
import {
  CLIENTS_ID,
  ORDERS_ID,
  SECRET_ID,
  catalogFor,
  orders,
} from "./fixtures.test-helpers";
import {
  buildAggregates,
  buildCountRows,
  buildGroupCounts,
  buildReadRows,
  rowHidden,
  sortIndexOf,
} from "./read";

function withAccess(access: Partial<EngineAccess>): EngineCatalog {
  return {
    ...catalogFor(),
    access: {
      hidden: () => false,
      readOnly: () => false,
      rowFilter: () => undefined,
      ...access,
    },
  };
}

function rule(column: string, op: string, value: unknown): FilterGroup {
  return {
    conjunction: "and",
    conditions: [{ column, op, value } as FilterGroup["conditions"][number]],
  };
}

/** Every `$n` in the text is bound, and every bound value is used. */
function expectBound(sql: { text: string; values: readonly unknown[] }): void {
  const used = new Set(
    [...sql.text.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])),
  );
  expect([...used].sort((a, b) => a - b)).toEqual(
    sql.values.map((_, index) => index + 1),
  );
}

describe("field access", () => {
  it("compiles a hidden field to empty in the page, formulas, filters, and sorts", () => {
    const catalog = withAccess({
      hidden: (tableId, column) => tableId === ORDERS_ID && column === "price",
    });
    const sql = buildReadRows(catalog, {
      limit: 10,
      filter: rule("price", "gt", 100),
      sort: [{ column: "price", direction: "desc" }],
      search: "42",
    });
    expect(sql.text).not.toContain(`r."price"`);
    expect(sql.text).toContain(`null::numeric as "price"`);
    // The formula over the hidden price cannot reveal it either.
    expect(sql.text).toContain(`(null::numeric * r."qty") as "total"`);
    expectBound(sql);
  });

  it("hides a linked table's field from lookups and link labels", () => {
    const catalog = withAccess({
      hidden: (tableId, column) =>
        tableId === CLIENTS_ID && (column === "city" || column === "name"),
    });
    const sql = buildReadRows(catalog, { limit: 10 });
    expect(sql.text).not.toMatch(/t\d+\."city"/);
    expect(sql.text).not.toMatch(/t\d+\."name"/);
    expectBound(sql);
  });

  it("hides a link field itself", () => {
    const catalog = withAccess({
      hidden: (tableId, column) => tableId === ORDERS_ID && column === "codes",
    });
    const sql = buildReadRows(catalog, { limit: 10, fields: ["codes"] });
    expect(sql.text).toContain(`'[]'::jsonb as "codes"`);
    expectBound(sql);
  });

  it("drops the bound values of a hidden field", () => {
    const catalog = withAccess({
      hidden: (tableId, column) =>
        tableId === ORDERS_ID && column === "created",
    });
    const sql = buildReadRows(catalog, {
      limit: 10,
      timeZone: "Europe/Paris",
    });
    expectBound(sql);
  });

  it("blanks a rollup of a hidden field, and still counts the links", () => {
    const base = withAccess({
      hidden: (tableId, column) => tableId === SECRET_ID && column === "code",
    });
    const catalog: EngineCatalog = {
      ...base,
      readable: () => true,
      table: {
        ...base.table,
        columns: [
          ...base.table.columns,
          {
            id: "o20",
            name: "code_filled",
            label: "Codes filled",
            fieldType: "rollup",
            config: { relation: "codes", target: "code", fn: "counta" },
          },
        ],
      },
    };
    const sql = buildReadRows(catalog, {
      limit: 10,
      fields: ["code_count", "code_filled"],
    });
    // Not a total of nothing: the reader may not see what it would add.
    expect(sql.text).toContain(`null::numeric as "code_filled"`);
    expect(sql.text).toMatch(
      /count\(\*\)::numeric from [^)]*\) as "code_count"/,
    );
    expect(sql.text).not.toMatch(/t\d+\."code"/);
    expectBound(sql);
  });
});

describe("a field shown on some rows", () => {
  it("compiles it to its value on those rows and empty on the others, wherever it is read", () => {
    const open = rule("status", "is", "Open");
    const catalog = withAccess({
      shownOn: (tableId, column) =>
        tableId === ORDERS_ID && column === "price" ? open : undefined,
    });
    const sql = buildReadRows(catalog, {
      limit: 10,
      filter: rule("price", "gt", 100),
      sort: [{ column: "price", direction: "desc" }],
      search: "42",
    });
    const masked = sql.text.match(/then r\."price" else null::numeric end/g);
    // Read masked where the table is read; the filter, the sort and the
    // search read what that gave, and nothing reads it otherwise.
    expect(masked?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(sql.text.match(/r\."price"/g)?.length).toBe(masked?.length);
    expect(sql.text).toContain(
      `case when r."id" in (select q."id" from (select r."id", r."status" as "status" from "t_orders" r) q where`,
    );
    expectBound(sql);
  });

  it("leaves the index of the field to the reads that see it on every row", () => {
    const catalog = withAccess({
      shownOn: (tableId, column) =>
        tableId === ORDERS_ID && column === "price"
          ? rule("status", "is", "Open")
          : undefined,
    });
    const sort = { column: "price", direction: "desc" as const };
    // The table's index orders the value as stored; this reader orders by
    // what it may see of it, and sorts.
    expect(sortIndexOf(catalog, sort)).toEqual(sort);
    expect(buildReadRows(catalog, { limit: 1, sort: [sort] }).text).toMatch(
      /order by q\."price" desc nulls last/,
    );
    expect(buildReadRows(catalog, { limit: 1, sort: [sort] }).text).toContain(
      'then r."price" else null::numeric end',
    );
  });

  it("tells each row the fields it hides, as `tableurdb_hidden`", () => {
    const sql = buildReadRows(
      withAccess({
        shownOn: (tableId, column) =>
          tableId === ORDERS_ID && column === "price"
            ? rule("status", "is", "Open")
            : undefined,
      }),
      { limit: 10 },
    );
    expect(sql.text).toContain(`then null else 1 end) as "tableurdb_h`);
    expect(sql.text).toContain(`as "tableurdb_hidden"`);
    expectBound(sql);
    const plain = buildReadRows(withAccess({}), { limit: 10 });
    expect(plain.text).not.toContain("tableurdb_hidden");
  });

  it("reads a row's hidden fields, and nothing else as hidden", () => {
    const row = { price: null, tableurdb_hidden: { price: "hidden" } };
    expect(rowHidden(row, "price")).toBe(true);
    expect(rowHidden(row, "qty")).toBe(false);
    expect(rowHidden({ price: null }, "price")).toBe(false);
    expect(rowHidden({ tableurdb_hidden: { price: null } }, "price")).toBe(
      false,
    );
    expect(rowHidden({ tableurdb_hidden: null }, "price")).toBe(false);
  });

  it("tells no row of a field hidden from the reader, though a rule shows it on some", () => {
    const sql = buildReadRows(
      withAccess({
        hidden: (tableId, column) =>
          tableId === ORDERS_ID && column === "price",
        shownOn: (tableId, column) =>
          tableId === ORDERS_ID && column === "price"
            ? rule("status", "is", "Open")
            : undefined,
      }),
      { limit: 10 },
    );
    expect(sql.text).not.toContain("tableurdb_hidden");
    expect(sql.text).not.toContain('r."price"');
    expectBound(sql);
  });

  it("leaves a field shown on every row read as it is", () => {
    const sql = buildReadRows(withAccess({ shownOn: () => undefined }), {
      limit: 10,
    });
    expect(sql.text).not.toContain("case when r.");
  });
});

describe("the last change of chosen fields", () => {
  /** The orders, with a field that tells when `watch` last changed. */
  const told = (watch: string[], access: Partial<EngineAccess> = {}) => {
    const table: EngineTable = {
      ...orders,
      columns: [
        ...orders.columns,
        {
          id: "o99",
          name: "moved",
          label: "Moved",
          fieldType: "last_modified_time",
          config: { watch },
        },
      ],
    };
    const catalog = withAccess(access);
    const sql = buildReadRows(
      {
        ...catalog,
        table,
        tables: new Map([...catalog.tables, [ORDERS_ID, table]]),
      },
      { limit: 10, sort: [{ column: "moved", direction: "desc" }] },
    );
    expectBound(sql);
    return sql.text;
  };

  it("is read where it is kept, not from the row's own date", () => {
    expect(told(["price", "status"])).toContain(
      'r."tableurdb_at_moved" as "moved"',
    );
    expect(told([])).toContain('r."tableurdb_updated_at" as "moved"');
    expect(told([])).not.toContain("tableurdb_at_");
  });

  it("is empty for someone kept from one of the fields it follows", () => {
    const text = told(["status", "price"], {
      hidden: (tableId, column) => tableId === ORDERS_ID && column === "price",
    });
    expect(text).not.toContain("tableurdb_at_moved");
    expect(text).toContain('null::timestamptz as "moved"');
  });

  it("is told on the rows where the fields it follows are shown", () => {
    const text = told(["price"], {
      shownOn: (tableId, column) =>
        tableId === ORDERS_ID && column === "price"
          ? rule("status", "is", "Open")
          : undefined,
    });
    const masked = text.match(/then r\."tableurdb_at_moved" else null/g);
    expect(masked?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(text.match(/r\."tableurdb_at_moved"/g)?.length).toBe(masked?.length);
  });

  it("takes an index where it is kept, and none for the row's own date", () => {
    const sorted = (watch: string[]) => {
      const table: EngineTable = {
        ...orders,
        columns: [
          {
            id: "o99",
            name: "moved",
            label: "Moved",
            fieldType: "last_modified_time",
            config: { watch },
          },
          ...orders.columns,
        ],
      };
      return sortIndexOf(
        { ...catalogFor(), table },
        { column: "moved", direction: "desc" },
      );
    };
    expect(sorted(["price"])).toEqual({
      column: "tableurdb_at_moved",
      direction: "desc",
    });
    expect(sorted([])).toBeUndefined();
  });

  it("goes on without a field that is gone, unless a rule may have kept it", () => {
    const kept = 'r."tableurdb_at_moved" as "moved"';
    expect(told(["status", "gone"])).toContain(kept);
    expect(told(["status", "gone"], { narrowsFields: () => false })).toContain(
      kept,
    );
    // Nothing says any more whether it was hidden from them.
    const narrowed = told(["status", "gone"], {
      narrowsFields: (tableId) => tableId === ORDERS_ID,
    });
    expect(narrowed).not.toContain("tableurdb_at_moved");
    expect(narrowed).toContain('null::timestamptz as "moved"');
  });
});

describe("a client's value read past its field's read", () => {
  /** What the derived table reads as its column `tableurdb_<kind><n>`, whole. */
  const itemOf = (text: string, kind: "n" | "d"): string | undefined => {
    const alias = new RegExp(` as "tableurdb_${kind}\\d+"`).exec(text);
    if (!alias) return undefined;
    const end = alias.index;
    if (text[end - 1] !== ")") {
      return text.slice(text.lastIndexOf(" ", end - 1) + 1, end);
    }
    let depth = 0;
    for (let at = end - 1; at >= 0; at -= 1) {
      if (text[at] === ")") depth += 1;
      if (text[at] === "(") depth -= 1;
      if (depth === 0) return text.slice(at, end);
    }
    return undefined;
  };
  /** Read only on the rows a rule keeps: `(case when <rule> then … end)`. */
  const onRuleRows =
    /^\(case when (?:(?:cast\()?r\."ID"(?: as \w+\(1000\)\))? in \(select q\."id"|exists \(select 1) from /;
  /**
   * A client's table on `dialect` whose field `value` is stored as
   * `type`: the engine reads a float as stored for its filters, sorts and
   * exact digits, and an Oracle DATE's day out of its stored value.
   */
  const client = (
    dialect: "sqlserver" | "oracle",
    type: string,
    access: Partial<EngineAccess>,
  ): EngineCatalog => {
    const table: EngineTable = {
      id: "c",
      storage: "external",
      physicalName: "x_c",
      external: {
        sourceId: "s",
        dialect,
        schema: dialect === "sqlserver" ? "dbo" : "SALES",
        name: "PAY",
        key: ["ID"],
      },
      columns: [
        {
          id: "c1",
          name: "holder",
          label: "Holder",
          fieldType: "text",
          config: {},
          physical: {
            name: "HOLDER",
            type: dialect === "oracle" ? "varchar2(20)" : "nvarchar(20)",
            zone: "UTC",
          },
        },
        {
          id: "c2",
          name: "value",
          label: "Value",
          fieldType: type === "date" ? "date" : "number",
          config: {},
          physical: { name: "VALUE", type, zone: "UTC" },
        },
      ],
    };
    return {
      table,
      tables: new Map([["c", table]]),
      readable: () => true,
      access: {
        hidden: () => false,
        readOnly: () => false,
        rowFilter: () => undefined,
        ...access,
      },
    };
  };
  const mine = rule("holder", "is", "me");
  const onMine: Partial<EngineAccess> = {
    shownOn: (_table, column) => (column === "value" ? mine : undefined),
  };
  const hidden: Partial<EngineAccess> = {
    hidden: (_table, column) => column === "value",
  };
  const asked = (filter: FilterGroup) =>
    ({
      limit: 10,
      filter,
      sort: [{ column: "value", direction: "desc" as const }],
    }) as const;

  it.each([
    ["sqlserver", "float"],
    ["sqlserver", "real"],
    ["oracle", "binary_double"],
  ] as const)(
    "reads a %s %s shown on some rows as stored on those rows only",
    (dialect, type) => {
      const sql = buildReadRows(
        client(dialect, type, onMine),
        asked(rule("value", "gt", 100)),
      );
      // The page's exact digits, the filter and the sort read it there.
      expect(itemOf(sql.text, "n")).toMatch(onRuleRows);
      expect(sql.text).toContain("tableurdb_floats");
      expectBound(sql);
    },
  );

  it("reads a float as stored for whoever sees it on every row", () => {
    const sql = buildReadRows(
      client("sqlserver", "float", {}),
      asked(rule("value", "gt", 100)),
    );
    expect(itemOf(sql.text, "n")).toBe(`r."VALUE"`);
  });

  it("reads nothing stored of a float hidden on every row", () => {
    const sql = buildReadRows(
      client("sqlserver", "float", hidden),
      asked(rule("value", "gt", 100)),
    );
    expect(sql.text).not.toContain(`r."VALUE"`);
    expectBound(sql);
  });

  it("filters an Oracle DATE hidden from the reader on nothing it stores", () => {
    const sql = buildReadRows(
      client("oracle", "date", hidden),
      asked(rule("value", "is", { mode: "exact", date: "2026-01-10" })),
    );
    expect(sql.text).not.toContain(`r."VALUE"`);
    expectBound(sql);
  });

  it("filters an Oracle DATE shown on some rows on its stored day there only", () => {
    const sql = buildReadRows(
      client("oracle", "date", onMine),
      asked(rule("value", "is", { mode: "exact", date: "2026-01-10" })),
    );
    expect(itemOf(sql.text, "d")).toMatch(onRuleRows);
    const open = buildReadRows(
      client("oracle", "date", {}),
      asked(rule("value", "is", { mode: "exact", date: "2026-01-10" })),
    );
    expect(itemOf(open.text, "d")).toBe(`r."VALUE"`);
    expectBound(sql);
  });
});

describe("row access", () => {
  it("keeps only the rule's rows on the table itself, reading real values", () => {
    const catalog = withAccess({
      // The rule reads a field the reader cannot see: it still applies.
      hidden: (tableId, column) => tableId === ORDERS_ID && column === "status",
      rowFilter: (tableId) =>
        tableId === ORDERS_ID ? rule("status", "is", "Open") : undefined,
    });
    const sql = buildReadRows(catalog, { limit: 10 });
    expect(sql.text).toContain(
      `from "t_orders" r where r."id" in (select q."id" from (select r."id", r."status" as "status" from "t_orders" r) q where`,
    );
    expect(sql.values).toContain("Open");
    expectBound(sql);
  });

  it("restricts links, lookups, and rollups to the linked table's rule", () => {
    const catalog = withAccess({
      rowFilter: (tableId) =>
        tableId === CLIENTS_ID ? rule("city", "is", "Paris") : undefined,
    });
    const sql = buildReadRows(catalog, { limit: 10 });
    const scoped = sql.text.match(
      /t\d+\."id" in \(select q\."id" from \(select r\."id", r\."city" as "city" from "t_clients" r\) q where/g,
    );
    // The link labels and the city lookup both read clients.
    expect(scoped?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(sql.values.filter((value) => value === "Paris").length).toBe(
      scoped?.length,
    );
    expectBound(sql);
  });

  it("reads the rule's day where the rule says, never where its reader does", () => {
    const today = rule("due", "is", { mode: "today" });
    const read = (access: Partial<EngineAccess>, within?: FilterGroup) =>
      buildReadRows(withAccess(access), {
        limit: 10,
        fields: ["status"],
        timeZone: "America/Lima",
        ...(within ? { within } : {}),
      });
    const rowFilter = (tableId: string) =>
      tableId === ORDERS_ID ? today : undefined;
    for (const sql of [
      read({ rowFilter, timeZone: "Asia/Tokyo" }),
      read({ timeZone: "Asia/Tokyo" }, today),
    ]) {
      expect(sql.values).toContain("Asia/Tokyo");
      expect(sql.values).not.toContain("America/Lima");
      expectBound(sql);
    }
    // Unsaid, it is UTC's, and still not its reader's.
    expect(read({ rowFilter }).values).not.toContain("America/Lima");
  });

  it("reads the rule's week as the instance does, in a formula too", () => {
    const base = catalogFor();
    const read = (weekStart: WeekStart, kept: FilterGroup) =>
      buildReadRows(
        {
          ...withAccess({
            rowFilter: (tableId) => (tableId === ORDERS_ID ? kept : undefined),
          }),
          table: {
            ...base.table,
            columns: [
              ...base.table.columns,
              {
                id: "c-turn",
                name: "turn",
                label: "Turn",
                fieldType: "formula",
                config: {
                  expr: parseFormula('IS_SAME({due}, "2026-02-22", "week")', [
                    { name: "due", label: "Due" },
                  ]),
                },
              },
            ],
          },
          weekStart,
        },
        { limit: 10, fields: ["status"] },
      ).text;
    for (const kept of [
      rule("due", "is", { mode: "this_week" }),
      rule("turn", "is", true),
    ]) {
      expect(read("monday", kept)).toContain("date_trunc('week', ");
      expect(read("monday", kept)).not.toContain("::date - 1)");
      expect(read("sunday", kept)).toContain("::date - 1)");
    }
  });

  it("keeps no row when the rule no longer compiles", () => {
    const catalog = withAccess({
      rowFilter: (tableId) =>
        tableId === ORDERS_ID ? rule("gone", "is", "x") : undefined,
    });
    const sql = buildReadRows(catalog, {
      limit: 10,
      timeZone: "Europe/Paris",
    });
    expect(sql.text).toContain(`from "t_orders" r where (1 = 0)) q`);
    expect(sql.values).not.toContain("x");
    expectBound(sql);
  });

  it("keeps no row when a condition of the rule holds no value its field takes", () => {
    for (const kept of [
      rule("status", "is", ""),
      rule("price", "gt", "ten"),
      { conjunction: "and" as const, conditions: [] },
      {
        conjunction: "and" as const,
        conditions: [
          ...rule("status", "is", "Open").conditions,
          ...rule("price", "is", "abc").conditions,
        ],
      },
    ]) {
      const catalog = withAccess({
        rowFilter: (tableId) => (tableId === ORDERS_ID ? kept : undefined),
      });
      const sql = buildReadRows(catalog, { limit: 10 });
      expect(sql.text).toContain(`from "t_orders" r where (1 = 0)) q`);
      expect(sql.values).not.toContain("Open");
      expectBound(sql);
    }
  });

  it("drops the branches of an OR that do not read, and keeps the others", () => {
    const open = rule("status", "is", "Open");
    const gone = rule("gone", "is", "x");
    const blank = rule("status", "is", "");
    const where = (kept: FilterGroup) => {
      const sql = buildReadRows(
        withAccess({
          rowFilter: (tableId) => (tableId === ORDERS_ID ? kept : undefined),
        }),
        { limit: 10 },
      );
      expectBound(sql);
      return sql;
    };
    const alone = where(open);
    const any = (...conditions: FilterGroup["conditions"]): FilterGroup => ({
      conjunction: "or",
      conditions,
    });
    for (const kept of [
      any(gone, open),
      any(open, blank),
      any({ conjunction: "and", conditions: [gone, open] }, open),
      any(any(gone, blank), open),
    ]) {
      const sql = where(kept);
      expect(sql.values).toEqual(alone.values);
      expect(sql.text).not.toContain("(1 = 0)");
    }
    // An AND that lost one of its conditions would keep more than asked.
    for (const kept of [
      any(gone, blank),
      any({ conjunction: "and", conditions: [gone, open] }, blank),
      { conjunction: "and" as const, conditions: [any(gone, blank), open] },
    ]) {
      const sql = where(kept);
      expect(sql.text).toContain(`from "t_orders" r where (1 = 0)) q`);
      expect(sql.values).not.toContain("Open");
    }
  });

  it("holds a read to the rule it is given, on a field hidden from the reader", () => {
    const hiding = withAccess({
      hidden: (tableId, column) => tableId === ORDERS_ID && column === "status",
      rowFilter: (tableId) =>
        tableId === ORDERS_ID ? rule("price", "gt", 3) : undefined,
    });
    const within = rule("status", "is", "Open");
    const held = buildReadRows(hiding, { limit: 10, within });
    expect(held.text).toContain('"status"');
    expect(held.values).toEqual(
      expect.arrayContaining(["3", "Open"]) as unknown,
    );
    expectBound(held);
    // The same as a filter reads what the reader sees: nothing.
    const asked = buildReadRows(hiding, { limit: 10, filter: within });
    expect(asked.text).not.toContain('r."status"');
    const counted = buildCountRows(hiding, { within });
    expect(counted.values).toContain("Open");
    expectBound(counted);
    const broken = buildReadRows(hiding, {
      limit: 10,
      within: rule("gone", "is", "x"),
    });
    expect(broken.text).toContain("(1 = 0)");
    expectBound(broken);
  });

  it("keeps no row when a rule field fails to project", () => {
    const base = withAccess({
      rowFilter: (tableId) =>
        tableId === ORDERS_ID ? rule("broken", "is", "x") : undefined,
    });
    const catalog: EngineCatalog = {
      ...base,
      table: {
        ...base.table,
        columns: [
          ...orders.columns,
          {
            id: "o-broken",
            name: "broken",
            label: "Broken",
            fieldType: "formula",
            config: {
              expr: parseFormula('DATETIME_PARSE("01/02/2026", "DD/MM")', []),
            },
          },
        ],
      },
    };
    const sql = buildReadRows(catalog, { limit: 10 });
    expect(sql.text).toContain(`from "t_orders" r where (1 = 0)) q`);
    expect(sql.values).not.toContain("x");
    expectBound(sql);
  });

  it("substitutes the reader for me", () => {
    const catalog = withAccess({
      me: "00000000-0000-4000-8000-0000000000aa",
      rowFilter: (tableId) =>
        tableId === ORDERS_ID ? rule("title", "is", "me") : undefined,
    });
    const sql = buildReadRows(catalog, { limit: 10 });
    expectBound(sql);
  });

  it("scopes counts, groups, and aggregates the same way", () => {
    const catalog = withAccess({
      rowFilter: (tableId) =>
        tableId === ORDERS_ID ? rule("status", "is", "Open") : undefined,
    });
    const spec = { groupBy: [{ column: "status", direction: "asc" as const }] };
    for (const sql of [
      buildCountRows(catalog, spec),
      buildGroupCounts(catalog, spec),
      buildAggregates(catalog, spec, [{ column: "price", fn: "sum" }]),
    ]) {
      expect(sql?.text).toContain(`from "t_orders" r where r."id" in (`);
      if (sql) expectBound(sql);
    }
  });
});
