import { describe, expect, it } from "vitest";
import { KeptDays, KeptPlaces, searchCourse } from "./kept-places";
import type { SearchMemory } from "./remembered-search";

/** A tab's store, which can be read again by the page drawn next. */
function tab(held: Record<string, string> = {}): SearchMemory {
  return {
    getItem: (key) => held[key] ?? null,
    setItem: (key, value) => {
      held[key] = value;
    },
    removeItem: (key) => {
      held[key] = "";
    },
  };
}

const orders = { view: "orders", reading: "all" };
const cell = { line: 376, rowId: "r-376", column: "name" };

describe("the place kept in each view", () => {
  it("gives back where one was, view by view", () => {
    const places = new KeptPlaces(tab());
    places.note(orders, { line: 357, left: 120 });
    places.note(orders, { cell });
    places.note({ view: "clients", reading: "all" }, { line: 12 });
    expect(places.of(orders)).toMatchObject({ line: 357, left: 120, cell });
    expect(places.of({ view: "clients", reading: "all" })).toMatchObject({
      line: 12,
      left: 0,
    });
    expect(places.of({ view: "never opened", reading: "all" })).toBeNull();
  });

  it("keeps a place for what the view reads, and none for its top", () => {
    const places = new KeptPlaces(tab());
    const searched = { view: "orders", reading: "a search" };
    places.note(orders, { line: 357, left: 80, cell });
    expect(places.of(searched)).toBeNull();
    places.note(searched, { line: 3 });
    // The cell was one of the rows read before.
    expect(places.of(searched)).toEqual({ line: 3, left: 0 });
    // The search cleared, one is back where one was.
    expect(places.of(orders)).toEqual({ line: 357, left: 80, cell });
    places.note(orders, { line: 0, left: 0, cell: undefined });
    expect(places.of(orders)).toBeNull();
    // One that opens elsewhere is found at its top again.
    places.note(orders, { line: 0, left: 0 }, true);
    expect(places.of(orders)).toEqual({ line: 0, left: 0 });
  });

  it("is found by the page drawn next, which reads no word of a search", () => {
    const held: Record<string, string> = {};
    const searched = { view: "orders", reading: 'search:"Ada Lovelace"' };
    const before = new KeptPlaces(tab(held));
    before.note(searched, { line: 40, cell });
    before.store();
    expect(JSON.stringify(held)).not.toContain("Lovelace");
    expect(new KeptPlaces(tab(held)).of(searched)).toMatchObject({
      line: 40,
      cell,
    });
  });

  it("opens every view at its top when the store holds something else", () => {
    for (const raw of ["not json", "{}", '[["orders",{"line":"far"}]]']) {
      const places = new KeptPlaces(tab({ tableurdb_places: raw }));
      expect(places.of(orders)).toBeNull();
      places.note(orders, { line: 2 });
      expect(places.of(orders)).toMatchObject({ line: 2 });
    }
    const refused = tab();
    refused.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    const places = new KeptPlaces(refused);
    places.note(orders, { line: 2 });
    expect(() => places.store()).not.toThrow();
  });

  it("forgets them all once their person has left, for the page drawn next too", () => {
    const held: Record<string, string> = {};
    const places = new KeptPlaces(tab(held));
    places.note(orders, { line: 376, cell });
    places.store();
    expect(JSON.stringify(held)).toContain("r-376");
    places.forget();
    expect(places.of(orders)).toBeNull();
    // The page leaves, and writes what it still holds.
    places.store();
    expect(JSON.stringify(held)).not.toContain("r-376");
  });

  it("lets go of the views left longest ago", () => {
    const places = new KeptPlaces(tab());
    const nth = (at: number) => ({ view: `v${String(at)}`, reading: "all" });
    for (let at = 0; at < 50; at += 1) places.note(nth(at), { line: 5 });
    places.note(nth(0), { line: 6 });
    places.note(nth(50), { line: 5 });
    expect(places.of(nth(0))).toMatchObject({ line: 6 });
    expect(places.of(nth(1))).toBeNull();
    expect(places.of(nth(2))).not.toBeNull();
  });
});

describe("the day a table's calendar or timeline is on", () => {
  it("is found again, by the page drawn next too, and today is not kept", () => {
    const held: Record<string, string> = {};
    const days = new KeptDays(tab(held));
    expect(days.of("timeline:a")).toBeUndefined();
    days.note("timeline:a", "2029-06-01");
    days.note("calendar:a", "2029-07-01");
    expect(days.of("timeline:a")).toBe("2029-06-01");
    const next = new KeptDays(tab(held));
    expect(next.of("timeline:a")).toBe("2029-06-01");
    // Back on today.
    next.note("timeline:a", undefined);
    expect(new KeptDays(tab(held)).of("timeline:a")).toBeUndefined();
    expect(new KeptDays(tab(held)).of("calendar:a")).toBe("2029-07-01");
    next.forget();
    expect(next.of("calendar:a")).toBeUndefined();
    expect(new KeptDays(tab(held)).of("calendar:a")).toBeUndefined();
  });

  it("is today's when the store holds something else, or refuses", () => {
    for (const raw of ["not json", "{}", '[["calendar:a","some day"]]']) {
      const days = new KeptDays(tab({ tableurdb_days: raw }));
      expect(days.of("calendar:a")).toBeUndefined();
    }
    const refused = tab();
    refused.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    const days = new KeptDays(refused);
    days.note("calendar:a", "2029-07-01");
    expect(days.of("calendar:a")).toBe("2029-07-01");
  });
});

describe("the row chosen in a search", () => {
  const view = "orders";
  const all = { view, reading: "all", searching: false, openRow: undefined };
  const searched = (reading: string, openRow?: string) => ({
    view,
    reading,
    searching: true,
    openRow,
  });
  /** What the view reads, one thing after another. */
  const course = (...steps: Parameters<typeof searchCourse>[1][]) =>
    steps.reduce<ReturnType<typeof searchCourse> | undefined>(
      searchCourse,
      undefined,
    )?.cleared;

  it("is given once the search is cleared, and once only", () => {
    const places = new KeptPlaces(tab());
    places.note({ view, reading: "dup" }, { cell });
    const cleared = course(all, searched("dup"), all);
    const at = { ...orders, cleared };
    expect(places.foundBy(at)).toEqual({ rowId: "r-376", column: "name" });
    expect(places.foundBy(at)).toBeUndefined();
  });

  it("is still known when the search is erased letter by letter", () => {
    const places = new KeptPlaces(tab());
    places.note({ view, reading: "dup" }, { cell });
    const cleared = course(all, searched("dup"), searched("du"), all);
    expect(places.foundBy({ ...orders, cleared })?.rowId).toBe("r-376");
  });

  it("is the row the search opened, when no cell was chosen", () => {
    const places = new KeptPlaces(tab());
    const cleared = course(all, searched("dup"), searched("d", "r-9"), {
      ...all,
      openRow: "r-9",
    });
    expect(places.foundBy({ ...orders, cleared })).toEqual({ rowId: "r-9" });
    // One open since before the search is nothing it found.
    const before = course(
      { ...all, openRow: "r-9" },
      searched("dup", "r-9"),
      searched("d", "r-9"),
      { ...all, openRow: "r-9" },
    );
    expect(places.foundBy({ ...orders, cleared: before })).toBeUndefined();
  });

  it("is none in another view, nor without a search", () => {
    expect(course(all, searched("dup"), { ...all, view: "clients" })).toBe(
      undefined,
    );
    expect(course(all, { ...all, reading: "sorted" })).toBeUndefined();
    // Nor once the view has gone on to read something else.
    expect(
      course(all, searched("dup"), all, { ...all, reading: "sorted" }),
    ).toBeUndefined();
  });
});
