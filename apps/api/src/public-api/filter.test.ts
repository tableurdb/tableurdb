import { describe, expect, it } from "vitest";
import type { EngineCatalog, EngineTable } from "@tableurdb/core";
import { AppError } from "@tableurdb/core";
import { readFilter } from "./filter.js";

function engine(hidden: boolean): EngineCatalog {
  const table: EngineTable = {
    id: "t",
    storage: "native",
    physicalName: "t_x",
    columns: [
      {
        id: "c",
        name: "salary",
        label: "Salary",
        fieldType: "number",
        config: {},
      },
    ],
  };
  return {
    table,
    tables: new Map([[table.id, table]]),
    readable: () => true,
    access: {
      hidden: () => hidden,
      readOnly: () => false,
      rowFilter: () => undefined,
    },
  };
}

const raw = JSON.stringify({
  conjunction: "and",
  conditions: [{ column: "salary", op: "is", value: "nope" }],
});

describe("a filter the API refuses", () => {
  it("names the kind of a field the reader sees", () => {
    expect(() => readFilter(engine(false), raw, undefined)).toThrow(
      expect.objectContaining({
        code: "invalid_filter",
        detail: expect.stringContaining("kind number") as string,
      }),
    );
  });

  it("refuses a condition without a value rather than leave it out", () => {
    const group = (...conditions: unknown[]) =>
      JSON.stringify({ conjunction: "and", conditions });
    const read = (sent: string) => readFilter(engine(false), sent, undefined);
    const full = { column: "salary", op: "gt", value: "10" };
    for (const blank of [
      { column: "salary", op: "gt" },
      { column: "salary", op: "is", value: "" },
      { column: "salary", op: "is", value: null },
      { column: "salary", op: "is_between", value: ["", ""] },
    ]) {
      for (const sent of [
        group(blank),
        group(full, { conjunction: "or", conditions: [full, blank] }),
      ]) {
        expect(() => read(sent), sent).toThrow(
          expect.objectContaining({
            code: "invalid_filter",
            detail: expect.stringMatching(/^salary: /) as string,
          }),
        );
      }
    }
    expect(() =>
      read(group(full, { conjunction: "or", conditions: [] })),
    ).toThrow(expect.objectContaining({ code: "invalid_filter" }));
    // One that asks nothing keeps every record, and an open end is a value.
    expect(read(group())?.conditions).toEqual([]);
    expect(
      read(group({ column: "salary", op: "is_between", value: ["1", ""] })),
    ).toBeDefined();
    expect(read(group({ column: "salary", op: "is_empty" }))).toBeDefined();
  });

  it("answers a field a rule hides as one that is not there", () => {
    const hidden = { column: "salary", op: "is_empty" };
    const absent = { column: "wage", op: "is_empty" };
    const refusal = (...conditions: unknown[]) => {
      try {
        readFilter(
          engine(true),
          JSON.stringify({ conjunction: "or", conditions }),
          undefined,
        );
      } catch (error) {
        if (error instanceof AppError) return [error.code, error.detail];
        throw error;
      }
      return "accepted";
    };
    expect(refusal(absent)).toEqual(["unknown_column", "wage"]);
    for (const condition of [
      hidden,
      { ...hidden, op: "is", value: "nope" },
      { conjunction: "and", conditions: [hidden] },
    ]) {
      expect(refusal(condition)).toEqual(["unknown_column", "salary"]);
    }
  });
});
