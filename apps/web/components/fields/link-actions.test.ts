import { i18n } from "@lingui/core";
import { describe, expect, it } from "vitest";
import {
  asksMore,
  linkChoices,
  linkDetailText,
  linkedRowDraft,
  type LinkItem,
  linkTarget,
} from "./link-actions";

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

describe("a row made from what was typed", () => {
  const name = {
    name: "name",
    fieldType: "text",
    config: {},
    required: true,
  };
  const asks = (...others: object[]) =>
    asksMore({ columns: [name, ...others] as never }, { name: "Acme" });

  it("is asked for the other fields its table requires", () => {
    expect(asks({ ...name, name: "city" })).toBe(true);
  });

  it("is made at once where nothing else is required, or is filled by itself", () => {
    expect(asks()).toBe(false);
    expect(asks({ ...name, name: "city", required: false })).toBe(false);
    expect(
      asks({ ...name, name: "city", config: { defaultValue: "Lyon" } }),
    ).toBe(false);
  });
});

describe("what a link picker lists", () => {
  const ada: LinkItem = { id: "1", label: "Ada" };
  const bob: LinkItem = { id: "2", label: "Bob" };
  const choices = (
    typed: string,
    answered: boolean,
    found = [ada, bob],
    picked: LinkItem[] = [],
  ) => {
    const { named, others, isNew } = linkChoices({
      picked,
      found,
      typed,
      answered,
    });
    const names = (items: LinkItem[]) => items.map(({ label }) => label).join();
    return [names(named), names(others), isNew];
  };

  it("keeps the rows that match while the search is under way, and calls none new", () => {
    // What the search gave for the words before is still there.
    expect(choices("bo", false)).toEqual(["Bob", "", false]);
    expect(choices(" Zoe ", false)).toEqual(["", "", false]);
    expect(choices("", false, [])).toEqual(["", "", false]);
  });

  it("lists what the search answered, and a new row only when none has its name", () => {
    expect(choices(" BOB ", true, [bob])).toEqual(["Bob", "", false]);
    expect(choices("Zoe", true, [])).toEqual(["", "", true]);
    expect(choices("", true)).toEqual(["Ada,Bob", "", false]);
  });

  it("puts the linked rows that match first, once each", () => {
    expect(choices("", true, [ada, bob], [bob])).toEqual([
      "Bob,Ada",
      "",
      false,
    ]);
    expect(choices("ad", true, [ada], [bob])).toEqual(["Ada", "", true]);
  });

  it("keeps apart the rows found by a detail, a linked one among them", () => {
    const byDetail: LinkItem = { ...ada, byDetail: true };
    // What is typed can be made a row before them.
    expect(choices("bo", true, [bob, byDetail])).toEqual(["Bob", "Ada", true]);
    expect(choices("lyon", true, [byDetail], [ada])).toEqual(["", "Ada", true]);
    // The search read the name otherwise than the page: listed once.
    expect(choices("ad", true, [byDetail])).toEqual(["", "Ada", true]);
    expect(choices("ad", true, [byDetail], [ada])).toEqual(["Ada", "", true]);
    // Not until the search answers for what is typed.
    expect(choices("lyon", false, [byDetail])).toEqual(["", "", false]);
  });

  it("gives a linked row the details the search knows of it", () => {
    const details = [{ field: "city", value: "Lyon" }];
    const { named } = linkChoices({
      picked: [ada, bob],
      found: [{ ...ada, details }],
      typed: "",
      answered: true,
    });
    expect(named.map((item) => item.details)).toEqual([details, undefined]);
  });
});

describe("what tells a row from its namesakes", () => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  const field = (name: string, fieldType: string, kind = "text") => ({
    name,
    label: name,
    fieldType,
    kind,
    config: {},
  });
  const people = table({
    columns: [
      field("City", "text"),
      field("Born", "date", "date"),
      field("Badge", "number", "number"),
      field("Firm", "relation_one_to_many", "links"),
    ],
  });
  const text = (details: { field: string; value: unknown }[]) =>
    linkDetailText(details, people, { locale: "en", people: new Map() });

  it("writes each as its field shows it, a number with its field's name", () => {
    expect(
      text([
        { field: "City", value: "Lyon" },
        { field: "Firm", value: [{ id: "f", label: "Acme" }] },
        { field: "Badge", value: "1200" },
      ]),
    ).toBe("Lyon · Acme · Badge: 1,200");
  });

  it("says nothing of a field the page does not know, nor of an empty one", () => {
    expect(
      text([
        { field: "Salary", value: "91234" },
        { field: "City", value: "" },
      ]),
    ).toBe("");
    expect(
      linkDetailText(undefined, undefined, { locale: "en", people: new Map() }),
    ).toBe("");
  });
});
