import type { SourceEngine } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { indexAdvice } from "./index-advice.js";
import type { SourceTable } from "./types.js";

const target = { schema: "erp", name: "customers" };

function invoices(over: Partial<SourceTable> = {}): SourceTable {
  return {
    schema: "erp",
    name: "invoices",
    kind: "table",
    comment: null,
    estimatedRows: 200_000,
    primaryKey: ["id"],
    privileges: { insert: false, update: false, delete: false },
    columns: [],
    foreignKeys: [{ columns: ["customer_id"], target, targetColumns: ["id"] }],
    indexes: [["id"]],
    ...over,
  };
}

const linked = (key: SourceTable["foreignKeys"][number]) =>
  key.target.name === "customers";

const advised = (
  over: Partial<SourceTable> = {},
  engine: SourceEngine = "postgres",
) =>
  indexAdvice(engine, invoices(over), { linked }).map((one) => one.statement);

describe("the indexes a client's table lacks", () => {
  it("writes what each engine's administrator would run", () => {
    expect(advised()).toEqual([
      `create index concurrently "IX_invoices_customer_id" on "erp"."invoices" ("customer_id");`,
    ]);
    // A table cut into partitions refuses to be indexed concurrently.
    expect(advised({ partitioned: true })).toEqual([
      `create index "IX_invoices_customer_id" on "erp"."invoices" ("customer_id");`,
    ]);
    expect(advised({}, "sqlserver")).toEqual([
      `create index [IX_invoices_customer_id] on [erp].[invoices] ([customer_id]);`,
    ]);
    // Oracle makes an index in the schema of who runs it, unless told.
    expect(advised({}, "oracle")).toEqual([
      `create index "erp"."IX_invoices_customer_id" on "erp"."invoices" ("customer_id");`,
    ]);
  });

  it("asks nothing where a key has its index, as MySQL makes them", () => {
    expect(advised({ indexes: [["id"], ["customer_id"]] }, "mysql")).toEqual(
      [],
    );
  });

  it("takes an index that begins with the key", () => {
    expect(advised({ indexes: [["customer_id", "sent_at"]] })).toEqual([]);
    expect(advised({ indexes: [["sent_at", "customer_id"]] })).toHaveLength(1);
    expect(advised({ indexes: [["", "customer_id"]] })).toHaveLength(1);
  });

  it("asks nothing for a key of several columns, which is no link", () => {
    const pair = {
      columns: ["year", "number"],
      target,
      targetColumns: ["y", "n"],
    };
    expect(advised({ foreignKeys: [pair] })).toEqual([]);
  });

  it("leaves out a small table, and a link to a table that is not shown", () => {
    expect(advised({ estimatedRows: 999 })).toEqual([]);
    expect(advised({ estimatedRows: 1000 })).toHaveLength(1);
    // Without statistics nothing says it is small.
    expect(advised({ estimatedRows: null })).toHaveLength(1);
    expect(
      advised({
        foreignKeys: [
          {
            columns: ["shop_id"],
            target: { schema: "erp", name: "shops" },
            targetColumns: ["id"],
          },
        ],
      }),
    ).toEqual([]);
  });

  it("asks once for the columns two keys share", () => {
    const one = { columns: ["customer_id"], target, targetColumns: ["id"] };
    expect(advised({ foreignKeys: [one, { ...one }] })).toHaveLength(1);
  });

  it("writes no statement that holds a line end, or any control character", () => {
    const key = (column: string) => ({
      foreignKeys: [{ columns: [column], target, targetColumns: ["id"] }],
    });
    for (const engine of ["postgres", "oracle"] as const) {
      for (const over of [
        { schema: "erp\n#x" },
        { name: "invoices\r\n#x" },
        key("customer_id\n#x"),
        key("customer_id\u0085"),
      ]) {
        expect(advised(over, engine), JSON.stringify(over)).toEqual([]);
      }
    }
    // The others of the table are told all the same.
    const sorted = [["issued"], ["no\n#x"]];
    expect(
      indexAdvice("mysql", invoices({ foreignKeys: [] }), { linked, sorted }),
    ).toHaveLength(1);
  });

  it("quotes a name whatever it holds, and cuts one too long for the engine", () => {
    const odd = {
      name: `a"b]c`,
      foreignKeys: [{ columns: [`x"]`], target, targetColumns: ["id"] }],
    };
    expect(advised(odd)).toEqual([
      `create index concurrently "IX_a""b]c_x""]" on "erp"."a""b]c" ("x""]");`,
    ]);
    expect(advised(odd, "sqlserver")).toEqual([
      `create index [IX_a"b]]c_x"]]] on [erp].[a"b]]c] ([x"]]]);`,
    ]);
    const long = "é".repeat(30);
    const names = advised({
      name: long,
      foreignKeys: ["first", "second"].map((column) => ({
        columns: [column],
        target,
        targetColumns: ["id"],
      })),
    }).map((statement) => /concurrently "(.*?)"/.exec(statement)?.[1] ?? "");
    expect(new Set(names).size).toBe(2);
    for (const name of names) {
      expect(Buffer.byteLength(name)).toBeLessThanOrEqual(63);
      expect(name).toMatch(/^IX_é+_[12]$/);
    }
  });

  describe("for the sorts of its views", () => {
    const asked = (
      sorted: string[][],
      over: Partial<SourceTable> = {},
      engine: SourceEngine = "mysql",
    ) =>
      indexAdvice(engine, invoices({ foreignKeys: [], ...over }), {
        linked,
        sorted,
      }).map((one) => one.statement);

    it("writes one of all the columns a view sorts by", () => {
      expect(asked([["issued"], ["issued", "no"]])).toEqual([
        "create index `IX_invoices_issued_no` on `erp`.`invoices` (`issued`, `no`);",
      ]);
      expect(asked([["a`b"]], { name: "c`d" }, "mariadb")).toEqual([
        "create index `IX_c``d_a``b` on `erp`.`c``d` (`a``b`);",
      ]);
    });

    it("takes an index that begins with them, in their order", () => {
      expect(asked([["issued"]], { indexes: [["issued", "no"]] })).toEqual([]);
      const reversed = { indexes: [["no", "issued"]] };
      expect(asked([["issued", "no"]], reversed)).toHaveLength(1);
      // The rows of one day are few: PostgreSQL sorts them alone.
      const first = { indexes: [["issued"]] };
      expect(asked([["issued", "no"]], first)).toHaveLength(1);
      expect(asked([["issued", "no"]], first, "postgres")).toEqual([]);
    });

    it("leaves out a table sorted at once, and a view, which holds no index", () => {
      expect(asked([["issued"]], { estimatedRows: 9_999 })).toEqual([]);
      expect(asked([["issued"]], { estimatedRows: 10_000 })).toHaveLength(1);
      expect(asked([["issued"]], { kind: "view" })).toEqual([]);
    });

    it("asks once for what a link and a sort share, and says which it is for", () => {
      expect(
        indexAdvice("postgres", invoices(), {
          linked,
          sorted: [["customer_id"], ["issued"]],
        }).map(({ serves, columns }) => [serves, ...columns]),
      ).toEqual([
        ["link", "customer_id"],
        ["sort", "issued"],
      ]);
      // One of two columns, where it takes both to sort.
      const both = (engine: SourceEngine) =>
        indexAdvice(engine, invoices(), {
          linked,
          sorted: [["customer_id", "issued"]],
        }).map(({ serves, columns }) => [serves, ...columns]);
      expect(both("mysql")).toEqual([["link", "customer_id", "issued"]]);
      expect(both("postgres")).toEqual([["link", "customer_id"]]);
    });
  });
});
