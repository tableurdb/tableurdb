import { describe, expect, it, vi } from "vitest";
import { MAX_GROUPS } from "@tableurdb/core";
import { foldsBut, KeptFolds } from "./kept-folds";
import type { SearchMemory } from "./remembered-search";

/** A browser's store, which two tabs may write to. */
function browser(held = new Map<string, string>()): SearchMemory {
  return {
    getItem: (key) => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: (key) => void held.delete(key),
  };
}

const refused = (): never => {
  throw new Error("refused");
};

describe("what is folded in each view", () => {
  it("is found again by the page drawn next, view by view", () => {
    const store = browser();
    const page = new KeptFolds(store);
    page.keep("orders", new Set(["a", "b"]));
    page.keep("clients", new Set(["a"]));
    page.keep("clients", new Set());
    const next = new KeptFolds(store);
    expect([...next.of("orders")]).toEqual(["a", "b"]);
    expect(next.of("clients").size).toBe(0);
    expect(next.of("never opened").size).toBe(0);
  });

  it("gives the same set until it changes, and says when it does", () => {
    const page = new KeptFolds(browser());
    const told = vi.fn();
    const leave = page.listen(told);
    expect(page.of("orders")).toBe(page.of("orders"));
    page.keep("orders", new Set(["a"]));
    expect(page.of("orders")).toBe(page.of("orders"));
    expect(told).toHaveBeenCalledTimes(1);
    leave();
    page.keep("orders", new Set());
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("leaves what another tab folded in its own views", () => {
    const store = browser();
    const [one, two] = [new KeptFolds(store), new KeptFolds(store)];
    one.of("clients");
    two.keep("clients", new Set(["b"]));
    one.keep("orders", new Set(["a"]));
    const next = new KeptFolds(store);
    expect([...next.of("clients")]).toEqual(["b"]);
    expect([...next.of("orders")]).toEqual(["a"]);
  });

  it("is forgotten with the session, on the page and in the browser", () => {
    const store = browser();
    const page = new KeptFolds(store);
    page.keep("orders", new Set(["a"]));
    page.forget();
    expect(page.of("orders").size).toBe(0);
    expect(new KeptFolds(store).of("orders").size).toBe(0);
  });

  it("forgets the views and the folds of longest ago", () => {
    const store = browser();
    const page = new KeptFolds(store);
    const many = Array.from({ length: MAX_GROUPS + 1 }, (_, at) => String(at));
    page.keep("orders", new Set(many));
    // The page itself forgets nothing.
    expect(page.of("orders").size).toBe(MAX_GROUPS + 1);
    const kept = new KeptFolds(store).of("orders");
    expect(kept.size).toBe(MAX_GROUPS);
    expect([kept.has("0"), kept.has(String(MAX_GROUPS))]).toEqual([
      false,
      true,
    ]);
    for (let view = 0; view < 50; view += 1) {
      page.keep(`view ${String(view)}`, new Set(["a"]));
    }
    const next = new KeptFolds(store);
    expect(next.of("orders").size).toBe(0);
    expect(next.of("view 0").size).toBe(1);
  });

  it("is shown for a visit, and kept folded for the next", () => {
    const kept = new Set(["a", "b"]);
    let shown: ReadonlySet<string> = new Set();
    const folds = () =>
      foldsBut(
        {
          has: (key) => kept.has(key),
          toggle: (key) => {
            if (!kept.delete(key)) kept.add(key);
          },
          only: (keys) => {
            kept.clear();
            for (const key of keys) kept.add(key);
          },
        },
        shown,
        (next) => {
          shown = next;
        },
      );
    expect(folds().show(["a", "never folded"])).toBe(true);
    expect([folds().has("a"), folds().has("b")]).toEqual([false, true]);
    expect([...kept]).toEqual(["a", "b"]);
    // Nothing of it is folded any more: nothing is said to have been.
    expect(folds().show(["a"])).toBe(false);
    // Folded again by hand, it is, and another one is as it was.
    folds().toggle("a");
    expect([folds().has("a"), kept.has("a")]).toEqual([true, true]);
    folds().toggle("b");
    expect([folds().has("b"), kept.has("b")]).toEqual([false, false]);
    // So is what "Collapse all" folds.
    folds().show(["a"]);
    folds().only(["a", "b"]);
    expect([folds().has("a"), folds().has("b")]).toEqual([true, true]);
  });

  it("does without a store that refuses, or holds something else", () => {
    const page = new KeptFolds({
      getItem: refused,
      setItem: refused,
      removeItem: refused,
    });
    page.keep("orders", new Set(["a"]));
    expect(page.of("orders").has("a")).toBe(true);
    page.forget();
    expect(page.of("orders").size).toBe(0);
    const spoilt = browser(new Map([["tableurdb_folds", '{"orders":1}']]));
    expect(new KeptFolds(spoilt).of("orders").size).toBe(0);
  });
});
