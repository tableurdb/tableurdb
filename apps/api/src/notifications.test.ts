import { describe, expect, it } from "vitest";
import {
  addedPeople,
  assignmentNotifies,
  commentNotifications,
  givenAtOnce,
  noticeLink,
} from "./notifications.js";

const ADA = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const EVE = "33333333-3333-4333-8333-333333333333";
const DAN = "77777777-7777-4777-8777-777777777777";
const base = {
  tableId: "44444444-4444-4444-8444-444444444444",
  rowId: "55555555-5555-4555-8555-555555555555",
  commentId: "66666666-6666-4666-8666-666666666666",
  authorId: ADA,
};

describe("commentNotifications", () => {
  it("notifies mentioned people, and everyone of the thread it answers", () => {
    const items = commentNotifications({
      ...base,
      mentioned: [BOB],
      thread: [
        { userId: DAN, began: false },
        { userId: BOB, began: false },
        { userId: EVE, began: true },
      ],
    });
    expect(items.map((item) => [item.userId, item.kind, item.data])).toEqual([
      [BOB, "mention", undefined],
      [DAN, "reply", { thread: "joined" }],
      [EVE, "reply", undefined],
    ]);
  });

  it("skips people already mentioned before an edit, and double notices", () => {
    expect(
      commentNotifications({
        ...base,
        mentioned: [BOB, EVE],
        alreadyMentioned: [BOB],
      }).map((item) => item.userId),
    ).toEqual([EVE]);
    expect(
      commentNotifications({
        ...base,
        mentioned: [EVE],
        thread: [{ userId: EVE, began: true }],
      }).map((item) => item.kind),
    ).toEqual(["mention"]);
  });

  it("tells whoever follows the row, unless something nearer tells them", () => {
    const items = commentNotifications({
      ...base,
      mentioned: [BOB],
      thread: [{ userId: DAN, began: false }],
      followers: [BOB, DAN, EVE],
    });
    expect(items.map((item) => [item.userId, item.kind, item.data])).toEqual([
      [BOB, "mention", undefined],
      [DAN, "reply", { thread: "joined" }],
      [EVE, "reply", { thread: "followed" }],
    ]);
  });
});

describe("a comment on a field", () => {
  it("names its field in every notice, so that who is not shown it is not told", () => {
    const told = (field?: string) =>
      commentNotifications({
        ...base,
        field,
        mentioned: [BOB],
        thread: [{ userId: EVE, began: true }],
      }).map((item) => item.field);
    expect(told("price")).toEqual(["price", "price"]);
    expect(told()).toEqual([undefined, undefined]);
  });
});

describe("addedPeople", () => {
  it("returns ids present after and not before", () => {
    expect(addedPeople([ADA], [ADA, BOB, BOB])).toEqual([BOB]);
    expect(addedPeople(null, [EVE])).toEqual([EVE]);
  });

  it("ignores removals and malformed values", () => {
    expect(addedPeople([ADA, BOB], [ADA])).toEqual([]);
    expect(addedPeople("x", { a: 1 })).toEqual([]);
  });
});

describe("assignmentNotifies", () => {
  it("defaults on and turns off only for an explicit false", () => {
    expect(assignmentNotifies(undefined)).toBe(true);
    expect(assignmentNotifies(null)).toBe(true);
    expect(assignmentNotifies({})).toBe(true);
    expect(assignmentNotifies({ notify: true, multiple: true })).toBe(true);
    expect(assignmentNotifies({ notify: false })).toBe(false);
  });
});

describe("where a notice's mail leads", () => {
  const origin = "https://grid.example.org";
  const table = { id: "t1", baseId: "b1" };

  it("is the row, on its proposals for a proposal made or answered", () => {
    expect(
      noticeLink(origin, table, {
        kind: "proposal",
        rowId: "r1",
        data: { state: "declined" },
      }),
    ).toBe(`${origin}/b/b1/t/t1?row=r1&on=proposals`);
    expect(noticeLink(origin, table, { kind: "mention", rowId: "r1" })).toBe(
      `${origin}/b/b1/t/t1?row=r1`,
    );
  });

  it("is a failed automation's page, and the table for a notice of no row", () => {
    expect(
      noticeLink(origin, table, {
        kind: "automation_failed",
        rowId: "r1",
        data: { automationId: "a1" },
      }),
    ).toBe(`${origin}/b/b1/t/t1/automations/a1`);
    expect(noticeLink(origin, table, { kind: "proposal" })).toBe(
      `${origin}/b/b1/t/t1`,
    );
  });

  it("is a webhook's place in its base's settings", () => {
    for (const kind of ["webhook_disabled", "webhook_failing"] as const) {
      expect(noticeLink(origin, table, { kind })).toBe(
        `${origin}/b/b1/settings#webhooks-t1`,
      );
    }
  });
});

describe("the rows one gesture gave someone", () => {
  const given = (userId: string, rowId: string, column = "Owner") => ({
    userId,
    kind: "assigned" as const,
    actorId: EVE,
    tableId: base.tableId,
    rowId,
    field: column.toLowerCase(),
    data: { column },
  });

  it("are told once, counted, and lead to no row", () => {
    expect(
      givenAtOnce([given(ADA, "1"), given(BOB, "1"), given(ADA, "2")]),
    ).toEqual([
      {
        userId: ADA,
        kind: "assigned",
        actorId: EVE,
        tableId: base.tableId,
        data: { column: "Owner", count: "2" },
      },
      given(BOB, "1"),
    ]);
  });

  it("name no field when they were given in several", () => {
    const [told] = givenAtOnce([given(ADA, "1"), given(ADA, "2", "Reviewer")]);
    expect(told?.data).toEqual({ count: "2" });
  });

  it("leave every other notice as it is", () => {
    const mentions = ["1", "2"].map((rowId) => ({
      ...given(ADA, rowId),
      kind: "mention" as const,
    }));
    expect(givenAtOnce(mentions)).toEqual(mentions);
  });
});
