import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { patience, Unheard } from "./patience.js";

const never = () => new Promise<never>(() => undefined);

describe("what a request waits of a database that says nothing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives what is read in time, and a failure as it came", async () => {
    const { hear } = patience(2_000, 5_000);
    await expect(hear(() => Promise.resolve(7))).resolves.toBe(7);
    const refused = new Error("refused");
    await expect(hear(() => Promise.reject(refused))).rejects.toBe(refused);
    // A database that refuses answers: the next read is sent.
    await expect(hear(() => Promise.resolve(8))).resolves.toBe(8);
  });

  it("is waited once, then not asked until it has rested", async () => {
    const { hear } = patience(2_000, 5_000);
    const first = expect(hear(never)).rejects.toThrow(Unheard);
    await vi.advanceTimersByTimeAsync(2_000);
    await first;
    const read = vi.fn(() => Promise.resolve("back"));
    await expect(hear(read)).rejects.toThrow(Unheard);
    await vi.advanceTimersByTimeAsync(4_999);
    await expect(hear(read)).rejects.toThrow(Unheard);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(hear(read)).resolves.toBe("back");
  });

  it("keeps no timer once answered", async () => {
    await patience().hear(() => Promise.resolve(1));
    expect(vi.getTimerCount()).toBe(0);
  });
});
