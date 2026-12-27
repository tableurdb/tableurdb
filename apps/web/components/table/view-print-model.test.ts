import { type FilterGroup, MAX_GROUPS } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  filterSentence,
  oneLineColumns,
  printLines,
  type FilterWords,
} from "./view-print-model";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { groupPath } from "../grid/group-layout";

const rows = [
  { id: "1", received: "2026-11-29T08:00:00Z", city: "Lille" },
  { id: "2", received: "2026-11-29T15:30:00Z", city: "Lille" },
  { id: "3", received: "2026-11-30T09:00:00Z", city: "Arras" },
] as unknown as RowItem[];

describe("printLines", () => {
  it("numbers the rows and draws no heading without groups", () => {
    const lines = printLines(rows, [], []);
    expect(lines.map((line) => line.kind)).toEqual(["row", "row", "row"]);
    expect(lines.at(-1)).toMatchObject({ number: 3, row: { id: "3" } });
  });

  it("heads each group where the server says it starts, by its key", () => {
    // A date and time grouped by the reader's day: two instants, one day.
    const lines = printLines(
      rows,
      [{ column: "received" }],
      [
        { keys: ["2026-11-29"], depth: 1, count: 2, start: 0 },
        { keys: ["2026-11-30"], depth: 1, count: 1, start: 2 },
      ],
    );
    expect(
      lines.map((line) =>
        line.kind === "group"
          ? `${line.label} (${String(line.count)})`
          : line.number,
      ),
    ).toEqual(["2026-11-29 (2)", 1, 2, "2026-11-30 (1)", 3]);
  });

  it("names each group as its figures are filed, two linked rows of one name apart", () => {
    const clients = ["a1", "a2"].map((id) => [{ id, label: "Martin" }]);
    const lines = printLines(
      rows,
      [{ column: "client" }],
      clients.map((client, index) => ({
        keys: [client],
        depth: 1,
        count: index + 1,
        start: index,
      })),
    );
    const headed = lines.filter((line) => line.kind === "group");
    expect(headed.map(({ label }) => label)).toEqual(["Martin", "Martin"]);
    expect(headed.map(({ path }) => path)).toEqual(
      clients.map((client) => groupPath([client])),
    );
    expect(new Set(headed.map(({ path }) => path)).size).toBe(2);
  });

  it("prints every row past the groups one read counts, headed by their values", () => {
    const many = Array.from({ length: MAX_GROUPS }, (_, index) => ({
      keys: [String(index)],
      depth: 1,
      count: 1,
      start: index,
    }));
    const lines = printLines(rows, [{ column: "city" }], many);
    expect(lines.filter((line) => line.kind === "row")).toHaveLength(3);
    expect(
      lines.flatMap((line) => (line.kind === "group" ? [line.label] : [])),
    ).toEqual(["Lille", "Arras"]);
  });
});

const words: FilterWords = {
  me: "me",
  checked: "checked",
  unchecked: "unchecked",
  period: (mode) => mode,
  person: (id) => (id === "u1" ? "Ada" : undefined),
  state: (key) => key,
  column: (name) =>
    ({ kind: name === "owner" ? "user" : "text" }) as CatalogColumn,
  and: "and",
  or: "or",
  field: (name) => name.toUpperCase(),
  operator: (op) => op.replace("_", " "),
  value: (condition) => condition.value,
};

describe("filterSentence", () => {
  it("writes a nested group between brackets, so an OR reads as one", () => {
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [
        { column: "status", op: "is", value: "Open" },
        {
          conjunction: "or",
          conditions: [
            { column: "owner", op: "is_any_of", value: ["u1", "me"] },
            { column: "done", op: "is_empty" },
          ],
        },
      ],
    };
    expect(filterSentence(filter, words)).toBe(
      "STATUS is Open and (OWNER is any_of Ada, me or DONE is empty)",
    );
  });

  it("says nothing of a filter with no condition", () => {
    expect(filterSentence(undefined, words)).toBe("");
    expect(
      filterSentence(
        {
          conjunction: "and",
          conditions: [{ conjunction: "or", conditions: [] }],
        },
        words,
      ),
    ).toBe("");
  });
});

describe("oneLineColumns", () => {
  const cells = [
    ["Order 116", "In progress", "Delivered in two parts, the second later."],
    ["Order 2", "To do", "Short\nbut two lines"],
  ];

  it("keeps short columns on one line beside a long text", () => {
    expect(oneLineColumns(cells, 3)).toEqual([true, true, false]);
  });

  it("lets the table share the width when the short ones would not fit", () => {
    expect(oneLineColumns(cells, 3, 15)).toEqual([false, false, false]);
  });
});
