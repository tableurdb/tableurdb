import { describe, expect, it } from "vitest";
import { standInOf } from "./translated-page";

const node = (nodeName: string, isConnected = true) => ({
  nodeName,
  isConnected,
});
const change = (more: Partial<Parameters<typeof standInOf>[0]>) =>
  standInOf({
    addedNodes: [],
    previousSibling: null,
    nextSibling: null,
    ...more,
  });

describe("what stands in for a text the browser translated", () => {
  it("is put there in the same step, or beside it just before", () => {
    const words = node("FONT");
    expect(change({ addedNodes: [words] })).toBe(words);
    expect(change({ previousSibling: words })).toBe(words);
    expect(change({ nextSibling: words })).toBe(words);
  });

  it("is nothing where the app took its own text out", () => {
    expect(change({})).toBeUndefined();
    expect(change({ addedNodes: [node("SPAN")] })).toBeUndefined();
    expect(
      change({ previousSibling: node("BUTTON"), nextSibling: node("#text") }),
    ).toBeUndefined();
    // Gone since, with what held it.
    expect(change({ previousSibling: node("FONT", false) })).toBeUndefined();
  });
});
