import { describe, expect, it } from "vitest";
import { holdsWords } from "./words-typed";

describe("holdsWords", () => {
  it("finds each word typed, in any order, without its case or accents", () => {
    const holds = holdsWords("  DATE  creation ");
    expect(holds("Date de création")).toBe(true);
    expect(holds("Création, date de")).toBe(true);
    expect(holds("Date de fin")).toBe(false);
    expect(holds("")).toBe(false);
  });

  it("finds everything while nothing is typed", () => {
    expect(holdsWords("")("Total")).toBe(true);
    expect(holdsWords("   ")("")).toBe(true);
  });
});
