import { beforeEach, describe, expect, it, vi } from "vitest";

describe("changes a page left now would lose", () => {
  let page: typeof import("./unsent-changes");
  // Each test has a page of its own: one that let go holds nothing any more.
  beforeEach(async () => {
    vi.resetModules();
    page = await import("./unsent-changes");
  });

  it("holds the page while one waits, and not once it is sent", () => {
    expect(page.hasUnsentChanges()).toBe(false);
    const release = page.holdUntilSent();
    expect(page.hasUnsentChanges()).toBe(true);
    release();
    expect(page.hasUnsentChanges()).toBe(false);
  });

  it("counts a release once, however often it is called", () => {
    const first = page.holdUntilSent();
    const second = page.holdUntilSent();
    first();
    first();
    expect(page.hasUnsentChanges()).toBe(true);
    second();
    expect(page.hasUnsentChanges()).toBe(false);
  });

  it("holds the page for the whole of a change, refused or not", async () => {
    let answer: () => void = () => undefined;
    const sent = page.whileUnsent(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    );
    expect(page.hasUnsentChanges()).toBe(true);
    answer();
    await sent;
    expect(page.hasUnsentChanges()).toBe(false);
    await expect(
      page.whileUnsent(() => Promise.reject(new Error("refused"))),
    ).rejects.toThrow("refused");
    expect(page.hasUnsentChanges()).toBe(false);
  });

  it("asks nothing more once what the page holds is let go", () => {
    page.holdUntilSent();
    expect([page.hasUnsentChanges(), page.unsentLetGo()]).toEqual([
      true,
      false,
    ]);
    page.letUnsentGo();
    expect([page.hasUnsentChanges(), page.unsentLetGo()]).toEqual([
      false,
      true,
    ]);
  });
});
