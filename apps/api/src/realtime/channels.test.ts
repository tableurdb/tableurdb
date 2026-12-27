import { describe, expect, it } from "vitest";
import { gridChannel } from "./channels.js";

describe("realtime channels", () => {
  it("names a channel and refuses an unsafe one", () => {
    expect(gridChannel("abc")).toBe("grid:abc");
    expect(() => gridChannel("a:b")).toThrow(/Invalid grid channel/);
  });
});
