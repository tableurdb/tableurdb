import { AppError } from "@tableurdb/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storedInTime } from "./stored-in-time.js";

/** A store that fails so many times first, each try taking so long. */
function store(fails: number, error: Error, takes = 0) {
  let tries = 0;
  const pauses: number[] = [];
  const pause = (ms: number) => {
    pauses.push(ms);
    vi.setSystemTime(Date.now() + ms);
    return Promise.resolve();
  };
  const put = () => {
    tries += 1;
    vi.setSystemTime(Date.now() + takes);
    return tries <= fails ? Promise.reject(error) : Promise.resolve("kept");
  };
  return { put, pause, pauses, tries: () => tries };
}
const unavailable = new AppError("storage_unavailable");

describe("a file sent to the store in time", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  it("is sent again while the store does not serve, for a minute", async () => {
    const back = store(3, unavailable);
    expect(await storedInTime(back.put, back.pause)).toBe("kept");
    expect(back.pauses).toEqual([1_000, 5_000, 15_000]);

    const gone = store(99, unavailable);
    await expect(storedInTime(gone.put, gone.pause)).rejects.toBe(unavailable);
    expect(gone.tries()).toBe(5);
  });

  it("is not sent for many minutes to a store that never answers", async () => {
    const silent = store(99, unavailable, 120_000);
    await expect(storedInTime(silent.put, silent.pause)).rejects.toBe(
      unavailable,
    );
    expect(silent.tries()).toBe(2);
  });

  it("is not sent again when it is refused, or when the import stops", async () => {
    const full = new AppError("base_storage_full");
    const refused = store(1, full);
    await expect(storedInTime(refused.put, refused.pause)).rejects.toBe(full);
    expect(refused.tries()).toBe(1);

    const stopped = new Error("stopped");
    const { put, tries } = store(99, unavailable);
    await expect(storedInTime(put, () => Promise.reject(stopped))).rejects.toBe(
      stopped,
    );
    expect(tries()).toBe(1);
  });
});
