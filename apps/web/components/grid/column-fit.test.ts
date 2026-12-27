import { describe, expect, it } from "vitest";
import { fittedWidth } from "./column-fit";
import { COLUMN_WIDTH, headerWidth } from "./column-width";

describe("fittedWidth", () => {
  it("takes the widest of the header and the cells, to the pixel above", () => {
    expect(fittedWidth(20, [120, 180.2, 90])).toBe(181);
    expect(fittedWidth(300, [120])).toBe(headerWidth(300));
    expect(fittedWidth(20, [])).toBe(headerWidth(20));
  });

  it("never goes past what a long text may take, nor under the least", () => {
    expect(fittedWidth(20, [4_000])).toBe(600);
    expect(fittedWidth(-20, [3])).toBe(COLUMN_WIDTH.min);
  });
});
