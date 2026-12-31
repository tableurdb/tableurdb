import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { addressValues, buttonUrl } from "./button-cell";

describe("addressValues", () => {
  const field = (name: string, more: object) =>
    ({
      name,
      fieldType: "text",
      kind: "text",
      config: {},
      ...more,
    }) as unknown as CatalogColumn;
  const states = [
    { key: "in_review", label: "In review" },
    { key: "draft", label: "Received" },
  ];
  const values = (locale: "en" | "fr") =>
    addressValues(
      {
        id: "r1",
        town: "Oslo",
        cost: 1234.5,
        state: "in_review",
        theirs: ["draft", "in_review"],
      } as unknown as RowItem,
      {
        table: { name: "orders" } as never,
        columns: [
          field("town", {}),
          field("cost", { fieldType: "number", kind: "number" }),
          field("state", { fieldType: "row_state", states }),
          field("theirs", { fieldType: "lookup", kind: "array", states }),
        ],
        locale,
        people: new Map() as never,
      },
    );

  it("says each field as its cell does", () => {
    expect(values("en")).toMatchObject({
      record_id: "r1",
      table: "orders",
      town: "Oslo",
      cost: "1,234.5",
    });
  });

  it("gives a state by its key, whoever reads", () => {
    for (const locale of ["en", "fr"] as const) {
      expect(values(locale)).toMatchObject({
        state: "in_review",
        theirs: "draft, in_review",
      });
    }
  });
});

describe("buttonUrl", () => {
  it("fills the template with encoded values", () => {
    expect(
      buttonUrl("https://maps.example/?q={{ville}}&id={{record_id}}", {
        ville: "Saint-Étienne & co",
        record_id: "r1",
      }),
    ).toBe("https://maps.example/?q=Saint-%C3%89tienne%20%26%20co&id=r1");
  });

  it("refuses other schemes and broken URLs", () => {
    expect(buttonUrl("javascript:alert({{x}})", { x: "1" })).toBeNull();
    expect(buttonUrl("{{x}}", { x: "data:text/html,hi" })).toBeNull();
    expect(buttonUrl("not a url", {})).toBeNull();
  });
});
