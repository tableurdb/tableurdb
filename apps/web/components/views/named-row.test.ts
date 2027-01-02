import { describe, expect, it, vi } from "vitest";
import { Additions } from "../../lib/additions";
import type { CatalogColumn } from "../../lib/types";
import { namedRow } from "./named-row";

const field = (over: Record<string, unknown> = {}) =>
  ({
    name: "name",
    label: "Name",
    kind: "text",
    fieldType: "text",
    access: "write",
    ...over,
  }) as unknown as CatalogColumn;

describe("a row added by its title", () => {
  it("holds its title and what its place says", async () => {
    const onAddFilled = vi.fn(() => Promise.resolve("row-1"));
    const under = { parent: [{ id: "a", label: "A" }] };
    const named = namedRow(
      { onAddFilled, needed: ["name", "parent"] },
      field(),
      under,
    );
    expect(named?.label).toBe("Name");
    const how = { keep: vi.fn(), additions: new Additions() };
    await expect(named?.add("Roof", how)).resolves.toBe("row-1");
    expect(onAddFilled).toHaveBeenCalledWith({ ...under, name: "Roof" }, how);
  });

  it("is not where a title is not enough, or is not a text to write", () => {
    const onAddFilled = () => Promise.resolve("row-1");
    const none = {};
    // Another field has to be filled, and its place says nothing of it.
    const needed = ["name", "due"];
    expect(namedRow({ onAddFilled, needed }, field(), none)).toBeUndefined();
    expect(
      namedRow({ onAddFilled, needed }, field(), { due: null }),
    ).toBeUndefined();
    // A table whose rows are checked as a whole.
    expect(namedRow({}, field(), none)).toBeUndefined();
    expect(namedRow({ onAddFilled }, undefined, none)).toBeUndefined();
    for (const title of [
      field({ access: "read" }),
      field({ fieldType: "date" }),
    ])
      expect(namedRow({ onAddFilled }, title, none)).toBeUndefined();
    // Its place says the title already.
    expect(
      namedRow({ onAddFilled }, field(), { name: "Roof" }),
    ).toBeUndefined();
  });
});
