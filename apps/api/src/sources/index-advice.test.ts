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

const advised = (
  over: Partial<SourceTable> = {},
  engine: SourceEngine = "postgres",
) =>
  indexAdvice(engine, invoices(over), ({ name }) => name === "customers").map(
    (one) => one.statement,
  );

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
    expect(advised({}, "oracle")).toEqual([
      `create index "IX_invoices_customer_id" on "erp"."invoices" ("customer_id");`,
    ]);
  });

  it("asks nothing of the engines that index their foreign keys", () => {
    expect(advised({}, "mysql")).toEqual([]);
    expect(advised({}, "mariadb")).toEqual([]);
    // Nor where the indexes were not read.
    expect(advised({ indexes: undefined })).toEqual([]);
  });

  it("takes an index that begins with the key, in any order of its columns", () => {
    const key = {
      foreignKeys: [
        { columns: ["year", "number"], target, targetColumns: ["y", "n"] },
      ],
    };
    expect(advised({ indexes: [["customer_id", "sent_at"]] })).toEqual([]);
    expect(advised({ indexes: [["sent_at", "customer_id"]] })).toHaveLength(1);
    expect(advised({ indexes: [["", "customer_id"]] })).toHaveLength(1);
    expect(advised({ ...key, indexes: [["number", "year", "id"]] })).toEqual(
      [],
    );
    expect(advised({ ...key, indexes: [["year"], ["number"]] })).toEqual([
      `create index concurrently "IX_invoices_year_number" on "erp"."invoices" ("year", "number");`,
    ]);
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
});
