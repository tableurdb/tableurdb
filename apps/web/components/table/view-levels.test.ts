import { describe, expect, it } from "vitest";
import {
  LEVEL_ORDERS,
  levelOf,
  orderOf,
  ordersOf,
  upsertFirstLevel,
  withLevelsLeft,
} from "./view-levels";

describe("upsertFirstLevel", () => {
  it("inserts a new column at the front", () => {
    expect(
      upsertFirstLevel(
        [{ column: "a", direction: "asc" }],
        { column: "b", direction: "desc" },
        5,
      ),
    ).toEqual([
      { column: "b", direction: "desc" },
      { column: "a", direction: "asc" },
    ]);
  });

  it("moves an existing column to the front and updates direction", () => {
    expect(
      upsertFirstLevel(
        [
          { column: "a", direction: "asc" },
          { column: "b", direction: "asc" },
        ],
        { column: "b", direction: "desc" },
        5,
      ),
    ).toEqual([
      { column: "b", direction: "desc" },
      { column: "a", direction: "asc" },
    ]);
  });

  it("respects the max level count", () => {
    expect(
      upsertFirstLevel(
        [
          { column: "a", direction: "asc" },
          { column: "b", direction: "asc" },
          { column: "c", direction: "asc" },
        ],
        { column: "d", direction: "asc" },
        3,
      ),
    ).toEqual([
      { column: "d", direction: "asc" },
      { column: "a", direction: "asc" },
      { column: "b", direction: "asc" },
    ]);
  });
});

describe("withLevelsLeft", () => {
  const columns = [{ name: "due" }, { name: "team" }];
  const by = (column: string) => ({ column, direction: "asc" as const });

  it("leaves out the levels whose field is gone, and keeps the others", () => {
    expect(
      withLevelsLeft(
        { groupBy: [by("owner"), by("team")], sort: [by("due"), by("owner")] },
        columns,
      ),
    ).toEqual({ groupBy: [by("team")], sort: [by("due")] });
  });

  it("counts none once their fields are all gone, and leaves the rest", () => {
    expect(
      withLevelsLeft({ groupBy: [by("owner")], hideWeekends: true }, columns),
    ).toEqual({ groupBy: [], hideWeekends: true });
    expect(withLevelsLeft({ titleColumn: "owner" }, columns)).toEqual({
      titleColumn: "owner",
    });
  });
});

describe("a level's order", () => {
  it("is read back as it was chosen", () => {
    for (const order of LEVEL_ORDERS) {
      expect(orderOf(levelOf("due", order))).toBe(order);
    }
  });

  it("writes where empty cells go only when they come first", () => {
    expect(levelOf("due", "desc")).toEqual({
      column: "due",
      direction: "desc",
    });
    expect(levelOf("due", "asc-empty-first")).toEqual({
      column: "due",
      direction: "asc",
      emptyFirst: true,
    });
    expect(
      orderOf({ column: "due", direction: "asc", emptyFirst: false }),
    ).toBe("asc");
  });

  it("offers no place for the empty cells of a checkbox, which has none", () => {
    expect(ordersOf({ kind: "boolean" })).toEqual(["asc", "desc"]);
    expect(ordersOf({ kind: "date" })).toEqual(LEVEL_ORDERS);
    expect(ordersOf(undefined)).toEqual(LEVEL_ORDERS);
  });
});
