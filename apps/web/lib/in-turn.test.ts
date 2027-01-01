import { describe, expect, it } from "vitest";
import { inTurn } from "./in-turn";

describe("inTurn", () => {
  it("leaves the last of two choices asked at once, however long the first takes", async () => {
    let saved = "";
    const run = inTurn();
    const choose = (item: string, takes: number) =>
      run(async () => {
        await new Promise((resolve) => setTimeout(resolve, takes));
        saved = item;
      });
    await Promise.all([choose("on", 5), choose("off", 0)]);
    expect(saved).toBe("off");
  });

  it("goes on after one that failed, which its caller hears of", async () => {
    const run = inTurn();
    const failed = run(() => Promise.reject(new Error("refused")));
    const next = run(() => Promise.resolve("saved"));
    await expect(failed).rejects.toThrow("refused");
    await expect(next).resolves.toBe("saved");
  });
});
