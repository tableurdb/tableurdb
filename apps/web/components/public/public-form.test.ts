import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { heldAsSeen } from "./public-form";

const column = (name: string, fieldType: string) =>
  ({
    name,
    label: name,
    fieldType,
    config: {},
  }) as unknown as CatalogColumn;

const COLUMNS = [
  column("company", "text"),
  column("effort", "number"),
  column("served", "relation_many_to_many"),
];

describe("what a row held, as its answer says it", () => {
  const row = {
    values: {
      company: "Acme",
      effort: null,
      served: [
        { id: "a", label: "Lyon" },
        { id: "b", label: "Reims" },
      ],
    },
    files: {},
  };

  it("is the value of each field changed, a link's by its rows' ids", () => {
    expect(heldAsSeen(row, ["company", "effort", "served"], COLUMNS)).toEqual({
      company: "Acme",
      effort: null,
      served: ["a", "b"],
    });
  });

  it("says nothing of a field left as it was", () => {
    expect(heldAsSeen(row, ["effort"], COLUMNS)).toEqual({ effort: null });
  });
});
