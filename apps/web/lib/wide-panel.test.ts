import { afterEach, describe, expect, it, vi } from "vitest";
import { readWidePanel, writeWidePanel } from "./wide-panel";

afterEach(() => vi.unstubAllGlobals());

describe("the size of the row's panel", () => {
  it("is kept once chosen, and beside the view until then", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => kept.set(key, value),
        removeItem: (key: string) => kept.delete(key),
      },
    });
    expect(readWidePanel()).toBe(false);
    writeWidePanel(true);
    expect(readWidePanel()).toBe(true);
    writeWidePanel(false);
    expect(readWidePanel()).toBe(false);
    expect(kept.size).toBe(0);
  });

  it("is beside the view where the browser keeps nothing", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("blocked");
      },
    });
    expect(() => writeWidePanel(true)).not.toThrow();
    expect(readWidePanel()).toBe(false);
  });
});
