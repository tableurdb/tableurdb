import { afterEach, describe, expect, it, vi } from "vitest";
import { READ_AGAIN } from "./read-again";

describe("figures left open", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("are read again for whoever comes back, unless they were just read", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-02T09:00Z") });
    const read = (at: string) =>
      READ_AGAIN.refetchOnWindowFocus({
        state: { dataUpdatedAt: new Date(at).getTime() },
      });
    expect(read("2026-03-02T08:59:30Z")).toBe(false);
    expect(read("2026-03-01T18:00Z")).toBe("always");
    // Never answered: asked again too.
    expect(
      READ_AGAIN.refetchOnWindowFocus({ state: { dataUpdatedAt: 0 } }),
    ).toBe("always");
  });
});
