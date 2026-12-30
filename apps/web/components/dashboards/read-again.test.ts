import { AppError } from "@tableurdb/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Unreached } from "../../lib/reach";
import { figuresRead, READ_AGAIN, READ_FIGURE } from "./read-again";

describe("figures left open", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("are read again for whoever comes back, unless they were just read", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-02T09:00Z") });
    const read = (at: string) =>
      READ_AGAIN.refetchOnWindowFocus({
        state: { dataUpdatedAt: new Date(at).getTime() },
      });
    expect(read("2026-03-02T08:59:30Z")).toBe(false);
    expect(read("2026-03-01T18:00Z")).toBe("always");
    // Never answered: asked again too.
    expect(
      READ_AGAIN.refetchOnWindowFocus({ state: { dataUpdatedAt: 0 } }),
    ).toBe("always");
  });
});

describe("when a page's figures were read", () => {
  const query = (state: object, of: object = READ_FIGURE) =>
    ({
      meta: undefined,
      ...of,
      state: {
        data: {},
        dataUpdatedAt: 500,
        error: null,
        fetchStatus: "idle",
        ...state,
      },
    }) as Parameters<typeof figuresRead>[0][number];
  const away = { error: new Unreached() };

  const stand = (at: number | null, late = "none") => ({ at, late });

  it("is when the oldest was: none on the page is older", () => {
    expect(
      figuresRead([query({}), query({ dataUpdatedAt: 300 }), query({})]),
    ).toEqual(stand(300));
    expect(figuresRead([query({ fetchStatus: "fetching" })])).toEqual(
      stand(500),
    );
  });

  it("is said late for want of a server when none could be read again", () => {
    const missed = query({ dataUpdatedAt: 300, ...away });
    expect(figuresRead([missed, query(away)])).toEqual(stand(300, "away"));
    expect(figuresRead([query({ fetchStatus: "paused" })])).toEqual(
      stand(500, "away"),
    );
  });

  it("tells one that fails alone from a server that is away", () => {
    // Of when those late are, not the others, though one be older.
    const missed = query({ dataUpdatedAt: 400, ...away });
    expect(figuresRead([missed, query({ dataUpdatedAt: 300 })])).toEqual(
      stand(400, "some"),
    );
    // Too many reads this minute: the server answers, and will again.
    const paced = query({ error: new AppError("rate_limited") });
    expect(figuresRead([paced, query(away)])).toEqual(stand(500, "all"));
    expect(
      figuresRead([query({ error: new AppError("database_unreachable") })]),
    ).toEqual(stand(500, "all"));
  });

  it("says that nothing was read of a choice made out of reach", () => {
    const awaited = { data: undefined, dataUpdatedAt: 0 };
    expect(figuresRead([query({ ...awaited, fetchStatus: "paused" })])).toEqual(
      stand(null, "away"),
    );
    expect(
      figuresRead([query({ ...awaited, fetchStatus: "fetching" })]),
    ).toBeNull();
  });

  it("leaves out a figure refused for a reason of its own", () => {
    const refused = query({
      dataUpdatedAt: 100,
      error: new AppError("source_unreachable"),
    });
    expect(figuresRead([refused])).toBeNull();
    expect(figuresRead([refused, query({})])).toEqual(stand(500));
  });

  it("tells nothing of what is not there yet, nor of another read", () => {
    expect(figuresRead([])).toBeNull();
    expect(
      figuresRead([
        query({ data: undefined, dataUpdatedAt: 0, ...away }),
        query({ dataUpdatedAt: 1 }, READ_AGAIN),
        query({ dataUpdatedAt: 1 }, { meta: {} }),
      ]),
    ).toBeNull();
  });
});
