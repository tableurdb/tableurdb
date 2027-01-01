import { describe, expect, it } from "vitest";
import { goalDrawn, goalRefusal, goalText, typedGoal } from "./figure-goal";

describe("a widget's goal", () => {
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

  it("is typed in its reader's language, and read back", () => {
    expect(typedGoal("50 000,5", false, "fr")).toBe("50000.5");
    expect(typedGoal("50,000.5", false, "en")).toBe("50000.5");
    expect(typedGoal("1,234", false, "en")).toBe("1234");
    expect(typedGoal("1,234", false, "fr")).toBe("1.234");
    expect(typedGoal(" -3 ", false, "en")).toBe("-3");
    expect(typedGoal("7:30", true, "fr")).toBe("27000");
    expect(goalText("50000.5", false, "fr")).toBe("50000,5");
    expect(goalText("50000.5", false, "en")).toBe("50000.5");
    // As it would be read back, however it was written.
    expect(goalText("1200.50", false, "en")).toBe("1200.5");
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

  it("is refused for what reads two ways, and says so", () => {
    expect(goalRefusal("50.000", false, "de")).toEqual({
      code: "ambiguous_point",
    });
    expect(goalRefusal("50.000", false, "en")).toBeUndefined();
    expect(goalRefusal("much", false, "en")).toEqual({ code: "invalid_cell" });
  });
});
