import { describe, expect, it } from "vitest";
import type { EngineColumn, EngineTable } from "./engine";
import {
  buildCopyCreate,
  buildCopyDiff,
  buildCopyDrop,
  buildCopyInsert,
  buildCopyUpsert,
  buildCopySwap,
  copyColumns,
  copyRow,
  copyTable,
} from "./sync";

const TABLE_ID = "01a1bb33-cdda-724a-ad41-7b2a0c980c42";

function column(
  name: string,
  fieldType: string,
  extra: Partial<EngineColumn> = {},
): EngineColumn {
  return {
    id: name,
    name: `f_${name}`,
    label: name,
    fieldType,
    physical: { name, type: "text", zone: "UTC" },
    ...extra,
  } as EngineColumn;
}

const table = {
  id: TABLE_ID,
  storage: "external",
  physicalName: "x",
  external: {
    sourceId: "s",
    dialect: "mysql",
    schema: "erp",
    name: "order_lines",
    key: ["order_id", "line_no"],
  },
  columns: [
    column("order_id", "relation_one_to_many", {
      relation: {
        kind: "one_to_many",
        direction: "forward",
        targetTableId: "o",
      },
    }),
    column("line_no", "number"),
    column("product_id", "relation_one_to_many", {
      relation: {
        kind: "one_to_many",
        direction: "forward",
        targetTableId: "p",
      },
    }),
    column("qty", "number"),
    column("shipped", "datetime"),
    column("total", "formula", { physical: undefined }),
  ],
} as unknown as EngineTable;

const declared = new Map([
  ["order_id", "int"],
  ["line_no", "smallint unsigned"],
  ["product_id", "varchar(12)"],
  ["qty", "decimal(10,2)"],
  ["shipped", "datetime(3)"],
]);

describe("copies of synced tables", () => {
  it("keeps the id, the key, and each stored field in TableurDB's types", () => {
    expect(
      copyColumns(table, declared).map((item) => [item.name, item.type]),
    ).toEqual([
      ["tableurdb_id", "text"],
      ["order_id", "bigint"],
      ["line_no", "bigint"],
      ["product_id", "text"],
      ["qty", "numeric"],
      ["shipped", "timestamptz"],
    ]);
  });

  it("reads an unsigned key as a number, in one pass on a long type", () => {
    const keyOf = (type: string) =>
      copyColumns(table, new Map([...declared, ["order_id", type]])).find(
        (item) => item.name === "order_id",
      )?.type;
    expect(keyOf("int   UNSIGNED")).toBe("bigint");
    expect(keyOf("intunsigned")).toBe("text");
    const started = performance.now();
    expect(keyOf(`int${" ".repeat(200_000)}x`)).toBe("text");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("keeps a JSON document as the text it arrives as", () => {
    // A document reaches the copy as its text: kept as jsonb, the copy
    // would hold a JSON string of it, and read it back in quotes.
    const documented = {
      ...table,
      columns: [
        ...table.columns,
        column("details", "json", {
          physical: { name: "details", type: "json", zone: "UTC" },
        }),
      ],
    } as unknown as EngineTable;
    expect(
      copyColumns(documented, declared)
        .map((item) => [item.name, item.type])
        .at(-1),
    ).toEqual(["details", "text"]);
  });

  it("takes the key from the id and a link's key from its cell", () => {
    const columns = copyColumns(table, declared);
    expect(
      copyRow(
        columns,
        {
          id: "[7, 2]",
          f_order_id: [{ id: "7", label: "Order 7" }],
          f_line_no: "2",
          f_product_id: "SKU-1",
          f_qty: "3.50",
          f_shipped: null,
          f_total: "99",
        },
        ["7", "2"],
      ),
    ).toEqual({
      tableurdb_id: "[7, 2]",
      order_id: "7",
      line_no: "2",
      product_id: "SKU-1",
      qty: "3.50",
      shipped: null,
    });
  });

  it("loads beside the copy, then swaps names and indexes", () => {
    const columns = copyColumns(table, declared);
    const next = copyTable(TABLE_ID, true);
    const current = copyTable(TABLE_ID);
    expect(current).toBe("t_01a1bb33cdda724aad417b2a0c980c42");
    const created = buildCopyCreate(TABLE_ID, columns).map((s) => s.text);
    expect(created[1]).toContain(
      `constraint "${next}_pkey" primary key ("tableurdb_id")`,
    );
    expect(created.slice(2)).toEqual([
      // A foreign key in the key is indexed by the key's index.
      `create index "${next}_k" on "tableurdb_sync"."${next}" ("order_id", "line_no")`,
      `create index "${next}_f0" on "tableurdb_sync"."${next}" ("product_id")`,
    ]);
    expect(buildCopyInsert(TABLE_ID, columns, []).text).toContain(
      'on conflict ("tableurdb_id") do nothing',
    );
    const upsert = buildCopyUpsert(TABLE_ID, columns, []).text;
    expect(upsert).toContain('on conflict ("tableurdb_id") do update set');
    // It answers with the rows the copy did not hold.
    expect(upsert).toMatch(
      /select g\."tableurdb_id" as "id" from given g where not exists \(select 1 from "tableurdb_sync"\."\w+" c where c\."tableurdb_id" = g\."tableurdb_id"\)$/,
    );
    expect(buildCopySwap(TABLE_ID, columns).map((s) => s.text)).toEqual([
      `drop table if exists "tableurdb_sync"."${current}"`,
      `alter table "tableurdb_sync"."${next}" rename to "${current}"`,
      `alter index "tableurdb_sync"."${next}_pkey" rename to "${current}_pkey"`,
      `alter index "tableurdb_sync"."${next}_k" rename to "${current}_k"`,
      `alter index "tableurdb_sync"."${next}_f0" rename to "${current}_f0"`,
    ]);
  });
});

describe("a copy's columns, rows and name", () => {
  it("reads a key's declared type with the spaces around it", () => {
    const columns = copyColumns(
      table,
      new Map([...declared, ["order_id", " int "]]),
    );
    expect(columns.find((each) => each.name === "order_id")?.type).toBe(
      "bigint",
    );
  });

  it("copies a column once, whichever fields read it, and never over its id", () => {
    const twice = {
      ...table,
      external: { ...table.external, key: [] },
      columns: [
        column("qty", "number"),
        column("again", "number", {
          physical: { name: "qty", type: "text", zone: "UTC" },
        }),
        column("tableurdb_id", "text"),
      ],
    } as unknown as EngineTable;
    expect(copyColumns(twice, new Map()).map((each) => each.name)).toEqual([
      "tableurdb_id",
      "qty",
    ]);
  });

  it("refuses, by its code, a table TableurDB keeps", () => {
    expect(() =>
      copyColumns({ ...table, external: undefined }, declared),
    ).toThrow(expect.objectContaining({ code: "internal_error" }));
  });

  it("names a copy only after a table's id, whole", () => {
    expect(copyTable(TABLE_ID)).toBe("t_01a1bb33cdda724aad417b2a0c980c42");
    for (const id of [
      `x${TABLE_ID}`,
      `${TABLE_ID}x`,
      `${TABLE_ID.slice(0, 35)}"; drop table t; --`,
    ]) {
      expect(() => copyTable(id), id).toThrow(
        expect.objectContaining({ code: "internal_error" }),
      );
    }
  });

  it("drops the copy being loaded, then the one read, and nothing else", () => {
    expect(buildCopyDrop(TABLE_ID)).toEqual([
      {
        text: 'drop table if exists "tableurdb_sync"."n_01a1bb33cdda724aad417b2a0c980c42"',
        values: [],
      },
      {
        text: 'drop table if exists "tableurdb_sync"."t_01a1bb33cdda724aad417b2a0c980c42"',
        values: [],
      },
    ]);
    expect(() => buildCopyDrop("t; drop schema public")).toThrow(
      expect.objectContaining({ code: "internal_error" }),
    );
  });

  it("keeps a link's key, read from its cell as the engine gives it", () => {
    const linked = (cell: unknown) =>
      copyRow(copyColumns(table, declared), { id: "x", f_product_id: cell }, [
        "7",
        "2",
      ]).product_id;
    expect(linked([{ id: "SKU-1", label: "Shoe" }])).toBe("SKU-1");
    expect(linked(["SKU-2"])).toBe("SKU-2");
    expect(linked([])).toBeNull();
    expect(linked(null)).toBeNull();
    expect(linked("SKU-3")).toBe("SKU-3");
  });
});

describe("buildCopyDiff", () => {
  /** How many arguments each `jsonb_build_object` of a statement is given. */
  function argumentCounts(text: string): number[] {
    return text
      .split("jsonb_build_object(")
      .slice(1)
      .map((call) => {
        const inner = call.slice(0, call.indexOf(")"));
        return inner === "" ? 0 : inner.split(", ").length;
      });
  }

  const names = (count: number) =>
    Array.from({ length: count }, (_, index) => `c${String(index)}`);

  it.each([1, 40, 41, 49, 50, 51, 300])(
    "compares %i columns without passing a call's limit of arguments",
    (count) => {
      const { text } = buildCopyDiff(TABLE_ID, names(count), 201);
      const counts = argumentCounts(text);
      expect(Math.max(...counts)).toBeLessThanOrEqual(100);
      // Both sides name every column once.
      expect(counts.reduce((sum, item) => sum + item, 0)).toBe(count * 4);
      for (const name of names(count)) {
        expect(text).toContain(`n."${name}"`);
        expect(text).toContain(`o."${name}"`);
      }
    },
  );

  it("still compares a table with no column in common", () => {
    const { text } = buildCopyDiff(TABLE_ID, [], 201);
    expect(text).toContain("jsonb_build_object() is distinct from");
  });

  it("escapes a column's name as a key of the comparison", () => {
    const { text } = buildCopyDiff(TABLE_ID, ["it's"], 201);
    expect(text).toContain(`'it''s', n."it's"`);
  });
});
