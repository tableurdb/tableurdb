import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import {
  datesMayGo,
  datesOff,
  someLeft,
  withPlaced,
} from "./undated-rows-model";

const row = (id: string, due: string | null = null) =>
  ({ id, due }) as unknown as RowItem;
const [a, b, c] = [row("a"), row("b"), row("c")];

describe("someLeft", () => {
  it("sees a row given a date, even as another lost its own", () => {
    expect(someLeft({ rows: [a, b], total: 2 }, { rows: [b], total: 1 })).toBe(
      true,
    );
    expect(
      someLeft({ rows: [a, b], total: 2 }, { rows: [b, c], total: 2 }),
    ).toBe(true);
  });

  it("sees nothing when the list is the same, or only grew", () => {
    expect(someLeft({ rows: [a], total: 1 }, { rows: [a], total: 1 })).toBe(
      false,
    );
    expect(someLeft({ rows: [a], total: 1 }, { rows: [b, a], total: 2 })).toBe(
      false,
    );
  });

  it("goes by the total of a list longer than its read", () => {
    // A row added before the others pushes the last one out of the read.
    expect(
      someLeft({ rows: [a, b], total: 8 }, { rows: [c, a], total: 9 }),
    ).toBe(false);
    expect(
      someLeft({ rows: [a, b], total: 9 }, { rows: [a, b], total: 8 }),
    ).toBe(true);
  });
});

describe("datesOff", () => {
  const date = (name: string, more: Partial<CatalogColumn> = {}) =>
    ({ name, fieldType: "date", kind: "date", ...more }) as CatalogColumn;
  const [start, end] = [date("start"), date("due")];
  const course = { ...row("a", "2026-11-18"), start: "2026-11-16" };
  const any = () => true;

  it("empties each date the row is placed by, and names no other", () => {
    expect(datesOff(course, [start, end], any)).toEqual({
      start: null,
      due: null,
    });
    // A row that only ends; a view that names no end.
    expect(datesOff(row("b", "2026-11-20"), [start, end], any)).toEqual({
      due: null,
    });
    expect(datesOff(course, [start, undefined], any)).toEqual({ start: null });
  });

  it("leaves a row where it is when one of its dates must stay", () => {
    const worked = date("due", { fieldType: "formula" });
    expect(datesOff(course, [start, worked], any)).toBeNull();
    const asked = date("start", { required: true });
    expect(datesOff(course, [asked, end], any)).toBeNull();
    const closed = ({ name }: CatalogColumn) => name !== "due";
    expect(datesOff(course, [start, end], closed)).toBeNull();
    // Without that date, nothing holds it.
    const call = { ...course, due: null } as unknown as RowItem;
    expect(datesOff(call, [start, worked], any)).toEqual({ start: null });
    expect(datesOff(a, [start, end], any)).toBeNull();
  });
});

describe("datesMayGo", () => {
  const date = (name: string, more: Partial<CatalogColumn> = {}) =>
    ({ name, fieldType: "date", kind: "date", ...more }) as CatalogColumn;

  it("says so where every date a row is placed by may be emptied", () => {
    expect(datesMayGo([date("start"), date("due")])).toBe(true);
    expect(datesMayGo([date("start"), undefined])).toBe(true);
  });

  it("does not where one is worked out by the table, or asked of every row", () => {
    const worked = date("due", { fieldType: "formula" });
    expect(datesMayGo([date("start"), worked])).toBe(false);
    const asked = date("due", { required: true });
    expect(datesMayGo([date("start"), asked])).toBe(false);
  });

  it("does not where the reader may only read one", () => {
    const closed = date("due", { access: "read" });
    expect(datesMayGo([date("start"), closed])).toBe(false);
  });
});

describe("withPlaced", () => {
  it("adds a row just placed until the view has read it", () => {
    const placed = row("a", "2026-11-05");
    expect(withPlaced([b], [placed])).toEqual([b, placed]);
    const read = row("a", "2026-11-06");
    expect(withPlaced([read, b], [placed])).toEqual([read, b]);
  });

  it("gives the rows as they are when none is on its way", () => {
    const rows = [a, b];
    expect(withPlaced(rows, [])).toBe(rows);
  });
});
