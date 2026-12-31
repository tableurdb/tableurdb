import { MAX_KANBAN_COLUMNS } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  type KanbanStack,
  kanbanStacks,
  optionStacks,
  peopleStacks,
  stackPlaces,
  stacksDrawn,
  stateStacks,
} from "./kanban-stacks";

const found = (id: string): KanbanStack => ({ id, value: id, label: id });

describe("stackPlaces", () => {
  it("places each stack where its group starts", () => {
    const places = stackPlaces([
      { keys: ["To do"], depth: 1, count: 1050, start: 0 },
      { keys: ["Done"], depth: 1, count: 3, start: 1050 },
      { keys: [null], depth: 1, count: 50, start: 1053 },
    ]);
    expect(places.get("To do")).toEqual({
      start: 0,
      count: 1050,
      value: "To do",
    });
    expect(places.get("Done")).toEqual({
      start: 1050,
      count: 3,
      value: "Done",
    });
    expect(places.get("")).toEqual({ start: 1053, count: 50, value: null });
  });

  it("tells people and linked rows apart, those of one name too", () => {
    const north = [{ id: "a1", label: "Martin" }];
    const south = [{ id: "a2", label: "Martin" }];
    const places = stackPlaces([
      { keys: [["ada"]], depth: 1, count: 2, start: 0 },
      { keys: [north], depth: 1, count: 4, start: 2 },
      { keys: [south], depth: 1, count: 1, start: 6 },
    ]);
    expect([...places.keys()]).toEqual(["ada", "a1", "a2"]);
    expect(places.get("ada")?.value).toEqual(["ada"]);
    expect(places.get("a2")).toEqual({ start: 6, count: 1, value: south });
  });

  it("leaves out groups it cannot place", () => {
    const places = stackPlaces([
      { keys: ["To do"], depth: 1, count: 4 },
      { keys: ["To do", "x"], depth: 2, count: 4, start: 0 },
    ]);
    expect(places.size).toBe(0);
    expect(stackPlaces(undefined).size).toBe(0);
  });
});

describe("kanbanStacks", () => {
  it("shows no value, the options in order, then values no longer offered", () => {
    const stacks = kanbanStacks(
      optionStacks([{ name: "To do", color: "blue" }, { name: "Done" }]),
      [found(""), found("Archived"), found("Done")],
    );
    expect(stacks).toEqual([
      { id: "", value: null, label: "" },
      { id: "To do", value: "To do", label: "To do", color: "blue" },
      { id: "Done", value: "Done", label: "Done" },
      { id: "Archived", value: "Archived", label: "Archived" },
    ]);
  });

  it("shows everyone a field may name, then who is no longer among them", () => {
    const stacks = kanbanStacks(
      peopleStacks(
        [
          { id: "zoe", displayName: "Zoé" },
          { id: "ada", displayName: "Ada" },
        ],
        "fr",
      ),
      [
        { id: "ada", value: ["ada"], label: "Ada" },
        { id: "gone", value: ["gone"], label: "?" },
      ],
    );
    expect(stacks).toEqual([
      { id: "", value: null, label: "" },
      { id: "ada", value: ["ada"], label: "Ada" },
      { id: "zoe", value: ["zoe"], label: "Zoé" },
      { id: "gone", value: ["gone"], label: "?" },
    ]);
  });

  it("stacks a kanban by the row's state in its circuit's states, none apart", () => {
    expect(
      stateStacks([
        { key: "draft", label: "Draft" },
        { key: "in_review", label: "In review" },
      ]),
    ).toEqual([
      { id: "draft", value: "draft", label: "Draft" },
      { id: "in_review", value: "in_review", label: "In review" },
    ]);
  });
});

describe("stacksDrawn", () => {
  const stacks = kanbanStacks([], ["a", "b", "c"].map(found));
  const counts: Record<string, number> = { b: 2 };
  const countOf = (id: string) => counts[id] ?? 0;
  const ids = (drawn: readonly KanbanStack[]) => drawn.map(({ id }) => id);

  it("draws them all, or those that hold cards when the view says so", () => {
    expect(ids(stacksDrawn(stacks, countOf, false).drawn)).toEqual([
      "",
      "a",
      "b",
      "c",
    ]);
    expect(stacksDrawn(stacks, countOf, true)).toEqual({
      drawn: [found("b")],
      cut: false,
    });
  });

  it("leaves out those the filter keeps empty, unless it leaves none", () => {
    const closed = (...names: string[]) =>
      ids(
        stacksDrawn(stacks, countOf, false, ({ id }) => names.includes(id))
          .drawn,
      );
    expect(closed("", "a")).toEqual(["b", "c"]);
    // One that holds a card is drawn until its rows are read again.
    expect(closed("b", "c")).toEqual(["", "a", "b"]);
    expect(
      stacksDrawn(
        stacks,
        () => 0,
        false,
        () => true,
      ).drawn,
    ).toHaveLength(4);
  });

  it("past what a board draws, leaves out empty ones before any card", () => {
    const names = Array.from(
      { length: MAX_KANBAN_COLUMNS + 5 },
      (_, at) => `n${String(at)}`,
    );
    const last = names.at(-1) ?? "";
    const { drawn, cut } = stacksDrawn(
      kanbanStacks([], names.map(found)),
      (id) => (id === last ? 1 : 0),
      false,
    );
    expect(cut).toBe(true);
    expect(drawn).toHaveLength(MAX_KANBAN_COLUMNS + 1);
    // In their own order, the one that holds a card among them.
    expect(ids(drawn).slice(0, 3)).toEqual(["", "n0", "n1"]);
    expect(ids(drawn).at(-1)).toBe(last);
    expect(
      stacksDrawn(kanbanStacks([], names.map(found)), () => 1, true).cut,
    ).toBe(true);
  });
});
