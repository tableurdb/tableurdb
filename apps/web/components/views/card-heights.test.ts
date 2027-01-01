import { describe, expect, it, vi } from "vitest";
import { CardHeights } from "./card-heights";

describe("CardHeights", () => {
  it("is the mean of the cards measured, each by its last height", () => {
    const heights = new CardHeights();
    expect(heights.mean()).toBeUndefined();
    heights.note("a", 100);
    heights.note("b", 201);
    expect(heights.mean()).toBe(151);
    heights.note("a", 139);
    expect(heights.mean()).toBe(170);
  });

  it("tells once, when those drawn together are all measured", async () => {
    const heights = new CardHeights();
    const told = vi.fn(() => heights.mean());
    const left = vi.fn();
    heights.onceKnown(told);
    heights.onceKnown(left)();
    heights.note("a", 100);
    heights.note("b", 200);
    expect(told).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(told).toHaveReturnedWith(150);
    heights.note("c", 900);
    await Promise.resolve();
    expect(told).toHaveBeenCalledTimes(1);
    expect(left).not.toHaveBeenCalled();
  });
});
