import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { canDuplicate, dayField, writtenDate, zoneKept } from "./field-roles";

function field(name: string, fieldType: string, kind: string): CatalogColumn {
  return { name, fieldType, kind, config: {} } as unknown as CatalogColumn;
}

const name = field("name", "text", "text");
const day = field("day", "date", "date");
const moment = field("moment", "datetime", "datetime");

describe("what a field can do for a view", () => {
  it("duplicates a formula on any table, a stored field where it is kept", () => {
    const formula = field("total", "formula", "number");
    expect(canDuplicate(formula, false)).toBe(true);
    expect(canDuplicate(name, true)).toBe(true);
    expect(canDuplicate(name, false)).toBe(false);
    expect(canDuplicate(field("made", "created_at", "datetime"), true)).toBe(
      false,
    );
  });
});

describe("zoneKept", () => {
  const tokyo = { date: { timeZone: "Asia/Tokyo" } };

  it("is the zone the field keeps, or the one its target keeps", () => {
    expect(zoneKept({ ...moment, config: tokyo })).toBe("Asia/Tokyo");
    expect(zoneKept({ ...moment, dateFormat: tokyo.date })).toBe("Asia/Tokyo");
    // Its own settings come before its target's.
    expect(
      zoneKept({
        ...moment,
        config: { date: { format: "iso" } },
        dateFormat: tokyo.date,
      }),
    ).toBeUndefined();
    expect(dayField({ ...moment, config: tokyo })).toEqual({
      name: "moment",
      withTime: true,
      zone: "Asia/Tokyo",
    });
  });

  it("is none for a field of days, nor for a zone that is none", () => {
    expect(zoneKept(moment)).toBeUndefined();
    expect(zoneKept({ ...day, config: tokyo })).toBeUndefined();
    expect(
      zoneKept({ ...moment, config: { date: { timeZone: "Mars/Olympus" } } }),
    ).toBeUndefined();
  });
});

describe("writtenDate", () => {
  it("is a date the row holds, with whether it keeps a time", () => {
    expect(writtenDate(day)).toEqual({ name: "day", withTime: false });
    expect(writtenDate(moment)).toEqual({ name: "moment", withTime: true });
  });

  it("is not a date the table works out, nor no field at all", () => {
    expect(writtenDate(field("due", "formula", "date"))).toBeUndefined();
    expect(
      writtenDate(field("made", "created_at", "datetime")),
    ).toBeUndefined();
    expect(writtenDate(undefined)).toBeUndefined();
  });
});
