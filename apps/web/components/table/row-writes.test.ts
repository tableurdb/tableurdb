import { describe, expect, it } from "vitest";
import type { LinkValue } from "../../lib/format";
import type { CatalogColumn, RowItem } from "../../lib/types";
import {
  lastInOrder,
  changedLinks,
  sentLinks,
  linkedIds,
  pastedRow,
  refusedPlace,
  redoGesture,
  rowCopies,
  StepRows,
  touchedFields,
  typedText,
  undoGesture,
  valuesBefore,
  valuesLeft,
  valuesReplaced,
  valuesSeen,
  writeInParts,
  writeValues,
  type CellUpdate,
} from "./row-writes";

const columns = [
  { name: "name", fieldType: "text", kind: "text", access: "write" },
  { name: "tags", fieldType: "multi_select", kind: "text", access: "write" },
  { name: "total", fieldType: "formula", kind: "number", access: "write" },
] as unknown as CatalogColumn[];

const rows = [
  { id: "r1", name: "Alpha", tags: ["a"], total: 3 },
  { id: "r2", name: "Bravo", tags: [], total: 5 },
] as unknown as RowItem[];
const rowsById = new Map(rows.map((row) => [row.id, row]));

describe("StepRows", () => {
  /** Says what was asked, and answers that the rows of `left` did not move. */
  const asked = (left: readonly string[]) => {
    const calls: string[] = [];
    const say =
      (what: string) =>
      (rowIds: readonly string[], reason: string | undefined) => {
        calls.push([what, ...rowIds, reason ?? "-"].join(" "));
        return Promise.resolve(rowIds.filter((id) => !left.includes(id)));
      };
    return { calls, acts: { takeBack: say("take"), putBack: say("put") } };
  };

  it("puts back the rows it took, and not the one that stayed", async () => {
    const { calls, acts } = asked(["b"]);
    const step = new StepRows({ there: ["a", "b", "c"] }, acts);
    await step.takeBack("why");
    await step.putBack();
    await step.takeBack();
    expect(calls).toEqual(["take a b c why", "put a c -", "take b a c -"]);
  });

  it("begins with rows deleted, and asks nothing where none is left", async () => {
    const { calls, acts } = asked(["a"]);
    const step = new StepRows({ gone: ["a"] }, acts);
    await step.takeBack();
    await step.putBack();
    await step.takeBack();
    expect(calls).toEqual(["put a -"]);
  });
});

describe("writeValues", () => {
  it("writes each value as its field's type does, and nothing as null", () => {
    expect(
      writeValues(
        [{ rowId: "r1", values: { name: "Al", tags: ["x", "y"] } }],
        columns,
      ),
    ).toEqual([{ rowId: "r1", values: { name: "Al", tags: ["x", "y"] } }]);
    expect(
      writeValues(
        [{ rowId: "r1", values: { name: undefined as never } }],
        columns,
      ),
    ).toEqual([{ rowId: "r1", values: { name: null } }]);
  });
});

describe("touchedFields", () => {
  it("names each field changed once", () => {
    expect(
      touchedFields([
        { rowId: "r1", values: { name: "a", tags: [] } },
        { rowId: "r2", values: { name: "b" } },
      ]),
    ).toEqual(["name", "tags"]);
    expect(touchedFields([])).toEqual([]);
  });
});

describe("typedText", () => {
  const fields = [
    ...columns,
    { name: "price", fieldType: "number", kind: "number", access: "write" },
    {
      name: "stage",
      fieldType: "single_select",
      kind: "text",
      access: "write",
    },
    { name: "stars", fieldType: "rating", kind: "number", access: "write" },
  ] as unknown as CatalogColumn[];
  const typed = (...values: Array<CellUpdate["values"]>) =>
    typedText(
      values.map((cells, index) => ({ rowId: `r${index}`, values: cells })),
      fields,
      (value, { name }) => `${name}: ${value}`,
    );

  it("gives back the text or the number typed in the one cell refused, as its field writes it", () => {
    expect(typed({ name: "Draft line" })).toBe("name: Draft line");
    expect(typed({ price: 12.5 })).toBe("price: 12.5");
    expect(typed({ price: 0 })).toBe("price: 0");
    // Its field deleted since, the text is all there is of it.
    expect(typed({ gone: "Half a thought" })).toBe("Half a thought");
  });

  it("gives back nothing for several cells, a blank, or a value nobody types", () => {
    expect(typed({ name: "a" }, { name: "b" })).toBeUndefined();
    expect(typed({ name: "a", tags: ["x"] })).toBeUndefined();
    expect(typed({ name: "  " })).toBeUndefined();
    expect(typed({ tags: ["x"] })).toBeUndefined();
    expect(typed({ stage: "Blue" })).toBeUndefined();
    expect(typed({ stars: 4 })).toBeUndefined();
    expect(typed({ name: null })).toBeUndefined();
    expect(typed()).toBeUndefined();
  });
});

describe("refusedPlace", () => {
  const refused = (record?: number) => ({
    data: { reason: { code: "row_check_failed", record } },
  });

  it("counts the record a request names after those written before it", () => {
    expect(refusedPlace({ written: 0, cause: refused(3) })).toBe(3);
    expect(refusedPlace({ written: 500, cause: refused(0) })).toBe(500);
  });

  it("names none where the refusal is about no record", () => {
    expect(refusedPlace({ written: 500, cause: refused() })).toBeUndefined();
    expect(
      refusedPlace({ written: 0, cause: new Error("offline") }),
    ).toBeUndefined();
  });
});

describe("valuesBefore", () => {
  it("reads what each row holds in the fields changed", () => {
    expect(
      valuesBefore([{ rowId: "r1", values: { name: "Zed" } }], rowsById),
    ).toEqual([{ rowId: "r1", values: { name: "Alpha" } }]);
  });

  it("holds nothing for a row that is not read", () => {
    expect(
      valuesBefore([{ rowId: "r9", values: { name: "Zed" } }], rowsById),
    ).toEqual([{ rowId: "r9", values: { name: null } }]);
  });

  it("holds what was seen of a row read beside the page, and of it alone", () => {
    const given = ["r9", "r1"].map((rowId) => ({
      rowId,
      values: { name: "Zed" },
      seen: { name: "Read elsewhere" },
    }));
    expect(valuesBefore(writeValues(given, columns), rowsById, given)).toEqual([
      { rowId: "r9", values: { name: "Read elsewhere" } },
      { rowId: "r1", values: { name: "Alpha" } },
    ]);
  });
});

describe("valuesReplaced", () => {
  it("is what was seen under the change, whatever the page shows", () => {
    const given: CellUpdate[] = [
      {
        rowId: "r1",
        values: { name: "Zed", tags: ["b"] },
        seen: { name: "Al" },
      },
      { rowId: "r2", values: { name: "Zed" } },
    ];
    const shown = valuesBefore(given, rowsById);
    expect(valuesReplaced(shown, given, columns)).toEqual([
      { rowId: "r1", values: { name: "Al", tags: ["a"] } },
      { rowId: "r2", values: { name: "Bravo" } },
    ]);
  });

  it("puts nothing back in a field that the change leaves alone", () => {
    const given = [
      { rowId: "r1", values: { name: "Zed" }, seen: { total: 4 } },
    ];
    expect(
      valuesReplaced(valuesBefore(given, rowsById), given, columns),
    ).toEqual([{ rowId: "r1", values: { name: "Alpha" } }]);
  });

  it("is what a first sending replaced, where the page shows the change", () => {
    const sent = (name: string): CellUpdate[] => [
      {
        rowId: "r1",
        values: { name, tags: ["a"] },
        replaced: { name: "Al", tags: [] },
      },
    ];
    const over = (given: CellUpdate[]) =>
      valuesReplaced(valuesBefore(given, rowsById), given, columns);
    // The server had taken it, whose answer was lost.
    expect(over(sent("Alpha"))).toEqual([
      { rowId: "r1", values: { name: "Al", tags: [] } },
    ]);
    // It had not, or someone has written over it since.
    expect(over(sent("Zed"))).toEqual([
      { rowId: "r1", values: { name: "Alpha", tags: [] } },
    ]);
  });
});

describe("valuesSeen", () => {
  const typed = [
    ...columns,
    { name: "files", fieldType: "attachment", kind: "text", access: "write" },
    { name: "doc", fieldType: "json", kind: "text", access: "write" },
    {
      name: "client",
      fieldType: "relation_one_to_many",
      kind: "relations",
      access: "write",
    },
  ] as unknown as CatalogColumn[];

  it("takes a link's rows by their ids where they were said to be seen, and only there", () => {
    const acme = [{ id: "a1", label: "Acme" }];
    const values = { client: [{ id: "b2", label: "Beta" }] };
    const seen = (more: object) =>
      valuesSeen(
        [{ rowId: "r1", values, ...more }],
        [{ rowId: "r1", values: { client: acme } }],
        typed,
      );
    expect(seen({ seen: { client: acme } })).toEqual([{ client: ["a1"] }]);
    expect(seen({ seen: { client: null } })).toEqual([{ client: [] }]);
    // What the page holds of a link may be a part of it.
    expect(seen({})).toEqual([{}]);
    // What a step left in a cell is the whole of it.
    const left = [{ rowId: "r1", values: { client: acme, name: "Al" } }];
    expect(valuesLeft(left, typed)).toEqual([{ client: ["a1"], name: "Al" }]);
  });

  it("takes what the page held, as each field writes it", () => {
    const seen = valuesSeen(
      [{ rowId: "r1", values: { files: ["k2"], doc: "{}" } }],
      [
        {
          rowId: "r1",
          values: {
            files: [{ key: "k1", name: "a.pdf" }],
            doc: { a: 1 },
          } as never,
        },
      ],
      typed,
    );
    expect(seen).toEqual([{ files: ["k1"], doc: '{"a":1}' }]);
  });

  it("takes what an editor showed when it opened over what the page holds", () => {
    const seen = valuesSeen(
      [{ rowId: "r1", values: { name: "Grace" }, seen: { name: "Ada" } }],
      [{ rowId: "r1", values: { name: "Edsger" } }],
      typed,
    );
    expect(seen).toEqual([{ name: "Ada" }]);
  });

  it("leaves out a value too long to travel", () => {
    const seen = valuesSeen(
      [{ rowId: "r1", values: { name: "short" } }],
      [{ rowId: "r1", values: { name: "x".repeat(20_001) } }],
      typed,
    );
    expect(seen).toEqual([{}]);
  });
});

describe("a row pasted past the last one", () => {
  const asked = { status: "To do", tags: ["a"], project: ["p1"], due: null };

  it("takes what the page asks of a row added where nothing was pasted", () => {
    expect(pastedRow({ name: "Al" }, asked)).toEqual({ name: "Al", ...asked });
    expect(
      pastedRow({ name: "Al", status: null, tags: [], project: [] }, asked),
    ).toEqual({ name: "Al", ...asked });
    expect(pastedRow({ status: "" }, asked)).toEqual(asked);
  });

  it("keeps a value pasted, which wins over it", () => {
    expect(
      pastedRow(
        {
          status: "Done",
          tags: ["b"],
          project: [{ id: "p2", label: "Other" }],
          due: "2026-03-10",
        },
        asked,
      ),
    ).toEqual({
      status: "Done",
      tags: ["b"],
      project: ["p2"],
      due: "2026-03-10",
    });
    expect(
      pastedRow({ paid: false, hours: 0 }, { paid: true, hours: 8 }),
    ).toEqual({ paid: false, hours: 0 });
  });

  it("is as it was pasted where the page asks for nothing", () => {
    expect(pastedRow({ name: "Al", tags: [] }, {})).toEqual({
      name: "Al",
      tags: [],
    });
  });
});

describe("linkedIds", () => {
  it("lists the rows a link cell holds", () => {
    expect(linkedIds([{ id: "a", label: "A" }, { id: 7 }])).toEqual(["a", "7"]);
  });

  it("lists none for an empty cell, or a value that is not links", () => {
    expect(linkedIds(null)).toEqual([]);
    expect(linkedIds(["a", null, 3])).toEqual([]);
  });
});

describe("rowCopies", () => {
  it("copies the fields a person fills, and leaves computed ones", () => {
    expect(rowCopies(["r2", "r1"], rowsById, columns)).toEqual([
      { name: "Bravo", tags: [] },
      { name: "Alpha", tags: ["a"] },
    ]);
  });

  it("keeps the links a copy may share, and takes none from the row copied", () => {
    const link = (name: string, relation: object, access = "write") => ({
      name,
      fieldType: "relation_many_to_many",
      kind: "relation",
      access,
      relation,
    });
    const fields = [
      link("client", { kind: "one_to_many", direction: "forward" }),
      link("tags", { kind: "many_to_many", direction: "inverse" }),
      // Each of these rows goes with one order: a copy would take them.
      link("lines", { kind: "one_to_many", direction: "inverse" }),
      link("seen", { kind: "many_to_many", direction: "forward" }, "read"),
      link("none", { kind: "many_to_many", direction: "forward" }),
      link("crowd", { kind: "many_to_many", direction: "forward" }),
    ] as unknown as CatalogColumn[];
    const to = (...ids: string[]) => ids.map((id) => ({ id, label: id }));
    const order = {
      id: "o1",
      client: to("c1"),
      tags: to("t1", "t2"),
      lines: to("l1"),
      seen: to("s1"),
      none: [],
      crowd: to(...Array.from({ length: 501 }, (_, n) => `x${String(n)}`)),
    } as unknown as RowItem;
    expect(rowCopies(["o1"], new Map([["o1", order]]), fields)).toEqual([
      { client: ["c1"], tags: ["t1", "t2"] },
    ]);
  });

  it("names a file by its key, and writes a JSON value as its text", () => {
    const field = (name: string, fieldType: string) => ({
      name,
      fieldType,
      kind: "text",
      access: "write",
    });
    const fields = [
      field("plan", "attachment"),
      field("none", "attachment"),
      field("shape", "json"),
      field("who", "user"),
    ] as unknown as CatalogColumn[];
    const row = {
      id: "r1",
      plan: [
        { key: "k1", filename: "plan.txt", mime: "text/plain", sizeBytes: 11 },
        { key: "k2", filename: "east.txt", mime: "text/plain", sizeBytes: 13 },
      ],
      none: null,
      shape: { sides: 4 },
      who: ["u1"],
    } as unknown as RowItem;
    expect(rowCopies(["r1"], new Map([["r1", row]]), fields)).toEqual([
      { plan: ["k1", "k2"], none: null, shape: '{"sides":4}', who: ["u1"] },
    ]);
  });

  it("skips a row that is not read", () => {
    expect(rowCopies(["r9"], rowsById, columns)).toEqual([]);
  });
});

describe("lastInOrder", () => {
  it("is the row that comes last in the view, whatever order they were picked in", () => {
    expect(lastInOrder(["r2", "r1"], rows)).toBe("r2");
    expect(lastInOrder(["r1"], rows)).toBe("r1");
  });

  it("is nothing when no row is given", () => {
    expect(lastInOrder([], rows)).toBeUndefined();
  });
});

describe("a choice in a link's list", () => {
  const [ada, bob, cleo] = ["Ada", "Bob", "Cleo"].map((label) => ({
    id: label.toLowerCase(),
    label,
  })) as [LinkValue, LinkValue, LinkValue];

  it("changes what the cell holds, and nothing else of it", () => {
    expect(changedLinks([ada], { add: [bob], remove: [] })).toEqual([ada, bob]);
    expect(changedLinks([ada, bob], { add: [], remove: [ada] })).toEqual([bob]);
    expect(changedLinks([ada], { add: [cleo], remove: [ada] })).toEqual([cleo]);
  });

  it("links a row once, and lets go of one that is gone without a word", () => {
    expect(changedLinks([ada], { add: [ada], remove: [] })).toEqual([ada]);
    expect(changedLinks([ada], { add: [], remove: [bob] })).toEqual([ada]);
  });

  it("travels as what changes, or as the one row of a link to one", () => {
    const change = { add: [bob], remove: [ada] };
    expect(sentLinks(change, false)).toEqual({ add: ["bob"], remove: ["ada"] });
    expect(sentLinks(change, true)).toEqual({ targetIds: ["bob"] });
    expect(sentLinks({ add: [], remove: [ada] }, true)).toEqual({
      targetIds: [],
    });
  });
});

describe("a gesture undone and redone", () => {
  const along = (kind: "adds" | "carries", refused = false) => {
    const done: string[] = [];
    const rows = () => {
      if (refused) return Promise.reject(new Error("no_row"));
      done.push("rows");
      return Promise.resolve();
    };
    return {
      done,
      values: (stood: boolean) => () => {
        done.push("values");
        return Promise.resolve(stood);
      },
      gesture: { [kind]: true, undo: rows, redo: rows },
    };
  };

  it("takes away the rows a paste added before it puts values back", async () => {
    const { done, values, gesture } = along("adds");
    await undoGesture(values(true), gesture, undefined);
    expect(done).toEqual(["rows", "values"]);
  });

  it("puts back a carried row's values, even where its former place is gone", async () => {
    const placed = along("carries");
    await undoGesture(placed.values(true), placed.gesture, undefined);
    expect(placed.done).toEqual(["values", "rows"]);
    const { done, values, gesture } = along("carries", true);
    await expect(undoGesture(values(true), gesture, undefined)).rejects.toThrow(
      "no_row",
    );
    expect(done).toEqual(["values"]);
  });

  it("leaves a carried row in its place, once its values are someone else's", async () => {
    const { done, values, gesture } = along("carries");
    await undoGesture(values(false), gesture, undefined);
    await redoGesture(values(false), gesture, undefined);
    expect(done).toEqual(["values", "values"]);
    await redoGesture(values(true), gesture, undefined);
    expect(done).toEqual(["values", "values", "values", "rows"]);
  });

  it("puts back the rows a paste added, whatever its cells hold", async () => {
    const { done, values, gesture } = along("adds");
    await redoGesture(values(false), gesture, undefined);
    expect(done).toEqual(["values", "rows"]);
  });
});

describe("a change written in several requests", () => {
  it("writes every part, in order", async () => {
    const parts: number[][] = [];
    const answer = await writeInParts([1, 2, 3, 4, 5], 2, async (part) => {
      parts.push(part);
    });
    expect(parts).toEqual([[1, 2], [3, 4], [5]]);
    expect(answer).toEqual({ written: 5, refused: false });
  });

  it("stops at the part refused, and says how many went before it", async () => {
    const parts: number[][] = [];
    const refusal = new Error("value_out_of_range");
    const answer = await writeInParts([1, 2, 3, 4, 5], 2, async (part) => {
      if (part.includes(3)) throw refusal;
      parts.push(part);
    });
    expect(parts).toEqual([[1, 2]]);
    expect(answer).toEqual({ written: 2, refused: true, cause: refusal });
  });
});
