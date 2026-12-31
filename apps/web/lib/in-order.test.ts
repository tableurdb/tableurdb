import { describe, expect, it } from "vitest";
import { InOrder } from "./in-order";
import { hasUnsentChanges } from "./unsent-changes";

describe("what is carried out in order", () => {
  it("starts one once the one before it has ended, the page held meanwhile", async () => {
    const { run } = new InOrder();
    const begun: string[] = [];
    let end: () => void = () => undefined;
    const first = run(() => {
      begun.push("first");
      return new Promise<string>((resolve) => {
        end = () => resolve("one");
      });
    });
    const second = run(() => {
      begun.push("second");
      return Promise.resolve("two");
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(begun).toEqual(["first"]);
    expect(hasUnsentChanges()).toBe(true);
    end();
    expect(await Promise.all([first, second])).toEqual(["one", "two"]);
    expect(begun).toEqual(["first", "second"]);
    expect(hasUnsentChanges()).toBe(false);
  });

  it("goes on after one that fails, and says it did", async () => {
    const { run } = new InOrder();
    const lost = run(() => Promise.reject(new Error("refused")));
    const next = run(() => Promise.resolve("two"));
    await expect(lost).rejects.toThrow("refused");
    expect(await next).toBe("two");
  });
});
