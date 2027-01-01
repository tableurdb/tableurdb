import { describe, expect, it } from "vitest";
import {
  nextRetryDelay,
  quietAfter,
  rowEventSchema,
  rowPutBack,
  touchesWatched,
} from "./events";

describe("rowPutBack", () => {
  it("is a row added again from the trash, or by undoing its deletion", () => {
    expect(rowPutBack({ event: "insert", source: "restore" })).toBe(true);
    expect(rowPutBack({ event: "insert", source: "revert" })).toBe(true);
  });

  it("is no row added, nor one whose former values were put back", () => {
    expect(rowPutBack({ event: "insert", source: "web" })).toBe(false);
    expect(rowPutBack({ event: "insert" })).toBe(false);
    expect(rowPutBack({ event: "update", source: "revert" })).toBe(false);
  });
});

describe("rowEventSchema", () => {
  it("accepts a row change", () => {
    expect(
      rowEventSchema.safeParse({
        tableId: "11111111-1111-4111-8111-111111111111",
        event: "update",
        rowId: "22222222-2222-4222-8222-222222222222",
        columns: ["statut"],
        depth: 1,
      }).success,
    ).toBe(true);
  });

  it("refuses unknown events and runaway depth", () => {
    const base = { tableId: "11111111-1111-4111-8111-111111111111" };
    expect(rowEventSchema.safeParse({ ...base, event: "drop" }).success).toBe(
      false,
    );
    expect(
      rowEventSchema.safeParse({ ...base, event: "insert", depth: 9 }).success,
    ).toBe(false);
  });
});

describe("nextRetryDelay", () => {
  it("backs off, then gives up", () => {
    const delays = (origin: "webhook" | "integration") =>
      [1, 2, 3, 4, 5, 6, 7, 8].map((tries) => nextRetryDelay(origin, tries));
    expect(delays("integration").slice(0, 4)).toEqual([60, 300, 1_800, null]);
    expect(delays("webhook")).toEqual([
      60,
      300,
      1_800,
      7_200,
      18_000,
      36_000,
      36_000,
      null,
    ]);
  });

  it("tries a webhook's delivery for more than a day", () => {
    let seconds = 0;
    for (let tries = 1; ; tries += 1) {
      const delay = nextRetryDelay("webhook", tries);
      if (delay === null) break;
      seconds += delay;
    }
    expect(seconds).toBeGreaterThan(24 * 3_600);
  });
});

describe("quietAfter", () => {
  it("waits as long as it has been failing, a minute to an hour", () => {
    const minute = 60_000;
    expect(
      [0, 30_000, 5 * minute, 600 * minute].map((ms) => quietAfter(ms)),
    ).toEqual([minute, minute, 5 * minute, 60 * minute]);
  });
});

describe("touchesWatched", () => {
  it("matches when nothing is watched or the change is unknown", () => {
    expect(touchesWatched([], ["a"])).toBe(true);
    expect(touchesWatched(["a"], undefined)).toBe(true);
  });

  it("matches only watched columns", () => {
    expect(touchesWatched(["a", "b"], ["b"])).toBe(true);
    expect(touchesWatched(["a"], ["c"])).toBe(false);
  });
});

describe("a row event, at its edges", () => {
  const event = {
    tableId: "11111111-1111-4111-8111-111111111111",
    event: "update",
  } as const;
  const takes = (more: Record<string, unknown>) =>
    rowEventSchema.safeParse({ ...event, ...more }).success;

  it("takes a source of 100 characters, an instant's text of 40, a count from 0, a state's key of 64", () => {
    expect(
      takes({ source: "s".repeat(100), at: "a".repeat(40), count: 0 }),
    ).toBe(true);
    expect(takes({ source: "s".repeat(101) })).toBe(false);
    expect(takes({ at: "a".repeat(41) })).toBe(false);
    expect(takes({ count: -1 })).toBe(false);
    expect(takes({ depth: -1 })).toBe(false);
    expect(
      rowEventSchema.parse({
        ...event,
        status: { from: "a", to: "k".repeat(64) },
      }).status,
    ).toEqual({ from: "a", to: "k".repeat(64) });
    expect(takes({ status: { from: "a", to: "k".repeat(65) } })).toBe(false);
    expect(takes({ status: { from: "k".repeat(65), to: "a" } })).toBe(false);
  });

  it("takes a comment by its id, and nothing of what it says", () => {
    const comment = { id: "22222222-2222-4222-8222-222222222222" };
    expect(takes({ event: "comment", comment })).toBe(true);
    expect(takes({ event: "comment", comment: { id: "first" } })).toBe(false);
    expect(
      rowEventSchema.parse({
        ...event,
        event: "comment_resolved",
        comment: { ...comment, body: "Said" },
      }).comment,
    ).toEqual(comment);
  });

  it("matches a change of several fields when one is watched", () => {
    expect(touchesWatched(["a"], ["a", "b"])).toBe(true);
  });
});
