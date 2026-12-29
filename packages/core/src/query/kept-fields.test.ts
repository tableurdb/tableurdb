import { describe, expect, it } from "vitest";
import { buildKeptRows } from "./kept-fields";

describe("buildKeptRows", () => {
  it("reads this week from the day the instance's weeks start on", () => {
    const asked = (weekStart: "monday" | "sunday") =>
      buildKeptRows({
        tableId: "11111111-1111-4111-8111-111111111111",
        column: {
          id: "22222222-2222-4222-8222-222222222222",
          name: "due",
          fieldType: "date",
          config: {},
        },
        condition: { column: "due", op: "is", value: { mode: "this_week" } },
        weekStart,
        limit: 10,
      })?.text;
    expect(asked("monday")).toContain("date_trunc('week', ");
    expect(asked("monday")).not.toContain("::date - 1)");
    expect(asked("sunday")).toContain("::date - 1)");
  });
});
