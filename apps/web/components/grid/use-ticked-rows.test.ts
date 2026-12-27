import { describe, expect, it } from "vitest";
import { withTicks } from "./use-ticked-rows";

describe("withTicks", () => {
  it("adds rows to those ticked, and lets others go", () => {
    const two = withTicks(new Set(["a"]), ["b", "a"], true);
    expect([...two]).toEqual(["a", "b"]);
    expect([...withTicks(two, ["a", "z"], false)]).toEqual(["b"]);
    expect([...two]).toEqual(["a", "b"]);
  });
});
