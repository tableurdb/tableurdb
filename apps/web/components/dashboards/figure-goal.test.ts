import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  goalDrawn,
  goalOf,
  goalReach,
  goalRefusal,
  goalText,
  goalWritten,
  measuresDuration,
  typedGoal,
} from "./figure-goal";

describe("a widget's goal", () => {
  it("is a number, by its own name or none", () => {
    expect(goalOf({ goal: "50000", goalName: "Budget" })).toEqual({
      value: "50000",
      name: "Budget",
    });
    expect(goalOf({ goal: "50000" })).toEqual({ value: "50000", name: null });
    for (const none of [undefined, null, 50000, "", "much"]) {
      expect(goalOf({ goal: none, goalName: "Budget" })).toBeNull();
    }
  });

  it("is drawn over the dates it was set for, and no others", () => {
    const goal = { value: "4", name: null };
    const month = { goal: "4", period: "month" };
    expect(goalDrawn(month, "month")).toEqual(goal);
    expect(goalDrawn(month, "week")).toBeNull();
    expect(goalDrawn(month, null)).toBeNull();
    // By the day, or by no date: neither is told a span.
    expect(goalDrawn({ goal: "4" }, null)).toEqual(goal);
    expect(goalDrawn({ goal: "4", period: "day" }, undefined)).toEqual(goal);
    expect(goalDrawn({ goal: "4" }, "week")).toBeNull();
  });

  it("is a duration where the figure is one, and not where it counts them", () => {
    const took = { fieldType: "duration", config: {} } as CatalogColumn;
    const amount = { fieldType: "number", config: {} } as CatalogColumn;
    expect(measuresDuration("sum", took)).toBe(true);
    expect(measuresDuration("last", took)).toBe(true);
    expect(measuresDuration("count_filled", took)).toBe(false);
    expect(measuresDuration("sum", amount)).toBe(false);
    expect(measuresDuration("sum", undefined)).toBe(false);
  });

  it("is typed in its reader's language, and read back", () => {
    expect(typedGoal("50 000,5", false, "fr")).toBe("50000.5");
    expect(typedGoal("50,000.5", false, "en")).toBe("50000.5");
    expect(typedGoal("1,234", false, "en")).toBe("1234");
    expect(typedGoal("1,234", false, "fr")).toBe("1.234");
    expect(typedGoal(" -3 ", false, "en")).toBe("-3");
    expect(typedGoal("7:30", true, "fr")).toBe("27000");
    expect(goalText("50000.5", false, "fr")).toBe("50000,5");
    expect(goalText("50000.5", false, "en")).toBe("50000.5");
    expect(goalText("27000", true, "fr")).toBe("7:30");
    for (const goal of ["50000.5", "0", "-12.25"]) {
      expect(typedGoal(goalText(goal, false, "fr"), false, "fr")).toBe(goal);
    }
    for (const goal of ["27000", "59", "0"]) {
      expect(typedGoal(goalText(goal, true, "fr"), true, "fr")).toBe(goal);
    }
  });

  it("is none where nothing is typed, and unread where it is no number", () => {
    expect(typedGoal("", false, "en")).toBeNull();
    expect(typedGoal("  ", true, "en")).toBeNull();
    expect(typedGoal("much", false, "en")).toBeUndefined();
    // Not taken for seven and a half, nor for 730.
    expect(typedGoal("7:30", false, "en")).toBeUndefined();
  });
});

describe("a goal, written as its figure is", () => {
  const field = (more: object) =>
    ({ kind: "number", fieldType: "number", config: {}, ...more }) as never;

  it("is in the figure's unit, the last value's too", () => {
    const hours = field({ fieldType: "duration" });
    const euros = field({
      config: { number: { style: "currency", currency: "EUR", precision: 2 } },
    });
    for (const fn of ["sum", "last"]) {
      expect(goalWritten("27000", fn, hours, "en"), fn).toBe("7:30");
      expect(goalWritten("50000", fn, euros, "en"), fn).toBe("€50,000.00");
    }
    expect(goalWritten("80", "percent_filled", undefined, "en")).toBe("80 %");
    expect(goalWritten("40", "count_all", euros, "en")).toBe("40");
  });

  it("keeps the decimals it was given, and every figure of a long one", () => {
    const whole = field({ config: { number: { precision: 0 } } });
    expect(goalWritten("10.5", "count_all", undefined, "en")).toBe("10.5");
    expect(goalWritten("10.5", "sum", whole, "en")).toBe("10.5");
    expect(goalWritten("99.95", "percent_filled", undefined, "en")).toBe(
      "99.95 %",
    );
    expect(goalWritten("9007199254740993", "sum", undefined, "en")).toBe(
      "9,007,199,254,740,993",
    );
  });

  it("is refused for what reads two ways, and says so", () => {
    expect(goalRefusal("50.000", false, "de")).toEqual({
      code: "ambiguous_point",
    });
    expect(goalRefusal("50.000", false, "en")).toBeUndefined();
    expect(goalRefusal("much", false, "en")).toEqual({ code: "invalid_cell" });
  });
});

describe("how far a figure is along the way to its goal", () => {
  it("is a part of it, never whole before it is", () => {
    expect(goalReach("41000", "50000", false)).toEqual({
      percent: 82,
      part: 0.82,
    });
    expect(goalReach(49999, "50000", false)?.percent).toBe(99);
    expect(goalReach(50000, "50000", false)).toEqual({ percent: 100, part: 1 });
    // Told by the numbers as they are kept, which a share of them rounds.
    for (const [value, goal] of [
      ["999999999.99", "1000000000"],
      [99_999_999_999, "100000000000"],
      ["9007199254740992", "9007199254740993"],
    ] as const) {
      expect(goalReach(value, goal, false)?.percent, goal).toBe(99);
    }
    expect(
      goalReach("9007199254740993", "9007199254740993", false)?.percent,
    ).toBe(100);
    // 0.57 times 100 is a little less than 57 to a computer.
    expect(goalReach("0.57", "1", false)?.percent).toBe(57);
    expect(goalReach(1.29, "50", false)?.percent).toBe(2.5);
  });

  it("goes on past it, and its bar does not", () => {
    expect(goalReach(56000, "50000", false)).toEqual({ percent: 112, part: 1 });
  });

  it("is not a part of a percentage, which is read beside it", () => {
    expect(goalReach(40, "80", true)).toEqual({ percent: null, part: 0.5 });
  });

  it("has not begun under zero", () => {
    expect(goalReach(-200, "50000", false)).toEqual({ percent: null, part: 0 });
    expect(goalReach(0, "50000", false)).toEqual({ percent: 0, part: 0 });
  });

  it("is not told of what is no number, nor to nothing", () => {
    for (const none of [null, undefined, "", "2026-12-30", true]) {
      expect(goalReach(none, "50000", false), String(none)).toBeNull();
    }
    expect(goalReach(5, "0", false)).toBeNull();
    expect(goalReach(5, "-10", false)).toBeNull();
  });
});
