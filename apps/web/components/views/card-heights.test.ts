import { describe, expect, it, vi } from "vitest";
import { meanOfAll } from "./card-heights";

describe("meanOfAll", () => {
  it("tells once, when those drawn together are all measured", async () => {
    const together = meanOfAll();
    const tell = vi.fn();
    together([100, 200], tell);
    together([301], tell);
    expect(tell).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(tell.mock.calls).toEqual([[200]]);
  });

  it("forgets them for the next ones", async () => {
    const together = meanOfAll();
    const tell = vi.fn();
    together([100], tell);
    await Promise.resolve();
    together([40, 60], tell);
    await Promise.resolve();
    expect(tell.mock.calls).toEqual([[100], [50]]);
  });

  it("waits for a card, when none is drawn", async () => {
    const tell = vi.fn();
    meanOfAll()([], tell);
    await Promise.resolve();
    expect(tell).not.toHaveBeenCalled();
  });
});
