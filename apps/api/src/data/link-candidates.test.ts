import { AppError } from "@tableurdb/core";
import { describe, expect, it, vi } from "vitest";
import { unlessTooLong } from "./link-candidates.js";

describe("the rows found by a detail", () => {
  const failing = (error: Error) => () => Promise.reject<string[]>(error);

  it("are left out when their search takes too long, in either database", async () => {
    expect(await unlessTooLong(() => Promise.resolve(["a"]))).toEqual(["a"]);
    expect(await unlessTooLong(failing(new AppError("read_timeout")))).toEqual(
      [],
    );
    expect(
      await unlessTooLong(failing(new AppError("source_timeout"))),
    ).toEqual([]);
  });

  it("are waited for a time, whatever the limit of the client's source", async () => {
    vi.useFakeTimers();
    try {
      let fail: (error: Error) => void = () => undefined;
      const slow = new Promise<string[]>((_resolve, reject) => (fail = reject));
      let given: string[] | undefined;
      const waited = unlessTooLong(() => slow).then((rows) => (given = rows));
      await vi.advanceTimersByTimeAsync(4_900);
      expect(given).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200);
      expect(given).toEqual([]);
      // The source ends it later, at its own limit: nobody is told.
      fail(new AppError("source_timeout"));
      await waited;
    } finally {
      vi.useRealTimers();
    }
  });

  it("still say any other failure", async () => {
    await expect(
      unlessTooLong(failing(new AppError("source_unreachable"))),
    ).rejects.toThrow(AppError);
    await expect(unlessTooLong(failing(new Error("fault")))).rejects.toThrow(
      "fault",
    );
  });
});
