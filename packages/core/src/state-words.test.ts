import { describe, expect, it } from "vitest";
import { cellDisplay, type ShownColumn } from "./cell-display";
import { LOCALES } from "./locales";
import { stateSaid, stateWord } from "./state-words";

const own = [
  { key: "draft", label: "Received" },
  { key: "in_review", label: "In review" },
  { key: "priced", label: "Priced by hand" },
];

describe("a state's word", () => {
  it("is in the reader's language for a shipped state", () => {
    const review = { key: "in_review", label: "In review" };
    expect(LOCALES.map((locale) => stateWord(review, locale))).toEqual([
      "In review",
      "En revue",
      "In Prüfung",
      "En revisión",
      "Em revisão",
    ]);
    // Known by its key alone, where no circuit is told.
    expect(stateWord({ key: "approved_once" }, "fr")).toBe(
      "Approuvée une fois",
    );
  });

  it("is the name its owner gave it, whatever the language", () => {
    expect(stateWord({ key: "draft", label: "Received" }, "fr")).toBe(
      "Received",
    );
    expect(stateSaid(own, "priced", "de")).toBe("Priced by hand");
  });

  it("is its key when nothing names it, one every object answers for too", () => {
    expect(stateSaid(own, "gone", "fr")).toBe("gone");
    expect(stateSaid(null, "constructor", "fr")).toBe("constructor");
    expect(stateSaid(undefined, "signed", "fr")).toBe("Signée");
  });
});

describe("the text of a cell that holds a state", () => {
  const text = (value: unknown, column: Partial<ShownColumn>) =>
    cellDisplay(
      value,
      { fieldType: "text", kind: "text", config: {}, ...column } as ShownColumn,
      "fr",
      new Map(),
    );

  it("is its word, for the row's own and for those a lookup brings", () => {
    const state = { fieldType: "row_state", states: own };
    expect(text("in_review", state)).toBe("En revue");
    expect(text("draft", state)).toBe("Received");
    expect(
      text(["in_review", null, "priced"], {
        fieldType: "lookup",
        kind: "array",
        states: own,
      }),
    ).toBe("En revue, Priced by hand");
    // A field that is not told the names still has the shipped ones.
    expect(text("signed", { fieldType: "row_state" })).toBe("Signée");
  });

  it("is what is written for any other field, a state's key included", () => {
    expect(text("in_review", {})).toBe("in_review");
    expect(text(["draft"], { fieldType: "lookup", kind: "array" })).toBe(
      "draft",
    );
    expect(text("", { fieldType: "row_state", states: own })).toBe("");
  });
});
