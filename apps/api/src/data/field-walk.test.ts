import type { FormulaExpr } from "@tableurdb/core";
import type { ColumnRow, RelationRow, TableRow } from "@tableurdb/db";
import { describe, expect, it } from "vitest";
import type { CatalogRows } from "./engine.js";
import { changedWith, changedWithout } from "./field-walk.js";

const col = (name: string): FormulaExpr => ({ op: "col", name });
const twice = (name: string): FormulaExpr => ({
  op: "mul",
  left: col(name),
  right: { op: "num", value: 2 },
});

/** A field, by its table and its name, which are its identifier too. */
const field = (
  at: string,
  fieldType: string,
  config: object = {},
  more: Partial<ColumnRow> = {},
) => {
  const [tableId = "", name = ""] = at.split(".");
  return {
    id: at,
    tableId,
    name,
    physicalName: name,
    fieldType,
    config,
    isPrimary: false,
    externalType: null,
    externalSide: false,
    externalControlPlane: false,
    externalWritable: false,
    externalInsertable: false,
    ...more,
  } as unknown as ColumnRow;
};
const link = (from: string, to: string) =>
  ({ fromColumnId: from, toTableId: to }) as RelationRow;
const primary = { isPrimary: true };

/** Orders and their lines, which a link joins both ways, each under a client. */
const LINE_ORDER = "00000000-0000-4000-8000-000000000001";
const shop: CatalogRows = {
  tables: ["orders", "lines", "clients"].map(
    (id) => ({ id, externalKey: null }) as unknown as TableRow,
  ),
  columns: [
    field("orders.title", "text", {}, primary),
    // Read by a formula that comes before it.
    field("orders.taxed", "formula", { expr: twice("total") }),
    field("orders.total", "rollup", {
      relation: "lines",
      target: "amount",
      fn: "sum",
    }),
    field("orders.sent", "rollup", {
      relation: "lines",
      target: "qty",
      fn: "sum",
      filter: {
        conjunction: "and",
        conditions: [{ column: "stage", op: "is", value: "Sent" }],
      },
    }),
    field("orders.lines", "relation_one_to_many", { inverseOf: LINE_ORDER }),
    field("orders.client", "relation_one_to_many"),
    field("orders.client_mail", "lookup", {
      relation: "client",
      target: "mail",
    }),
    field("lines.what", "text", {}, primary),
    field("lines.stage", "text"),
    field("lines.qty", "number"),
    field("lines.price", "number"),
    field("lines.amount", "formula", { expr: twice("price") }),
    field("lines.order", "relation_one_to_many", {}, { id: LINE_ORDER }),
    field("lines.order_total", "lookup", {
      relation: "order",
      target: "taxed",
    }),
    field("lines.order_title", "lookup", {
      relation: "order",
      target: "title",
    }),
    field("clients.name", "text", {}, primary),
    field("clients.mail", "email"),
  ],
  relations: [
    link("orders.lines", "lines"),
    link("orders.client", "clients"),
    link(LINE_ORDER, "orders"),
  ],
  sources: new Map(),
};
const walked = (rows: CatalogRows, tableId: string, written: string[]) => {
  const { own, linked } = changedWith(rows, tableId, written);
  return { own: [...own].sort(), linked: [...linked].sort() };
};

describe("what may no longer hold what it did once fields are written", () => {
  it("is those fields, and what is worked out from them on the row", () => {
    const rows = {
      ...shop,
      columns: [
        field("t.taxed", "formula", { expr: twice("total") }),
        field("t.price", "number"),
        field("t.total", "formula", { expr: twice("price") }),
        field("t.title", "text"),
      ],
    };
    expect(walked(rows, "t", ["price"])).toEqual({
      own: ["price", "taxed", "total"],
      linked: [],
    });
    expect(walked(rows, "t", ["title"])).toEqual({
      own: ["title"],
      linked: [],
    });
    expect(walked(rows, "t", [])).toEqual({ own: [], linked: [] });
  });

  it("is what reads them through a link, the row's own fields that come back included", () => {
    expect(walked(shop, "lines", ["price"])).toEqual({
      own: ["amount", "price"],
      linked: ["lines.order_total", "orders.taxed", "orders.total"],
    });
    // By the condition of a rollup, as by what it brings.
    expect(walked(shop, "lines", ["stage"]).linked).toEqual(["orders.sent"]);
  });

  it("is what a link brings, here for the link alone and on the rows at its other end", () => {
    expect(walked(shop, "orders", ["client"])).toEqual({
      own: ["client", "client_mail"],
      linked: [],
    });
    expect(walked(shop, "lines", ["order"])).toEqual({
      own: ["order", "order_title", "order_total"],
      linked: [
        "lines.order_total",
        "orders.lines",
        "orders.sent",
        "orders.taxed",
        "orders.total",
      ],
    });
  });

  it("is the links that name a row by them, and not what is brought through those", () => {
    expect(walked(shop, "clients", ["name"])).toEqual({
      own: ["name"],
      linked: ["orders.client"],
    });
  });

  it("is on the other rows alone what a table linked to itself reads of them", () => {
    const rows = {
      ...shop,
      columns: [
        field("t.title", "text"),
        field("t.parent", "relation_one_to_many"),
        field("t.parent_title", "lookup", {
          relation: "parent",
          target: "title",
        }),
      ],
      relations: [link("t.parent", "t")],
    };
    expect(walked(rows, "t", ["title"])).toEqual({
      own: ["title"],
      linked: ["t.parent_title"],
    });
  });

  it("is always what says when the row last changed, or the fields it watches", () => {
    const rows = {
      ...shop,
      columns: [
        field("t.title", "text"),
        field("t.price", "number"),
        field("t.made", "created_time"),
        field("t.changed", "last_modified_time"),
        field("t.price_by", "last_modified_by", { watch: ["price"] }),
        field("t.since", "formula", {
          expr: { op: "call", fn: "last_modified_time", args: [] },
        }),
      ],
    };
    expect(walked(rows, "t", ["title"]).own).toEqual([
      "changed",
      "since",
      "title",
    ]);
    expect(walked(rows, "t", ["price"]).own).toEqual([
      "changed",
      "price",
      "price_by",
      "since",
    ]);
  });

  it("is what a client's database computes, once a column of its table is written", () => {
    const own = { externalType: "text", externalWritable: true };
    const rows = {
      ...shop,
      tables: [{ id: "t", externalKey: ["id"] } as unknown as TableRow],
      columns: [
        // A key that its engine gives takes no value of ours, and stays.
        field("t.id", "number", {}, { externalType: "int" }),
        field("t.price", "number", {}, own),
        field("t.gross", "number", {}, { externalType: "numeric" }),
        // Not for this account to change, and no column computed either.
        field(
          "t.name",
          "text",
          {},
          { externalType: "text", externalInsertable: true },
        ),
        field("t.note", "text", {}, { ...own, externalSide: true }),
        field("t.twice", "formula", { expr: twice("gross") }),
      ],
    };
    expect(walked(rows, "t", ["price"]).own).toEqual([
      "gross",
      "price",
      "twice",
    ]);
    expect(walked(rows, "t", ["note"]).own).toEqual(["note"]);
  });
});

describe("what may no longer hold what it did once a row is deleted", () => {
  it("is each link that leads to its table, and what it brings", () => {
    expect([...changedWithout(shop, "clients")].sort()).toEqual([
      "orders.client",
      "orders.client_mail",
    ]);
    expect([...changedWithout(shop, "lines")].sort()).toEqual([
      "lines.order_total",
      "orders.lines",
      "orders.sent",
      "orders.taxed",
      "orders.total",
    ]);
  });
});
