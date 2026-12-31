import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { useKeyLabel } from "./key-label";
import { peopleOf } from "../../lib/people";

i18n.load("en", {});
i18n.activate("en");

const people = peopleOf([
  { id: "u1", displayName: "Ada Lovelace" },
  { id: "u2", displayName: "Bob Kahn" },
]);

/** A group's key as its reader reads it. */
function labelOf(
  key: string | null,
  fieldType: string | null,
  states?: Parameters<typeof useKeyLabel>[1],
  column?: Partial<CatalogColumn>,
): string {
  const Label = () =>
    useKeyLabel(people, states)(
      key,
      fieldType,
      null,
      column && ({ config: {}, ...column } as CatalogColumn),
    );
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

describe("a group of one value", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    process.env.TZ = zone;
  });

  it("is the day it names, wherever its reader is", () => {
    for (const place of ["Pacific/Auckland", "Pacific/Honolulu", "UTC"]) {
      process.env.TZ = place;
      expect(labelOf("2026-01-15", "date"), place).toBe("15 Jan 2026");
    }
  });

  it("is written as its field writes it", () => {
    const euros = { number: { style: "currency", currency: "EUR" } } as const;
    expect(
      labelOf("1234.5", "number", null, { kind: "number", config: euros }),
    ).toBe("€1,234.50");
    expect(
      labelOf("5400", "duration", null, {
        kind: "number",
        fieldType: "duration",
      }),
    ).toBe("1:30");
    expect(labelOf("7", "formula", null, { kind: "number" })).toBe("7");
    // A number typed in a field of text is the text it is.
    expect(labelOf("1234.5", "text", null, { kind: "text" })).toBe("1234.5");
  });

  it("is a yes or a no for a formula that gives one", () => {
    expect(labelOf("true", "formula", null, { kind: "boolean" })).toBe("Yes");
    expect(labelOf("false", "formula", null, { kind: "boolean" })).toBe("No");
    expect(labelOf("true", "formula", null, { kind: "text" })).toBe("true");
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
    // Brought by a rollup, its field says which circuit names it.
    expect(labelOf("draft", "rollup", null, { kind: "text", states })).toBe(
      "Received",
    );
  });
});
