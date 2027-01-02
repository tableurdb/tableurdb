import type { EngineCatalog, EngineTable } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { figureOffered } from "./automation-figures.js";

/** A client's table with a number of its own, and one kept beside its rows. */
const table: EngineTable = {
  id: "orders",
  storage: "external",
  physicalName: "x_orders",
  external: {
    sourceId: "shop",
    dialect: "postgres",
    schema: "public",
    name: "orders",
    key: ["id"],
  },
  primaryColumn: "amount",
  columns: ["amount", "score"].map((name) => ({
    id: name,
    name,
    label: name,
    fieldType: "number",
    config: {},
    physical: {
      name,
      type: "numeric(12,2)",
      zone: "UTC",
      ...(name === "score" ? { controlPlane: true } : {}),
    },
  })),
};
const engine: EngineCatalog = {
  table,
  tables: new Map([[table.id, table]]),
  readable: () => true,
};
const figure = (fn: "sum" | "count_all", column?: string) =>
  ({ type: "figure_passes", fn, column }) as Parameters<
    typeof figureOffered
  >[1];

describe("the figures an automation may watch", () => {
  it("are those the table's own database works out", () => {
    expect(figureOffered(engine, figure("count_all"))).toBe(true);
    expect(figureOffered(engine, figure("sum", "amount"))).toBe(true);
  });

  it("are not of a field kept beside a client's rows, nor of one that is gone", () => {
    expect(figureOffered(engine, figure("sum", "score"))).toBe(false);
    expect(figureOffered(engine, figure("sum", "gone"))).toBe(false);
  });
});
