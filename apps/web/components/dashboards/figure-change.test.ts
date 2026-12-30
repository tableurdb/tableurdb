import { describe, expect, it } from "vitest";
import { changeIs, figureChange } from "./figure-change";

describe("how far a figure is from the one before", () => {
  const of = (now: unknown, before: unknown, points = false) => {
    const change = figureChange(now, before, points);
    return change && `${change.way} ${String(change.by)}`;
  };

  it("is a part of that one, whole past ten and to a decimal under", () => {
    expect(of("48000", "54600.00")).toBe("less 12");
    expect(of(104.24, 100)).toBe("more 4.2");
    expect(of(109.96, 100)).toBe("more 10");
    expect(of(3, 1)).toBe("more 200");
    expect(of(0, 8)).toBe("less 100");
  });

  it("goes up from a loss as from a gain", () => {
    expect(of(-50, -100)).toBe("more 50");
    expect(of(50, -100)).toBe("more 150");
    expect(of(-150, -100)).toBe("less 50");
  });

  it("is of points between two shares, zero among them", () => {
    expect(of("22.5", 20, true)).toBe("more 2.5");
    expect(of(0, 0, true)).toBe("same 0");
    expect(of(12, 0, true)).toBe("more 12");
  });

  it("is none that is seen where it rounds to nothing", () => {
    expect(of(100.04, 100)).toBe("same 0");
    expect(of("7", "7.00")).toBe("same 0");
  });

  it("is not told from nothing, nor of what is no number", () => {
    expect(of(5, 0)).toBeNull();
    for (const none of [null, undefined, "", " ", "2026-03-01", true]) {
      expect(of(5, none), String(none)).toBeNull();
      expect(of(none, 5), String(none)).toBeNull();
    }
  });

  it("is good or bad news as the widget says, and neither unsaid", () => {
    expect(changeIs({ way: "more" }, "better")).toBe("better");
    expect(changeIs({ way: "less" }, "better")).toBe("worse");
    expect(changeIs({ way: "more" }, "worse")).toBe("worse");
    expect(changeIs({ way: "less" }, "worse")).toBe("better");
    expect(changeIs({ way: "same" }, "worse")).toBeNull();
    expect(changeIs({ way: "more" }, undefined)).toBeNull();
  });
});
