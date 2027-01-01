import { describe, expect, it } from "vitest";
import { byPointer, linkClick } from "./cell-links";

const press = {
  chosen: false,
  count: 1,
  pointed: true,
  ctrlKey: false,
  metaKey: false,
};

describe("a click on the link of a cell", () => {
  it("chooses the cell, and opens the link from the cell chosen", () => {
    expect(linkClick(press)).toBe("chooses");
    expect(linkClick({ ...press, chosen: true })).toBe("waits");
  });

  it("opens nothing at the second of two, which edit the cell", () => {
    expect(linkClick({ ...press, chosen: true, count: 2 })).toBe("chooses");
    expect(linkClick({ ...press, chosen: true, count: 3 })).toBe("chooses");
  });

  it("opens at once with Ctrl or Cmd, and where no pointer pressed", () => {
    expect(linkClick({ ...press, ctrlKey: true })).toBe("opens");
    expect(linkClick({ ...press, metaKey: true })).toBe("opens");
    expect(linkClick({ ...press, pointed: false })).toBe("opens");
  });

  it("is a pointer's or a key's, in each browser", () => {
    expect(byPointer({ detail: 1, pointerType: "mouse" })).toBe(true);
    expect(byPointer({ detail: 2, pointerType: "touch" })).toBe(true);
    // A browser whose click names no pointer at all.
    expect(byPointer({ detail: 1 })).toBe(true);
    expect(byPointer({ detail: 0 })).toBe(false);
    expect(byPointer({ detail: 0, pointerType: "" })).toBe(false);
    // Firefox counts a key's as a press.
    expect(byPointer({ detail: 1, pointerType: "" })).toBe(false);
  });
});
