import { describe, expect, it } from "vitest";
import { linkChoices, linkedRowDraft, linkTarget } from "./link-actions";

const link = {
  name: "company",
  fieldType: "relation_many_to_many",
  config: {},
  relation: { targetTableId: "t-companies" },
} as never;

function table(overrides: Record<string, unknown> = {}) {
  return {
    id: "t-companies",
    role: "editor",
    external: null,
    columns: [
      {
        name: "name",
        fieldType: "text",
        config: {},
        isPrimary: true,
        access: "write",
        error: null,
      },
    ],
    ...overrides,
  } as never;
}

describe("link actions", () => {
  it("drafts a row in the other table from the typed text", () => {
    expect(linkTarget(link, [table()])).toMatchObject({ id: "t-companies" });
    expect(linkedRowDraft(link, [table()], "  Acme  ")).toEqual({
      tableId: "t-companies",
      values: { name: "Acme" },
    });
  });

  it("refuses a field limited to a view or a filter", () => {
    const limited = {
      ...(link as object),
      config: { selectFrom: { view: "v-active" } },
    } as never;
    expect(linkedRowDraft(limited, [table()], "Acme")).toBeUndefined();
  });

  it("refuses a client's table, a reader, and a primary that is computed", () => {
    expect(linkedRowDraft(link, [table()], "   ")).toBeUndefined();
    expect(linkedRowDraft(link, [], "Acme")).toBeUndefined();
    expect(
      linkedRowDraft(link, [table({ role: "viewer" })], "Acme"),
    ).toBeUndefined();
    expect(
      linkedRowDraft(link, [table({ external: { writes: {} } })], "Acme"),
    ).toBeUndefined();
    const computed = table({
      columns: [
        {
          name: "label",
          fieldType: "formula",
          config: {},
          isPrimary: true,
          access: "write",
          error: null,
        },
      ],
    });
    expect(linkedRowDraft(link, [computed], "Acme")).toBeUndefined();
  });
});

describe("what a link picker lists", () => {
  const ada = { id: "1", label: "Ada" };
  const bob = { id: "2", label: "Bob" };
  const list = (
    typed: string,
    answered: boolean,
    found = [ada, bob],
    picked: (typeof ada)[] = [],
  ) => {
    const { rows, isNew } = linkChoices({ picked, found, typed, answered });
    return [rows.map(({ label }) => label).join(), isNew];
  };

  it("keeps the rows that match while the search is under way, and calls none new", () => {
    // What the search gave for the words before is still there.
    expect(list("bo", false)).toEqual(["Bob", false]);
    expect(list(" Zoe ", false)).toEqual(["", false]);
    expect(list("", false, [])).toEqual(["", false]);
  });

  it("lists what the search answered, and a new row only when none has its name", () => {
    // Another field of the row may be what matched.
    expect(list("bo", true, [bob, ada])).toEqual(["Bob,Ada", true]);
    expect(list(" BOB ", true, [bob])).toEqual(["Bob", false]);
    expect(list("Zoe", true, [])).toEqual(["", true]);
    expect(list("", true)).toEqual(["Ada,Bob", false]);
  });

  it("puts the linked rows that match first, once each", () => {
    expect(list("", true, [ada, bob], [bob])).toEqual(["Bob,Ada", false]);
    expect(list("ad", true, [ada], [bob])).toEqual(["Ada", true]);
  });
});
