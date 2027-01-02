import { periodsOf } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  conditionFields,
  operatorsFor,
  periodLabel,
  removedAttribute,
  takesAttribute,
} from "./filter-builder";

function column(
  partial: Partial<CatalogColumn> & Pick<CatalogColumn, "kind" | "name">,
): CatalogColumn {
  return {
    id: "c1",
    label: partial.name,
    description: null,
    fieldType: "text",
    position: 0,
    isPrimary: false,
    isUnique: false,
    requireReason: false,
    access: "write",
    side: false,
    controlPlane: false,
    insertable: true,
    config: {},
    elem: null,
    error: null,
    limits: [],
    ...partial,
  } as CatalogColumn;
}

describe("the fields of a rule or of an automation's condition", () => {
  it("are the row's own, without those kept beside a client's", () => {
    const own = column({ name: "title", kind: "text" });
    const kept = column({ name: "kept", kind: "text", controlPlane: true });
    expect(conditionFields([own, kept])).toEqual([own]);
  });
});

describe("operatorsFor", () => {
  it("offers a field kept beside a client's table what any other has", () => {
    for (const kind of ["text", "number", "boolean", "date"] as const) {
      expect(
        operatorsFor(column({ name: "kept", kind, controlPlane: true })),
      ).toEqual(operatorsFor(column({ name: "kept", kind })));
    }
  });

  it("keeps the usual text operators for client columns", () => {
    const ops = operatorsFor(column({ name: "title", kind: "text" }));
    expect(ops).toContain("contains");
    expect(ops).toContain("is_empty");
    expect(ops).not.toContain("is_any_of");
  });

  it("chooses a row's state among its circuit's, never types it", () => {
    expect(
      operatorsFor(
        column({ name: "state", kind: "text", fieldType: "row_state" }),
      ),
    ).toEqual(["is", "is_not", "is_any_of", "is_none_of"]);
  });
});

describe("a condition on a field looked up", () => {
  it("chooses a state among those of the table it comes from", () => {
    const states = [{ key: "draft", label: "Received" }];
    expect(
      operatorsFor(column({ name: "their_states", kind: "array", states })),
    ).toEqual(["has_any_of", "has_none_of", "is_empty", "is_not_empty"]);
    // The first of them, which a row that is linked to none does not have.
    expect(
      operatorsFor(
        column({ name: "their_first", kind: "text", states }),
      ).sort(),
    ).toEqual(
      [
        "is",
        "is_not",
        "is_any_of",
        "is_none_of",
        "is_empty",
        "is_not_empty",
      ].sort(),
    );
  });

  it("is never a part of a text where the values are people", () => {
    const brought = column({ name: "their_tags", kind: "array" });
    expect(operatorsFor(brought)).toContain("contains");
    const people = column({
      name: "their_owners",
      kind: "array",
      holds: "people",
    });
    expect(operatorsFor(people)).toEqual([
      "has_any_of",
      "has_none_of",
      "is_empty",
      "is_not_empty",
    ]);
  });
});

describe("periodLabel", () => {
  const said = (mode: string, op: "is" | "is_within" | "is_before") =>
    periodLabel(mode, op).message;

  it("tells a period of the calendar from one that starts today", () => {
    expect(said("next_month", "is")).toBe("next month");
    expect(said("next_month", "is_within")).toBe("a month from today");
    expect(said("next_week", "is_within")).toBe("the next 7 days");
    expect(said("next_year", "is_within")).toBe("a year from today");
    // The same period under either: the calendar's.
    expect(said("this_month", "is_within")).toBe(said("this_month", "is"));
  });

  it("gives no two periods of one list the same name", () => {
    for (const op of ["is", "is_within", "is_before"] as const) {
      const names = periodsOf("datetime", op).map((mode) => said(mode, op));
      expect(new Set(names).size).toBe(names.length);
    }
  });
});

describe("takesAttribute", () => {
  const text = column({ name: "ward", kind: "text" });
  const tags = column({ name: "teams", kind: "options" });
  const beds = column({ name: "beds", kind: "number" });

  it("offers the reader's attribute where a condition keeps rows by it", () => {
    expect(takesAttribute(text, "is")).toBe(true);
    expect(takesAttribute(text, "is_any_of")).toBe(true);
    expect(takesAttribute(tags, "has_any_of")).toBe(true);
  });

  it("offers it nowhere else: an operator that keeps rows out, or a number", () => {
    expect(takesAttribute(text, "is_not")).toBe(false);
    expect(takesAttribute(text, "contains")).toBe(false);
    expect(takesAttribute(tags, "has_none_of")).toBe(false);
    expect(takesAttribute(beds, "is")).toBe(false);
  });
});

describe("removedAttribute", () => {
  const known = [{ key: "ward", label: "Ward" }];

  it("names what a condition compares with once the instance lost it", () => {
    expect(removedAttribute({ attribute: "site" }, known)).toBe("site");
    expect(removedAttribute({ attribute: "ward" }, [])).toBe("ward");
  });

  it("says nothing of one it knows, of a value, nor before they are read", () => {
    expect(removedAttribute({ attribute: "ward" }, known)).toBeUndefined();
    expect(removedAttribute("ward", known)).toBeUndefined();
    expect(removedAttribute(undefined, [])).toBeUndefined();
    expect(removedAttribute({ attribute: "ward" }, undefined)).toBeUndefined();
  });
});
