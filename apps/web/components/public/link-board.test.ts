import { describe, expect, it } from "vitest";
import { boardCardFields, boardStacks } from "./link-board";

const options = [
  { name: "Idea", color: "blue" },
  { name: "Doing" },
  { name: "Done", color: "green" },
];

describe("the stacks a link's board shows", () => {
  const drawnOf = (
    offered: Parameters<typeof boardStacks>[0],
    counted: Parameters<typeof boardStacks>[1],
    hideEmpty: boolean,
    closed: string[] = [],
  ) => boardStacks(offered, counted, { hideEmpty, closed }, "en").stacks;

  it("are the field's options in their order, each with its rows' count", () => {
    expect(
      drawnOf(
        options,
        [
          { value: "Done", label: "Done", count: 1 },
          { value: "Idea", label: "Idea", count: 2 },
        ],
        false,
      ),
    ).toEqual([
      { id: "Idea", label: "Idea", color: "blue", count: 2 },
      { id: "Doing", label: "Doing", count: 0 },
      { id: "Done", label: "Done", color: "green", count: 1 },
    ]);
  });

  it("show the rows of no value first, and only while there are some", () => {
    const stacks = drawnOf(
      options,
      [{ value: "", label: "", count: 3 }],
      false,
    );
    expect(stacks[0]).toEqual({ id: "", label: "", count: 3 });
    expect(stacks).toHaveLength(4);
    expect(
      drawnOf(options, [{ value: "", label: "", count: 0 }], false).map(
        (stack) => stack.id,
      ),
    ).toEqual(["Idea", "Doing", "Done"]);
  });

  it("leave out the empty ones when the view hides them", () => {
    expect(
      drawnOf(
        options,
        [{ value: "Doing", label: "Doing", count: 4 }],
        true,
      ).map((stack) => stack.id),
    ).toEqual(["Doing"]);
    expect(drawnOf(options, [], true)).toEqual([]);
  });

  it("leave out those the view's filter keeps empty, and never a card", () => {
    const done = [{ value: "Done", label: "Done", count: 1 }];
    const ids = (closed: string[]) =>
      drawnOf(options, done, false, closed).map((stack) => stack.id);
    expect(ids(["Idea"])).toEqual(["Doing", "Done"]);
    expect(ids(["Idea", "Done"])).toEqual(["Doing", "Done"]);
  });

  it("keep a value no longer among the options, after them", () => {
    expect(
      drawnOf(options, [{ value: "Parked", label: "Parked", count: 1 }], true),
    ).toEqual([{ id: "Parked", label: "Parked", count: 1 }]);
    expect(
      drawnOf(
        options,
        [{ value: "Parked", label: "Parked", count: 1 }],
        false,
      ).map((stack) => stack.id),
    ).toEqual(["Idea", "Doing", "Done", "Parked"]);
  });

  it("are the rows its cards are linked to, by their names, those of one name apart", () => {
    const { stacks, cut } = boardStacks(
      [],
      [
        { value: "a1", label: "Martin", count: 2 },
        { value: "a3", label: "", count: 1 },
        { value: "a2", label: "Martin", count: 1 },
        { value: "", label: "", count: 5 },
        { value: "a4", label: "Éclair", count: 1 },
      ],
      { hideEmpty: false, closed: [] },
      "fr",
    );
    expect(stacks).toEqual([
      { id: "", label: "", count: 5 },
      { id: "a3", label: "—", count: 1 },
      { id: "a4", label: "Éclair", count: 1 },
      { id: "a1", label: "Martin", count: 2 },
      { id: "a2", label: "Martin", count: 1 },
    ]);
    expect(cut).toBe(false);
  });
});

describe("the fields a card of a link's board shows", () => {
  const title = { name: "title" };
  const stage = { name: "stage" };
  const columns = [
    title,
    stage,
    { name: "owner" },
    { name: "due" },
    { name: "size" },
    { name: "notes" },
    { name: "site" },
  ];

  it("are the first the link shows, without the name's and the stack's", () => {
    expect(
      boardCardFields(columns, { title, stack: "stage", named: undefined }).map(
        (column) => column.name,
      ),
    ).toEqual(["owner", "due", "size", "notes"]);
    // A view that names none says the same as one that says nothing.
    expect(
      boardCardFields(columns, { title, stack: "stage", named: [] }),
    ).toHaveLength(4);
  });

  it("are those the view names, in its order, the stack's own if it names it", () => {
    expect(
      boardCardFields(columns, {
        title,
        stack: "stage",
        named: ["site", "stage", "owner"],
      }).map((column) => column.name),
    ).toEqual(["site", "stage", "owner"]);
  });

  it("never the name's own field, nor a field the link does not show", () => {
    expect(
      boardCardFields(columns, {
        title,
        stack: "stage",
        named: ["title", "salary", "due"],
      }).map((column) => column.name),
    ).toEqual(["due"]);
    expect(
      boardCardFields(columns, {
        title: undefined,
        stack: "stage",
        named: undefined,
      })[0],
    ).toBe(title);
  });
});
