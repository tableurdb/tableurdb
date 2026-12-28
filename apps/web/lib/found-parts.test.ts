import { describe, expect, it } from "vitest";
import { foundParts, holdsSearch } from "./found-parts";

const marked = (text: string, search: string) =>
  foundParts(text, search)
    .map((part) => (part.found ? `[${part.text}]` : part.text))
    .join("");

describe("foundParts", () => {
  it("marks each word searched for, wherever and in any case", () => {
    expect(marked("Dupont, Paris: paris 12", "PARIS dupont")).toBe(
      "[Dupont], [Paris]: [paris] 12",
    );
    expect(marked("Paris", "par paris")).toBe("[Paris]");
  });

  it("marks a word whatever its accents, as the server finds it", () => {
    expect(marked("Société Générale", "generale societe")).toBe(
      "[Société] [Générale]",
    );
    expect(marked("Societe", "société")).toBe("[Societe]");
    expect(marked("Große Straße", "strasse")).toBe("Große [Straße]");
  });

  it("marks words between quotes together alone", () => {
    expect(marked("North Sea, sea of the north", '"north sea"')).toBe(
      "[North Sea], sea of the north",
    );
  });

  it("takes what is typed for itself, not for a pattern", () => {
    expect(marked("a.c abc (x) [y] 5$", ". (x) $")).toBe(
      "a[.]c abc [(x)] [y] 5[$]",
    );
    expect(marked("a\\b/c-d", "\\ / -")).toBe("a[\\]b[/]c[-]d");
  });

  it("gives the whole text where nothing is found or searched", () => {
    expect(foundParts("Oslo", "paris")).toEqual([
      { text: "Oslo", found: false },
    ]);
    expect(foundParts("Oslo", "  ")).toEqual([{ text: "Oslo", found: false }]);
    expect(foundParts("", "a")).toEqual([{ text: "", found: false }]);
  });

  it("loses nothing of a long text, and marks a part of it", () => {
    const text = "ab".repeat(400);
    const parts = foundParts(text, "a");
    expect(parts.map((part) => part.text).join("")).toBe(text);
    expect(parts.filter((part) => part.found)).toHaveLength(50);
  });
});

describe("holdsSearch", () => {
  it("asks a text for each word, whatever their order and accents", () => {
    expect(holdsSearch("Hôtel de Provence", "provence hotel")).toBe(true);
    expect(holdsSearch("Hôtel de Provence", "")).toBe(true);
    expect(holdsSearch("Hôtel de Provence", "hotel paris")).toBe(false);
    expect(holdsSearch("Hôtel de Provence", '"provence hotel"')).toBe(false);
  });
});
