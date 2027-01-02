import { describe, expect, it } from "vitest";
import {
  buildAggregates,
  buildCountRows,
  aggregateAddsUp,
  buildChartGroups,
  buildSummary,
  buildGroupAggregates,
  MAX_CHART_SERIES,
  MAX_SUMMARY_FIGURES,
  buildGroupCounts,
  buildHistogram,
  buildReadRows,
  buildRowOrder,
  buildRowPlace,
  rowCursor,
  describeColumns,
  fieldsHolding,
  firstOrderTerm,
  MAX_COMPUTED_TEXT,
  MAX_GROUPS,
  MAX_READ_LIMIT,
  type ReadSpec,
  readsComputedText,
  rowAfter,
  sortIndexOf,
} from "./read";
import { AppError } from "../errors";
import { ceilingOf } from "../limits";
import {
  catalogFor,
  clients,
  CLIENTS_ID,
  orders,
  SECRET_ID,
} from "./fixtures.test-helpers";
import { parseFormula } from "../formula";
import type { EngineAccess, EngineColumn, EngineTable } from "./engine";
import { MARIADB, MYSQL, POSTGRES } from "./dialect";
import { ORACLE } from "./dialect-oracle";
import { SQLSERVER } from "./dialect-sqlserver";

describe("buildReadRows", () => {
  it("compiles formulas, links, lookups, and paging into one bound query", () => {
    const sql = buildReadRows(catalogFor(), {
      limit: 50,
      offset: 100,
      sort: [{ column: "total", direction: "desc" }],
      filter: {
        conjunction: "or",
        conditions: [
          { column: "status", op: "is", value: "Open" },
          { column: "total", op: "gt", value: 10 },
        ],
      },
      timeZone: "Europe/Paris",
    });
    expect(sql.text).toContain(`from "t_orders" r`);
    expect(sql.text).toContain(`(r."price" * r."qty") as "total"`);
    expect(sql.text).toContain(`jsonb_build_object('id', t`);
    expect(sql.text).toContain(`as "client_city"`);
    expect(sql.text).toMatch(
      /where \(\(lower\(q\."status"\) = lower\(\$\d+::text\)\) or \(q\."total" > \$\d+::numeric\)\)/,
    );
    // Rows the sorts tie on keep the order people gave them.
    expect(sql.text).toContain(`r."tableurdb_position" as "tableurdb_order_0"`);
    // The page's rows are found first, then written out in the same
    // order: no row the page skips is turned to JSON.
    expect(sql.text).toMatch(/^select q\."id".* from \(select q\.\* from \(/);
    expect(sql.text).toMatch(
      /order by q\."total" desc nulls last, q\."tableurdb_order_0" asc, q\."tableurdb_seq" asc limit \$\d+ offset \$\d+\) q order by q\."total" desc nulls last, q\."tableurdb_order_0" asc, q\."tableurdb_seq" asc$/,
    );
    expect(sql.values).not.toContain("Europe/Paris");
    expect(sql.values).toContain("Open");
    expect(sql.values.slice(-2)).toEqual([50, 100]);
    expect(sql.text).not.toMatch(/'Open'/);
  });

  it("reads TableurDB's rows after one, by its place then its number", () => {
    const sql = buildReadRows(catalogFor(), {
      limit: 1000,
      fields: ["status"],
      place: true,
      after: rowAfter({ tableurdb_place: "12.5", tableurdb_seq: 40 }),
    });
    expect(sql.text).toContain(
      `to_jsonb(q."tableurdb_order_0"::text) as "tableurdb_place"`,
    );
    expect(sql.text).toMatch(
      /where \(q\."tableurdb_order_0", q\."tableurdb_seq"\) > \(\$\d+::numeric, \$\d+::bigint\)/,
    );
    expect(sql.values).toEqual(expect.arrayContaining(["12.5", "40"]));
    // Turned round, the order is read from there to its first row.
    expect(
      buildReadRows(catalogFor(), {
        limit: 1,
        newestFirst: true,
        after: rowAfter({ tableurdb_place: "12.5", tableurdb_seq: 40 }),
      }).text,
    ).toMatch(
      /where \(q\."tableurdb_order_0", q\."tableurdb_seq"\) < \(\$\d+::numeric, \$\d+::bigint\).* order by q\."tableurdb_order_0" desc, q\."tableurdb_seq" desc limit/,
    );
    // A read answers without the place unless a whole read asks for it.
    expect(
      buildReadRows(catalogFor(), { limit: 10, fields: ["status"] }).text,
    ).not.toContain(`"tableurdb_place"`);
  });

  it("refuses to read after a row in another order, or after nothing it wrote", () => {
    for (const spec of [
      {
        after: "12:40",
        sort: [{ column: "total", direction: "asc" as const }],
      },
      { after: "12; drop table t" },
      { after: "" },
    ]) {
      expect(() => buildReadRows(catalogFor(), { limit: 10, ...spec })).toThrow(
        expect.objectContaining({ code: "invalid_offset" }),
      );
    }
  });

  it("leaves a field that is blank on every row out of the order", () => {
    // It orders nothing, and SQL Server refuses a term it reads as a
    // constant: every page of a view sorted or grouped by it failed there.
    const formula = (name: string, source: string): EngineColumn => ({
      id: `f_${name}`,
      name,
      label: name,
      fieldType: "formula",
      config: {
        expr: parseFormula(source, [{ name: "title", label: "Title" }]),
      },
    });
    const base = catalogFor();
    const catalog = {
      ...base,
      table: {
        ...orders,
        columns: [
          ...orders.columns,
          formula("nothing", "BLANK()"),
          formula("failed", 'ERROR("no")'),
          formula("shout", "UPPER({Title})"),
        ],
      },
    };
    const order = (spec: Pick<ReadSpec, "sort" | "groupBy">) => {
      const { text } = buildReadRows(catalog, { limit: 1, ...spec });
      return text.slice(text.lastIndexOf(" order by "));
    };
    const byTotal = { column: "total", direction: "desc" } as const;
    const plain = order({ sort: [byTotal] });
    expect(
      order({ sort: [{ column: "nothing", direction: "asc" }, byTotal] }),
    ).toBe(plain);
    expect(
      order({
        groupBy: [{ column: "failed", direction: "desc" }],
        sort: [byTotal],
      }),
    ).toBe(plain);
    // A formula that has a value orders as before.
    const shouted = order({
      sort: [{ column: "shout", direction: "asc" }, byTotal],
    });
    expect(shouted).toContain('q."shout"');
    expect(shouted.endsWith(plain.slice(" order by ".length))).toBe(true);
  });

  it("orders once by a field its sorts or its groups name twice", () => {
    // A second level by the same field orders nothing more, and SQL
    // Server refuses a statement whose order names a term twice.
    const order = (spec: Pick<ReadSpec, "sort" | "groupBy">) => {
      const { text } = buildReadRows(catalogFor(), { limit: 1, ...spec });
      return text.slice(text.lastIndexOf(" order by "));
    };
    expect(
      order({
        sort: [
          { column: "total", direction: "desc" },
          { column: "title", direction: "asc" },
          { column: "total", direction: "asc" },
        ],
      }),
    ).toBe(
      order({
        sort: [
          { column: "total", direction: "desc" },
          { column: "title", direction: "asc" },
        ],
      }),
    );
    // The first level that names the field decides its direction, a group
    // before a sort.
    expect(
      order({
        groupBy: [
          { column: "status", direction: "asc" },
          { column: "status", direction: "desc" },
        ],
        sort: [
          { column: "status", direction: "desc" },
          { column: "total", direction: "asc" },
        ],
      }),
    ).toBe(
      order({
        groupBy: [{ column: "status", direction: "asc" }],
        sort: [{ column: "total", direction: "asc" }],
      }),
    );
    // Two fields still make two terms.
    expect(
      order({
        sort: [
          { column: "total", direction: "desc" },
          { column: "title", direction: "asc" },
        ],
      }),
    ).toMatch(/^ order by q\."total" desc nulls last, lower\(.*"title".* asc/);
  });

  it("puts the rows a sort leaves together last made first, when asked", () => {
    const spec = {
      limit: 1,
      sort: [{ column: "total", direction: "desc" as const }],
    };
    // The order people gave the rows, then the order they came in, both
    // turned round: the first row read is the last of the sort.
    expect(
      buildReadRows(catalogFor(), { ...spec, newestFirst: true }).text,
    ).toMatch(
      /order by q\."total" desc nulls last, q\."tableurdb_order_0" desc, q\."tableurdb_seq" desc$/,
    );
    // A client's rows come in the order of their key: the greatest first.
    const table = {
      ...clients,
      storage: "external" as const,
      external: {
        sourceId: "s",
        dialect: "sqlserver" as const,
        schema: "dbo",
        name: "clients",
        key: ["client_no"],
      },
      columns: clients.columns.map((column) => ({
        ...column,
        physical: { name: column.name, type: "nvarchar(200)", zone: "UTC" },
      })),
    };
    const read = (newestFirst: boolean) =>
      buildReadRows(
        { ...catalogFor(), table, tables: new Map([[table.id, table]]) },
        { limit: 1, newestFirst },
      ).text;
    expect(read(false)).toMatch(/order by q\."tableurdb_order_0" asc /);
    expect(read(true)).toMatch(/order by q\."tableurdb_order_0" desc /);
  });

  it("hides an unreadable link target and degrades a broken formula", () => {
    const sql = buildReadRows(catalogFor(false), { limit: 10 });
    expect(sql.text).not.toContain("t_secret");
    expect(sql.text).toContain(`'[]'::jsonb as "codes"`);
    expect(sql.text).toContain(`null::text as "broken"`);
    const broken = sql.columns.find((column) => column.name === "broken");
    expect(broken?.error).toMatch(/Unknown column/);
    const readable = buildReadRows(catalogFor(true), { limit: 10 });
    expect(readable.text).toContain(`"j_codes"`);
  });

  it("rejects bad bounds, unknown columns, and operators that do not fit", () => {
    expect(() => buildReadRows(catalogFor(), { limit: 1001 })).toThrow(
      "Invalid limit",
    );
    expect(() => buildReadRows(catalogFor(), { limit: 1, offset: -1 })).toThrow(
      "Invalid offset",
    );
    expect(() =>
      buildReadRows(catalogFor(), {
        limit: 1,
        sort: [{ column: "nope", direction: "asc" }],
      }),
    ).toThrow("Unknown column: nope");
    expect(() =>
      buildReadRows(catalogFor(), {
        limit: 1,
        filter: {
          conjunction: "and",
          conditions: [{ column: "price", op: "contains", value: "1" }],
        },
      }),
    ).toThrow("Invalid filter");
  });

  it("reads 1 to 1000 whole rows a page, from an offset up to its ceiling", () => {
    const read = (spec: { limit: number; offset?: number }) => () =>
      buildReadRows(catalogFor(), spec);
    for (const limit of [0, -1, 1.5, Number.NaN, MAX_READ_LIMIT + 1]) {
      expect(read({ limit }), String(limit)).toThrow(
        expect.objectContaining({ code: "invalid_limit" }),
      );
    }
    const offsetCeiling = ceilingOf("read.offset");
    for (const offset of [-1, 0.5, Number.NaN, offsetCeiling + 1]) {
      expect(read({ limit: 1, offset }), String(offset)).toThrow(
        expect.objectContaining({ code: "invalid_offset" }),
      );
    }
    // Just inside each bound, the page is read and its bounds bound.
    for (const [limit, offset] of [
      [1, 0],
      [MAX_READ_LIMIT, offsetCeiling],
    ] as const) {
      expect(read({ limit, offset })().values.slice(-2)).toEqual([
        limit,
        offset,
      ]);
    }
  });

  it("names 1 to 1000 rows to read, and up to 1000 to leave out", () => {
    const ids = (count: number) =>
      Array.from(
        { length: count },
        (_, index) =>
          `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      );
    const read = (spec: { rowIds?: string[]; excludeRowIds?: string[] }) =>
      buildReadRows(catalogFor(), { limit: 10, ...spec });
    const refused: Array<[string, Parameters<typeof read>[0]]> = [
      ["no row", { rowIds: [] }],
      ["too many rows", { rowIds: ids(MAX_READ_LIMIT + 1) }],
      ["too many left out", { excludeRowIds: ids(MAX_READ_LIMIT + 1) }],
    ];
    for (const [label, spec] of refused) {
      expect(() => read(spec), label).toThrow(
        expect.objectContaining({ code: "invalid_limit" }),
      );
    }
    // The list travels as one bound value, whole.
    const list = JSON.stringify(ids(MAX_READ_LIMIT));
    const wanted = read({ rowIds: ids(MAX_READ_LIMIT) });
    expect(wanted.values).toContain(list);
    expect(wanted.text).toContain(`q."id" = any(`);
    const left = read({ excludeRowIds: ids(MAX_READ_LIMIT) });
    expect(left.values).toContain(list);
    expect(left.text).toContain(`not (q."id" = any(`);
  });

  it("leaves out only the ids that name a row, and nothing for none", () => {
    const kept = "00000000-0000-4000-8000-000000000001";
    const left = buildReadRows(catalogFor(), {
      limit: 10,
      excludeRowIds: ["1'); drop table t; --", kept],
    });
    expect(left.values).toContain(JSON.stringify([kept]));
    expect(JSON.stringify(left.values)).not.toContain("drop table");
    const none = buildReadRows(catalogFor(), {
      limit: 10,
      excludeRowIds: ["not an id"],
    });
    expect(none.text).not.toContain("not (");
  });

  it("refuses, by its code, a field asked for that the table does not have", () => {
    expect(() =>
      buildReadRows(catalogFor(), { limit: 10, fields: ["status", "nope"] }),
    ).toThrow(expect.objectContaining({ code: "unknown_column" }));
  });
});

describe("the rows a page links to, computed once", () => {
  // A formula of the linked table: its literal is bound once each time
  // it is compiled, which says how many times the statement computes it.
  const tag: EngineColumn = {
    id: "c3",
    name: "tag",
    label: "Tag",
    fieldType: "formula",
    config: {
      expr: parseFormula('{City} & "-x"', [{ name: "city", label: "City" }]),
    },
  };
  const lookup = (name: string, label: string): EngineColumn => ({
    id: `l_${name}`,
    name,
    label,
    fieldType: "lookup",
    config: { relation: "client", target: "tag" },
  });
  const formula = (name: string, label: string, source: string) => ({
    id: `f_${name}`,
    name,
    label,
    fieldType: "formula" as const,
    config: {
      expr: parseFormula(source, [
        { name: "client_tag", label: "Client tag" },
        { name: name, label },
      ]),
    },
  });
  const pageOf = (columns: EngineColumn[]) => {
    const base = catalogFor();
    return {
      ...base,
      table: { ...orders, columns: [...orders.columns, ...columns] },
      tables: new Map([
        ...base.tables,
        [CLIENTS_ID, { ...clients, columns: [...clients.columns, tag] }],
      ]),
    };
  };
  const bound = (values: readonly unknown[]) =>
    values.filter((value) => value === "-x").length;

  it("keeps the first rows of each group, numbered before the page is cut", () => {
    const statement = buildReadRows(catalogFor(), {
      limit: 20,
      fields: ["status"],
      groupBy: [{ column: "status", direction: "asc" }],
      sort: [{ column: "price", direction: "desc" }],
      firstOfGroups: 3,
      filter: {
        conjunction: "and",
        conditions: [{ column: "price", op: "gt", value: 10 }],
      },
    });
    // The rows' ids alone are found among all of them; the fields nothing
    // chooses by are read on the page's.
    const [, first = "", then = ""] =
      /^with "tableurdb_page" as materialized \((.*?)\) select (.*)$/.exec(
        statement.text,
      ) ?? [];
    expect(first).toMatch(
      /^select q\."id" from \(select w\.\* from \(select q\.\*, row_number\(\) over \(partition by .* order by q\."price" desc nulls last, .*\) as "tableurdb_nth" from \(select .*\) q where .*q\."price" > .*\) w where w\."tableurdb_nth" <= 3\) q order by .* limit \$\d+/,
    );
    expect(first).not.toContain(`r."qty"`);
    expect(then).not.toContain("row_number");
    expect(statement.text.match(/q\."price" > /g)).toHaveLength(1);
    // Its count is of the rows kept.
    expect(
      buildCountRows(catalogFor(), {
        groupBy: [{ column: "status", direction: "asc" }],
        firstOfGroups: 3,
      }).text,
    ).toMatch(/count\(\*\).* from \(select w\.\* from .*<= 3\) q$/);
  });

  it("refuses the first rows of no group, or none of each", () => {
    const groupBy = [{ column: "status", direction: "asc" as const }];
    const read = (spec: Partial<ReadSpec>) => () =>
      buildReadRows(catalogFor(), { limit: 20, ...spec });
    expect(read({ firstOfGroups: 3 })).toThrow(new AppError("invalid_group"));
    for (const firstOfGroups of [0, 1.5, MAX_READ_LIMIT + 1]) {
      expect(read({ groupBy, firstOfGroups })).toThrow(
        new AppError("invalid_limit"),
      );
    }
  });

  it("computes a linked row's formula once for the page, for every field that reads it", () => {
    const statement = buildReadRows(
      pageOf([
        lookup("client_tag", "Client tag"),
        lookup("client_tag_again", "Client tag again"),
        {
          id: "r_tags",
          name: "tags_seen",
          label: "Tags seen",
          fieldType: "rollup",
          config: { relation: "client", target: "tag", fn: "count_unique" },
        },
        formula("shout", "Shout", "ARRAY_JOIN({Client tag})"),
      ]),
      { limit: 20 },
    );
    expect(statement.text).toMatch(/^with "tableurdb_page" as materialized \(/);
    expect(statement.text).toMatch(
      /"tableurdb_linked_0" as materialized \(select (t\d+)\."id", \1\."tableurdb_seq", .* from "t_clients" \1 where \1\."id" in \(select (t\d+)\."id" from "t_orders" (t\d+), "t_clients" \2 where \2\."id" = \3\."client" and \3\."id" in \(select "id" from "tableurdb_page"\)\)\)/,
    );
    // Read beside the formula that reads the first, in their layer.
    const again =
      /"tableurdb_own_0"\."(tableurdb_own_v\d+)" as "client_tag_again"/.exec(
        statement.text,
      )?.[1];
    expect(statement.text).toMatch(
      new RegExp(
        `array\\(select (t\\d+)\\."tableurdb_linked_0_v0" from "tableurdb_linked_0" \\1 where \\1\\."id" = r\\."client" order by \\1\\."tableurdb_seq"\\) as "${String(again)}"`,
      ),
    );
    expect(statement.text).not.toMatch(/tableurdb_linked_1/);
    // Four fields read it: computed once.
    expect(bound(statement.values)).toBe(1);
    // A stored field of the same rows is read as before, by its index.
    expect(statement.text).toMatch(
      /array\(select (t\d+)\."city" from "t_clients" \1 where \1\."id" = r\."client"/,
    );
  });

  it("computes only what the page shows of the linked rows", () => {
    const other: EngineColumn = {
      id: "l_other",
      name: "client_other",
      label: "Client other",
      fieldType: "lookup",
      config: { relation: "client", target: "other" },
    };
    const catalog = pageOf([lookup("client_tag", "Client tag"), other]);
    const clientsWithOther = catalog.tables.get(CLIENTS_ID);
    if (!clientsWithOther) throw new Error("no clients");
    catalog.tables.set(CLIENTS_ID, {
      ...clientsWithOther,
      columns: [
        ...clientsWithOther.columns,
        {
          id: "c4",
          name: "other",
          label: "Other",
          fieldType: "formula",
          config: {
            expr: parseFormula('{City} & "-y"', [
              { name: "city", label: "City" },
            ]),
          },
        },
      ],
    });
    const both = buildReadRows(catalog, { limit: 20 });
    expect(both.values).toContain("-y");
    expect(bound(both.values)).toBe(1);
    const one = buildReadRows(catalog, { limit: 20, fields: ["client_tag"] });
    expect(one.values).not.toContain("-y");
    expect(bound(one.values)).toBe(1);
    expect(one.text).not.toMatch(/tableurdb_linked_0_v1/);
  });

  it("reads rows linked through a junction once, and only the links the page shows", () => {
    const base = pageOf([
      lookup("client_tag", "Client tag"),
      {
        id: "l_marks",
        name: "code_marks",
        label: "Code marks",
        fieldType: "lookup",
        config: { relation: "codes", target: "mark" },
      },
    ]);
    const secret = base.tables.get(SECRET_ID);
    if (!secret) throw new Error("no secret");
    base.tables.set(SECRET_ID, {
      ...secret,
      columns: [
        ...secret.columns,
        {
          id: "s2",
          name: "mark",
          label: "Mark",
          fieldType: "formula",
          config: {
            expr: parseFormula('{Code} & "-z"', [
              { name: "code", label: "Code" },
            ]),
          },
        },
      ],
    });
    const catalog = { ...base, readable: () => true };
    const both = buildReadRows(catalog, { limit: 20 });
    expect(both.text).toMatch(
      /"tableurdb_linked_1" as materialized \(select (t\d+)\."id", \1\."tableurdb_seq", .* from "t_secret" \1 where \1\."id" in \(select (t\d+)\."id" from "t_orders" (t\d+), "j_codes" \2j join "t_secret" \2 on \2\."id" = \2j\."right_id" where \2j\."left_id" = \3\."id" and \3\."id" in \(select "id" from "tableurdb_page"\)\)\)/,
    );
    expect(both.text).toMatch(
      /array\(select (t\d+)\."tableurdb_linked_1_v0" from "j_codes" \1j join "tableurdb_linked_1" \1 on \1\."id" = \1j\."right_id" where \1j\."left_id" = r\."id" order by \1\."tableurdb_seq"\)/,
    );
    const one = buildReadRows(catalog, { limit: 20, fields: ["client_tag"] });
    expect(
      one.text.match(/"tableurdb_linked_\d+" as materialized/g),
    ).toHaveLength(1);
    expect(one.values).not.toContain("-z");
  });

  it("keeps the linked rows a lookup's own condition keeps", () => {
    const kept: EngineColumn = {
      ...lookup("client_kept", "Client kept"),
      config: {
        relation: "client",
        target: "tag",
        filter: {
          conjunction: "and",
          conditions: [{ column: "city", op: "is", value: "Lyon" }],
        },
      },
    };
    const catalog = pageOf([lookup("client_tag", "Client tag"), kept]);
    const both = buildReadRows(catalog, { limit: 20 });
    expect(both.text).toMatch(/\) is true as "tableurdb_linked_0_k0"/);
    expect(both.text).toMatch(
      /array\(select (t\d+)\."tableurdb_linked_0_v0" from "tableurdb_linked_0" \1 where \1\."id" = r\."client" and \1\."tableurdb_linked_0_k0" order by/,
    );
    expect(both.values).toContain("Lyon");
    // The same value, for both: computed once.
    expect(bound(both.values)).toBe(1);
    const one = buildReadRows(catalog, { limit: 20, fields: ["client_tag"] });
    expect(one.text).not.toMatch(/tableurdb_linked_0_k0/);
    expect(one.values).not.toContain("Lyon");
  });

  it("finds the page by its fields as they read themselves, then reads the page's from the linked rows", () => {
    const statement = buildReadRows(
      pageOf([lookup("client_tag", "Client tag")]),
      {
        limit: 20,
        filter: {
          conjunction: "and",
          conditions: [{ column: "client_tag", op: "is_not_empty" }],
        },
        sort: [{ column: "client_tag", direction: "asc" }],
      },
    );
    const page = statement.text.slice(
      0,
      statement.text.indexOf('"tableurdb_linked_0" as'),
    );
    expect(page).toMatch(
      /^with "tableurdb_page" as materialized \(select q\."id" from \(select /,
    );
    expect(page).not.toMatch(/tableurdb_linked/);
    expect(page).toMatch(
      /from "t_clients" (t\d+) where \1\."id" = r\."client"/,
    );
    expect(statement.text.slice(page.length)).toMatch(
      /from "tableurdb_linked_0" (t\d+) where \1\."id" = r\."client"/,
    );
    // Once to find the page, once for the page.
    expect(bound(statement.values)).toBe(2);
  });

  it("reads the page as before where none of its fields read a linked row", () => {
    // Filtered by a field it does not show: the filter reads it itself.
    const filtered = buildReadRows(
      pageOf([lookup("client_tag", "Client tag")]),
      {
        limit: 20,
        fields: ["title"],
        filter: {
          conjunction: "and",
          conditions: [{ column: "client_tag", op: "is_not_empty" }],
        },
      },
    );
    expect(filtered.text).not.toMatch(/tableurdb_linked|tableurdb_page/);
    expect(filtered.text).toMatch(
      /from "t_clients" (t\d+) where \1\."id" = r\."client"/,
    );
    // A stored field read through the link, a count, a link from the
    // other side: nothing to share, and an index to find it.
    const plain = buildReadRows(catalogFor(), { limit: 20 });
    expect(plain.text).not.toMatch(/tableurdb_linked|tableurdb_page/);
    const counted = buildCountRows(
      pageOf([lookup("client_tag", "Client tag")]),
      {
        filter: {
          conjunction: "and",
          conditions: [{ column: "client_tag", op: "is_not_empty" }],
        },
      },
    );
    expect(counted.text).not.toMatch(/tableurdb_linked|tableurdb_page/);
    const back: EngineTable = {
      ...clients,
      columns: [
        ...clients.columns,
        {
          id: "c9",
          name: "orders",
          label: "Orders",
          fieldType: "relation_one_to_many",
          config: {},
          relation: {
            kind: "one_to_many",
            direction: "inverse",
            targetTableId: orders.id,
            fkColumn: "client",
          },
        },
        {
          id: "c10",
          name: "totals",
          label: "Totals",
          fieldType: "lookup",
          config: { relation: "orders", target: "total" },
        },
      ],
    };
    const inverse = buildReadRows(
      { ...catalogFor(), table: back, tables: new Map([[orders.id, orders]]) },
      { limit: 20 },
    );
    expect(inverse.text).not.toMatch(/tableurdb_linked|tableurdb_page/);
  });

  it("compiles again the linked value of a field that failed after it", () => {
    // `bad` reads the lookup, then itself: it fails, and gives back what
    // it bound. The lookup after it compiles the value again.
    const statement = buildReadRows(
      pageOf([
        formula("bad", "Bad", "ARRAY_JOIN({Client tag}) & {Bad}"),
        lookup("client_tag", "Client tag"),
      ]),
      { limit: 20 },
    );
    expect(
      statement.columns.find((column) => column.name === "bad")?.cause?.code,
    ).toBe("circular_formula");
    expect(bound(statement.values)).toBe(1);
    expect(statement.text).toMatch(/"tableurdb_linked_0_v0"/);
  });
});

describe("a row's own computed fields, computed once", () => {
  const refs = [
    { name: "price", label: "Price" },
    { name: "status", label: "Status" },
    { name: "total", label: "Total" },
    { name: "client_city", label: "Client city" },
    { name: "double", label: "Double" },
    { name: "again", label: "Again" },
    { name: "label", label: "Label" },
    { name: "risky", label: "Risky" },
    { name: "one", label: "One" },
    { name: "other", label: "Other" },
  ];
  const formula = (name: string, source: string): EngineColumn => ({
    id: `f_${name}`,
    name,
    label: refs.find((ref) => ref.name === name)?.label ?? name,
    fieldType: "formula",
    config: { expr: parseFormula(source, refs) },
  });
  // `total` (a formula) and `client_city` (a lookup) are the orders'.
  const chain = [
    formula("double", "{Total} * 2"),
    formula("again", "{Total} + {Double}"),
    // Its literal is bound once each time it is compiled.
    formula("label", '{Again} & "-own"'),
    formula("twice", "{Label} & {Label}"),
    formula("city", "UPPER(ARRAY_JOIN({Client city}))"),
  ];
  const catalogOf = (columns: EngineColumn[], access?: EngineAccess) => ({
    ...catalogFor(),
    table: { ...orders, columns: [...orders.columns, ...columns] },
    ...(access ? { access } : {}),
  });
  const TOTAL = 'r."price" * r."qty"';
  const times = (text: string, part: string) => text.split(part).length - 1;
  const bound = (values: readonly unknown[]) =>
    values.filter((value) => value === "-own").length;
  /** What the lateral subquery of a layer computes. */
  const layerOf = (text: string, layer: number) => {
    const end = text.indexOf(`offset 0) "tableurdb_own_${String(layer)}"`);
    return end < 0
      ? ""
      : text.slice(text.lastIndexOf("cross join lateral (select ", end), end);
  };

  it("computes each field once a row, in the layer after those it reads", () => {
    const statement = buildReadRows(catalogOf(chain), { limit: 20 });
    expect(statement.columns.filter((column) => column.error)).toEqual([
      expect.objectContaining({ name: "broken" }),
    ]);
    // Inline, `twice` wrote `label` out twice, and each `total` thrice.
    expect(bound(statement.values)).toBe(1);
    expect(times(statement.text, TOTAL)).toBe(1);
    // The page's rows are found first, then their layers computed.
    expect(statement.text).toMatch(/^with "tableurdb_page" as materialized \(/);
    expect(statement.text).toContain(
      'from (select r.* from "t_orders" r where r."id" in (select "id" from "tableurdb_page") offset 0) r cross join lateral (select ',
    );
    for (const layer of [0, 1, 2, 3, 4]) {
      expect(statement.text).toContain(
        `offset 0) "tableurdb_own_${String(layer)}"`,
      );
    }
    expect(statement.text).not.toContain('"tableurdb_own_5"');
    // A field reads the one it names from that one's layer.
    expect(layerOf(statement.text, 0)).toContain(TOTAL);
    expect(layerOf(statement.text, 1)).toMatch(
      /"tableurdb_own_0"\."tableurdb_own_v\d+"/,
    );
    expect(layerOf(statement.text, 1)).not.toContain(TOTAL);
    expect(layerOf(statement.text, 4)).toMatch(
      /^cross join lateral \(select concat\("tableurdb_own_3"\."tableurdb_own_v(\d+)", "tableurdb_own_3"\."tableurdb_own_v\1"\) as "tableurdb_own_v\d+" $/,
    );
    expect(statement.text).toMatch(
      /"tableurdb_own_4"\."tableurdb_own_v\d+" as "twice"/,
    );
    // The fields the page shows only: none of the layers it does not read.
    const one = buildReadRows(catalogOf(chain), {
      limit: 20,
      fields: ["title", "double"],
    });
    expect(bound(one.values)).toBe(0);
    expect(one.text).not.toContain('"tableurdb_own_2"');
    expect(one.text).toMatch(
      /"tableurdb_own_1"\."tableurdb_own_v\d+" as "double"/,
    );
  });

  it("reads a page whose formulas read no computed field as one statement", () => {
    const statement = buildReadRows(
      catalogOf([formula("double", "{Price} * 2")]),
      { limit: 20 },
    );
    expect(statement.text).not.toContain("tableurdb_own");
    expect(statement.text).not.toContain('"tableurdb_page"');
    // Read once, by the one field that reads it: shared by nothing.
    const alone = buildReadRows(catalogOf([formula("double", "{Total} * 2")]), {
      limit: 20,
      fields: ["double"],
    });
    expect(alone.text).toContain("tableurdb_own");
    // `total` shown and filtered: read once by each, by nothing else.
    const filter = {
      conjunction: "and" as const,
      conditions: [{ column: "total", op: "gt" as const, value: 1 }],
    };
    for (const fields of [
      ["title", "price"],
      ["title", "total"],
    ]) {
      const none = buildReadRows(catalogOf(chain), {
        limit: 20,
        fields,
        filter,
      });
      expect(none.text).not.toContain("tableurdb_own");
      expect(none.text).not.toContain('"tableurdb_page"');
    }
  });

  it("finds a page sorted or filtered by such a field on its layers too", () => {
    const statement = buildReadRows(catalogOf(chain), {
      limit: 20,
      fields: ["title"],
      sort: [{ column: "twice", direction: "desc" }],
      filter: {
        conjunction: "and",
        conditions: [{ column: "double", op: "gt", value: 1 }],
      },
    });
    const page = statement.text.slice(0, statement.text.indexOf(") select "));
    expect(page).toMatch(
      /^with "tableurdb_page" as materialized \(select q\."id" from \(select /,
    );
    expect(page).toContain(' from "t_orders" r cross join lateral (select ');
    expect(page).toMatch(
      / q where \(\(q\."double" > \$\d+::numeric\)\) order by /,
    );
    expect(times(page, TOTAL)).toBe(1);
    // The page's own rows are put in that order again: once more for them.
    expect(times(statement.text, TOTAL)).toBe(2);
    expect(bound(statement.values)).toBe(2);
  });

  it("keeps a field the reader may not see empty, and one shown on some rows empty on the others", () => {
    const access: EngineAccess = {
      hidden: (_table, column) => column === "total",
      readOnly: () => false,
      rowFilter: () => undefined,
    };
    const hidden = buildReadRows(catalogOf(chain, access), { limit: 20 });
    expect(hidden.text).not.toContain(TOTAL);
    expect(hidden.text).toMatch(
      /\(null::numeric \* \$\d+::numeric\) as "tableurdb_own_v\d+"/,
    );
    const shownOn = buildReadRows(
      catalogOf(chain, {
        hidden: () => false,
        readOnly: () => false,
        rowFilter: () => undefined,
        shownOn: (_table, column) =>
          column === "total"
            ? {
                conjunction: "and",
                conditions: [{ column: "status", op: "is", value: "Open" }],
              }
            : undefined,
      }),
      { limit: 20 },
    );
    expect(times(shownOn.text, TOTAL)).toBe(1);
    // Each read of it says where it is shown, as the field itself does.
    const shownRead =
      /\(case when r\."id" in \(select q\."id" from .+? then "tableurdb_own_0"\."tableurdb_own_v\d+" else null::numeric end\)/;
    expect(shownOn.text).toMatch(new RegExp(`${shownRead.source} as "total"`));
    expect(layerOf(shownOn.text, 1)).toMatch(shownRead);
    expect(layerOf(shownOn.text, 2)).toMatch(shownRead);
  });

  it("computes an error once, and passes it on to the fields that read it", () => {
    const statement = buildReadRows(
      catalogOf([
        formula("risky", 'IF({Total} < 0, ERROR("negative"), {Total})'),
        formula("one", "{Risky} + 1"),
        formula("other", "{Risky} + {One}"),
      ]),
      { limit: 20 },
    );
    expect(statement.values.filter((value) => value === "negative")).toEqual([
      "negative",
    ]);
    expect(times(statement.text, TOTAL)).toBe(1);
    // The error is a value of its own layer; each field's value is blank
    // where its error is not.
    expect(layerOf(statement.text, 1)).toMatch(
      /then coalesce\(\$\d+::text, ''\) else null::text end\) as "tableurdb_own_e\d+"/,
    );
    expect(layerOf(statement.text, 3)).toMatch(
      /^cross join lateral \(select coalesce\("tableurdb_own_1"\."tableurdb_own_e\d+", "tableurdb_own_2"\."tableurdb_own_e\d+"\) as "tableurdb_own_e\d+", /,
    );
    expect(statement.text).toMatch(
      /\(case when "tableurdb_own_\d+"\."tableurdb_own_e\d+" is null then "tableurdb_own_\d+"\."tableurdb_own_v\d+" end\) as "other"/,
    );
  });

  it("counts, groups and totals what a row's fields share, once a row", () => {
    const catalog = catalogOf(chain);
    const twice = {
      conjunction: "and" as const,
      conditions: [{ column: "twice", op: "is" as const, value: "x" }],
    };
    const statements = [
      buildCountRows(catalog, { filter: twice }),
      buildGroupCounts(catalog, {
        groupBy: [{ column: "again", direction: "asc" }],
      }),
      buildAggregates(catalog, { filter: twice }, [
        { column: "again", fn: "sum" },
      ]),
    ];
    for (const statement of statements) {
      expect(statement?.text).toContain('from "t_orders" r cross join lateral');
      expect(times(statement?.text ?? "", TOTAL)).toBe(1);
    }
    expect(bound(statements[0]?.values ?? [])).toBe(1);
    // What reads one field alone shares nothing: it reads as before.
    const plain = buildCountRows(catalog, {
      filter: {
        conjunction: "and",
        conditions: [{ column: "total", op: "gt", value: 1 }],
      },
    });
    expect(plain.text).not.toContain("tableurdb_own");
    expect(times(plain.text, TOTAL)).toBe(1);
  });

  it("computes another row of the same table, a child, on its own", () => {
    const catalog = catalogOf([
      ...chain,
      {
        id: "o_children",
        name: "children",
        label: "Children",
        fieldType: "relation_one_to_many",
        config: {},
        relation: {
          kind: "one_to_many",
          direction: "inverse",
          targetTableId: orders.id,
          fkColumn: "parent",
        },
      },
      {
        id: "o_children_double",
        name: "children_double",
        label: "Children double",
        fieldType: "rollup",
        config: { relation: "children", target: "double", fn: "sum" },
      },
    ]);
    const statement = buildReadRows(
      {
        ...catalog,
        tables: new Map([...catalog.tables, [orders.id, catalog.table]]),
      },
      { limit: 20, fields: ["double", "children_double"] },
    );
    // Each child's total, from the child's own columns.
    expect(layerOf(statement.text, 0)).toMatch(
      /\(select coalesce\(sum\(.*\((t\d+)\."price" \* \1\."qty"\).* from "t_orders" \1 where \1\."parent" = r\."id"\)/,
    );
    expect(times(statement.text, TOTAL)).toBe(1);
  });

  it("reads a field that fails as before, and the others on their layers", () => {
    const statement = buildReadRows(
      catalogOf([
        ...chain,
        formula("one", "{Other} + 1"),
        formula("other", "{One} + 1"),
      ]),
      { limit: 20 },
    );
    const failed = statement.columns
      .filter((column) => column.cause)
      .map((column) => [column.name, column.cause?.code]);
    expect(failed).toEqual(
      expect.arrayContaining([
        ["one", "circular_formula"],
        ["other", "circular_formula"],
      ]),
    );
    expect(statement.text).toMatch(/null::text as "one"/);
    expect(times(statement.text, TOTAL)).toBe(1);
  });

  it("leaves a client's table as it reads, on every engine", () => {
    for (const dialect of ["postgres", "sqlserver"] as const) {
      const table: EngineTable = {
        ...orders,
        storage: "external",
        external: {
          sourceId: "s",
          dialect,
          schema: "dbo",
          name: "orders",
          key: ["id"],
        },
        columns: [
          ...orders.columns
            .filter((column) => ["title", "price", "qty"].includes(column.name))
            .map((column) => ({
              ...column,
              physical: { name: column.name, type: "integer", zone: "UTC" },
            })),
          formula("total", "{Price} * 3"),
          ...chain.slice(0, 2),
        ],
      };
      const catalog = {
        ...catalogFor(),
        table,
        tables: new Map([[table.id, table]]),
      };
      const statement = buildReadRows(catalog, { limit: 20 });
      expect(statement.columns.filter((column) => column.error)).toEqual([]);
      expect(statement.text).not.toContain("tableurdb_own");
      const count = buildCountRows(catalog, {
        filter: {
          conjunction: "and",
          conditions: [{ column: "again", op: "gt", value: 1 }],
        },
      });
      expect(count.text).not.toContain("tableurdb_own");
    }
  });
});

describe("formula errors (ADR 0036)", () => {
  const refs = [
    { name: "price", label: "Price" },
    { name: "checked", label: "Checked" },
  ];
  const formula = (name: string, source: string) => ({
    id: name,
    name,
    label: name === "checked" ? "Checked" : name,
    fieldType: "formula" as const,
    config: { expr: parseFormula(source, refs) },
  });
  const read = (...columns: ReturnType<typeof formula>[]) =>
    buildReadRows(
      {
        ...catalogFor(),
        table: { ...orders, columns: [...orders.columns, ...columns] },
      },
      { limit: 5 },
    );

  it("carries an error beside the value, through the fields that read it", () => {
    const sql = read(
      formula("checked", 'IF({Price} < 0, ERROR("négatif"), {Price})'),
      formula("doubled", "{Checked} * 2"),
      formula("caught", "IF(IS_ERROR({Checked}), 0, {Checked})"),
    );
    const errors = new Map(
      sql.columns.map((column) => [column.name, column.errorSql]),
    );
    // The message is bound, and reaches the fields that read the value.
    expect(sql.values).toContain("négatif");
    expect(errors.get("checked")).toMatch(/then coalesce\(\$\d+::text, ''\)/);
    expect(errors.get("doubled")).toMatch(/then coalesce\(\$\d+::text, ''\)/);
    expect(errors.get("caught")).toBeDefined();
    expect(sql.text).toMatch(/as "tableurdb_errors"/);
    expect(sql.text).toContain("jsonb_strip_nulls(jsonb_build_object(");
  });

  it("costs nothing where no error can arise", () => {
    const sql = read(
      formula("checked", "IS_ERROR(ERROR())"),
      formula("plain", "{Price} + 1"),
    );
    expect(sql.columns.every((column) => column.errorSql === undefined)).toBe(
      true,
    );
    // Neither field has an entry among a row's errors.
    expect(sql.text).not.toContain("'checked',");
    expect(sql.text).not.toContain("'plain',");
  });

  it("gives a formula's text a bound, and an error past it", () => {
    const sql = read(formula("label", 'CONCAT({Price}, " EUR")'));
    expect(sql.text).toContain(
      `case when char_length(q."label") <= ${String(MAX_COMPUTED_TEXT)}`,
    );
    expect(sql.text).toContain("'label',");
    expect(sql.text).toContain("Text too long");
    expect(readsComputedText(sql)).toBe(true);
  });

  it("writes an object wider than one call of the engine takes", () => {
    const many = Array.from({ length: 60 }, (_, index) =>
      formula(`f${String(index)}`, 'CONCAT({Price}, "x")'),
    );
    const sql = read(...many);
    const calls = sql.text.match(/jsonb_build_object\(/g) ?? [];
    expect(calls.length).toBeGreaterThan(1);
    expect(sql.text).toContain(") || jsonb_build_object(");
  });
});

/** The positions a statement's placeholders read, outside quoted text. */
function positionsRead(text: string): number[] {
  const bare = text.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, "");
  const found = [...bare.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
  return [...new Set(found)].sort((left, right) => left - right);
}

describe("a statement's parameters", () => {
  const withFormula = (source: string) => ({
    ...catalogFor(),
    table: {
      ...orders,
      columns: [
        ...orders.columns,
        {
          id: "f",
          name: "f",
          label: "f",
          fieldType: "formula" as const,
          config: {
            expr: parseFormula(source, [{ name: "price", label: "Price" }]),
          },
        },
      ],
    },
  });
  // Each compiles an argument, binds its literal, then keeps none of its
  // SQL: PostgreSQL cannot type a parameter nothing reads, and refuses the
  // whole statement.
  const sources = [
    "YEAR(1)",
    "T(1)",
    "BLANK() >= 1",
    'ARRAY_JOIN("x", "-")',
    "ABS(TODAY())",
    "1 + TODAY()",
  ];

  it.each(sources)(
    "binds nothing the statement does not read: %s",
    (source) => {
      const catalog = withFormula(source);
      const statements = [
        buildReadRows(catalog, { limit: 5 }),
        buildReadRows(catalog, { limit: 5, fields: ["price"] }),
        buildCountRows(catalog, {}),
        buildAggregates(catalog, {}, [{ column: "price", fn: "sum" }]),
      ];
      for (const statement of statements) {
        expect(positionsRead(statement.text)).toEqual(
          statement.values.map((_, index) => index + 1),
        );
      }
    },
  );

  it("keeps each value under the placeholder that reads it", () => {
    const catalog = withFormula('IF(YEAR(1) = 2, "kept", "other")');
    const statement = buildReadRows(catalog, { limit: 7, offset: 3 });
    expect(statement.values).toContain("kept");
    expect(statement.values).toContain("other");
    const at = (value: unknown) =>
      `$${String(statement.values.indexOf(value) + 1)}`;
    expect(positionsRead(statement.text)).toEqual(
      statement.values.map((_, index) => index + 1),
    );
    expect(statement.text).toContain(at("kept"));
    expect(statement.text).toContain(`limit ${at(7)} offset ${at(3)}`);
  });
});

describe("a value that holds nothing", () => {
  const withColumns = (
    ...columns: Array<(typeof orders.columns)[number]>
  ): typeof orders => ({ ...orders, columns: [...orders.columns, ...columns] });

  it("counts a zero and a false among a rollup's values", () => {
    // The clients gain a number and a checkbox for the rollups to count.
    const scored = {
      ...clients,
      columns: [
        ...clients.columns,
        {
          id: "c3",
          name: "score",
          label: "Score",
          fieldType: "number" as const,
          config: {},
        },
        {
          id: "c4",
          name: "vip",
          label: "Vip",
          fieldType: "boolean" as const,
          config: {},
        },
      ],
    };
    const rollup = (name: string, target: string) => ({
      id: name,
      name,
      label: name,
      fieldType: "rollup" as const,
      config: { relation: "client", target, fn: "counta" as const },
    });
    const base = catalogFor();
    const statement = buildReadRows(
      {
        ...base,
        table: withColumns(
          rollup("scores", "score"),
          rollup("vips", "vip"),
          rollup("cities", "city"),
        ),
        tables: new Map([...base.tables, [scored.id, scored]]),
      },
      { limit: 1, fields: ["scores", "vips", "cities"] },
    );
    const counted = (name: string) =>
      statement.columns.find((column) => column.name === name)?.sql ?? "";
    // A value is counted for being there, not for being true.
    expect(counted("scores")).toMatch(/\."score" is not null\)/);
    expect(counted("scores")).not.toContain("<> 0");
    expect(counted("vips")).toMatch(/\."vip" is not null\)/);
    // An empty text is still no value.
    expect(counted("cities")).toMatch(/\."city" <> ''/);
  });

  it("makes one group and one place in a sort of the empty and the never filled", () => {
    const catalog = catalogFor();
    const byTitle = buildReadRows(catalog, {
      limit: 5,
      sort: [{ column: "title", direction: "asc" }],
    });
    expect(byTitle.text).toContain(`nullif(q."title", '')`);
    const byTags = buildReadRows(catalog, {
      limit: 5,
      sort: [{ column: "tags", direction: "asc" }],
    });
    // A list with an order of its own already reads both as no position.
    expect(byTags.text).toContain(`"tags"[1]`);
    const groups = (column: string) =>
      buildGroupCounts(catalog, {
        groupBy: [{ column, direction: "asc" }],
      })?.text ?? "";
    expect(groups("title")).toContain(
      `case when (coalesce(q."title", '') = '') then null else q."title" end`,
    );
    expect(groups("tags")).toContain(
      `case when (coalesce(cardinality(q."tags"), 0) = 0) then null else q."tags" end`,
    );
    // A number and a choice have one way to be empty.
    expect(groups("price")).not.toContain("then null else");
    expect(groups("status")).not.toContain("then null else");
  });

  it("is what a formula in error reads as, whatever else it wrote", () => {
    const refs = [{ name: "price", label: "Price" }];
    const formula = (name: string, source: string) => ({
      id: name,
      name,
      label: name,
      fieldType: "formula" as const,
      config: { expr: parseFormula(source, refs) },
    });
    const statement = buildReadRows(
      {
        ...catalogFor(),
        table: withColumns(
          formula("tail", 'IF({Price} < 0, ERROR("neg"), "a") & "z"'),
          formula("plain", '{Price} & "z"'),
          formula("only", 'ERROR("always")'),
        ),
      },
      { limit: 5 },
    );
    const column = (name: string) =>
      statement.columns.find((item) => item.name === name);
    // The error was kept apart, and the rest of the text was the value.
    expect(column("tail")?.sql).toMatch(
      /^\(case when .+ is null then .+ end\)$/s,
    );
    expect(column("tail")?.sql).toContain(column("tail")?.errorSql ?? "none");
    // A formula that cannot be in error is written as it was.
    expect(column("plain")?.errorSql).toBeUndefined();
    expect(column("plain")?.sql).not.toMatch(/^\(case when .+ is null then/s);
    // A formula that is only an error is blank already.
    expect(column("only")?.errorSql).toBeDefined();
    expect(column("only")?.sql).not.toContain("case when");
  });
});

describe("a chain of formulas", () => {
  // Each reads the one before it; the first reads a cell.
  const chained = (length: number) => {
    const names = Array.from({ length }, (_, index) => `f${String(index + 1)}`);
    const refs = [
      { name: "price", label: "Price" },
      ...names.map((name) => ({ name, label: name })),
    ];
    return {
      ...catalogFor(),
      table: {
        ...orders,
        columns: [
          ...orders.columns,
          ...names.map((name, index) => ({
            id: name,
            name,
            label: name,
            fieldType: "formula" as const,
            config: {
              expr: parseFormula(
                index === 0 ? "{Price} + 1" : `{f${String(index)}} + 1`,
                refs,
              ),
            },
          })),
        ],
      },
    };
  };

  it("computes fifteen levels", () => {
    const catalog = chained(15);
    const last = buildReadRows(catalog, { limit: 1 }).columns.find(
      (column) => column.name === "f15",
    );
    expect(last?.error).toBeUndefined();
    expect(
      describeColumns(catalog).find((column) => column.name === "f15")?.cause,
    ).toBeUndefined();
  });

  it("says the sixteenth is too large, and reads the rest", () => {
    const catalog = chained(16);
    const statement = buildReadRows(catalog, { limit: 1 });
    const column = (name: string) =>
      statement.columns.find((item) => item.name === name);
    // It was blank, with nothing to say why.
    expect(column("f16")?.cause).toEqual({ code: "formula_too_large" });
    expect(column("f16")?.error).toBeDefined();
    expect(column("f15")?.error).toBeUndefined();
    expect(statement.text).toContain(`as "title"`);
    // What a save asks before it keeps a formula.
    expect(
      describeColumns(catalog).find((item) => item.name === "f16")?.cause,
    ).toEqual({ code: "formula_too_large" });
  });
});

describe("formulas a field cannot compute", () => {
  it("names the function whose arguments it refuses", () => {
    const refs = [{ name: "due", label: "Due" }];
    const sources = [
      'DATETIME_PARSE("01/02/2026", "DD/MM")',
      'DATETIME_PARSE("01/02/2026", "DD/MM/YYYY/DD")',
      'DATETIME_PARSE("2026-01-01 10", "YYYY-MM-DD HH")',
      'WORKDAY({Due}, 1, "2026-01-01, 01/05/2026")',
    ];
    const catalog = catalogFor();
    const table = {
      ...orders,
      columns: [
        ...orders.columns,
        ...sources.map((source, index) => ({
          id: `x${String(index)}`,
          name: `x${String(index)}`,
          label: `x${String(index)}`,
          fieldType: "formula" as const,
          config: { expr: parseFormula(source, refs) },
        })),
      ],
    };
    const sql = buildReadRows({ ...catalog, table }, { limit: 1 });
    for (const index of sources.keys()) {
      const column = sql.columns.find(
        (item) => item.name === `x${String(index)}`,
      );
      expect(column?.error, sources[index]).toMatch(/Invalid arguments/);
    }
  });

  it("reads JSON on PostgreSQL 16 and later only", () => {
    const json = {
      id: "j",
      name: "j",
      label: "j",
      fieldType: "formula" as const,
      config: { expr: parseFormula('JSON_EXTRACT("{}", "$.a")', []) },
    };
    const at = (serverVersion: number[]) =>
      buildReadRows(
        {
          ...catalogFor(),
          table: {
            ...orders,
            columns: [...orders.columns, json],
            serverVersion,
          },
        },
        { limit: 1 },
      ).columns.find((item) => item.name === "j");
    expect(at([15, 8])?.error).toMatch(/cannot compute/);
    expect(at([16, 0])?.error).toBeUndefined();
  });
});

describe("filters", () => {
  it("handles relative dates, sets, emptiness, and blank values", () => {
    const sql = buildReadRows(catalogFor(), {
      limit: 5,
      me: "11111111-1111-4111-8111-111111111111",
      filter: {
        conjunction: "and",
        conditions: [
          {
            column: "due",
            op: "is_within",
            value: { mode: "past_days", days: 7 },
          },
          { column: "tags", op: "has_any_of", value: ["vip"] },
          { column: "client", op: "contains", value: "acme" },
          { column: "title", op: "is_not_empty" },
          { column: "title", op: "contains", value: "" },
          {
            conjunction: "or",
            conditions: [
              { column: "client_city", op: "contains", value: "Paris" },
            ],
          },
        ],
      },
    });
    expect(sql.text).toMatch(/\(now\(\) at time zone \$\d+::text\)::date/);
    expect(sql.text).toContain(
      `coalesce(q."tags" && array(select jsonb_array_elements_text(`,
    );
    expect(sql.text).toContain(`from "t_clients"`);
    expect(sql.text).not.toContain(`e->>'label' ilike`);
    expect(sql.text).toContain(`(not (coalesce(q."title", '') = ''))`);
    expect(sql.values).toContain("%acme%");
    expect(sql.values).toContain(7);
    expect(sql.values).toContain('["vip"]');
  });

  it("filters a rollup on a link of the linked table by row id", () => {
    // A rollup's filter on a link used to compile that link as the label
    // list a formula reads (text[]), then ask for id membership as if it
    // were JSON of {id, label}: every read of the table then failed.
    const categoriesId = "00000000-0000-4000-8000-000000000099";
    const categoryId = "00000000-0000-4000-8000-0000000000aa";
    const categories = {
      id: categoriesId,
      storage: "native" as const,
      physicalName: "t_categories",
      primaryColumn: "name",
      columns: [
        {
          id: "g1",
          name: "name",
          label: "Name",
          fieldType: "text" as const,
          config: {},
        },
      ],
    };
    const clientsWithCategory = {
      ...clients,
      columns: [
        ...clients.columns,
        {
          id: "c9",
          name: "category",
          label: "Category",
          fieldType: "relation_one_to_many" as const,
          config: {},
          relation: {
            kind: "one_to_many" as const,
            direction: "forward" as const,
            targetTableId: categoriesId,
            fkColumn: "category",
          },
        },
      ],
    };
    const rollup = {
      id: "o99",
      name: "named",
      label: "Named",
      fieldType: "rollup" as const,
      config: {
        relation: "client",
        target: "name",
        fn: "count" as const,
        filter: {
          conjunction: "and" as const,
          conditions: [
            {
              column: "category",
              op: "has_any_of" as const,
              value: [categoryId],
            },
          ],
        },
      },
    };
    const statement = buildReadRows(
      {
        ...catalogFor(),
        table: { ...orders, columns: [...orders.columns, rollup] },
        tables: new Map([
          [CLIENTS_ID, clientsWithCategory],
          [categoriesId, categories],
        ]),
      },
      { limit: 1, fields: ["named"] },
    );
    const sql =
      statement.columns.find((column) => column.name === "named")?.sql ?? "";
    // Same shape as a page filter on a link: the rows pointed to, and
    // membership on the id as text.
    expect(sql).toContain(`from "t_categories"`);
    expect(sql).toContain(`"id"::text = any(`);
    expect(sql).not.toMatch(/jsonb_array_elements\(\s*array\s*\(/);
    expect(sql).not.toContain("e->>'id'");
    // Bound as a JSON list of texts, as a page filter on a link is.
    expect(statement.values).toContain(JSON.stringify([categoryId]));
  });

  it("matches no link that leads to a table its reader may not read", () => {
    const read = (readable: boolean) =>
      buildReadRows(
        { ...catalogFor(), readable: () => readable },
        {
          limit: 10,
          fields: ["client"],
          filter: {
            conjunction: "and",
            conditions: [{ column: "client", op: "contains", value: "acme" }],
          },
        },
      ).text;
    expect(read(true)).toContain(`from "t_clients"`);
    expect(read(false)).not.toContain(`from "t_clients"`);
    expect(read(false)).toContain("(1 = 0)");
  });

  it("keeps both ends of a range, leaves a blank end open, and refuses odd values", () => {
    const where = (conditions: unknown[]) =>
      buildReadRows(catalogFor(), {
        limit: 5,
        filter: { conjunction: "and", conditions: conditions as never },
      });
    const sql = where([
      { column: "total", op: "is_between", value: ["1.10", "2e3"] },
      { column: "due", op: "is_between", value: ["", "2026-03-31"] },
      { column: "price", op: "is_between", value: ["", ""] },
      { column: "qty", op: "is_between", value: ["x", "7"] },
    ]);
    expect(sql.text).toMatch(
      /\(q\."total" >= \$\d+::numeric and q\."total" <= \$\d+::numeric\)/,
    );
    expect(sql.text).toMatch(/\(q\."due" <= \$\d+::date\)/);
    expect(sql.text).not.toMatch(/q\."price" [<>]/);
    expect(sql.text).toMatch(/\(q\."qty" <= \$\d+::numeric\)/);
    expect(sql.values).toEqual(
      expect.arrayContaining(["1.1", "2000", "2026-03-31", "7"]),
    );
    expect(() =>
      where([{ column: "total", op: "is_between", value: ["1", "2", "3"] }]),
    ).toThrow("Invalid filter");
    expect(() =>
      where([{ column: "title", op: "is_between", value: ["a", "b"] }]),
    ).toThrow("Invalid filter");
  });
});

describe("search", () => {
  it("matches only the fields the read asked to show", () => {
    const limited = buildReadRows(catalogFor(), {
      limit: 10,
      search: "secret",
      fields: ["title"],
    });
    const where = limited.text.slice(limited.text.lastIndexOf(" where "));
    expect(where).toContain(`q."title"`);
    expect(where).not.toContain(`q."status"`);
    expect(where).not.toContain(`q."price"`);
    const open = buildReadRows(catalogFor(), { limit: 10, search: "secret" });
    expect(open.text).toContain(`q."status"`);
    expect(open.text).toContain(`from "t_clients"`);
    expect(open.text).toContain(`q."id"`);
    expect(open.text).not.toContain(`e->>'label' ~*`);
    const count = buildCountRows(catalogFor(), { search: "secret" });
    expect(count.text).toContain(`from "t_clients"`);
    expect(count.text).not.toContain(`jsonb_agg`);
  });

  it("binds no text when the read holds no field to search", () => {
    const page = buildReadRows(catalogFor(), {
      limit: 10,
      search: "secret",
      fields: [],
    });
    expect(page.text.slice(page.text.lastIndexOf(" where "))).toContain(
      "(1 = 0)",
    );
    expect(page.values.join(" ")).not.toContain("secret");
    for (let index = 1; index <= page.values.length; index += 1) {
      expect(page.text).toContain(`$${String(index)}`);
    }
  });

  it("does not bind a time zone when fields limit the read and search is off", () => {
    const page = buildReadRows(catalogFor(), {
      limit: 10,
      fields: ["title"],
      timeZone: "UTC",
    });
    expect(page.values).not.toContain("UTC");
    for (let index = 1; index <= page.values.length; index += 1) {
      expect(page.text).toContain(`$${String(index)}`);
    }
  });
});

describe("count, groups, aggregates", () => {
  it("says where each group starts, in the order the rows are read", () => {
    const groupBy = [
      { column: "status", direction: "asc" as const },
      { column: "due", direction: "desc" as const },
    ];
    const page = buildReadRows(catalogFor(), { limit: 100, groupBy });
    // Values a sort calls equal but grouping keeps apart follow each other.
    expect(page.text).toMatch(
      / order by array_position\(.*q\."status"\) asc nulls last, to_jsonb\(q\."status"\), q\."due" desc nulls last, to_jsonb\(q\."due"\), q\."tableurdb_order_0" asc, q\."tableurdb_seq" asc limit /,
    );
    const placed = buildGroupCounts(
      catalogFor(),
      { groupBy },
      { starts: true },
    );
    // Every row numbered in that same order.
    expect(placed?.text).toMatch(
      /row_number\(\) over \(order by array_position\(.*q\."status"\) asc nulls last, to_jsonb\(q\."status"\), q\."due" desc nulls last, to_jsonb\(q\."due"\), q\."tableurdb_order_0" asc, q\."tableurdb_seq" asc\) as "rn" from /,
    );
    expect(placed?.text).toContain(
      `(min("rn") - 1)::int as "start", (max("rn") - min("rn") + 1)::int as "span"`,
    );
    expect(placed?.text).toMatch(/ order by "start", "depth" limit \$\d+$/);
    // Counts alone number no row: a kanban's stacks ask only for them.
    const counted = buildGroupCounts(catalogFor(), { groupBy });
    expect(counted?.text).not.toContain("row_number");
    expect(counted?.text).not.toContain(`"start"`);
  });

  it("numbers the rows in the order they are read, to place one of them", () => {
    const spec = {
      sort: [{ column: "due", direction: "desc" as const }],
      search: "abc",
    };
    const id = "0190a1b2-0000-7000-8000-000000000001";
    const page = buildReadRows(catalogFor(), { ...spec, limit: 100 });
    const place = buildRowPlace(catalogFor(), spec, id);
    const order = / (order by q\."due".*? asc) limit /.exec(page.text)?.[1];
    expect(order).toBeDefined();
    expect(place.text).toContain(`row_number() over (${order ?? ""}) as "rn"`);
    expect(place.text).toMatch(
      /^select \(min\(p\."rn"\) - 1\)::int as "before" from \(.*\) p where p\."id" = \$\d+::uuid$/s,
    );
    expect(place.values).toContain(id);
    // Of the rows the read keeps, and no other.
    expect(place.text).toContain(" where ");
    expect(() =>
      buildRowPlace(
        catalogFor(),
        { sort: [{ column: "nowhere", direction: "asc" }] },
        id,
      ),
    ).toThrow("Unknown column: nowhere");
  });

  it("places groups on every engine, ordered outside ROLLUP", () => {
    const input = {
      keys: 2,
      source: `select 1`,
      limit: 2000,
      bind: () => "$1",
    };
    for (const dialect of [POSTGRES, MYSQL, MARIADB, SQLSERVER, ORACLE]) {
      const placed = dialect.groupCounts({ ...input, starts: true });
      expect(placed, dialect.name).toContain(`min("rn") - 1`);
      expect(placed, dialect.name).toMatch(/order by (g2\.|r\.)?"start"/);
      const counted = dialect.groupCounts({ ...input, starts: false });
      expect(counted, dialect.name).not.toContain(`"rn"`);
      expect(counted, dialect.name).not.toContain("order by");
    }
    // MySQL orders no JSON array: the bytes of the key's start order it, and
    // its digest tells apart two keys that start alike.
    expect(MYSQL.groupKeyOrder(`k`)).toBe(
      `cast(concat(left(cast(k as char), 240), sha2(k, 256)) as binary)`,
    );
    expect(POSTGRES.groupKeyOrder(`k`)).toBe(`k`);
  });

  it("groups a key by its bytes on MariaDB, and a long one by its digest", () => {
    const input = {
      keys: 2,
      source: "select 1",
      limit: 2000,
      bind: () => "$1",
    };
    const digest =
      /select s\.\*, if\(char_length\(cast\("k0" as char\)\) > 240, sha2\("k0", 256\), cast\("k0" as binary\)\) as "g0", if\(.*\) as "g1" from \(select 1 limit 18446744073709551615\) s/;
    const counted = MARIADB.groupCounts({ ...input, starts: true });
    expect(counted).toMatch(digest);
    expect(counted).toContain(`group by "g0", "g1" with rollup`);
    // A key rolled up reads null, and so does its depth.
    expect(counted).toContain(
      `(case when "g1" is not null then min(cast("k1" as char)) end) as "k1"`,
    );
    expect(counted).toContain(
      `("g0" is not null) + ("g1" is not null) as "depth"`,
    );
    const summed = MARIADB.groupedRows({
      ...input,
      figures: `count(*) as "a0"`,
    });
    expect(summed).toMatch(digest);
    expect(summed).toMatch(/group by "g0", "g1"$/);
  });

  it("rolls several levels up by the bytes of their keys on MySQL, which sorts no JSON array", () => {
    const input = {
      source: "select 1",
      limit: 2000,
      bind: () => "$1",
      starts: true,
    };
    const nested = MYSQL.groupCounts({ ...input, keys: 2 });
    expect(nested).toMatch(
      /select s\.\*, if\(char_length\(cast\("k0" as char\)\) > 240, sha2\("k0", 256\), cast\("k0" as binary\)\) as "g0", if\(.*\) as "g1" from \(select 1 limit 18446744073709551615\) s/,
    );
    expect(nested).toContain(`group by "g0", "g1" with rollup`);
    expect(nested).toContain(
      `(case when "g1" is not null then any_value("k1") end) as "k1"`,
    );
    // One level, or groups without a level above them, compare the keys whole.
    const single = MYSQL.groupCounts({ ...input, keys: 1 });
    expect(single).toContain(`group by "k0" with rollup`);
    expect(single).not.toContain("sha2");
    const summed = MYSQL.groupedRows({
      keys: 2,
      source: input.source,
      figures: `count(*) as "a0"`,
    });
    expect(summed).toMatch(/group by "k0", "k1"$/);
  });

  it("sorts what holds nothing with the cells never filled, or first where asked", () => {
    const order = (column: string, emptyFirst?: boolean) =>
      buildReadRows(catalogFor(), {
        limit: 1,
        sort: [
          {
            column,
            direction: "asc",
            ...(emptyFirst === undefined ? {} : { emptyFirst }),
          },
        ],
      }).text;
    // A list of blanks shows nothing.
    expect(order("client_city")).toContain(
      `nullif(lower(array_to_string(array_remove(q."client_city"::text[], ''), ',')), '') asc nulls last`,
    );
    expect(order("client_city", true)).toContain(", '') asc nulls first");
    expect(order("client_city", false)).toBe(order("client_city"));
  });

  it("sorts MySQL's and MariaDB's texts and lists by their start", () => {
    for (const dialect of [MYSQL, MARIADB]) {
      expect(dialect.sortText("t"), dialect.name).toBe("left(t, 1024)");
      expect(dialect.listSortText("t"), dialect.name).toBe(
        "left(lower(cast(t as char)), 1024)",
      );
    }
  });

  it("counts, groups with grouping sets, and aggregates", () => {
    expect(buildCountRows(catalogFor(), { search: "x" }).text).toMatch(
      /^select count\(\*\)::int as "total" from \(select/,
    );
    const groups = buildGroupCounts(catalogFor(), {
      groupBy: [
        { column: "status", direction: "asc" },
        { column: "due", direction: "desc" },
      ],
    });
    expect(groups?.text).toContain(
      `group by grouping sets (("k0"), ("k0", "k1"))`,
    );
    expect(buildGroupCounts(catalogFor(), {})).toBeNull();
    const aggregates = buildAggregates(catalogFor(), {}, [
      { column: "total", fn: "sum" },
      { column: "title", fn: "count_empty" },
    ]);
    // The sum of an exact number is exact: decimal text (ADR 0023),
    // computed in a derived table and only then made JSON.
    expect(aggregates.text).toContain(`(sum(q."total"))::text as "a0"`);
    expect(aggregates.text).toMatch(
      /^select to_jsonb\(a\."a0"\) as "a0", to_jsonb\(a\."a1"\) as "a1" from \(select /,
    );
    expect(() =>
      buildAggregates(catalogFor(), {}, [{ column: "title", fn: "sum" }]),
    ).toThrow("Invalid aggregate");
  });

  it("carries only the columns each statement names", () => {
    const total = `(r."price" * r."qty") as "total"`;
    const link = `jsonb_build_object('id', t`;
    const lookup = `as "client_city"`;
    // A median reads the rows twice: both carry the one column summed.
    const median = buildAggregates(catalogFor(), {}, [
      { column: "total", fn: "median" },
    ]);
    expect(median.text.split(total)).toHaveLength(3);
    const count = buildCountRows(catalogFor(), {});
    for (const statement of [median, count]) {
      expect(statement.text).not.toContain(link);
      expect(statement.text).not.toContain(lookup);
      expect(statement.text).not.toContain("\u0000");
    }
    expect(count.text).toMatch(
      /^select count\(\*\)::int as "total" from \(select r\."id" from "t_orders" r\) q$/,
    );
    // What a filter, a search, a sort or a group reads is carried.
    const filtered = buildCountRows(catalogFor(), {
      filter: {
        conjunction: "and",
        conditions: [{ column: "client_city", op: "is_not_empty" }],
      },
    });
    expect(filtered.text).toContain(lookup);
    expect(filtered.text).not.toContain(total);
    const grouped = buildGroupCounts(catalogFor(), {
      groupBy: [{ column: "total", direction: "asc" }],
    });
    expect(grouped?.text).toContain(total);
    expect(grouped?.text).not.toContain(link);
    const page = buildReadRows(catalogFor(), {
      limit: 10,
      fields: ["title"],
      sort: [{ column: "total", direction: "desc" }],
    });
    expect(page.text).toContain(total);
    expect(page.text).not.toContain(link);
    // A page of every field carries every field.
    const whole = buildReadRows(catalogFor(), { limit: 10 });
    for (const sql of [total, link, lookup]) expect(whole.text).toContain(sql);
  });

  it("writes a column's SQL as it is, a `$'` in it included", () => {
    const catalog = {
      ...catalogFor(),
      table: {
        ...orders,
        columns: [
          ...orders.columns,
          {
            id: "v",
            name: "v",
            label: "v",
            fieldType: "formula" as const,
            config: {
              expr: parseFormula("VALUE({Title})", [
                { name: "title", label: "Title" },
              ]),
            },
          },
        ],
      },
    };
    // A number's pattern ends the text: `$'`.
    const statement = buildCountRows(catalog, {
      filter: {
        conjunction: "and",
        conditions: [{ column: "v", op: "is_not_empty" }],
      },
    });
    expect(statement.text).toContain(
      `\\s*$' then trim(r."title")::numeric end) as "v" from "t_orders" r) q where `,
    );
    expect(statement.text.match(/ from "t_orders" r\) q/g)).toHaveLength(1);
  });

  it("looks up a list whose SQL holds `$'` as it is", () => {
    const parts = {
      id: "c3",
      name: "parts",
      label: "Parts",
      fieldType: "formula" as const,
      config: {
        expr: parseFormula('SPLIT(IF(VALUE({City}) > 0, {City}, ""), ",")', [
          { name: "city", label: "City" },
        ]),
      },
    };
    const base = catalogFor();
    const catalog = {
      ...base,
      table: {
        ...orders,
        columns: [
          ...orders.columns,
          {
            id: "o20",
            name: "client_parts",
            label: "Client parts",
            fieldType: "lookup" as const,
            config: { relation: "client", target: "parts" },
          },
        ],
      },
      tables: new Map([
        ...base.tables,
        [CLIENTS_ID, { ...clients, columns: [...clients.columns, parts] }],
      ]),
    };
    const { text } = buildReadRows(catalog, {
      limit: 5,
      fields: ["client_parts"],
    });
    // Computed once, for the clients the page links to, and read there.
    expect(text).toMatch(
      /"tableurdb_linked_0" as materialized \(select (t\d+)\."id", \1\."tableurdb_seq", string_to_array\(\(case when coalesce\(\(\(case when \1\."city" ~ '[^']*\\s\*\$' then trim\(\1\."city"\)::numeric end\)/,
    );
    expect(text).toMatch(
      /array\(select v from "tableurdb_linked_0" (t\d+) cross join unnest\(\1\."tableurdb_linked_0_v0"\) v where \1\."id" = r\."client"/,
    );
  });

  it("describes column kinds, including formula results", () => {
    const kinds = Object.fromEntries(
      describeColumns(catalogFor()).map((column) => [column.name, column.kind]),
    );
    expect(kinds.total).toBe("number");
    expect(kinds.client).toBe("links");
    expect(kinds.client_city).toBe("array");
    expect(kinds.code_count).toBe("number");
    expect(kinds.created).toBe("datetime");
  });

  it("shows a duration's lookups and unit-keeping rollups as durations", () => {
    const base = catalogFor();
    const clientsWithWait = {
      ...clients,
      columns: [
        ...clients.columns,
        {
          id: "c3",
          name: "wait",
          label: "Wait",
          fieldType: "duration" as const,
          config: { durationFormat: "h:mm:ss" as const },
        },
      ],
    };
    const rollup = (name: string, fn: "sum" | "variance" | "std_dev_pop") => ({
      id: name,
      name,
      label: name,
      fieldType: "rollup" as const,
      config: { relation: "client", target: "wait", fn },
    });
    const catalog = {
      ...base,
      table: {
        ...base.table,
        columns: [
          ...base.table.columns,
          rollup("wait_sum", "sum"),
          rollup("wait_var", "variance"),
          rollup("wait_spread", "std_dev_pop"),
          {
            id: "wait_list",
            name: "wait_list",
            label: "wait_list",
            fieldType: "lookup" as const,
            config: { relation: "client", target: "wait" },
          },
        ],
      },
      tables: new Map([...base.tables, [CLIENTS_ID, clientsWithWait]]),
    };
    const durations = Object.fromEntries(
      describeColumns(catalog).map((column) => [column.name, column.duration]),
    );
    expect(durations.wait_sum).toBe("h:mm:ss");
    expect(durations.wait_spread).toBe("h:mm:ss");
    expect(durations.wait_list).toBe("h:mm:ss");
    // Squared seconds are not a duration.
    expect(durations.wait_var).toBeUndefined();
    expect(durations.client_city).toBeUndefined();
  });
});

describe("the numbers a lookup or a rollup brings", () => {
  const base = catalogFor();
  const euros = { style: "currency" as const, currency: "EUR", precision: 2 };
  const computed = (
    name: string,
    config: Record<string, unknown>,
    fieldType: "lookup" | "rollup" = "rollup",
  ) => ({
    id: name,
    name,
    label: name,
    fieldType,
    config: { relation: "client", target: "budget", ...config },
  });
  const catalog = {
    ...base,
    table: {
      ...base.table,
      columns: [
        ...base.table.columns,
        computed("budgets", {}, "lookup"),
        computed("total", { fn: "sum" }),
        computed("each_once", { fn: "array_unique" }),
        computed("how_many", { fn: "count" }),
        computed("spread", { fn: "variance" }),
        computed("rounded", { fn: "sum", number: { precision: 0 } }),
        computed("cities", { target: "city" }, "lookup"),
        computed("mean", { fn: "avg" }),
        computed("units", { fn: "sum", target: "count" }),
        computed("units_mean", { fn: "avg", target: "count" }),
        computed("units_spread", { fn: "std_dev", target: "count" }),
      ],
    },
    tables: new Map([
      ...base.tables,
      [
        CLIENTS_ID,
        {
          ...clients,
          columns: [
            ...clients.columns,
            {
              id: "c4",
              name: "budget",
              label: "Budget",
              fieldType: "number" as const,
              config: { number: euros },
            },
            {
              id: "c6",
              name: "count",
              label: "Count",
              fieldType: "number" as const,
              config: { number: { precision: 0 } },
            },
          ],
        },
      ],
    ]),
  };
  const formats = Object.fromEntries(
    describeColumns(catalog).map((column) => [
      column.name,
      column.numberFormat,
    ]),
  );

  it("shows them in its target's format when they keep its unit", () => {
    expect(formats.budgets).toEqual(euros);
    expect(formats.total).toEqual(euros);
    expect(formats.each_once).toEqual(euros);
    expect(formats.units).toEqual({ precision: 0 });
  });

  it("gives a mean or a spread the decimals it has, in the target's unit", () => {
    expect(formats.mean).toEqual({ style: "currency", currency: "EUR" });
    expect(formats.units_mean).toBeUndefined();
    expect(formats.units_spread).toBeUndefined();
  });

  it("leaves a count, a variance, a format of its own and a text alone", () => {
    expect(formats.how_many).toBeUndefined();
    expect(formats.spread).toBeUndefined();
    expect(formats.rounded).toBeUndefined();
    expect(formats.cities).toBeUndefined();
    expect(formats.client).toBeUndefined();
  });
});

describe("the dates a lookup or a rollup brings", () => {
  const base = catalogFor();
  const long = { format: "long" as const, timeZone: "Asia/Tokyo" };
  const computed = (
    name: string,
    config: Record<string, unknown>,
    fieldType: "lookup" | "rollup" = "lookup",
  ) => ({
    id: name,
    name,
    label: name,
    fieldType,
    config: { relation: "client", target: "since", ...config },
  });
  const catalog = {
    ...base,
    table: {
      ...base.table,
      columns: [
        ...base.table.columns,
        computed("since_each", {}),
        computed("first", { fn: "min" }, "rollup"),
        computed("last", { fn: "latest" }, "rollup"),
        computed("how_many", { fn: "count" }, "rollup"),
        computed("own", { date: { format: "iso" } }),
      ],
    },
    tables: new Map([
      ...base.tables,
      [
        CLIENTS_ID,
        {
          ...clients,
          columns: [
            ...clients.columns,
            {
              id: "c5",
              name: "since",
              label: "Since",
              fieldType: "datetime" as const,
              config: { date: long },
            },
          ],
        },
      ],
    ]),
  };
  const formats = Object.fromEntries(
    describeColumns(catalog).map((column) => [column.name, column.dateFormat]),
  );

  it("shows them as its target does, its zone included", () => {
    expect(formats.since_each).toEqual(long);
    expect(formats.first).toEqual(long);
    expect(formats.last).toEqual(long);
  });

  it("leaves a count, and a format of its own, alone", () => {
    expect(formats.how_many).toBeUndefined();
    expect(formats.own).toBeUndefined();
    expect(formats.client_city).toBeUndefined();
  });
});

describe("the row's id as a field (ADR 0063)", () => {
  const ref = {
    id: "o99",
    name: "ref",
    label: "Ref",
    fieldType: "row_id" as const,
    config: {},
  };

  it("reads, filters, and sorts by the id every client names the row by", () => {
    const sql = buildReadRows(
      {
        ...catalogFor(),
        table: { ...orders, columns: [...orders.columns, ref] },
      },
      {
        limit: 5,
        filter: {
          conjunction: "and",
          conditions: [
            {
              column: "ref",
              op: "is",
              value: "0190a8b0-0000-7000-8000-000000000001",
            },
          ],
        },
        sort: [{ column: "ref", direction: "asc" }],
      },
    );
    expect(sql.text).toContain(`r."id"::text as "ref"`);
    expect(sql.values).toContain("0190a8b0-0000-7000-8000-000000000001");
    expect(sql.text).toMatch(
      /order by lower\(left\(nullif\(q\."ref", ''\), 500\)\) asc nulls last/,
    );
    expect(sql.columns.find((column) => column.name === "ref")?.kind).toBe(
      "text",
    );
  });

  it("reads a client table's key on its own engine, and never a stored column", () => {
    const table = {
      ...clients,
      storage: "external" as const,
      external: {
        sourceId: "s",
        dialect: "sqlserver" as const,
        schema: "dbo",
        name: "clients",
        key: ["client_no"],
      },
      columns: [
        ...clients.columns.map((column) => ({
          ...column,
          physical: { name: column.name, type: "nvarchar(200)", zone: "UTC" },
        })),
        ref,
      ],
    };
    const sql = buildReadRows(
      {
        ...catalogFor(),
        table,
        tables: new Map([[table.id, table]]),
      },
      { limit: 5 },
    );
    expect(sql.text).toContain(
      `cast(r."client_no" as nvarchar(1000)) as "ref"`,
    );
    expect(sql.text).not.toContain(`r."ref"`);
  });
});

describe("buildHistogram", () => {
  it("counts the rows in equal bins of a number field", () => {
    const sql = buildHistogram(
      catalogFor(),
      { timeZone: "UTC" },
      { column: "price", lo: 0, hi: 100, bins: 10 },
    );
    // The least value and a bin's width are bound, as decimals the
    // engine is told are numbers; the greatest is not.
    expect(sql.values).toEqual(expect.arrayContaining(["0", "10"]));
    expect(sql.values).not.toContain("100");
    expect(sql.text).toMatch(/- \$\d+::numeric\) \/ \$\d+::numeric\)/);
    // A place past the last bin is the last bin: the greatest value's.
    expect(sql.text).toContain("least(9, greatest(0, floor(");
    expect(sql.text).toContain(`as "k0"`);
    expect(sql.text).toContain("count(*)");
    // Rows without a value are in no bin.
    expect(sql.text).toContain(`q."price" is not null`);
  });

  it("puts every row in the first bin when all hold the same value", () => {
    const sql = buildHistogram(
      catalogFor(),
      { timeZone: "UTC" },
      { column: "price", lo: 7, hi: 7, bins: 10 },
    );
    expect(sql.text).not.toContain("floor(");
    expect(sql.values).not.toContain("7");
  });

  it("refuses a field that is no number, and bounds that make no bins", () => {
    const histogram = (input: {
      column: string;
      lo: number;
      hi: number;
      bins: number;
    }) => buildHistogram(catalogFor(), { timeZone: "UTC" }, input);
    expect(() =>
      histogram({ column: "status", lo: 0, hi: 1, bins: 8 }),
    ).toThrow("Invalid column");
    expect(() =>
      histogram({ column: "nowhere", lo: 0, hi: 1, bins: 8 }),
    ).toThrow("Unknown column");
    for (const input of [
      { lo: 0, hi: 1, bins: 1 },
      { lo: 0, hi: 1, bins: 41 },
      { lo: 0, hi: 1, bins: 2.5 },
      { lo: 2, hi: 1, bins: 8 },
      { lo: Number.NaN, hi: 1, bins: 8 },
      { lo: 0, hi: Number.POSITIVE_INFINITY, bins: 8 },
    ]) {
      expect(() => histogram({ column: "price", ...input })).toThrow(
        "Invalid arguments",
      );
    }
  });
});

describe("buildGroupAggregates", () => {
  const keyOf = (
    column: string,
    span?: "week" | "month" | "quarter" | "year",
    timeZone = "UTC",
  ) =>
    buildGroupAggregates(
      catalogFor(),
      { timeZone },
      {
        groups: [column],
        item: { column: "total", fn: "sum" },
        spans: [span],
      },
    ).text;

  it("groups a date by the first day of its week, month, quarter, or year", () => {
    for (const span of ["week", "month", "quarter", "year"] as const) {
      expect(keyOf("due", span)).toContain(
        `to_jsonb(date_trunc('${span}', q."due")::date) as "k0"`,
      );
    }
    // An instant is first the day it is where the reader is.
    expect(keyOf("created", "month", "Europe/Paris")).toMatch(
      /to_jsonb\(date_trunc\('month', .*at time zone.*\)::date\) as "k0"/,
    );
  });

  it("groups by weeks that start where the instance says", () => {
    const weeks = (weekStart: "monday" | "sunday" | "saturday") =>
      buildGroupAggregates(
        { ...catalogFor(), weekStart },
        {},
        {
          groups: ["due"],
          item: { column: "total", fn: "sum" },
          spans: ["week"],
        },
      ).text;
    expect(weeks("monday")).toBe(keyOf("due", "week"));
    // The calendar opens on a Monday: its first week starts there.
    const opens = `q."due" between date '0001-01-01' and date '0001-01-0`;
    expect(weeks("sunday")).toContain(
      `(case when ${opens}6' then date '0001-01-01' else (date_trunc('week', q."due" + 1)::date - 1) end)`,
    );
    expect(weeks("saturday")).toContain(
      `(case when ${opens}5' then date '0001-01-01' else (date_trunc('week', q."due" + 2)::date - 2) end)`,
    );
  });

  it("returns as many groups as asked, never more than one past the ceiling", () => {
    const limitOf = (limit?: number) =>
      buildGroupAggregates(
        catalogFor(),
        {},
        {
          groups: ["status"],
          item: { column: "total", fn: "sum" },
          ...(limit === undefined ? {} : { limit }),
        },
      ).values.at(-2);
    expect(limitOf(10)).toBe(10);
    expect(limitOf(MAX_GROUPS)).toBe(MAX_GROUPS);
    expect(limitOf(MAX_GROUPS + 1)).toBe(MAX_GROUPS + 1);
    expect(limitOf(MAX_GROUPS + 2)).toBe(MAX_GROUPS + 1);
    expect(limitOf()).toBe(MAX_GROUPS);
  });

  it("leaves a date to its day without a span, and a span means nothing to a text", () => {
    expect(keyOf("due")).not.toContain("date_trunc");
    expect(keyOf("status", "month")).not.toContain("date_trunc");
    expect(keyOf("status", "month")).toBe(keyOf("status"));
  });

  it("orders the groups by their keys, and dates from the latest", () => {
    const orderOf = (...groups: string[]) =>
      / order by .*$/.exec(
        buildGroupAggregates(
          catalogFor(),
          {},
          { groups, item: { column: "total", fn: "sum" } },
        ).text,
      )?.[0];
    expect(orderOf("status", "due")).toBe(
      ` order by g2."k0", g2."k1" limit $1 offset $2`,
    );
    // Past the limit, a table by day lacks its oldest days: what holds no
    // date is one group, read before them.
    expect(orderOf("due", "status")).toBe(
      ` order by (case when g2."k0" is null then 0 else 1 end), g2."k0" desc, g2."k1" limit $1 offset $2`,
    );
  });

  it("finds a quarter's first day on every engine", () => {
    expect(POSTGRES.startOf("d", "quarter")).toBe(
      `date_trunc('quarter', d)::date`,
    );
    for (const dialect of [MYSQL, MARIADB]) {
      expect(dialect.startOf("d", "quarter")).toBe(
        "date_add(makedate(year(d), 1), interval quarter(d) - 1 quarter)",
      );
    }
    expect(SQLSERVER.startOf("d", "quarter")).toBe(
      "datefromparts(year(d), (datepart(quarter, d) - 1) * 3 + 1, 1)",
    );
    expect(ORACLE.startOf("d", "quarter")).toBe("trunc(d, 'Q')");
  });
});

describe("a field called as a group's key is", () => {
  it("is measured and grouped by, the keys keeping their names", () => {
    const base = catalogFor();
    const table = {
      ...base.table,
      columns: base.table.columns.map((column) =>
        column.name === "total" ? { ...column, name: "k0" } : column,
      ),
    };
    const catalog = {
      ...base,
      table,
      tables: new Map([...base.tables, [table.id, table]]),
    };
    for (const text of [
      buildGroupAggregates(
        catalog,
        {},
        { groups: ["status"], item: { column: "k0", fn: "sum" } },
      ).text,
      buildChartGroups(
        catalog,
        {},
        {
          groups: ["status"],
          item: { column: "k0", fn: "sum" },
          byValue: true,
          limit: 5,
        },
      ).text,
    ]) {
      const [source = ""] =
        /select to_jsonb\(q\."status"\).*? from \(select r\./.exec(text) ?? [];
      expect(source.match(/ as "k0"/g)).toHaveLength(1);
      expect(source).toContain(`q."k0" as "tableurdb_measured0"`);
      expect(text).toContain(`sum(q."tableurdb_measured0")`);
    }
  });
});

describe("buildChartGroups", () => {
  const built = (
    groups: string[],
    more: Partial<Parameters<typeof buildChartGroups>[2]> = {},
  ) =>
    buildChartGroups(
      catalogFor(),
      { timeZone: "UTC" },
      {
        groups,
        item: { column: "total", fn: "sum" },
        byValue: true,
        limit: 5,
        ...more,
      },
    ).text;

  it("weighs every group before it leaves one out", () => {
    const text = built(["status"]);
    // No limit on the groups: only the categories' place cuts them.
    expect(text).not.toMatch(/ limit /);
    expect(text).toContain(`where "p0" <= 5`);
    expect(text).toContain(
      `dense_rank() over (order by (case when "w0" is null then 1 else 0 end), "w0" desc,`,
    );
    // What is not drawn is counted, and is part of the total.
    expect(text).toContain(`max("p0") over () as "n0"`);
    expect(text).toContain(`sum("r0") over () as "t0"`);
  });

  it("adds up the series past the ones a chart draws, where they add up", () => {
    const summed = built(["status", "due"]);
    expect(summed).toContain(`sum("v0") over (partition by "o0") as "w0"`);
    expect(summed).toContain(
      `sum("r0") over (partition by "p0", (case when "p1" <= ${String(MAX_CHART_SERIES)} then "p1" else ${String(MAX_CHART_SERIES + 1)} end)) as "a0"`,
    );
    expect(summed).toContain(`where "p0" <= 5 and "f0" = 1`);
    const meant = built(["status", "due"], {
      item: { column: "total", fn: "avg" },
    });
    // A mean of means is none: the greatest weighs the category, and the
    // series past the eighth are counted alone.
    expect(meant).toContain(`max("v0") over (partition by "o0") as "w0"`);
    expect(meant).toContain(`null as "t0"`);
    expect(meant).toContain(`where "p0" <= 5 and "p1" <= 8`);
  });

  it("reads the latest dates, and more names than it is asked for", () => {
    const dates = built(["due"], { byValue: false });
    expect(dates).toContain(`"c0" desc, "o0") as "p0"`);
    expect(dates).toContain(`where "p0" <= 5`);
    // Names are put in order as their reader reads them, among those read.
    expect(built(["status"], { byValue: false })).toContain(
      `where "p0" <= ${String(MAX_GROUPS)}`,
    );
    expect(built(["status", "due"], { byValue: false })).toContain(
      `where "p0" <= ${String(Math.floor(MAX_GROUPS / 9))} and`,
    );
  });

  it("weighs no date: a group's rows are counted instead", () => {
    const text = built(["status"], { item: { column: "due", fn: "latest" } });
    expect(text).toContain(
      `max(q."tableurdb_measured0") as "r0", count(*) as "v0"`,
    );
  });

  it("reads a second figure of the groups the first one chose", () => {
    const text = built(["status"], { second: { column: "total", fn: "avg" } });
    expect(text).toContain(`avg(q."tableurdb_measured0") as "r1"`);
    // The order and the places are the first figure's alone.
    expect(text).toContain(`"v0" as "w0"`);
    expect(text).toContain(`as "a1"`);
    expect(built(["status"])).not.toContain(`"r1"`);
    // The series past the ones drawn are one: a second mean has none there.
    expect(() =>
      built(["status", "due"], { second: { column: "total", fn: "avg" } }),
    ).toThrow(expect.objectContaining({ code: "invalid_group" }));
  });

  it("refuses a median, no group, and a field that is not", () => {
    expect(() =>
      built(["status"], { second: { column: "total", fn: "median" } }),
    ).toThrow(expect.objectContaining({ code: "invalid_aggregate" }));
    expect(() =>
      built(["status"], { item: { column: "total", fn: "median" } }),
    ).toThrow(expect.objectContaining({ code: "invalid_aggregate" }));
    // A chart has a group and a series, no more.
    for (const groups of [[], ["status", "due", "total"]]) {
      expect(() => built(groups)).toThrow(
        expect.objectContaining({ code: "invalid_group" }),
      );
    }
    expect(() => built(["nothing"])).toThrow(
      expect.objectContaining({ code: "unknown_column" }),
    );
  });
});

describe("buildSummary", () => {
  const built = (more: Partial<Parameters<typeof buildSummary>[2]> = {}) =>
    buildSummary(
      catalogFor(),
      { timeZone: "UTC" },
      {
        groups: ["status"],
        items: [
          { column: "total", fn: "sum" },
          { column: "total", fn: "avg" },
          { column: "status", fn: "count_all" },
        ],
        order: [],
        limit: 10,
        offset: 20,
        ...more,
      },
    );

  it("reads a measured field once, whatever it is asked", () => {
    const { text } = built();
    expect(text.match(/as "tableurdb_measured0"/g)).toHaveLength(1);
    expect(text).toContain(`sum(q."tableurdb_measured0") as "a0"`);
    expect(text).toContain(`avg(q."tableurdb_measured0") as "a1"`);
    expect(text).toContain(`count(*) as "a2"`);
  });

  it("orders by what is asked, then by the groups, nothing last", () => {
    expect(
      built({ order: [{ of: "figure", index: 0, direction: "desc" }] }).text,
    ).toMatch(
      /order by \(case when g3\."a0" is null then 1 else 0 end\), g3\."a0" desc, \(case when g3\."b0" is null then 1 else 0 end\), g3\."b0" asc, .* asc limit/,
    );
    // Asked of a group, its own order is not named twice.
    const own = built({
      order: [{ of: "group", index: 0, direction: "desc" }],
    }).text;
    expect(own.match(/case when g3\."b0" is null/g)).toHaveLength(1);
    expect(own).toContain(`g3."b0" desc`);
  });

  it("orders the empty group first where it is asked, as the rows are", () => {
    const { text } = built({
      order: [{ of: "group", index: 0, direction: "asc", emptyFirst: true }],
    });
    expect(text).toContain(
      `order by (case when g3."b0" is null then 0 else 1 end), g3."b0" asc`,
    );
  });

  it("orders a period by its first day, not by the dates it holds", () => {
    const text = built({ groups: ["due", "status"], spans: ["month"] }).text;
    // The second group's own order, and none for the month's.
    expect(text).toContain(`min("s1") as "b1"`);
    expect(text).not.toContain(`as "b0"`);
  });

  it("goes as deep as a view groups its rows", () => {
    const { text } = built({ groups: ["status", "due", "total"] });
    expect(text).toContain(`as "k2"`);
    expect(text).toContain(`min("s2") as "b2"`);
  });

  it("binds its page, and refuses one past its bounds", () => {
    expect(built().values.slice(-2)).toEqual([10, 20]);
    for (const [more, code] of [
      [{ limit: 1001 }, "invalid_limit"],
      [{ limit: 0 }, "invalid_limit"],
      [{ offset: -1 }, "invalid_offset"],
      [{ groups: [] }, "invalid_group"],
      // As deep as a view groups its rows, and no deeper.
      [{ groups: Array.from({ length: 6 }, () => "status") }, "invalid_group"],
      [{ items: [] }, "invalid_aggregate"],
      [
        {
          items: Array.from({ length: MAX_SUMMARY_FIGURES + 1 }, () => ({
            column: "total",
            fn: "sum" as const,
          })),
        },
        "invalid_aggregate",
      ],
      [{ items: [{ column: "total", fn: "median" }] }, "invalid_aggregate"],
      [{ items: [{ column: "nothing", fn: "sum" }] }, "unknown_column"],
      [
        { order: [{ of: "figure", index: 3, direction: "asc" }] },
        "invalid_arguments",
      ],
    ] as Array<[Parameters<typeof built>[0], string]>) {
      expect(() => built(more), JSON.stringify(more)).toThrow(
        expect.objectContaining({ code }),
      );
    }
  });
});

describe("aggregateAddsUp", () => {
  it("says a count and a sum add up, a mean and an extreme do not", () => {
    expect(aggregateAddsUp("sum")).toBe(true);
    expect(aggregateAddsUp("count_all")).toBe(true);
    expect(aggregateAddsUp("avg")).toBe(false);
    expect(aggregateAddsUp("max")).toBe(false);
  });
});

describe("what an engine cannot compare", () => {
  const external = (dialect: "oracle" | "sqlserver", type: string) => {
    // A copy: the fixture's table is shared with every other test.
    const shared = catalogFor();
    const catalog = {
      ...shared,
      table: {
        ...shared.table,
        columns: shared.table.columns.map((column) => ({ ...column })),
      },
    };
    const title = catalog.table.columns.find((item) => item.name === "title");
    if (title)
      title.physical = {
        name: "TITLE",
        type,
        zone: "UTC",
      };
    catalog.table.external = {
      sourceId: "s",
      dialect,
      schema: "dbo",
      name: "T",
      key: ["ID"],
    };
    catalog.table.storage = "external";
    return catalog;
  };

  it("groups no links on Oracle, and says so of the field", () => {
    const catalog = external("oracle", "varchar2(50)");
    const links = describeColumns(catalog).find((c) => c.kind === "links");
    expect(links?.noGroup).toBe(true);
    expect(() =>
      buildReadRows(catalog, {
        limit: 5,
        groupBy: [{ column: links?.name ?? "", direction: "asc" }],
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_group" }));
    const elsewhere = describeColumns(catalogFor()).find(
      (c) => c.kind === "links",
    );
    expect(elsewhere?.noGroup).toBeUndefined();
  });

  it("reads SQL Server's old large texts as text it can sort", () => {
    for (const type of ["ntext", "text"]) {
      const page = buildReadRows(external("sqlserver", type), {
        limit: 5,
        sort: [{ column: "title", direction: "asc" }],
      });
      expect(page.text).toContain('cast(r."TITLE" as nvarchar(max))');
    }
    expect(
      buildReadRows(external("sqlserver", "image"), { limit: 5 }).text,
    ).toContain('cast(r."TITLE" as varbinary(max))');
    const page = buildReadRows(external("sqlserver", "nvarchar(50)"), {
      limit: 5,
    });
    expect(page.text).not.toContain('cast(r."TITLE" as nvarchar(max))');
  });
});

describe("buildRowOrder", () => {
  it("names every row a read keeps by its id, in the page's own order, with no limit", () => {
    const spec = {
      search: "ann",
      sort: [{ column: "total", direction: "desc" as const }],
    };
    const { text, values } = buildRowOrder(catalogFor(), spec);
    expect(text).toMatch(/^select q\."id" from /);
    expect(text).not.toMatch(/limit|offset/);
    const page = buildReadRows(catalogFor(), { ...spec, limit: 5 });
    const order = / order by (q\."total".+?) limit /.exec(page.text)?.[1];
    expect(order).toBeTruthy();
    expect(text.endsWith(` order by ${String(order)}`)).toBe(true);
    expect(values).toContain("%ann%");
  });

  it("is read from a cursor a page at a time, whose name is an identifier", () => {
    const cursor = rowCursor("whole_read");
    expect(cursor.open({ text: "select $1", values: [1] })).toEqual({
      text: 'declare "whole_read" no scroll cursor for select $1',
      values: [1],
    });
    expect(cursor.next.text).toBe('fetch forward 1000 from "whole_read"');
    expect(cursor.close.text).toBe('close "whole_read"');
    expect(() => rowCursor('a"; drop')).toThrow();
  });
});

describe("sortIndexOf", () => {
  const added: EngineColumn[] = (
    [
      ["notes", "long_text"],
      ["mail", "email"],
      ["paid", "boolean"],
      ["seen", "datetime"],
      ["stars", "rating"],
      ["took", "duration"],
      ["owner", "user"],
      ["data", "json"],
      ["made", "created_time"],
    ] as const
  ).map(([name, fieldType], index) => ({
    id: `x${String(index)}`,
    name,
    label: name,
    fieldType,
    config: {},
  }));
  const table: EngineTable = {
    ...clients,
    columns: [...clients.columns, ...added],
  };
  const own = {
    table,
    tables: new Map([[table.id, table]]),
    readable: () => true,
  };
  const asc = (column: string) => ({ column, direction: "asc" as const });

  it("names the field a read orders by its stored value, in its direction", () => {
    for (const column of [
      "name",
      "notes",
      "mail",
      "paid",
      "seen",
      "stars",
      "took",
    ]) {
      expect(sortIndexOf(own, asc(column))).toEqual({
        column,
        direction: "asc",
      });
    }
    for (const column of ["price", "due"]) {
      expect(sortIndexOf(catalogFor(), { column, direction: "desc" })).toEqual({
        column,
        direction: "desc",
      });
    }
  });

  it("names none with empty cells first, which the index holds last", () => {
    for (const direction of ["asc", "desc"] as const) {
      expect(
        sortIndexOf(own, { column: "seen", direction, emptyFirst: true }),
      ).toBeUndefined();
      expect(
        buildReadRows(own, {
          limit: 1,
          sort: [{ column: "seen", direction, emptyFirst: true }],
        }).text,
      ).toContain(`order by q."seen" ${direction} nulls first,`);
    }
  });

  it("orders the rows as the index does: the value, then the place and the number", () => {
    const order = (column: string, direction: "asc" | "desc") =>
      buildReadRows(own, { limit: 1, sort: [{ column, direction }] }).text;
    expect(order("name", "asc")).toMatch(
      /order by lower\(left\(nullif\(q\."name", ''\), 500\)\) asc nulls last, q\."tableurdb_order_0" asc, q\."tableurdb_seq" asc limit/,
    );
    expect(order("paid", "desc")).toMatch(
      /order by \(case when q\."paid" then 1 else 0 end\) desc nulls last, q\."tableurdb_order_0" asc, q\."tableurdb_seq" asc limit/,
    );
    expect(order("seen", "asc")).toMatch(
      /order by q\."seen" asc nulls last, q\."tableurdb_order_0" asc, q\."tableurdb_seq" asc limit/,
    );
  });

  it("names none for a field ordered by anything but its stored value", () => {
    const catalog = catalogFor();
    for (const column of [
      "status",
      "tags",
      "total",
      "client",
      "client_city",
      "codes",
      "code_count",
      "broken",
      "created",
      "gone",
    ]) {
      expect(sortIndexOf(catalog, asc(column))).toBeUndefined();
    }
    for (const column of ["owner", "data", "made"]) {
      expect(sortIndexOf(own, asc(column))).toBeUndefined();
    }
  });

  it("names none on a client's table, which TableurDB does not index", () => {
    const client: EngineTable = {
      ...table,
      storage: "external" as const,
      external: {
        sourceId: "s",
        dialect: "postgres" as const,
        schema: "public",
        name: "clients",
        key: ["id"],
      },
      columns: table.columns.map((column) => ({
        ...column,
        physical: { name: column.name, type: "text", zone: "UTC" },
      })),
    };
    expect(
      sortIndexOf(
        { ...own, table: client, tables: new Map([[client.id, client]]) },
        asc("name"),
      ),
    ).toBeUndefined();
  });

  it("takes a view's first group before its first sort", () => {
    expect(
      firstOrderTerm({
        groupBy: [asc("city")],
        sort: [{ column: "name", direction: "desc" }],
      }),
    ).toEqual(asc("city"));
    expect(firstOrderTerm({ sort: [asc("name")] })).toEqual(asc("name"));
    expect(firstOrderTerm({ groupBy: [], sort: [] })).toBeUndefined();
  });

  it("says which fields hold people or files, through lookups and rollups too", () => {
    const base = catalogFor();
    const added = (
      name: string,
      fieldType: "user" | "created_by" | "attachment",
    ) => ({
      id: name,
      name,
      label: name,
      fieldType,
      config: {},
    });
    const through = (
      name: string,
      target: string,
      fn?: "array_unique" | "counta",
    ) => ({
      id: name,
      name,
      label: name,
      fieldType: fn ? ("rollup" as const) : ("lookup" as const),
      config: { relation: "client", target, ...(fn ? { fn } : {}) },
    });
    const catalog = {
      ...base,
      table: {
        ...base.table,
        columns: [
          ...base.table.columns,
          added("owner", "user"),
          added("maker", "created_by"),
          through("client_owner", "owner"),
          through("client_owners", "owner", "array_unique"),
          through("client_owned", "owner", "counta"),
          through("client_papers", "papers"),
        ],
      },
      tables: new Map([
        ...base.tables,
        [
          CLIENTS_ID,
          {
            ...clients,
            columns: [
              ...clients.columns,
              added("owner", "user"),
              added("papers", "attachment"),
            ],
          },
        ],
      ]),
    };
    expect([...fieldsHolding(catalog, "people").keys()]).toEqual([
      "owner",
      "maker",
      "client_owner",
      "client_owners",
    ]);
    // A file belongs to the table that keeps it, and is named from there.
    expect([...fieldsHolding(catalog, "files")]).toEqual([
      ["client_papers", CLIENTS_ID],
    ]);
    // A lookup of a field hidden from the reader gives them nobody's.
    const access: EngineAccess = {
      readOnly: () => false,
      rowFilter: () => undefined,
      hidden: (tableId, name) => tableId === CLIENTS_ID && name === "papers",
    };
    expect(fieldsHolding({ ...catalog, access }, "files").size).toBe(0);
    expect(fieldsHolding({ ...catalog, access }, "people").size).toBe(4);
  });
});
