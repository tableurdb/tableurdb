import { describe, expect, it } from "vitest";
import type { FormulaExpr, FormulaFn } from "../formula";
import { MARIADB, MYSQL } from "./dialect";
import type { EngineCatalog, EngineTable } from "./engine";
import {
  aggregateOfNothing,
  aggregatesByGroup,
  aggregatesOfField,
  buildAggregates,
  buildGroupAggregates,
  buildReadRows,
  clientSortIndexOf,
  describeColumns,
  type ReadSpec,
} from "./read";

const customers: EngineTable = {
  id: "c",
  storage: "external",
  physicalName: "x_c",
  external: {
    sourceId: "s",
    dialect: "postgres",
    schema: "public",
    name: "customers",
    key: ["id"],
  },
  primaryColumn: "name",
  columns: [
    {
      id: "c1",
      name: "name",
      label: "Name",
      fieldType: "text",
      config: {},
      physical: {
        name: "Full Name",
        type: "character varying(200)",
        zone: "UTC",
      },
    },
  ],
};

const invoices: EngineTable = {
  id: "i",
  storage: "external",
  physicalName: "x_i",
  external: {
    sourceId: "s",
    dialect: "postgres",
    schema: "sales",
    name: "invoices",
    key: ["invoice_no"],
  },
  columns: [
    {
      id: "i1",
      name: "amount",
      label: "Amount",
      fieldType: "number",
      config: {},
      physical: { name: "amount", type: "numeric(12,2)", zone: "UTC" },
    },
    {
      id: "i3",
      name: "status",
      label: "Status",
      fieldType: "single_select",
      config: {},
      physical: { name: "status", type: "invoice_status", zone: "UTC" },
    },
    {
      id: "i4",
      name: "issued",
      label: "Issued",
      fieldType: "datetime",
      config: {},
      physical: {
        name: "issued",
        type: "timestamp(0) without time zone",
        zone: "Europe/Paris",
      },
    },
    {
      id: "i2",
      name: "customer",
      label: "Customer",
      fieldType: "relation_one_to_many",
      config: {},
      relation: {
        kind: "one_to_many",
        direction: "forward",
        targetTableId: "c",
        fkColumn: "customer_id",
      },
    },
  ],
};

const catalog: EngineCatalog = {
  table: invoices,
  tables: new Map([
    ["i", invoices],
    ["c", customers],
  ]),
  readable: () => true,
};

describe("a sort the client's own index serves", () => {
  const physical = (name: string, type: string, neverEmpty = true) => ({
    name,
    type,
    zone: "Europe/Paris",
    ...(neverEmpty ? { neverEmpty } : {}),
  });
  const TYPES = {
    postgres: {
      day: "date",
      whole: "bigint",
      at: "timestamp without time zone",
      float: "double precision",
    },
    mysql: { day: "date", whole: "int", at: "datetime", float: "double" },
    mariadb: { day: "date", whole: "int", at: "datetime", float: "double" },
    sqlserver: { day: "date", whole: "int", at: "datetime2(7)", float: "real" },
    oracle: {
      day: "date",
      whole: "number(10)",
      at: "timestamp(6)",
      float: "binary_double",
    },
  } as const;
  type Name = keyof typeof TYPES;
  const catalogOf = (
    dialect: Name,
    access?: EngineCatalog["access"],
    synced = false,
  ): EngineCatalog => {
    const types = TYPES[dialect];
    const field = (
      name: string,
      fieldType: EngineTable["columns"][number]["fieldType"],
      stored: ReturnType<typeof physical>,
    ) => ({
      id: name,
      name,
      label: name,
      fieldType,
      config: {},
      physical: stored,
    });
    const table: EngineTable = {
      id: "i",
      storage: "external",
      physicalName: "x_i",
      external: {
        sourceId: "s",
        dialect,
        schema: "sales",
        name: "invoices",
        key: ["no"],
        ...(synced ? { synced } : {}),
      },
      columns: [
        field("due", "date", physical("due", types.day)),
        field("paid", "date", physical("paid", types.day, false)),
        field("number", "number", physical("no", types.whole)),
        field("at", "datetime", physical("at", types.at)),
        field("seen", "datetime", physical("seen", types.at, false)),
        field("rate", "number", physical("rate", types.float)),
        field("label", "text", physical("label", "varchar(20)")),
      ],
    };
    return {
      table,
      tables: new Map([["i", table]]),
      readable: () => true,
      ...(access ? { access } : {}),
    };
  };
  const orderOf = (
    dialect: Name,
    sort: NonNullable<ReadSpec["sort"]>,
    access?: EngineCatalog["access"],
    synced = false,
  ): string => {
    const { text } = buildReadRows(catalogOf(dialect, access, synced), {
      limit: 10,
      sort,
    });
    return (
      /^(.*?)(?: limit | offset |$)/s.exec(
        text.split(" order by ").at(-1) ?? "",
      )?.[1] ?? ""
    );
  };
  const by = (column: string, direction: "asc" | "desc" = "desc") => [
    { column, direction },
  ];

  it.each(["postgres", "mysql", "mariadb", "sqlserver"] as const)(
    "asks nothing of empty cells where %s declares none, and ties along",
    (engine) => {
      expect(orderOf(engine, by("due"))).toBe(
        `q."due" desc, q."tableurdb_order_0" desc`,
      );
      expect(orderOf(engine, by("due", "asc"))).toBe(
        `q."due" asc, q."tableurdb_order_0" asc`,
      );
      // An instant is read in the source's zone, and sorted as stored.
      expect(orderOf(engine, by("at"))).toBe(
        `q."tableurdb_o3" desc, q."tableurdb_order_0" desc`,
      );
    },
  );

  it("names a key once", () => {
    expect(orderOf("mariadb", by("number"))).toBe(`q."number" desc`);
    // PostgreSQL's whole numbers are read as decimals, and sorted as stored.
    expect(orderOf("postgres", by("number"))).toBe(`q."tableurdb_o2" desc`);
  });

  it("keeps empty cells last where there may be some", () => {
    expect(orderOf("postgres", by("paid"))).toBe(
      `q."paid" desc nulls last, q."tableurdb_order_0" asc`,
    );
    expect(orderOf("mysql", by("paid"))).toBe(
      `(q."paid" is null), q."paid" desc, q."tableurdb_order_0" asc`,
    );
    // A clock that may be empty: PostgreSQL's index still serves the least
    // first, and MySQL's may hold a zero date, which reads empty.
    expect(orderOf("postgres", by("seen", "asc"))).toBe(
      `q."tableurdb_o4" asc nulls last, q."tableurdb_order_0" asc`,
    );
    expect(orderOf("mysql", by("seen"))).toBe(
      `(q."seen" is null), q."seen" desc, q."tableurdb_order_0" asc`,
    );
    // A float that is no number is read as an empty cell.
    expect(orderOf("postgres", by("rate"))).toContain("nulls last");
    expect(orderOf("sqlserver", by("rate"))).toContain("is null");
    expect(orderOf("oracle", by("rate"))).toContain("is null");
    // So is an empty text.
    expect(orderOf("postgres", by("label"))).toContain("nulls last");
    // The last field sorted by says which way ties go.
    expect(orderOf("postgres", [...by("due"), ...by("paid")])).toBe(
      `q."due" desc, q."paid" desc nulls last, q."tableurdb_order_0" asc`,
    );
  });

  it("puts them first where the sort asks, in each engine's own words", () => {
    const first = (engine: Name, column: string) =>
      orderOf(engine, [{ column, direction: "asc", emptyFirst: true }]);
    expect(first("postgres", "paid")).toBe(
      `q."paid" asc nulls first, q."tableurdb_order_0" asc`,
    );
    for (const engine of ["mysql", "mariadb"] as const) {
      expect(first(engine, "paid"), engine).toBe(
        `(q."paid" is not null), q."paid" asc, q."tableurdb_order_0" asc`,
      );
    }
    for (const engine of ["sqlserver", "oracle"] as const) {
      expect(first(engine, "paid"), engine).toContain(
        `is null then 0 else 1 end), `,
      );
    }
    // A column its database never leaves empty keeps its index.
    expect(first("postgres", "due")).toBe(
      `q."due" asc, q."tableurdb_order_0" asc`,
    );
  });

  it("keeps them last where a reader sees the field on some rows only", () => {
    const access: EngineCatalog["access"] = {
      hidden: () => false,
      readOnly: () => false,
      rowFilter: () => undefined,
      shownOn: (_table, column) =>
        column === "due" || column === "at"
          ? {
              conjunction: "and",
              conditions: [{ column: "paid", op: "is_empty" }],
            }
          : undefined,
    };
    for (const column of ["due", "at"]) {
      expect(orderOf("postgres", by(column), access), column).toBe(
        `q."${column}" desc nulls last, q."tableurdb_order_0" asc`,
      );
    }
  });

  it("sorts a copy as TableurDB's own rows", () => {
    expect(orderOf("postgres", by("due"), undefined, true)).toContain(
      "nulls last",
    );
  });

  describe("the index a view would use", () => {
    const wanted = (
      dialect: Name,
      sort: NonNullable<ReadSpec["sort"]>,
      synced = false,
    ) => clientSortIndexOf(catalogOf(dialect, undefined, synced), { sort });

    it("is of the columns it sorts by, whichever way", () => {
      for (const engine of [
        "postgres",
        "mysql",
        "mariadb",
        "sqlserver",
      ] as const) {
        expect(wanted(engine, by("due")), engine).toEqual(["due"]);
        expect(wanted(engine, by("at", "asc")), engine).toEqual(["at"]);
        expect(wanted(engine, [...by("due"), ...by("at")]), engine).toEqual([
          "due",
          "at",
        ]);
      }
    });

    it("ends with a key, which no two rows share", () => {
      expect(
        wanted("mysql", [...by("due"), ...by("number"), ...by("at")]),
      ).toEqual(["due", "no"]);
    });

    it("is none where an index would not give that order", () => {
      expect(wanted("oracle", by("due"))).toBeUndefined();
      expect(wanted("postgres", [])).toBeUndefined();
      // One that may be empty, a text, a field that is gone.
      for (const column of ["paid", "seen", "label", "nothing"]) {
        expect(wanted("postgres", by(column)), column).toBeUndefined();
        expect(
          wanted("mysql", [...by("due"), ...by(column)]),
          column,
        ).toBeUndefined();
      }
      expect(
        wanted("mysql", [...by("due", "asc"), ...by("at", "desc")]),
      ).toBeUndefined();
      expect(wanted("postgres", by("due"), true)).toBeUndefined();
      expect(
        clientSortIndexOf(catalogOf("mysql"), {
          sort: by("due"),
          groupBy: by("at"),
        }),
      ).toBeUndefined();
    });
  });
});

describe("reading a client's table", () => {
  it("matches a link on the rows it leads to, from the key the row holds", () => {
    const by = (
      op: "has_any_of" | "has_none_of" | "is_empty" | "is_not_empty",
      value?: string[],
    ) => ({
      filter: {
        conjunction: "and" as const,
        conditions: [{ column: "customer", op, value }],
      },
    });
    const where = (spec: Partial<ReadSpec>, from = catalog) => {
      const { text } = buildReadRows(from, { limit: 10, ...spec });
      // No row's list of links is made to be read back, and the table
      // itself is read once.
      expect(text).not.toContain("jsonb_array_elements(");
      expect(text.split(`from "sales"."invoices"`)).toHaveLength(2);
      expect(text).toContain(`r."customer_id" as "tableurdb_l3"`);
      return /\) q where (.*) order by .* limit /.exec(text)?.[1];
    };
    const leads = `exists \\(select 1 from "public"."customers" (t\\d+) where \\1."id" = q."tableurdb_l3"`;
    expect(where(by("is_not_empty"))).toMatch(
      new RegExp(`^\\(${leads}\\)\\)$`),
    );
    expect(where(by("is_empty"))).toMatch(
      new RegExp(`^\\(\\(not ${leads}\\)\\)\\)$`),
    );
    expect(where({ search: "acme" })).toMatch(
      new RegExp(`${leads} and .*"Full Name".* ~\\* `),
    );
    expect(where(by("has_any_of", ["7"]))).toMatch(new RegExp(leads));
    expect(where(by("has_none_of", ["7"]))).toMatch(/^\(\(not /);
  });

  it("finds a link's rows by the foreign key, where its type is known", () => {
    const typed: EngineCatalog = {
      ...catalog,
      table: {
        ...invoices,
        columns: invoices.columns.map((column) =>
          column.name === "customer"
            ? {
                ...column,
                physical: { name: "customer_id", type: "bigint", zone: "UTC" },
              }
            : column,
        ),
      },
    };
    const { text } = buildReadRows(typed, {
      limit: 10,
      filter: {
        conjunction: "and",
        conditions: [{ column: "customer", op: "has_any_of", value: ["7"] }],
      },
    });
    expect(text).toMatch(/q\."tableurdb_l3" in \(\$\d+\) and exists/);
  });

  it("empties a link its rule hides on a row before matching it", () => {
    const ruled: EngineCatalog = {
      ...catalog,
      access: {
        hidden: () => false,
        readOnly: () => false,
        rowFilter: () => undefined,
        shownOn: (table, column) =>
          table === "i" && column === "customer"
            ? {
                conjunction: "and",
                conditions: [{ column: "amount", op: "gt", value: 10 }],
              }
            : undefined,
      },
    };
    const { text } = buildReadRows(ruled, { limit: 10, search: "acme" });
    expect(text).toMatch(
      /\(case when .* then r\."customer_id" end\) as "tableurdb_l3"/,
    );
  });

  it("reads rows by their key, and the rows a link names on one of them", () => {
    const numbered: EngineTable = {
      ...invoices,
      columns: [
        ...invoices.columns,
        {
          id: "i5",
          name: "number",
          label: "Number",
          fieldType: "number",
          config: {},
          physical: { name: "invoice_no", type: "integer", zone: "UTC" },
        },
      ],
    };
    const from = { ...catalog, table: numbered };
    const named = buildReadRows(from, { limit: 10, rowIds: ["1001"] });
    expect(named.text).toMatch(
      /where \(q\."tableurdb_order_0" in \(\$\d+\) and q\."id" = any\(/,
    );
    const back = { ...catalog, table: customers };
    const linked = buildReadRows(back, {
      limit: 10,
      linkedFrom: { from, column: "customer", rowId: "1001" },
    }).text;
    // The customers' own key is asked, not the text of it.
    expect(linked).toMatch(
      /where q\."tableurdb_order_0" in \(select (t\d+)\."id" from "sales"\."invoices" (t\d+) cross join "public"\."customers" \1 where \1\."id" = \2\."customer_id" and \(\2\."invoice_no" in \(\$\d+\) and /,
    );
  });

  it("reads by their ids the linked rows that no one column names", () => {
    const from = { ...catalog, table: invoices };
    const read = (key: string[]) => {
      const target: EngineTable = {
        ...customers,
        external: {
          sourceId: "s",
          dialect: "postgres",
          schema: "public",
          name: "customers",
          key,
          contentSecret: "0".repeat(32),
        },
      };
      const listed: EngineTable = {
        ...invoices,
        columns: invoices.columns.map((column) =>
          column.relation
            ? {
                ...column,
                relation: {
                  ...column.relation,
                  direction: "inverse" as const,
                  fkColumn: "invoice_no",
                },
              }
            : column,
        ),
      };
      const tables = new Map([
        ["i", listed],
        ["c", target],
      ]);
      return buildReadRows(
        { ...from, table: target, tables },
        {
          limit: 10,
          linkedFrom: {
            from: { ...from, table: listed, tables },
            column: "customer",
            rowId: "1001",
          },
        },
      ).text;
    };
    expect(read(["id"])).toContain('where q."tableurdb_order_0" in (select ');
    expect(read(["a", "b"])).toContain('where q."id" in (select ');
    expect(read([])).toContain('where q."id" in (select ');
  });

  it("reads its own table, names rows by their key, and joins on it", () => {
    const sql = buildReadRows(catalog, {
      rowIds: ["1001"],
      sort: [{ column: "amount", direction: "desc" }],
      limit: 50,
    }).text;
    expect(sql).toContain(`from "sales"."invoices" r`);
    expect(sql).toContain(`(r."invoice_no")::text as "id"`);
    // No system columns on a client table.
    expect(sql).toContain(`null::text as "tableurdb_status"`);
    expect(sql).toContain(`null::bigint as "tableurdb_seq"`);
    // The link joins the target's key to the foreign key, as stored.
    expect(sql).toContain(
      `from "public"."customers" t1 where t1."id" = r."customer_id"`,
    );
    expect(sql).toContain(`coalesce((t1."Full Name")::text, '')`);
    // Client columns read in their field's type; a numeric is one already.
    expect(sql).toContain(`r."amount"`);
    expect(sql).not.toContain(`(r."amount")::numeric`);
    expect(sql).toContain(`(r."status")::text`);
    // A date and time without a zone reads in the source's.
    expect(sql).toContain(`(r."issued" at time zone 'Europe/Paris')`);
    expect(sql).toContain(`'id', (t1."id")::text`);
    // Ids are text; ties break on the key.
    expect(sql).not.toContain("::uuid[]");
    expect(sql).toMatch(
      /order by q\."amount" desc nulls last, q\."tableurdb_order_0" asc/,
    );
  });

  describe("a page of an engine that reads the whole table for its links", () => {
    const on = (
      dialect: "mysql" | "mariadb" | "sqlserver" | "oracle",
      key: string[] = ["invoice_no"],
      columns = invoices.columns,
    ): EngineCatalog => {
      const of = (table: EngineTable): EngineTable => {
        if (!table.external) throw new Error("external table expected");
        return { ...table, external: { ...table.external, dialect } };
      };
      const table = of({ ...invoices, columns });
      if (table.external) {
        table.external.key = key;
        table.external.contentSecret = "a".repeat(32);
      }
      return {
        ...catalog,
        table,
        tables: new Map([
          ["i", table],
          ["c", of(customers)],
        ]),
      };
    };
    const page = (from: EngineCatalog, spec: Partial<ReadSpec> = {}) => {
      const { text, values } = buildReadRows(from, { limit: 10, ...spec });
      const [, first, then] =
        /^with "tableurdb_page" as \((.*?)\) (select \(?(?:json_object\(|select ).*)$/.exec(
          text,
        ) ?? [];
      return { text, values, first, then };
    };

    it("finds the page's keys first, then reads the links of its rows", () => {
      for (const dialect of ["mysql", "mariadb"] as const) {
        const { first, then } = page(on(dialect), {
          offset: 20,
          sort: [{ column: "amount", direction: "desc" }],
          filter: {
            conjunction: "and",
            conditions: [{ column: "amount", op: "gt", value: 5 }],
          },
        });
        // Only what the page is found by, and no list of links.
        expect(first).toMatch(
          /^select q\."tableurdb_order_0" from \(select .* from "sales"\."invoices" r\) q where .* order by .* limit /,
        );
        expect(first).toContain(`r."amount"`);
        expect(first).not.toContain("customers");
        expect(first).not.toContain(`r."status"`);
        expect(then).toContain(
          `from "tableurdb_page" p join "sales"."invoices" r on r."invoice_no" = p."tableurdb_order_0") q order by `,
        );
        expect(then).toContain(`"public"."customers"`);
        expect(then).not.toContain(" limit ");
      }
    });

    it("goes by every column of the key", () => {
      expect(page(on("mysql", ["year", "no"])).then).toContain(
        `on r."year" = p."tableurdb_order_0" and r."no" = p."tableurdb_order_1") q`,
      );
    });

    it("reads as one statement where that would spare nothing", () => {
      const plain = invoices.columns.filter((column) => !column.relation);
      const one = (from: EngineCatalog, spec?: Partial<ReadSpec>) =>
        expect(page(from, spec).text).toMatch(/^select /);
      one(on("mysql", ["invoice_no"], plain));
      one(on("mysql"), { fields: ["amount"] });
      // The link is read to sort the rows: nothing is left to put off.
      one(on("mysql"), { sort: [{ column: "customer", direction: "asc" }] });
      one(on("mysql", []));
      one(on("sqlserver"));
      one(on("oracle"));
      one(catalog);
    });

    it("numbers the rows of each group by what orders them alone", () => {
      const plain = invoices.columns.filter((column) => !column.relation);
      const spec: Partial<ReadSpec> = {
        groupBy: [{ column: "amount", direction: "asc" }],
        sort: [{ column: "issued", direction: "desc" }],
        firstOfGroups: 1,
      };
      // Oracle compares none of the types these fields have.
      for (const dialect of ["mysql", "mariadb", "sqlserver"] as const) {
        const { first, then } = page(on(dialect, ["invoice_no"], plain), spec);
        expect(first, dialect).toContain("row_number()");
        expect(first, dialect).toContain(`r."issued"`);
        expect(first, dialect).not.toContain(`r."status"`);
        expect(then, dialect).toContain(`r."status"`);
        // Nothing is left to read: one statement.
        expect(
          page(on(dialect, ["invoice_no"], plain), {
            ...spec,
            fields: ["amount", "issued"],
          }).text,
          dialect,
        ).toMatch(/^select /);
      }
    });

    it("keeps the reader's rows in the page's own search", () => {
      const ruled: EngineCatalog = {
        ...on("mysql"),
        access: {
          hidden: () => false,
          readOnly: () => false,
          rowFilter: (table) =>
            table === "i"
              ? {
                  conjunction: "and",
                  conditions: [{ column: "status", op: "is", value: "paid" }],
                }
              : undefined,
        },
      };
      const { first, values } = page(ruled);
      expect(first).toMatch(/from "sales"\."invoices" r where .*"status"/);
      expect(values).toContain("paid");
    });
  });

  it("refuses to filter or sort a field kept in TableurDB inside the client query", () => {
    const kept: EngineCatalog = {
      ...catalog,
      table: {
        ...catalog.table,
        columns: [
          ...catalog.table.columns,
          {
            id: "i9",
            name: "note",
            label: "Note",
            fieldType: "text",
            config: {},
            physical: {
              name: "note",
              type: "text",
              zone: "UTC",
              controlPlane: true,
            },
          },
        ],
      },
    };
    // Read, it is an empty placeholder the API fills after the page, in
    // the syntax of the engine the page is read from.
    expect(buildReadRows(kept, { limit: 10 }).text).toContain("null::text");
    const external = kept.table.external;
    if (!external) throw new Error("external table expected");
    const onMysql: EngineCatalog = {
      ...kept,
      table: { ...kept.table, external: { ...external, dialect: "mysql" } },
    };
    const mysql = buildReadRows(onMysql, { limit: 10 }).text;
    expect(mysql).toContain("nullif('', '')");
    expect(mysql).not.toContain("null::");
    const on = (op: "is" | "is_empty") => ({
      conjunction: "and" as const,
      conditions: [{ column: "note", op, value: "x" }],
    });
    expect(() => buildReadRows(kept, { limit: 1, filter: on("is") })).toThrow(
      expect.objectContaining({ code: "control_plane_filter" }),
    );
    expect(() =>
      buildReadRows(kept, {
        limit: 1,
        sort: [{ column: "note", direction: "asc" }],
      }),
    ).toThrow(expect.objectContaining({ code: "control_plane_sort" }));
    // In a rule of the table's owner, "is empty" would match the
    // placeholder on every row: the rule keeps none.
    for (const op of ["is", "is_empty"] as const) {
      const ruled: EngineCatalog = {
        ...kept,
        access: {
          hidden: () => false,
          readOnly: () => false,
          rowFilter: () => on(op),
        },
      };
      for (const read of [
        buildReadRows(ruled, { limit: 1 }),
        buildReadRows(kept, { limit: 1, within: on(op) }),
      ]) {
        expect(read.text).toContain("where (1 = 0)");
      }
    }
  });

  it("writes a blank text and a number's text on MySQL as a literal holds its collation", () => {
    // A cast holds the connection's collation as firmly as a column holds
    // its own: beside a text field the two have none, and the engine
    // refuses to compare or sort the value.
    for (const dialect of [MYSQL, MARIADB]) {
      expect(dialect.nullOf("text")).toBe("nullif('', '')");
      expect(dialect.nullOf("number")).toBe("null");
      const text = dialect.numberText("r.`amount`");
      expect(text).toContain("concat(r.`amount`)");
      expect(text).not.toContain(" as char");
    }
  });

  it("binds a backslash on MySQL, where a field's SQL is copied by printing it", () => {
    // To push a condition into the page's subquery, MySQL prints the SQL
    // of the field it names and reads it again: a backslash written in a
    // literal comes back as two, and the condition keeps other rows than
    // the page shows.
    const space = {
      pattern: " ",
      groups: 0,
      caseless: false,
      ambiguous: false,
    };
    for (const [dialect, signs] of [
      [MYSQL, ["\\", "\\\\", "\\$"]],
      [MARIADB, ["\\", "\\\\"]],
    ] as const) {
      const bound: unknown[] = [];
      const bind = (value: unknown) => `$${String(bound.push(value))}`;
      // A replacement read from a field: its signs are escaped as it is read.
      const read = dialect.regexReplace("r.`s`", space, { sql: "r.`t`" }, bind);
      expect(read).not.toContain("\\");
      expect(bound.slice(0, signs.length)).toEqual(signs);
      // One written in the formula is escaped once, in its bound text.
      const written = dialect.regexReplace(
        "r.`s`",
        space,
        [{ text: "a\\b" }, { group: 0 }],
        bind,
      );
      expect(written).not.toContain("\\");
      expect(bound).toContain(dialect === MYSQL ? "a\\\\b$0" : "a\\\\b\\0");
    }
  });

  it("excludes listed client row ids with a bound NOT IN", () => {
    const sql = buildReadRows(catalog, {
      excludeRowIds: ["1001", "1002"],
      limit: 50,
    });
    expect(sql.text).toMatch(/not \(.*q\."id".*\)/);
    expect(sql.values).toContain(JSON.stringify(["1001", "1002"]));
  });

  it("finds no row of TableurDB's own table under a text id", () => {
    const native: EngineTable = {
      id: "n",
      storage: "native",
      physicalName: "t_n",
      columns: [],
    };
    const statement = buildReadRows(
      { table: native, tables: new Map([["n", native]]), readable: () => true },
      { rowIds: ["1001", "0196f0c2-7b8e-7c3a-9f00-000000000001"], limit: 10 },
    );
    expect(statement.text).toContain("::uuid[]");
    expect(statement.values).toContain(
      JSON.stringify(["0196f0c2-7b8e-7c3a-9f00-000000000001"]),
    );
  });

  describe("a page that starts after a row", () => {
    const held = {
      sourceId: "s",
      dialect: "sqlserver" as const,
      schema: "dbo",
      name: "lines",
      key: ["region", "no"],
    };
    const lines: EngineTable = {
      id: "l",
      storage: "external",
      physicalName: "x_l",
      external: held,
      columns: [
        {
          id: "l1",
          name: "region",
          label: "Region",
          fieldType: "text",
          config: {},
          physical: { name: "region", type: "varchar(8)", zone: "UTC" },
        },
        {
          id: "l2",
          name: "no",
          label: "No",
          fieldType: "number",
          config: {},
          physical: { name: "no", type: "int", zone: "UTC" },
        },
      ],
    };
    const read = (table: EngineTable, spec: Partial<ReadSpec>) =>
      buildReadRows(
        { table, tables: new Map([[table.id, table]]), readable: () => true },
        { limit: 1000, ...spec },
      );

    it("starts after its key, in the key's order, and not at a count", () => {
      const single = buildReadRows(catalog, { after: "1000", limit: 1000 });
      expect(single.text).toContain(`((q."tableurdb_order_0" > $1))`);
      expect(single.values[0]).toBe("1000");
      expect(single.text).toMatch(/order by q\."tableurdb_order_0" asc/);
      // Two columns: each compared in its own type on SQL Server.
      const pair = read(lines, { after: '{"k0":"eu","k1":7}' });
      expect(pair.text).toContain(
        `((q."tableurdb_order_0" > cast($1 as varchar(8))) or (q."tableurdb_order_0" = cast($1 as varchar(8)) and q."tableurdb_order_1" > cast($2 as int)))`,
      );
      expect(pair.values.slice(0, 2)).toEqual(["eu", "7"]);
      // Without a key, rows are in their content's order.
      const keyless = read(
        {
          ...lines,
          external: {
            ...held,
            key: [],
            contentSecret: "ab".repeat(16),
          },
        },
        { after: "0cc175b9c0f1b6a831c399e269772661" },
      );
      const secret = "ab".repeat(16);
      expect(keyless.text).not.toContain(secret);
      expect(keyless.text).toContain("convert(varchar(32), $1)");
      expect(keyless.text).toContain(`q."tableurdb_order_0" > $2`);
      expect(keyless.values[0]).toBe(secret);
      expect(keyless.values[1]).toBe("0cc175b9c0f1b6a831c399e269772661");
    });

    it("refuses to start after a row of its own table, or in another order", () => {
      const native: EngineTable = {
        id: "n",
        storage: "native",
        physicalName: "t_n",
        columns: [],
      };
      expect(() => read(native, { after: "x" })).toThrow(
        expect.objectContaining({ code: "invalid_offset" }),
      );
      expect(() =>
        read(lines, {
          after: '{"k0":"eu","k1":7}',
          sort: [{ column: "no", direction: "desc" }],
        }),
      ).toThrow(expect.objectContaining({ code: "invalid_offset" }));
      // A client's copy is read in TableurDB's database, in its own order.
      expect(() =>
        read(
          { ...lines, external: { ...held, synced: true } },
          { after: '{"k0":"eu","k1":7}' },
        ),
      ).toThrow(expect.objectContaining({ code: "invalid_offset" }));
      // An id that names no key is no row to start after.
      expect(() => read(lines, { after: "7" })).toThrow(
        expect.objectContaining({ code: "invalid_row_id" }),
      );
    });
  });

  describe("a row named by its key", () => {
    const keyed = (
      dialect: "sqlserver" | "oracle",
      columns: Array<{ name: string; type: string }>,
    ): EngineTable => ({
      id: "k",
      storage: "external",
      physicalName: "x_k",
      external: {
        sourceId: "s",
        dialect,
        schema: dialect === "sqlserver" ? "dbo" : "SALES",
        name: "visits",
        key: columns.map((column) => column.name),
      },
      columns: columns.map((column, index) => ({
        id: `k${String(index)}`,
        name: column.name.toLowerCase(),
        label: column.name,
        fieldType: "text",
        config: {},
        physical: { name: column.name, type: column.type, zone: "UTC" },
      })),
    });
    const read = (table: EngineTable, spec: Partial<ReadSpec> = {}) =>
      buildReadRows(
        { table, tables: new Map([[table.id, table]]), readable: () => true },
        { limit: 10, ...spec },
      );

    it("writes a SQL Server key whole where its plain text loses part of it", () => {
      for (const [type, name, style] of [
        ["datetime", "datetime", 126],
        ["money", "money", 2],
        ["float(53)", "float", 3],
      ] as const) {
        const ref = /(\w+)\."at" as "tableurdb_order_0"/.exec(
          read(keyed("sqlserver", [{ name: "at", type }])).text,
        )?.[1];
        expect(
          read(keyed("sqlserver", [{ name: "at", type }])).text,
          type,
        ).toContain(
          `(case when cast(cast(${ref ?? ""}."at" as nvarchar(1000)) as ${name}) = ${ref ?? ""}."at" then cast(${ref ?? ""}."at" as nvarchar(1000)) else convert(nvarchar(1000), ${ref ?? ""}."at", ${String(style)}) end) as "id"`,
        );
      }
      // A type whose text is whole keeps the id it always had.
      for (const type of ["int", "nvarchar(20)", "datetime2(3)", "date"]) {
        const text = read(keyed("sqlserver", [{ name: "at", type }])).text;
        expect(text, type).toMatch(
          /cast\(\w+\."at" as nvarchar\(1000\)\) as "id"/,
        );
        expect(text, type).not.toContain("case when cast(cast(");
      }
    });

    it("reads an Oracle date or timestamp as JSON writes it", () => {
      const both = keyed("oracle", [
        { name: "ID", type: "number(10)" },
        { name: "AT", type: "date" },
      ]);
      const past = read(both, { after: '[1,"2026-01-10T08:00:30"]' });
      expect(past.text).toMatch(/cast\(\$\d+ as number\(10\)\)/);
      expect(past.text).toMatch(/cast\(replace\(\$\d+, 'T', ' '\) as date\)/);
      expect(past.values).toContain("2026-01-10T08:00:30");
      const stamped = read(
        keyed("oracle", [
          { name: "ID", type: "number(10)" },
          { name: "AT", type: "timestamp(6)" },
        ]),
        { after: '[1,"2026-01-10T08:00:00.000003"]' },
      );
      expect(stamped.text).toMatch(
        /cast\(replace\(\$\d+, 'T', ' '\) as timestamp\(6\)\)/,
      );
      // SQL Server reads ISO as it is: no replace there.
      const sqlServer = read(
        keyed("sqlserver", [
          { name: "id", type: "int" },
          { name: "at", type: "datetime" },
        ]),
        { after: '{"k0":1,"k1":"2026-01-10T08:00:30.003"}' },
      );
      expect(sqlServer.text).toMatch(/cast\(\$\d+ as datetime\)/);
      expect(sqlServer.text).not.toMatch(/replace\(\$\d+/);
    });
  });

  describe("an Oracle DATE read as a day", () => {
    const orders = (type: string): EngineCatalog => {
      const table: EngineTable = {
        id: "o",
        storage: "external",
        physicalName: "x_o",
        external: {
          sourceId: "s",
          dialect: "oracle",
          schema: "SALES",
          name: "ORDERS",
          key: ["ID"],
        },
        columns: [
          {
            id: "o1",
            name: "shipped",
            label: "Shipped",
            fieldType: "date",
            config: {},
            physical: { name: "SHIPPED", type, zone: "UTC" },
          },
        ],
      };
      return { table, tables: new Map([["o", table]]), readable: () => true };
    };
    const on = (op: "is" | "is_between", value: string | [string, string]) => ({
      conjunction: "and" as const,
      conditions: [{ column: "shipped", op, value }],
    });

    it("filters on the column as stored, so its index serves", () => {
      const exact = buildReadRows(orders("DATE"), {
        limit: 10,
        filter: on("is", "2026-11-07"),
      }).text;
      // The page still shows the day alone.
      expect(exact).toContain(`trunc(r."SHIPPED") as "shipped"`);
      expect(exact).toContain(`r."SHIPPED" as "tableurdb_d0"`);
      expect(exact).toMatch(/q\."tableurdb_d0" >= cast\(\S+ as date\)/);
      expect(exact).not.toMatch(/q\."shipped" >=/);
      const between = buildReadRows(orders("TIMESTAMP(6)"), {
        limit: 10,
        filter: on("is_between", ["2026-11-01", "2026-11-07"]),
      }).text;
      // A time on the last day is still within it.
      expect(between).toMatch(
        /q\."tableurdb_d0" < \(cast\(\S+ as date\) \+ 1\)/,
      );
      expect(between).not.toMatch(/q\."tableurdb_d0" <=/);
    });

    it("keeps comparing the day where the stored value carries a zone", () => {
      const zoned = buildReadRows(orders("TIMESTAMP(6) WITH TIME ZONE"), {
        limit: 10,
        filter: on("is_between", ["2026-11-01", "2026-11-07"]),
      }).text;
      expect(zoned).not.toContain(`"tableurdb_d0"`);
      expect(zoned).toMatch(/q\."shipped" <= cast\(\S+ as date\)/);
    });

    it("reads the time of day beside the day for a seal, and only for one", () => {
      const read = (type: string, timeOfDay?: boolean) =>
        buildReadRows(
          { ...orders(type), ...(timeOfDay ? { timeOfDay } : {}) },
          { limit: 10 },
        ).text;
      expect(read("DATE")).not.toContain("tableurdb_times");
      expect(read("DATE", true)).toContain(
        `'tableurdb_times' value json_object('shipped' value to_char(q."tableurdb_d0", 'HH24:MI:SS')`,
      );
      expect(read("TIMESTAMP(6)", true)).toContain(
        `to_char(q."tableurdb_d0", 'HH24:MI:SS.FF9')`,
      );
      // A zoned value is read as its instant's day: no time is kept apart.
      expect(read("TIMESTAMP(6) WITH TIME ZONE", true)).not.toContain(
        "tableurdb_times",
      );
    });
  });

  describe("a type its field cannot hold whole", () => {
    const numberColumn = (
      dialect: "sqlserver" | "oracle" | "mysql" | "mariadb",
      physicalType: string,
      name = "amount",
    ): EngineCatalog => {
      const table: EngineTable = {
        id: "n",
        storage: "external",
        physicalName: "x_n",
        external: {
          sourceId: "s",
          dialect,
          schema: dialect === "sqlserver" ? "dbo" : "SALES",
          name: "NUMBERS",
          key: ["ID"],
        },
        columns: [
          {
            id: "n1",
            name,
            label: "Amount",
            fieldType: "number",
            config: {},
            physical: {
              name: name.toUpperCase(),
              type: physicalType,
              zone: "UTC",
            },
          },
        ],
      };
      return { table, tables: new Map([["n", table]]), readable: () => true };
    };

    it("reads a MariaDB date and time of any year by one search of its zone's shifts", () => {
      const table: EngineTable = {
        id: "v",
        storage: "external",
        physicalName: "x_v",
        external: {
          sourceId: "s",
          dialect: "mariadb",
          schema: "erp",
          name: "visits",
          key: ["id"],
        },
        columns: [
          {
            id: "v1",
            name: "at",
            label: "At",
            fieldType: "datetime",
            config: {},
            physical: { name: "at", type: "datetime", zone: "Europe/Paris" },
          },
        ],
      };
      const sql = buildReadRows(
        { table, tables: new Map([["v", table]]), readable: () => true },
        { limit: 10 },
      ).text;
      // Outside the span CONVERT_TZ converts, INTERVAL finds the last of
      // Paris's 185 shifts the value has reached, ELT its offset, one of
      // four, by its digit (ADR 0187). Paris left its mean time on 11 March
      // 1911, 3,508,704,000 seconds after the history's origin.
      const at = `cast(r."at" as datetime(6))`;
      expect(sql).toContain(
        `date_sub(${at}, interval elt(ascii(substr('012121212`,
      );
      expect(sql).toContain(
        `interval(timestampdiff(second, '1800-01-01 00:00:00', ${at}), 3508704000, `,
      );
      expect(sql).toContain(", 1)) - 47, 561, 0, 3600, 7200) second)");
      // MariaDB pays for every number a statement names: a condition a
      // shift took some 70 KB to compile.
      expect(sql).not.toMatch(/when cast\(r\."at" as datetime\(6\)\) < '1[89]/);
      expect(sql.length).toBeLessThan(5000);
      // And some 2 MB for each subquery: a column is written in place.
      expect(sql).not.toContain("json_table");
    });

    it("reads a SQL Server float past decimal(38,10) empty, and says so", () => {
      const sql = buildReadRows(numberColumn("sqlserver", "float"), {
        limit: 10,
      }).text;
      expect(sql).toContain(
        `(case when abs(r."AMOUNT") < 1e28 and (r."AMOUNT" = 0 or abs(r."AMOUNT") >= 1e-30) then cast(r."AMOUNT" as decimal(38,10)) end) as "amount"`,
      );
      expect(sql).toContain(
        `(case when not (abs(r."AMOUNT") < 1e28 and (r."AMOUNT" = 0 or abs(r."AMOUNT") >= 1e-30)) then convert(varchar(32), r."AMOUNT", 2) end)`,
      );
    });

    it("reads an Oracle binary float the same way", () => {
      const sql = buildReadRows(numberColumn("oracle", "binary_double"), {
        limit: 10,
      }).text;
      expect(sql).toContain(
        `(case when abs(r."AMOUNT") < 1e28 and (r."AMOUNT" = 0 or abs(r."AMOUNT") >= 1e-30) then cast(r."AMOUNT" as number(38,10)) end) as "amount"`,
      );
      expect(sql).toContain(
        `(case when r."AMOUNT" is not null and not (abs(r."AMOUNT") < 1e28 and (r."AMOUNT" = 0 or abs(r."AMOUNT") >= 1e-30)) then '!' || to_char(r."AMOUNT") end)`,
      );
    });

    it("reads SQL Server geography as its well-known text", () => {
      const table: EngineTable = {
        id: "g",
        storage: "external",
        physicalName: "x_g",
        external: {
          sourceId: "s",
          dialect: "sqlserver",
          schema: "dbo",
          name: "PLACES",
          key: ["ID"],
        },
        columns: [
          {
            id: "g1",
            name: "shape",
            label: "Shape",
            fieldType: "text",
            config: {},
            physical: { name: "SHAPE", type: "geography", zone: "UTC" },
          },
        ],
      };
      const sql = buildReadRows(
        { table, tables: new Map([["g", table]]), readable: () => true },
        { limit: 10 },
      ).text;
      expect(sql).toContain(`r."SHAPE".STAsText() as "shape"`);
    });

    it("reads a MySQL bit as binary text and a geometry as its text", () => {
      const table: EngineTable = {
        id: "m",
        storage: "external",
        physicalName: "x_m",
        external: {
          sourceId: "s",
          dialect: "mysql",
          schema: "sales",
          name: "flags",
          key: ["id"],
        },
        columns: [
          {
            id: "m1",
            name: "flags",
            label: "Flags",
            fieldType: "text",
            config: {},
            physical: { name: "flags", type: "bit(4)", zone: "UTC" },
          },
          {
            id: "m2",
            name: "place",
            label: "Place",
            fieldType: "text",
            config: {},
            physical: { name: "place", type: "point", zone: "UTC" },
          },
        ],
      };
      const sql = buildReadRows(
        { table, tables: new Map([["m", table]]), readable: () => true },
        { limit: 10 },
      ).text;
      expect(sql).toContain(`lpad(bin(r."flags"), 4, '0') as "flags"`);
      expect(sql).toContain(`st_astext(r."place") as "place"`);
    });

    it("sums SQL Server's whole numbers and money as decimals", () => {
      for (const type of ["int", "bigint", "smallint", "tinyint", "money"]) {
        const sql = buildAggregates(numberColumn("sqlserver", type), {}, [
          { column: "amount", fn: "sum" },
          { column: "amount", fn: "avg" },
        ]).text;
        expect(sql).toContain(`sum(cast(q."amount" as decimal(38,10)))`);
        expect(sql).toContain(`avg(cast(q."amount" as decimal(38,10)))`);
      }
      const exact = buildAggregates(
        numberColumn("sqlserver", "decimal(12,2)"),
        {},
        [{ column: "amount", fn: "sum" }],
      ).text;
      expect(exact).toContain(`sum(q."amount")`);
    });

    it("writes a sum SQL Server widened without the zeros it added", () => {
      const sum = (type: string) =>
        buildAggregates(numberColumn("sqlserver", type), {}, [
          { column: "amount", fn: "sum" },
        ]).text;
      expect(sum("int")).toContain("rtrim(");
      // A decimal's own scale is the client's, and is kept.
      expect(sum("decimal(12,2)")).not.toContain("rtrim(");
    });

    it("writes SQL Server's deviation as a number, or not at all", () => {
      const spread = buildAggregates(
        numberColumn("sqlserver", "decimal(12,2)"),
        {},
        [{ column: "amount", fn: "std_dev" }],
      ).text;
      // No exponent: a float's own text has one from a million on.
      expect(spread).toMatch(/when abs\(f\.v\) < 9\.9e19 then .+rtrim\(/);
      expect(spread).toContain("when abs(f.v) < 1e28 then");
    });

    it("counts texts apart as groups do, and bytes as they are", () => {
      const unique = (
        dialect: "mysql" | "sqlserver" | "oracle",
        type: string,
      ) => {
        const catalog = numberColumn(dialect, type);
        for (const column of catalog.table.columns) {
          if (column.name === "amount") column.fieldType = "text";
        }
        return buildAggregates(catalog, {}, [
          { column: "amount", fn: "count_unique" },
        ]).text;
      };
      expect(unique("sqlserver", "nvarchar(20)")).toMatch(
        /count\(distinct case when .+ then q\."amount" collate \w+BIN2? end\)/i,
      );
      expect(unique("mysql", "varchar(20)")).toMatch(
        /count\(distinct case when .+ collate utf8mb4_bin end\)/,
      );
      expect(unique("sqlserver", "varbinary(20)")).toContain(
        `then q."amount" end)`,
      );
    });

    it("leaves a figure empty when a value no decimal holds is in it", () => {
      for (const [dialect, type] of [
        ["sqlserver", "float"],
        ["oracle", "binary_double"],
      ] as const) {
        const catalog = numberColumn(dialect, type);
        const sum = buildAggregates(catalog, {}, [
          { column: "amount", fn: "sum" },
        ]).text;
        expect(sum).toMatch(
          /case when count\(q\."tableurdb_e\d+"\) = 0 then sum\(/,
        );
        const grouped = buildGroupAggregates(
          catalog,
          {},
          { groups: ["amount"], item: { column: "amount", fn: "max" } },
        ).text;
        expect(grouped).toMatch(
          /case when count\(q\."tableurdb_e\d+"\) = 0 then max\(/,
        );
        const empties = buildAggregates(catalog, {}, [
          { column: "amount", fn: "count_empty" },
        ]).text;
        expect(empties).toMatch(
          /q\."amount" is null and q\."tableurdb_e\d+" is null/,
        );
        expect(empties).not.toContain(`count(q."tableurdb_e`);
      }
    });

    it("compares a value past a decimal by what is stored", () => {
      const filter = {
        conjunction: "and" as const,
        conditions: [{ column: "amount", op: "gt" as const, value: "100" }],
      };
      const sqlServer = buildReadRows(numberColumn("sqlserver", "float"), {
        limit: 5,
        filter,
      }).text;
      expect(sqlServer).toMatch(/where \(\(q\."tableurdb_n\d+" >/);
      const oracle = buildReadRows(numberColumn("oracle", "binary_double"), {
        limit: 5,
        filter,
      }).text;
      expect(oracle).toContain(`r."AMOUNT" is not nan`);
      const exact = buildReadRows(numberColumn("sqlserver", "decimal(12,2)"), {
        limit: 5,
        filter,
      }).text;
      expect(exact).not.toContain("tableurdb_n");
    });

    it("guards no figure of a type every read holds", () => {
      const sql = buildAggregates(
        numberColumn("sqlserver", "decimal(12,2)"),
        {},
        [
          { column: "amount", fn: "sum" },
          { column: "amount", fn: "count_empty" },
        ],
      ).text;
      expect(sql).not.toContain("tableurdb_e");
    });

    it("says the same of a formula that gives one, and not of its length", () => {
      const catalog = numberColumn("oracle", "clob");
      const [stored] = catalog.table.columns;
      if (!stored) throw new Error("no column");
      stored.fieldType = "long_text";
      const formula = (name: string, expr: FormulaExpr) => ({
        id: name,
        name,
        label: name,
        fieldType: "formula" as const,
        config: { expr },
      });
      const notes: FormulaExpr = { op: "col", name: "amount" };
      const table: EngineTable = {
        ...catalog.table,
        columns: [
          ...catalog.table.columns,
          formula("as_is", notes),
          formula("again", { op: "col", name: "as_is" }),
          formula("size", { op: "call", fn: "len", args: [notes] }),
          formula("picked", {
            op: "call",
            fn: "switch",
            args: [notes, { op: "str", value: "a" }, { op: "str", value: "b" }],
          }),
        ],
      };
      const withFormulas: EngineCatalog = {
        ...catalog,
        table,
        tables: new Map([[table.id, table]]),
      };
      const fields = new Map(
        describeColumns(withFormulas).map((field) => [field.name, field]),
      );
      expect(fields.get("as_is")?.noCompare).toBe(true);
      expect(fields.get("again")?.noCompare).toBe(true);
      expect(fields.get("size")?.noCompare).toBeUndefined();
      expect(fields.get("picked")?.noCompare).toBeUndefined();
    });

    it("makes a short text a large one beside it, and compares them", () => {
      const catalog = numberColumn("oracle", "clob");
      const [stored] = catalog.table.columns;
      if (!stored) throw new Error("no column");
      stored.fieldType = "long_text";
      const notes: FormulaExpr = { op: "col", name: "amount" };
      const of = (expr: FormulaExpr): EngineCatalog => {
        const table: EngineTable = {
          ...catalog.table,
          columns: [
            ...catalog.table.columns,
            {
              id: "f",
              name: "f",
              label: "f",
              fieldType: "formula",
              config: { expr },
            },
          ],
        };
        return { ...catalog, table, tables: new Map([[table.id, table]]) };
      };
      const chosen = buildReadRows(
        of({
          op: "if",
          cond: { op: "bool", value: true },
          then: notes,
          else: { op: "str", value: "none" },
        }),
        { limit: 5 },
      ).text;
      expect(chosen).toContain("to_clob(");
      const same = buildReadRows(
        of({ op: "eq", left: notes, right: { op: "str", value: "a" } }),
        { limit: 5 },
      ).text;
      expect(same).toContain("dbms_lob.compare(");
    });

    it("brings a choice's texts to Oracle's national character set beside a column of it", () => {
      // A CASE takes its results in one character set: ORA-12704 else.
      const chosen = (
        physicalType: string,
        expr: FormulaExpr,
        guardedJoins = false,
      ): string => {
        const catalog = numberColumn("oracle", physicalType);
        const [stored] = catalog.table.columns;
        if (!stored) throw new Error("no column");
        stored.fieldType = "text";
        const table: EngineTable = {
          ...catalog.table,
          columns: [
            ...catalog.table.columns,
            {
              id: "f",
              name: "f",
              label: "f",
              fieldType: "formula",
              config: { expr },
            },
          ],
        };
        return buildReadRows(
          {
            ...catalog,
            table,
            tables: new Map([[table.id, table]]),
            guardedJoins,
          },
          { limit: 5 },
        ).text;
      };
      const held: FormulaExpr = { op: "col", name: "amount" };
      const none: FormulaExpr = { op: "str", value: "none" };
      const yes: FormulaExpr = { op: "bool", value: true };
      const choice: FormulaExpr = {
        op: "if",
        cond: yes,
        then: { op: "call", fn: "upper", args: [held] },
        else: none,
      };
      for (const type of ["nvarchar2(20)", "nchar(4)"]) {
        const sql = chosen(type, choice);
        expect(sql.match(/to_nchar\(/g), type).toHaveLength(2);
        expect(sql, type).not.toContain("to_clob(");
      }
      const switched = chosen("nvarchar2(20)", {
        op: "call",
        fn: "switch",
        args: [none, none, held, none],
      });
      expect(switched.match(/to_nchar\(/g)).toHaveLength(2);
      // What the choice only compares, or counts, brings nothing with it.
      expect(chosen("varchar2(20)", choice)).not.toContain("to_nchar(");
      expect(
        chosen("nvarchar2(20)", {
          op: "if",
          cond: { op: "eq", left: held, right: none },
          then: none,
          else: { op: "str", value: "other" },
        }),
      ).not.toContain("to_nchar(");
      // A large object beside it decides: both are made one.
      const large = chosen("nclob", choice);
      expect(large).toContain("to_clob(");
      expect(large).not.toContain("to_nchar(");
      // A read done again after the engine raised tests each result's
      // length first, and says of one too long that it is.
      expect(chosen("nvarchar2(20)", choice)).not.toContain("length2(");
      const guarded = chosen("nvarchar2(20)", choice, true);
      expect(guarded).toContain("to_nchar((case when not (length2(");
      expect(guarded).toContain(
        "* 2 > (select case when lengthb(rpad('x', 4001, 'x')) > 4000 then 32767 else 4000 end from dual)) then ('!' || 'Text too long') end)",
      );
      const plain = chosen("varchar2(20)", choice, true);
      expect(plain).not.toContain("length2(");
    });

    describe("texts of two collations, put together by a formula", () => {
      /** The SQL of a formula over a text, a JSON, a number and a lookup. */
      const made = (
        dialect: "mysql" | "mariadb" | "sqlserver" | "oracle",
        expr: FormulaExpr,
      ): string => {
        const base = numberColumn(dialect, "varchar(20)", "t");
        const column = (
          name: string,
          fieldType: "text" | "long_text" | "number",
          type: string,
        ) => ({
          id: name,
          name,
          label: name,
          fieldType,
          config: {},
          physical: { name: name.toUpperCase(), type, zone: "UTC" },
        });
        const table: EngineTable = {
          ...base.table,
          columns: [
            column("t", "text", "varchar(20)"),
            column("j", "long_text", dialect === "mysql" ? "json" : "text"),
            column("n", "number", "int"),
            {
              id: "f",
              name: "f",
              label: "f",
              fieldType: "formula",
              config: { expr },
            },
          ],
        };
        return (
          buildReadRows(
            { ...base, table, tables: new Map([[table.id, table]]) },
            { limit: 5 },
          ).columns.find((item) => item.name === "f")?.sql ?? ""
        );
      };
      const col = (name: string): FormulaExpr => ({ op: "col", name });
      const str = (value: string): FormulaExpr => ({ op: "str", value });
      const call = (fn: FormulaFn, ...args: FormulaExpr[]): FormulaExpr => ({
        op: "call",
        fn,
        args,
      });
      const and = (left: FormulaExpr, right: FormulaExpr): FormulaExpr => ({
        op: "concat",
        left,
        right,
      });
      const list = call("text_split", str("a,b"), str(","));
      const listed = call("array_join", list, str("+"));
      const yields = (sql: string) =>
        sql.match(/json_unquote\(json_quote\(/g)?.length ?? 0;

      it("has the session's text yield to the column's on MySQL and MariaDB", () => {
        for (const dialect of ["mysql", "mariadb"] as const) {
          for (const [what, expr] of [
            ["a list joined", and(col("t"), listed)],
            ["a list shown as text", and(col("t"), list)],
            ["a key", and(call("record_id"), col("t"))],
            ["CONCAT", call("concat", col("t"), str("-"), listed)],
            ["IF", call("if", call("true"), listed, col("t"))],
            ["SWITCH", call("switch", col("n"), str("1"), col("t"), listed)],
            ["SUBSTITUTE", call("substitute", col("t"), str("a"), listed)],
            ["REPLACE", call("replace", col("t"), str("1"), str("1"), listed)],
            [
              "REGEX_REPLACE",
              call("regex_replace", col("t"), str("a"), listed),
            ],
            ["a separator", call("array_join", list, col("t"))],
            [
              "through UPPER",
              and(call("lower", col("t")), call("upper", listed)),
            ],
          ] satisfies Array<[string, FormulaExpr]>) {
            expect(made(dialect, expr), `${dialect}, ${what}`).toContain(
              "json_unquote(json_quote(",
            );
          }
        }
        // A MySQL JSON is read by a cast, as a key is.
        expect(yields(made("mysql", and(col("t"), col("j"))))).toBe(1);
      });

      it("leaves a text that meets no column's as it was", () => {
        for (const dialect of ["mysql", "mariadb"] as const) {
          for (const [what, expr] of [
            ["alone", listed],
            ["beside a literal", and(str("x"), listed)],
            ["beside a number's", and(col("n"), listed)],
            ["two of the session's", and(call("record_id"), call("record_id"))],
            ["two columns", and(col("t"), call("upper", col("t")))],
            ["a list only counted", and(col("t"), call("counta", list))],
            [
              "one only compared",
              call(
                "if",
                { op: "eq", left: col("t"), right: listed },
                str("a"),
                str("b"),
              ),
            ],
          ] satisfies Array<[string, FormulaExpr]>) {
            expect(yields(made(dialect, expr)), `${dialect}, ${what}`).toBe(0);
          }
        }
        expect(yields(made("mariadb", and(col("t"), col("j"))))).toBe(0);
        // What met the column inside a choice is the column's already.
        const met = call("if", call("true"), and(col("t"), listed), str("no"));
        expect(yields(made("mysql", and(met, str("!"))))).toBe(1);
        expect(yields(made("mysql", and(met, col("t"))))).toBe(1);
      });

      it("reads a list's values on SQL Server as texts that name no collation", () => {
        // Their document names one (BIN2): beside a column of another, the
        // whole statement is refused, the page with it. Unicode first: an
        // instant's text is one byte a character.
        const joined = made("sqlserver", and(col("t"), listed));
        expect(joined).toMatch(
          /concat\(\w+s\.x, cast\(cast\(cast\(\w+\.v as nvarchar\(max\)\) as varbinary\(max\)\) as nvarchar\(max\)\)\)/,
        );
        // The separator is read from VALUES: no aggregate takes a column of
        // the page's row beside its own.
        expect(made("sqlserver", call("array_join", list, col("t")))).toMatch(
          /cross join \(values \(.*"T".*\)\) \w+s\(x\)/,
        );
      });

      it("changes nothing where the engine needs none", () => {
        const sql = made("oracle", and(col("t"), listed));
        expect(sql).not.toContain("json_unquote(");
        expect(sql).not.toContain("varbinary");
      });
    });

    it("compares no large object on Oracle, and says so of the field", () => {
      const catalog = numberColumn("oracle", "clob");
      const [column] = catalog.table.columns;
      if (column) column.fieldType = "long_text";
      expect(describeColumns(catalog)[0]).toMatchObject({
        noCompare: true,
        noGroup: true,
      });
      const refused = { code: "not_comparable" };
      expect(() =>
        buildReadRows(catalog, {
          limit: 5,
          sort: [{ column: "amount", direction: "asc" }],
        }),
      ).toThrow(expect.objectContaining(refused));
      expect(() =>
        buildReadRows(catalog, {
          limit: 5,
          filter: {
            conjunction: "and",
            conditions: [{ column: "amount", op: "is", value: "a" }],
          },
        }),
      ).toThrow(expect.objectContaining(refused));
      expect(() =>
        buildAggregates(catalog, {}, [
          { column: "amount", fn: "count_unique" },
        ]),
      ).toThrow(expect.objectContaining(refused));
      // A pattern reads it, and so does a count of what is filled.
      expect(
        buildReadRows(catalog, {
          limit: 5,
          filter: {
            conjunction: "and",
            conditions: [{ column: "amount", op: "contains", value: "a" }],
          },
        }).text,
      ).toContain("like");
      expect(() =>
        buildAggregates(catalog, {}, [
          { column: "amount", fn: "count_filled" },
        ]),
      ).not.toThrow();
      expect(
        aggregatesOfField({ kind: "text", noCompare: true }),
      ).not.toContain("count_unique");
      expect(aggregatesOfField({ kind: "text" })).toContain("count_unique");
    });

    it("gives each group every figure but the median, and zero where none is counted", () => {
      expect(aggregatesOfField({ kind: "number" })).toContain("median");
      expect(aggregatesByGroup({ kind: "number" })).not.toContain("median");
      expect(aggregatesByGroup({ kind: "number" })).toContain("sum");
      expect(aggregateOfNothing("count_filled")).toBe(0);
      expect(aggregateOfNothing("sum")).toBeNull();
    });

    it("reads what Oracle and SQL Server show as text, as text", () => {
      const read = (dialect: "oracle" | "sqlserver", type: string) =>
        buildReadRows(numberColumn(dialect, type), { limit: 5 }).text;
      expect(read("oracle", "raw(8)")).toContain(`rawtohex(r."AMOUNT")`);
      expect(read("oracle", "blob")).toContain("dbms_lob.substr");
      expect(read("oracle", "interval day(2) to second(6)")).toContain(
        `to_char(r."AMOUNT")`,
      );
      expect(read("oracle", "boolean")).toContain(
        `case when r."AMOUNT" then 1 when not r."AMOUNT" then 0 end`,
      );
      expect(read("sqlserver", "xml")).toContain("as nvarchar(max))");
      expect(read("sqlserver", "hierarchyid")).toContain(".ToString()");
      expect(read("sqlserver", "uniqueidentifier")).toContain("as char(36))");
      expect(read("sqlserver", "sql_variant")).toContain("as nvarchar(4000))");
      expect(read("sqlserver", "rowversion")).toContain("varchar(18)");
      expect(read("sqlserver", "time(7)")).toContain("as varchar(16))");
    });
  });
});
