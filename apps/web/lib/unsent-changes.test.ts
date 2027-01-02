import { describe, expect, it } from "vitest";
import {
  hasUnsentChanges,
  holdUntilSent,
  letUnsentGo,
  unsentLetGo,
  whileUnsent,
} from "./unsent-changes";

describe("changes a page left now would lose", () => {
  it("holds the page while one waits, and not once it is sent", () => {
    expect(hasUnsentChanges()).toBe(false);
    const release = holdUntilSent();
    expect(hasUnsentChanges()).toBe(true);
    release();
    expect(hasUnsentChanges()).toBe(false);
  });

  it("counts a release once, however often it is called", () => {
    const first = holdUntilSent();
    const second = holdUntilSent();
    first();
    first();
    expect(hasUnsentChanges()).toBe(true);
    second();
    expect(hasUnsentChanges()).toBe(false);
  });

  it("holds the page for the whole of a change, refused or not", async () => {
    let answer: () => void = () => undefined;
    const sent = whileUnsent(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    );
    expect(hasUnsentChanges()).toBe(true);
    answer();
    await sent;
    expect(hasUnsentChanges()).toBe(false);
    await expect(
      whileUnsent(() => Promise.reject(new Error("refused"))),
    ).rejects.toThrow("refused");
    expect(hasUnsentChanges()).toBe(false);
  });

  it("asks nothing more once what the page holds is let go", () => {
    holdUntilSent();
    expect([hasUnsentChanges(), unsentLetGo()]).toEqual([true, false]);
    letUnsentGo();
    expect([hasUnsentChanges(), unsentLetGo()]).toEqual([false, true]);
  });
});
