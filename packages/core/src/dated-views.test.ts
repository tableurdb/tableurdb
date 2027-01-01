import { describe, expect, it } from "vitest";
import {
  canDateBy,
  daysKept,
  endField,
  MONTH_PAGE_WEEKS,
  rowsAcross,
  rowsUndated,
  shownDaysSchema,
  startField,
} from "./dated-views";
import { filterGroupSchema } from "./filter";

const name = { name: "name", kind: "text" };
const day = { name: "day", kind: "date" };
const moment = { name: "moment", kind: "datetime" };
// Kept in TableurDB beside a client's rows.
const keptDay = { name: "kept_day", kind: "date", controlPlane: true };

describe("canDateBy", () => {
  it("places rows on days when it is a day or a moment the client's database holds", () => {
    expect(canDateBy(day)).toBe(true);
    expect(canDateBy(moment)).toBe(true);
    expect(canDateBy(name)).toBe(false);
    expect(canDateBy(keptDay)).toBe(false);
  });
});

describe("startField and endField", () => {
  it("are the fields the view names, the start else the first day", () => {
    const columns = [name, day, moment];
    expect(startField({ startColumn: "moment" }, columns)).toBe(moment);
    expect(startField({}, columns)).toBe(day);
    expect(endField({ endColumn: "moment" }, columns)).toBe(moment);
    expect(endField({}, columns)).toBeUndefined();
  });

  it("leave a field that cannot place rows: the start for the first that can, the end for none", () => {
    const columns = [keptDay, day];
    expect(startField({ startColumn: "kept_day" }, columns)).toBe(day);
    expect(endField({ endColumn: "kept_day" }, columns)).toBeUndefined();
    expect(startField({ startColumn: "name" }, [name, day])).toBe(day);
  });

  it("are nothing when no field can place rows", () => {
    expect(startField({}, [name, keptDay])).toBeUndefined();
    expect(
      startField({ startColumn: "kept_day" }, [name, keptDay]),
    ).toBeUndefined();
  });
});

describe("rowsAcross", () => {
  const period = { from: "2026-11-01", to: "2026-11-30" };

  it("asks for no day before the year 1 nor after the year 9999", () => {
    expect(daysKept({ from: "0000-12-31", to: "0001-02-04" })).toEqual({
      from: "0001-01-01",
      to: "0001-02-04",
    });
    const last = { from: "9999-11-29", to: "10000-01-09" };
    expect(daysKept(last)).toEqual({ from: "9999-11-29", to: "9999-12-31" });
    expect(JSON.stringify(rowsAcross("starts", "ends", last))).not.toContain(
      "10000",
    );
    expect(daysKept(period)).toEqual(period);
  });

  it("keeps the rows that start within the days, without an end", () => {
    expect(rowsAcross("starts", undefined, period)).toEqual({
      conjunction: "and",
      conditions: [
        {
          column: "starts",
          op: "is_on_or_after",
          value: { mode: "exact", date: "2026-11-01" },
        },
        {
          column: "starts",
          op: "is_on_or_before",
          value: { mode: "exact", date: "2026-11-30" },
        },
      ],
    });
  });

  it("keeps a row that began before the days, or that only ends among them", () => {
    const on = (column: string, op: string, date: string) => ({
      column,
      op,
      value: { mode: "exact", date },
    });
    expect(rowsAcross("starts", "ends", period)).toEqual({
      conjunction: "and",
      conditions: [
        {
          conjunction: "or",
          conditions: [
            on("starts", "is_on_or_before", "2026-11-30"),
            { column: "starts", op: "is_empty" },
          ],
        },
        {
          conjunction: "or",
          conditions: [
            on("ends", "is_on_or_after", "2026-11-01"),
            on("starts", "is_on_or_after", "2026-11-01"),
          ],
        },
        {
          conjunction: "or",
          conditions: [
            on("ends", "is_on_or_before", "2026-11-30"),
            { column: "starts", op: "is_not_empty" },
          ],
        },
      ],
    });
    expect(
      filterGroupSchema.safeParse(rowsAcross("starts", "ends", period)).success,
    ).toBe(true);
  });

  it("reads an end that is the start itself as no end", () => {
    expect(rowsAcross("starts", "starts", period)).toEqual(
      rowsAcross("starts", undefined, period),
    );
  });
});

describe("rowsUndated", () => {
  const empty = (column: string) => ({ column, op: "is_empty" });

  it("keeps the rows whose start and end are empty", () => {
    const filter = rowsUndated("starts", "ends");
    expect(filter).toEqual({
      conjunction: "and",
      conditions: [empty("starts"), empty("ends")],
    });
    expect(filterGroupSchema.safeParse(filter).success).toBe(true);
  });

  it("asks the start alone of a view that names no other end", () => {
    const filter = { conjunction: "and", conditions: [empty("starts")] };
    expect(rowsUndated("starts", undefined)).toEqual(filter);
    expect(rowsUndated("starts", "starts")).toEqual(filter);
  });
});

describe("shownDaysSchema", () => {
  const takes = (from: string, to: string) =>
    shownDaysSchema.safeParse({ from, to }).success;

  it("takes the six weeks a month's page shows, a leap year, and one day", () => {
    expect(MONTH_PAGE_WEEKS).toBe(6);
    // Monday 26 October to Sunday 6 December: the page of November 2026.
    expect(takes("2026-10-26", "2026-12-06")).toBe(true);
    expect(takes("2028-01-01", "2028-12-31")).toBe(true);
    expect(takes("2026-11-05", "2026-11-05")).toBe(true);
  });

  it("refuses one day more than a leap year", () => {
    expect(takes("2028-01-01", "2029-01-01")).toBe(false);
  });

  it("refuses days out of their order", () => {
    expect(takes("2026-11-06", "2026-11-05")).toBe(false);
  });

  it("refuses what is not a day that exists", () => {
    expect(takes("2026-02-30", "2026-03-01")).toBe(false);
    expect(takes("2026-11-01T00:00:00Z", "2026-11-02")).toBe(false);
    expect(takes("2026-11-01", "tomorrow")).toBe(false);
    expect(takes("", "2026-11-02")).toBe(false);
  });

  it("refuses a field it does not know", () => {
    expect(shownDaysSchema.safeParse({ from: "2026-11-01" }).success).toBe(
      false,
    );
  });
});
