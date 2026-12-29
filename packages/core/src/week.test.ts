import { describe, expect, it } from "vitest";
import { daysIntoWeek, WEEK_STARTS } from "./week";

describe("daysIntoWeek", () => {
  it("counts from the day the week starts on, Monday where none is said", () => {
    const places = (start?: (typeof WEEK_STARTS)[number]) =>
      [0, 1, 2, 3, 4, 5, 6].map((weekday) => daysIntoWeek(weekday, start));
    // Sunday to Saturday, as JavaScript numbers them.
    expect(places()).toEqual([6, 0, 1, 2, 3, 4, 5]);
    expect(places("monday")).toEqual(places());
    expect(places("sunday")).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(places("saturday")).toEqual([1, 2, 3, 4, 5, 6, 0]);
  });
});
