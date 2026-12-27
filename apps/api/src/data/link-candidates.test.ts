import { AppError } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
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

  it("still say any other failure", async () => {
    await expect(
      unlessTooLong(failing(new AppError("source_unreachable"))),
    ).rejects.toThrow(AppError);
    await expect(unlessTooLong(failing(new Error("fault")))).rejects.toThrow(
      "fault",
    );
  });
});
