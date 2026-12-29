import { describe, expect, it } from "vitest";
import type { FilterEvalContext } from "./filter-eval";
import {
  cellFormatter,
  ROW_FORMAT,
  rowFormat,
  type FormatRule,
} from "./view-format";

const context: FilterEvalContext = {
  kinds: new Map([
    ["tension", "number"],
    ["age", "number"],
    ["note", "text"],
  ]),
  timeZone: "UTC",
  weekStart: undefined,
};

const row = { tension: "14.2", age: "70", note: "suivi" };

const onTension = (
  op: "gte" | "is_between" | "is_empty",
  value?: number | string[],
): FormatRule["filter"] => ({
  conjunction: "and",
  conditions: [
    { column: "tension", op, ...(value === undefined ? {} : { value }) },
  ],
});

const high: FormatRule = {
  filter: onTension("gte", 14),
  fields: ["tension"],
  style: { fill: "red", bold: true },
};

const mid: FormatRule = {
  filter: onTension("is_between", ["12", "13.9"]),
  fields: ["tension"],
  style: { fill: "orange" },
};

describe("cellFormatter", () => {
  it("paints the named field when the value is past the threshold", () => {
    const formatOf = cellFormatter([high, mid], context);
    expect(formatOf(row, "tension")).toEqual({ fill: "red", bold: true });
    expect(formatOf({ ...row, tension: "12.4" }, "tension")).toEqual({
      fill: "orange",
    });
  });

  it("leaves a field no rule names, and a value no rule matches", () => {
    const formatOf = cellFormatter([high, mid], context);
    expect(formatOf(row, "note")).toBeUndefined();
    expect(formatOf({ ...row, tension: "9" }, "tension")).toBeUndefined();
    expect(cellFormatter(undefined, context)(row, "tension")).toBeUndefined();
  });

  it("paints every field of a row for a rule on the whole row", () => {
    const formatOf = cellFormatter([{ ...high, fields: "row" }], context);
    expect(formatOf(row, "note")).toEqual({ fill: "red", bold: true });
  });

  it("needs every condition of an and", () => {
    const both: FormatRule = {
      filter: {
        conjunction: "and",
        conditions: [
          { column: "tension", op: "gte", value: 14 },
          { column: "age", op: "gte", value: 65 },
        ],
      },
      fields: ["tension"],
      style: { italic: true },
    };
    const formatOf = cellFormatter([both], context);
    expect(formatOf(row, "tension")).toEqual({ italic: true });
    expect(formatOf({ ...row, age: "40" }, "tension")).toBeUndefined();
  });

  it("lets a later rule set what the first left open, unless the first stops", () => {
    const first: FormatRule = { ...high, style: { bold: true, size: "large" } };
    const later: FormatRule = {
      ...high,
      style: { fill: "red", size: "small" },
    };
    expect(cellFormatter([first, later], context)(row, "tension")).toEqual({
      bold: true,
      size: "large",
      fill: "red",
    });
    expect(
      cellFormatter([{ ...first, stop: true }, later], context)(row, "tension"),
    ).toEqual({ bold: true, size: "large" });
  });

  it("paints nothing for a rule on a field the reader does not have", () => {
    const unknown: FormatRule = {
      ...high,
      filter: {
        conjunction: "or",
        conditions: [
          { column: "tension", op: "gte", value: 14 },
          { column: "salary", op: "is_empty" },
        ],
      },
    };
    expect(cellFormatter([unknown], context)(row, "tension")).toBeUndefined();
  });

  it("paints the others when one of the fields it paints is gone", () => {
    const both: FormatRule = { ...high, fields: ["tension", "salary"] };
    expect(cellFormatter([both], context)(row, "tension")).toEqual(high.style);
  });

  it("paints no field on a row that hides it", () => {
    const formatOf = cellFormatter(
      [{ ...high, filter: onTension("is_empty"), fields: "row" }],
      context,
    );
    const hiding = { note: "suivi", tableurdb_hidden: { tension: "hidden" } };
    expect(formatOf(hiding, "tension")).toBeUndefined();
    expect(formatOf(hiding, "note")).toEqual({ fill: "red", bold: true });
  });

  it("reads a row's conditions once, whatever the fields asked of it", () => {
    let reads = 0;
    const counted = {
      ...row,
      get tension() {
        reads += 1;
        return "14.2";
      },
    };
    const formatOf = cellFormatter([{ ...high, fields: "row" }], context);
    for (const column of ["tension", "age", "note"]) {
      expect(formatOf(counted, column)).toBeDefined();
    }
    expect(reads).toBe(1);
  });
});

describe("rowFormat", () => {
  it("gives the style a link was given for a field", () => {
    const given = { note: "suivi", [ROW_FORMAT]: { note: { bold: true } } };
    expect(rowFormat(given, "note")).toEqual({ bold: true });
  });

  it("gives none for another field, nor for a name every object answers for", () => {
    const given = { [ROW_FORMAT]: { note: { bold: true } } };
    expect(rowFormat(given, "age")).toBeUndefined();
    expect(rowFormat(given, "constructor")).toBeUndefined();
    expect(rowFormat(row, "note")).toBeUndefined();
  });
});
