import { describe, expect, it } from "vitest";
import { RowKeys } from "./row-keys";

describe("what the rows of a page are called now", () => {
  it("is their own key until another database gives them one", () => {
    const keys = new RowKeys();
    expect(keys.now("1")).toBe("1");
    keys.became([{ was: "1", is: "2" }]);
    expect(keys.now("1")).toBe("2");
    expect(keys.now("2")).toBe("2");
    expect(keys.now("3")).toBe("3");
  });

  it("follows a row deleted and put back again and again", () => {
    const keys = new RowKeys();
    keys.became([{ was: "1", is: "2" }]);
    keys.became([{ was: "2", is: "3" }]);
    expect([keys.now("1"), keys.now("2")]).toEqual(["3", "3"]);
    // A key the database gives again, as it does once its count starts anew.
    keys.became([{ was: "3", is: "1" }]);
    expect(["1", "2", "3"].map(keys.now)).toEqual(["1", "1", "1"]);
  });

  it("is said of each change and of each place", () => {
    const keys = new RowKeys();
    keys.became([{ was: "1", is: "2" }]);
    expect(
      keys.of([
        { rowId: "1", values: { name: "a" } },
        { rowId: "4", values: {} },
      ]),
    ).toEqual([
      { rowId: "2", values: { name: "a" } },
      { rowId: "4", values: {} },
    ]);
    expect(keys.place({ after: "1" })).toEqual({ after: "2" });
    expect(keys.place({ before: "4" })).toEqual({ before: "4" });
  });
});
