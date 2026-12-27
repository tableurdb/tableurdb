import type { KeyboardEvent } from "react";
import { describe, expect, it } from "vitest";
import { composing } from "./composing";

const key = (isComposing: boolean, code: number) =>
  composing({
    keyCode: code,
    nativeEvent: { isComposing },
  } as unknown as KeyboardEvent);

describe("composing", () => {
  it("is so of a key pressed while a word is composed", () => {
    expect(key(true, 13)).toBe(true);
  });

  it("is so of the key that ended it, which Safari sends after", () => {
    expect(key(false, 229)).toBe(true);
  });

  it("is not of any other key", () => {
    expect(key(false, 13)).toBe(false);
    expect(key(false, 27)).toBe(false);
  });
});
