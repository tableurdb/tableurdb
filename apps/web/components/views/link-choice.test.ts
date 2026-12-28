import { describe, expect, it } from "vitest";
import { chosenRows, rowsListed } from "./link-choice";

const acme = { id: "a", label: "Acme" };
const bolt = { id: "b", label: "Bolt", description: "Lyon" };
const elan = { id: "e", label: "Élan" };
const ids = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);

describe("chosenRows", () => {
  it("names those known, in the order they were chosen", () => {
    expect(chosenRows(["b", "a"], [acme, bolt])).toEqual([
      { id: "b", label: "Bolt" },
      acme,
    ]);
  });

  it("keeps one that nothing names, without a name", () => {
    expect(chosenRows(["gone"], [acme])).toEqual([{ id: "gone", label: "" }]);
  });
});

describe("rowsListed", () => {
  it("puts what is chosen first, once, with what is known of it", () => {
    const listed = rowsListed({
      chosen: [{ id: "b", label: "Bolt" }],
      found: [acme, bolt],
      typed: "",
      answered: true,
    });
    expect(listed).toEqual([bolt, acme]);
  });

  it("leaves out what is chosen and does not hold what is typed", () => {
    const search = { found: [elan], typed: "elan", answered: true };
    expect(ids(rowsListed({ chosen: [acme], ...search }))).toEqual(["e"]);
    expect(ids(rowsListed({ chosen: [elan], ...search }))).toEqual(["e"]);
  });

  it("lists nothing that does not match before the search has answered", () => {
    const search = { chosen: [], found: [acme, elan], typed: "ac" };
    expect(ids(rowsListed({ ...search, answered: false }))).toEqual(["a"]);
    // Once it has, a row found otherwise than by its name is listed too.
    expect(ids(rowsListed({ ...search, answered: true }))).toEqual(["a", "e"]);
  });
});
