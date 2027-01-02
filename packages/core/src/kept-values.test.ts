import { describe, expect, it } from "vitest";
import type { CellColumn } from "./cell-values";
import {
  canKeepValue,
  keptOptionRenamed,
  keptOptionsSince,
  readUnderNamesNow,
  renamesBack,
} from "./kept-values";

const field = (name: string, fieldType: CellColumn["fieldType"]) => ({
  name,
  fieldType,
  config: {},
});

const COLUMNS = [
  field("title", "text"),
  field("effort", "number"),
  field("done", "boolean"),
  field("doc", "attachment"),
  field("total", "formula"),
  field("client", "relation_one_to_many"),
  // A field may be called what every object answers for.
  field("constructor", "text"),
];

describe("canKeepValue", () => {
  it("takes what a person types, not a file, a link or what is computed", () => {
    expect(COLUMNS.filter(canKeepValue).map((item) => item.name)).toEqual([
      "title",
      "effort",
      "done",
      "constructor",
    ]);
  });
});

describe("keptOptionRenamed", () => {
  const renames = [
    { from: "To do", to: "Open" },
    { from: "Open", to: "New" },
  ];

  it("gives each option its own new name, though another had it", () => {
    expect(keptOptionRenamed("To do", renames)).toBe("Open");
    expect(keptOptionRenamed("Open", renames)).toBe("New");
    expect(keptOptionRenamed("Done", renames)).toBe("Done");
  });

  it("keeps two that become one once, where the first was", () => {
    expect(
      keptOptionRenamed(
        ["To do", "Done", "Open"],
        [{ from: "To do", to: "Open" }],
      ),
    ).toEqual(["Open", "Done"]);
  });

  it("touches nothing that names no option", () => {
    expect(keptOptionRenamed(3, renames)).toBe(3);
    expect(keptOptionRenamed(null, renames)).toBe(null);
  });
});

describe("keptOptionsSince", () => {
  const first = [{ from: "To do", to: "Open" }];
  const second = [{ from: "Open", to: "New" }];

  it("follows each change in turn, in the order they were made", () => {
    expect(keptOptionsSince("To do", [first, second])).toBe("New");
    expect(keptOptionsSince("To do", [second, first])).toBe("Open");
    expect(keptOptionsSince(["To do", "Open"], [first])).toEqual(["Open"]);
  });

  it("leaves what was kept since the last change as it is", () => {
    expect(keptOptionsSince("To do", [])).toBe("To do");
  });
});

describe("readUnderNamesNow", () => {
  const select = field("state", "single_select");
  const list = field("tags", "multi_select");
  const since = [
    [{ from: "Waiting", to: "On hold" }],
    // Two names change hands later.
    [
      { from: "On hold", to: "Open" },
      { from: "Open", to: "On hold" },
    ],
  ];
  const asHeld = (held: unknown) => held as string | string[] | null;

  it("follows each change in turn, the first made first", () => {
    expect(readUnderNamesNow(select, "Waiting", since, asHeld)).toBe("Open");
    expect(readUnderNamesNow(select, "Open", since, asHeld)).toBe("On hold");
    expect(
      readUnderNamesNow(list, ["Open", "Waiting", "Done"], since, asHeld),
    ).toEqual(["On hold", "Open", "Done"]);
  });

  it("leaves alone what was never renamed, what is empty and what does not fit", () => {
    expect(readUnderNamesNow(select, "Done", since, asHeld)).toBe("Done");
    expect(readUnderNamesNow(select, "Waiting", [], asHeld)).toBe("Waiting");
    expect(readUnderNamesNow(select, null, since, asHeld)).toBeNull();
    expect(
      readUnderNamesNow(select, "Waiting", since, () => undefined),
    ).toBeUndefined();
  });

  it("names whole options: a text read as a list, a list read as a text", () => {
    expect(
      readUnderNamesNow(list, "Waiting, Done", since, (held) =>
        held.split(", "),
      ),
    ).toEqual(["Open", "Done"]);
    expect(
      readUnderNamesNow(
        field("note", "text"),
        ["Waiting", "Done"],
        since,
        (held) => held.join(", "),
      ),
    ).toBe("Open, Done");
  });
});

describe("renamesBack", () => {
  const since = [[{ from: "Waiting", to: "On hold" }]];

  it("gives an option the name it had, whatever it was called in between", () => {
    expect(
      renamesBack(
        ["Open", "Waiting"],
        [...since, [{ from: "On hold", to: "Paused" }]],
        ["Open", "Paused"],
      ),
    ).toEqual([{ from: "Paused", to: "Waiting" }]);
    expect(renamesBack(["Open", "Waiting"], [], ["Open"])).toEqual([]);
  });

  it("gives back two names that changed hands", () => {
    expect(
      renamesBack(
        ["A", "B"],
        [
          [
            { from: "A", to: "B" },
            { from: "B", to: "A" },
          ],
        ],
        ["B", "A"],
      ),
    ).toEqual([
      { from: "B", to: "A" },
      { from: "A", to: "B" },
    ]);
  });

  it("parts no two options that became one, nor takes another's name", () => {
    expect(
      renamesBack(
        ["Open", "Waiting", "Late"],
        [
          [
            { from: "Waiting", to: "Open" },
            { from: "Late", to: "Overdue" },
          ],
        ],
        ["Open", "Overdue"],
      ),
    ).toEqual([{ from: "Overdue", to: "Late" }]);
    expect(
      renamesBack(["Open", "Waiting"], since, ["Open", "On hold", "Waiting"]),
    ).toEqual([]);
  });
});
