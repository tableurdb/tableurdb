import { describe, expect, it } from "vitest";
import { hasScreen } from "./full-screen";

describe("whether a page has the whole screen", () => {
  it("is so once something of it does, and no more after", () => {
    expect(hasScreen({ fullscreenElement: {} as Element })).toBe(true);
    expect(hasScreen({ fullscreenElement: null })).toBe(false);
  });

  it("is never so where a phone knows of no such thing", () => {
    // The page's navigation leaves with it: a phone would lose its own.
    expect(hasScreen({})).toBe(false);
  });
});
