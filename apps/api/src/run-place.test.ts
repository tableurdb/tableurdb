import type { AutomationAction } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  atLeast,
  firstLeft,
  lastDone,
  placeIn,
  placeNamed,
  placesStanding,
  placeStands,
  type RunPlace,
} from "./run-place.js";

const write = (
  note: string,
): Extract<AutomationAction, { type: "update_record" }> => ({
  type: "update_record",
  values: { note },
});

const TABLE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const when = (value: string) => ({
  conjunction: "and" as const,
  conditions: [{ column: "title", op: "contains" as const, value }],
});
const branch = (value: string, notes: string[]): AutomationAction => ({
  type: "branch",
  when: when(value),
  then: notes.map(write),
  otherwise: [write("otherwise")],
});
const loop = (tableId: string, notes: string[]): AutomationAction => ({
  type: "for_each",
  tableId,
  limit: 100,
  actions: notes.map(write),
});

/** The place, in actions known to have it. */
const at = (
  actions: AutomationAction[],
  place: Omit<RunPlace, "done" | "failed">,
): RunPlace => {
  const found = placeIn(actions, { failed: 1, ...place });
  if (!found) throw new Error("no such place");
  return found;
};

describe("where a run that failed stopped", () => {
  it("is found again whatever changes from there on", () => {
    const place = at([write("a"), write("b"), write("c")], { at: 1 });
    expect(placeStands([write("a"), write("B")], place)).toBe(true);
    // Described, or passed over from now on: it did the same.
    expect(
      placeStands(
        [{ ...write("a"), description: "First", goOn: true }, write("b")],
        place,
      ),
    ).toBe(true);
  });

  it("is found again when a step of a branch or a loop already done is described", () => {
    const actions = [branch("x", ["a"]), loop(TABLE, ["b"]), write("c")];
    const place = at(actions, { at: 2 });
    const said = { ...write("a"), description: "First", goOn: true };
    const described: AutomationAction[] = [
      {
        ...branch("x", []),
        then: [said],
        otherwise: [{ ...write("otherwise"), description: "Else" }],
      } as AutomationAction,
      {
        ...loop(TABLE, []),
        actions: [{ ...write("b"), description: "Each" }],
      } as AutomationAction,
      write("c"),
    ];
    expect(placeStands(described, place)).toBe(true);
    expect(
      placeStands([branch("x", ["a"]), loop(TABLE, ["B"]), write("c")], place),
    ).toBe(false);
  });

  it("is told apart among the places of many runs", () => {
    const now = [write("a"), loop(TABLE, ["b", "C"])];
    const rows = (step: number) => [{ id: "r1", step, nth: 1 }];
    const before = [write("a"), loop(TABLE, ["b", "c", "d"])];
    const stands = placesStanding(now);
    for (const place of [
      at(before, { at: 1 }),
      at(before, { at: 1, rows: rows(1) }),
      at(before, { at: 1, rows: rows(2) }),
      at([write("A"), write("b")], { at: 1 }),
    ]) {
      expect(stands(place)).toBe(placeStands(now, place));
    }
    expect(stands(at(before, { at: 1, rows: rows(1) }))).toBe(true);
    expect(stands(at(before, { at: 1, rows: rows(2) }))).toBe(false);
  });

  it("is lost once what was done before it changes, or nothing is left", () => {
    const place = at([write("a"), write("b")], { at: 1 });
    expect(placeStands([write("A"), write("b")], place)).toBe(false);
    expect(placeStands([write("0"), write("a"), write("b")], place)).toBe(
      false,
    );
    expect(placeStands([write("a")], place)).toBe(false);
    expect(placeIn([write("a")], { at: 1, failed: 0 })).toBeNull();
  });

  it("does not depend on the order its values were kept in", () => {
    const kept = (values: Record<string, string>): AutomationAction[] => [
      { type: "update_record", values },
      write("b"),
    ];
    const place = at(kept({ note: "a", state: "b" }), { at: 1 });
    expect(placeStands(kept({ state: "b", note: "a" }), place)).toBe(true);
    expect(placeStands(kept({ state: "a", note: "b" }), place)).toBe(false);
  });

  it("inside a branch, holds to its condition and to what that side had done", () => {
    const place = at([branch("x", ["a", "b"])], {
      at: 0,
      branch: { side: "then", step: 1 },
    });
    expect(placeNamed(place)).toBe("1.2");
    expect(placeStands([branch("x", ["a", "B"])], place)).toBe(true);
    expect(placeStands([branch("x", ["A", "b"])], place)).toBe(false);
    expect(placeStands([branch("y", ["a", "b"])], place)).toBe(false);
    expect(placeStands([write("a")], place)).toBe(false);
  });

  it("inside a loop, holds to its table and to what its furthest row had done", () => {
    const place = at([loop(TABLE, ["a", "b", "c"])], {
      at: 0,
      rows: [
        { id: "r1", step: 1, nth: 1 },
        { id: "r2", step: 2, nth: 1 },
      ],
    });
    expect(placeNamed(place)).toBe("1.2");
    expect(placeStands([loop(TABLE, ["a", "b", "C"])], place)).toBe(true);
    expect(placeStands([loop(TABLE, ["a", "B", "c"])], place)).toBe(false);
    expect(placeStands([loop(OTHER, ["a", "b", "c"])], place)).toBe(false);
    expect(placeStands([branch("x", ["a"])], place)).toBe(false);
  });

  it("is named as the screens number actions", () => {
    expect(placeNamed(at([write("a"), write("b")], { at: 1 }))).toBe("2");
  });
});

describe("what another run did of what one has left", () => {
  const did = (...types: string[]) =>
    lastDone(types.map((type) => ({ type, ok: !type.startsWith("!") })));

  it("is read from the last action it did, inside a branch or a loop too", () => {
    expect(did("1.call_webhook", "2.send_email:1")).toEqual([2, 0]);
    expect(did("1.branch:then", "1.1.notify:2", "1.2.call_webhook")).toEqual([
      1, 2,
    ]);
    // A row further on, at an action before: the furthest of the loop's.
    expect(did("1.for_each:2", "1[1].2.notify:1", "1[2].1.notify:1")).toEqual([
      1, 2,
    ]);
    expect(did("9.notify:1", "10.notify:1")).toEqual([10, 0]);
  });

  it("is nothing when it did none, or said only where it was", () => {
    expect(did()).toBeNull();
    expect(
      did(
        "1.branch:then",
        "2.for_each:3",
        "3.wait",
        "4.taken_up",
        "5.left_out:2",
      ),
    ).toBeNull();
    expect(
      lastDone([
        { type: "1.notify:1", ok: true },
        { type: "2.notify", ok: false },
      ]),
    ).toEqual([1, 0]);
  });

  it("counts from the action the one that failed goes on from", () => {
    const actions = [write("a"), branch("x", ["b", "c"]), loop(TABLE, ["d"])];
    const alone = firstLeft(at(actions, { at: 0 }));
    const side = firstLeft(
      at(actions, { at: 1, branch: { side: "then", step: 1 } }),
    );
    const rows = firstLeft(
      at(actions, { at: 2, rows: [{ id: "r1", step: 0, nth: 4 }] }),
    );
    expect([alone, side, rows]).toEqual([
      [1, 0],
      [2, 2],
      [3, 1],
    ]);
    expect(atLeast([1, 0], alone)).toBe(true);
    expect(atLeast([2, 1], side)).toBe(false);
    expect(atLeast([2, 2], side)).toBe(true);
    expect(atLeast([3, 1], side)).toBe(true);
    expect(atLeast([2, 9], rows)).toBe(false);
  });
});
