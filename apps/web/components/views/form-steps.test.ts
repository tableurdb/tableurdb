import type { FormItem } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { fieldsBefore, fieldsOfSection } from "./form-section-setting";
import { formSteps } from "./form-steps";

const column = (name: string, more: object = {}) =>
  ({
    name,
    label: name,
    fieldType: "text",
    config: {},
    ...more,
  }) as unknown as CatalogColumn;
const asked = (...names: string[]) =>
  names.map((name) => ({ column: column(name), label: name, required: false }));

const ITEMS: FormItem[] = [
  { column: "name" },
  { column: "note", hidden: true },
  { section: "a1", title: "Where", page: true },
  { column: "city" },
  { section: "b2", title: "When", page: true },
  { column: "due" },
];
const ALL = {
  fields: new Set(["name", "city", "due"]),
  sections: new Set(["a1", "b2"]),
};

describe("the steps of a form", () => {
  const stepsAt = (
    place: { page: string | null; field?: string },
    drawn = asked("name", "city", "due"),
    shown = ALL,
  ) => {
    const { steps, at } = formSteps(ITEMS, shown, drawn, place);
    return { ids: steps.map(({ id }) => id), at };
  };

  it("begin at the first, and are turned by the section that begins each", () => {
    expect(stepsAt({ page: null })).toEqual({ ids: [null, "a1", "b2"], at: 0 });
    expect(stepsAt({ page: "b2" }).at).toBe(2);
  });

  it("go to the one that asks a field", () => {
    expect(stepsAt({ page: "b2", field: "city" }).at).toBe(1);
    // One drawn nowhere sends nobody away.
    expect(stepsAt({ page: "b2", field: "gone" }).at).toBe(2);
  });

  it("leave out one that is not shown, or whose fields a link hides", () => {
    const less = { ...ALL, sections: new Set(["b2"]) };
    expect(
      stepsAt({ page: "b2" }, undefined, {
        ...less,
        fields: new Set(["name", "due"]),
      }),
    ).toEqual({ ids: [null, "b2"], at: 1 });
    expect(stepsAt({ page: "a1" }, asked("name", "due"))).toEqual({
      ids: [null, "b2"],
      at: 0,
    });
  });
});

describe("an item of a form, as its author sets it", () => {
  const columns = ["name", "note", "city", "due"].map((name) => column(name));

  it("reads the fields asked before it", () => {
    const before = (key: string) =>
      fieldsBefore(ITEMS, key, columns).map(({ name }) => name);
    expect(before("section:a1")).toEqual(["name"]);
    expect(before("due")).toEqual(["name", "city"]);
    expect(before("not on the form")).toEqual(["name", "city", "due"]);
  });

  it("heads the fields that follow it, until the next section", () => {
    expect(fieldsOfSection(ITEMS, "a1")).toEqual(["city"]);
    expect(fieldsOfSection(ITEMS, "b2")).toEqual(["due"]);
    expect(fieldsOfSection(ITEMS, "gone")).toEqual([]);
  });
});
