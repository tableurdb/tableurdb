import { describe, expect, it } from "vitest";
import { fieldsFound, hiddenAfter } from "./view-fields";

const field = (label: string, isPrimary = false) => ({
  name: label.toLowerCase().replace(/ /g, "_"),
  label,
  isPrimary,
});
const fields = [
  field("Name", true),
  field("Name of the site"),
  field("Site phone"),
  field("Total"),
];

describe("fieldsFound", () => {
  it("keeps the fields whose name holds the words, in their order", () => {
    const labels = (typed: string) =>
      fieldsFound(fields, typed).map((item) => item.label);
    expect(labels("site")).toEqual(["Name of the site", "Site phone"]);
    expect(labels("site name")).toEqual(["Name of the site"]);
    expect(labels("nothing")).toEqual([]);
    expect(labels("")).toHaveLength(4);
  });
});

describe("hiddenAfter", () => {
  it("hides those found and leaves the others as they are", () => {
    const hidden = new Set(["total"]);
    const found = fieldsFound(fields, "name");
    // The primary field is found too, and never hidden.
    expect(hiddenAfter(hidden, found, false)).toEqual([
      "total",
      "name_of_the_site",
    ]);
    expect(hiddenAfter(hidden, found, true)).toEqual(["total"]);
  });

  it("shows those found and keeps the others hidden", () => {
    const hidden = new Set(["total", "site_phone"]);
    expect(hiddenAfter(hidden, fieldsFound(fields, "site"), true)).toEqual([
      "total",
    ]);
  });
});
