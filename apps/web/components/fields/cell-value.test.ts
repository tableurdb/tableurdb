import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { CellValueView } from "./cell-value";
import { peopleOf } from "../../lib/people";

i18n.load("en", {});
i18n.activate("en");

const people = peopleOf([
  { id: "u1", displayName: "Ada Lovelace" },
  { id: "u2", displayName: "Bob Kahn" },
]);

const column = (patch: Record<string, unknown>) =>
  ({
    name: "field",
    label: "Field",
    fieldType: "text",
    kind: "text",
    config: {},
    ...patch,
  }) as unknown as CatalogColumn;

/** The text of a piece of markup: what lies outside its tags. */
function textIn(markup: string): string {
  let text = "";
  let inTag = false;
  for (const character of markup) {
    if (character === "<") inTag = true;
    else if (character === ">") inTag = false;
    else if (!inTag) text += character;
  }
  return text;
}

/** What a cell reads as: the text of what it draws. */
function textOf(
  value: unknown,
  of: CatalogColumn,
  more: { inName?: boolean; unticked?: boolean } = {},
): string {
  return textIn(
    renderToStaticMarkup(
      createElement(
        I18nProvider,
        { i18n },
        createElement(CellValueView, {
          value,
          column: of,
          locale: "en",
          people,
          ...more,
        }),
      ),
    ),
  );
}

describe("CellValueView", () => {
  it("says in the reader's language why a field no longer reads", () => {
    const formula = (error: string) =>
      textOf(null, column({ fieldType: "formula", error }));
    expect(formula("Unknown column: price")).toBe("#Unknown field: price");
    expect(formula("Unknown column: tableurdb_removed")).toBe("#Deleted field");
  });

  it("parts the things a cell holds by a space, as its name does by a comma", () => {
    expect(
      textOf(
        ["Red", "Green", "Blue"],
        column({ fieldType: "multi_select", kind: "options" }),
      ),
    ).toBe("Red Green Blue");
    expect(
      textOf(
        [
          { id: "r1", label: "Bolt" },
          { id: "r2", label: "Nut" },
        ],
        column({ fieldType: "link", kind: "links" }),
      ),
    ).toBe("Bolt Nut");
    // The initials a person's chip draws are no text of the cell.
    expect(
      textOf(["u1", "u2"], column({ fieldType: "user", kind: "users" })),
    ).toBe("Ada Lovelace Bob Kahn");
    // A lookup's, the same person once for each row that names them.
    expect(
      textOf(
        ["u2", "u1, u2"],
        column({ fieldType: "lookup", kind: "array", holds: "people" }),
      ),
    ).toBe("Bob Kahn Ada Lovelace Bob Kahn");
  });

  it("adds nothing to a cell that holds one thing, or none", () => {
    expect(
      textOf(["Red"], column({ fieldType: "multi_select", kind: "options" })),
    ).toBe("Red");
    expect(textOf("Red", column({ fieldType: "single_select" }))).toBe("Red");
    expect(
      textOf([], column({ fieldType: "multi_select", kind: "options" })),
    ).toBe("");
    expect(textOf("One text", column({}))).toBe("One text");
  });

  it("draws a box not ticked under a field's name, and nothing in a column of ticks", () => {
    const done = column({ fieldType: "boolean", kind: "boolean" });
    const drawn = (value: unknown, unticked: boolean) =>
      renderToStaticMarkup(
        createElement(
          I18nProvider,
          { i18n },
          createElement(CellValueView, {
            value,
            column: done,
            locale: "en",
            people,
            unticked,
          }),
        ),
      );
    // A grid's column reads by its ticks: a box not ticked draws nothing.
    expect(drawn(false, false)).toBe("");
    expect(drawn(true, false)).toContain('aria-label="checked"');
    // Under its name, on a card, an empty place says nothing: the box.
    expect(drawn(false, true)).toContain('aria-label="unchecked"');
    expect(drawn(true, true)).toContain('aria-label="checked"');
    expect(drawn(true, true)).not.toContain("unchecked");
    // Never set, a card leaves the field out, and nothing is drawn.
    expect(drawn(null, true)).toBe("");
    // A switch and a yes or no say "off" and "No" by themselves.
    const sent = column({
      fieldType: "boolean",
      kind: "boolean",
      config: { appearance: "yes_no" },
    });
    expect(textOf(false, sent)).toBe("No");
  });

  it("wraps values under a field's name, and keeps a column on one line", () => {
    const tags = column({ fieldType: "multi_select", kind: "options" });
    const drawn = (inColumn: boolean) =>
      renderToStaticMarkup(
        createElement(
          I18nProvider,
          { i18n },
          createElement(CellValueView, {
            value: ["Website", "Letter"],
            column: tags,
            locale: "en",
            people,
            inColumn,
          }),
        ),
      );
    expect(drawn(true)).toContain("overflow-hidden");
    expect(drawn(true)).not.toContain("flex-wrap");
    expect(drawn(false)).toContain("flex-wrap");
    expect(drawn(false)).not.toContain("overflow-hidden");
  });

  it("keeps a line of a small table to one line, a colour and chips included", () => {
    const drawn = (
      value: unknown,
      field: CatalogColumn,
      place: { inColumn?: boolean; oneLine?: boolean },
    ) =>
      renderToStaticMarkup(
        createElement(
          I18nProvider,
          { i18n },
          createElement(CellValueView, {
            value,
            column: field,
            locale: "en",
            people,
            ...place,
          }),
        ),
      );
    const tone = column({ fieldType: "color" });
    const tags = column({ fieldType: "multi_select", kind: "options" });
    const line = { inColumn: false, oneLine: true };
    expect(drawn("#1f3fae", tone, line)).toContain("truncate");
    expect(drawn("#1f3fae", tone, line)).not.toContain("break-all");
    expect(drawn(["Website", "Letter"], tags, line)).toContain(
      "overflow-hidden",
    );
    expect(drawn(["Website", "Letter"], tags, line)).not.toContain("flex-wrap");
    // Under its name on a card, both may still take more lines.
    expect(drawn("#1f3fae", tone, { inColumn: false })).toContain("break-all");
    expect(drawn(["Website", "Letter"], tags, { inColumn: false })).toContain(
      "flex-wrap",
    );
  });

  it("reads a formatted text without its marks, but in its own panel", () => {
    const drawn = (place: object, config: object = { richText: true }) =>
      renderToStaticMarkup(
        createElement(
          I18nProvider,
          { i18n },
          createElement(CellValueView, {
            value: "# Plan\n- **one**",
            column: column({ fieldType: "long_text", config }),
            locale: "en",
            people,
            ...place,
          }),
        ),
      );
    for (const place of [{}, { inColumn: false }, { wrap: true }]) {
      expect(textIn(drawn(place))).toBe("Plan\n• one");
    }
    // Drawn by a piece of the app that comes later: as typed until then.
    const panel = { wrap: true, formatted: true, search: "one" };
    expect(textIn(drawn(panel))).toBe("# Plan\n- **one**");
    // Any other long text is drawn as it always was, what is searched marked.
    expect(drawn(panel, {})).toContain("# Plan\n- **<mark>one</mark>**");
  });

  it("calls a telephone field's number, shown as it was typed", () => {
    const drawn = (value: string) =>
      renderToStaticMarkup(
        createElement(
          I18nProvider,
          { i18n },
          createElement(CellValueView, {
            value,
            column: column({ fieldType: "phone" }),
            locale: "en",
            people,
          }),
        ),
      );
    const number = drawn("+33 (0)1 23 45 67 89");
    expect(number).toContain('href="tel:+33123456789"');
    expect(textIn(number)).toBe("+33 (0)1 23 45 67 89");
    // Nothing to dial: its text, and no link.
    expect(drawn("---")).not.toContain("href");
  });

  it("cuts a long text at three lines on a card, and never in a panel", () => {
    const notes = column({ fieldType: "long_text" });
    const drawn = (place: {
      inColumn?: boolean;
      oneLine?: boolean;
      wrap?: boolean;
    }) =>
      renderToStaticMarkup(
        createElement(
          I18nProvider,
          { i18n },
          createElement(CellValueView, {
            value: "A long note. ".repeat(200),
            column: notes,
            locale: "en",
            people,
            ...place,
          }),
        ),
      );
    expect(drawn({})).toContain("truncate");
    expect(drawn({ inColumn: false })).toContain("line-clamp-3");
    expect(drawn({ inColumn: false, oneLine: true })).toContain("truncate");
    expect(drawn({ wrap: true })).not.toMatch(/line-clamp|truncate/);
  });

  it("sets apart, in a longer name, what it draws without a word", () => {
    const inName = { inName: true, unticked: true };
    const box = (appearance: string) =>
      column({ fieldType: "boolean", config: { appearance } });
    const rating = column({ fieldType: "rating", kind: "number" });
    for (const [value, of] of [
      [true, box("check")],
      [false, box("check")],
      [false, box("switch")],
      [3, rating],
    ] as const) {
      expect(textOf(value, of, inName)).toBe("()");
      expect(textOf(value, of, { unticked: true })).toBe("");
    }
    // What is written is read where it stands.
    expect(textOf(true, box("yes_no"), inName)).toBe("Yes");
    const files = column({ fieldType: "attachment", kind: "files" });
    const [photo, plan, deed] = [
      { key: "k1", filename: "photo.png", thumb: true },
      { key: "k2", filename: "plan.pdf", thumb: false },
      { key: "k3", filename: "deed.pdf", thumb: false },
    ];
    expect(textOf([plan, photo, deed], files, inName)).toBe(
      "plan.pdf () deed.pdf",
    );
    expect(textOf([plan, photo, deed], files)).toBe("plan.pdf  deed.pdf");
  });
});
