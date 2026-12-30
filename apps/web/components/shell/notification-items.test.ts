import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vitest";
import { noticeAbout, noticeRow, stoppedWork } from "./notification-items";

describe("what stopped for want of its author", () => {
  beforeAll(() => i18n.loadAndActivate({ locale: "en", messages: {} }));

  it("is counted by kind, and its tables named", () => {
    expect(
      stoppedWork(
        { automations: "2", webhooks: "1", tables: "Clients, Orders" },
        "en",
      ),
    ).toEqual({
      what: "2 automations and 1 webhook",
      where: "Clients, Orders",
    });
  });

  it("leaves out a kind there is none of, and says how many tables it does not name", () => {
    expect(
      stoppedWork(
        { automations: "0", webhooks: "5", tables: "A, B, C", more: "2" },
        "en",
      ),
    ).toEqual({ what: "5 webhooks", where: "A, B, C, +2" });
  });
});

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
