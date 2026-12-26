import { describe, expect, it } from "vitest";
import { noticeAbout, noticeRow } from "./notification-items";

describe("the row a notice is about", () => {
  it("is named, unless its words already do, or nobody may name it", () => {
    expect(noticeAbout({ kind: "assigned", rowTitle: "Case 12" })).toBe(
      "Case 12",
    );
    expect(noticeAbout({ kind: "row_changed", rowTitle: "Case 12" })).toBe(
      null,
    );
    expect(noticeAbout({ kind: "assigned", rowTitle: null })).toBe(null);
  });
});

describe("the row a notice opens", () => {
  it("is opened on its proposals, for a notice of one made or answered", () => {
    expect(noticeRow({ kind: "proposal", rowId: "r1" })).toEqual({
      row: "r1",
      on: "proposals",
    });
  });

  it("is opened as it is for any other notice, and names no tab without a row", () => {
    expect(noticeRow({ kind: "mention", rowId: "r1" })).toEqual({ row: "r1" });
    expect(noticeRow({ kind: "proposal", rowId: null })).toEqual({
      row: undefined,
    });
    expect(noticeRow({ kind: "automation" })).toEqual({ row: undefined });
  });
});
