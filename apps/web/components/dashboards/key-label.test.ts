import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Collaborator } from "../../lib/types";
import { groupsPeople, useKeyLabel } from "./key-label";

i18n.load("en", {});
i18n.activate("en");

const people = new Map(
  [
    { id: "u1", displayName: "Ada Lovelace" },
    { id: "u2", displayName: "Bob Kahn" },
  ].map((person): [string, Collaborator] => [person.id, person]),
);

/** A group's key as its reader reads it. */
function labelOf(
  key: string | null,
  fieldType: string | null,
  states?: Parameters<typeof useKeyLabel>[1],
): string {
  const Label = () => useKeyLabel(people, states)(key, fieldType);
  return renderToStaticMarkup(
    createElement(I18nProvider, { i18n }, createElement(Label)),
  );
}

describe("a group's key", () => {
  it("names people, several in one group, and one who is not known as such", () => {
    expect(labelOf("u1", "user")).toBe("Ada Lovelace");
    expect(labelOf("u2, u1", "user")).toBe("Bob Kahn, Ada Lovelace");
    expect(labelOf("u9", "user")).toBe("?");
    // The same text in another field is text.
    expect(labelOf("u1", "text")).toBe("u1");
  });

  it("names the rows that hold nothing, whatever the field", () => {
    expect(labelOf(null, "user")).toBe("No value");
    expect(labelOf(null, "text")).toBe("No value");
    // A text that says the same as the server once did is a text.
    expect(labelOf("(vide)", "text")).toBe("(vide)");
  });
});

describe("a group of rows in one state", () => {
  it("is named as its circuit names it", () => {
    const states = [
      { key: "draft", label: "Received" },
      { key: "new_state", label: "Priced by hand" },
      { key: "locked", label: "Locked" },
    ];
    expect(labelOf("draft", "row_state", states)).toBe("Received");
    expect(labelOf("new_state", "row_state", states)).toBe("Priced by hand");
    expect(labelOf("locked", "row_state", states)).toBe("Locked");
    // One the circuit no longer has, and the same key in a field of text.
    expect(labelOf("gone", "row_state", states)).toBe("gone");
    expect(labelOf("draft", "text", states)).toBe("draft");
  });
});

describe("a widget whose groups are people", () => {
  it("reads their names for a chart or a pivot table of people only", () => {
    expect(
      groupsPeople({
        kind: "chart",
        keyTypes: { category: "date", series: "user" },
      }),
    ).toBe(true);
    expect(
      groupsPeople({ kind: "pivot", keyTypes: { row: "user", column: null } }),
    ).toBe(true);
    expect(
      groupsPeople({
        kind: "chart",
        keyTypes: { category: "text", series: null },
      }),
    ).toBe(false);
    expect(groupsPeople({ kind: "metric" })).toBe(false);
    expect(groupsPeople(undefined)).toBe(false);
  });
});
