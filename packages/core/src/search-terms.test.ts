import { describe, expect, it } from "vitest";
import { searchTerms } from "./search-terms";

describe("searchTerms", () => {
  it("looks for each word, once", () => {
    expect(searchTerms("  dupont   paris ")).toEqual(["dupont", "paris"]);
    expect(searchTerms("Paris paris PARIS")).toEqual(["Paris"]);
    // A space that does not break a line is a space.
    expect(searchTerms("12\u00a0rue")).toEqual(["12", "rue"]);
  });

  it("keeps words between quotes together, whatever the quotes", () => {
    expect(searchTerms('"North Sea" oil')).toEqual(["North Sea", "oil"]);
    expect(searchTerms("“North Sea” oil")).toEqual(["North Sea", "oil"]);
    expect(searchTerms("«\u00a0mer du Nord\u00a0»")).toEqual(["mer du Nord"]);
    expect(searchTerms("„Hohe See“")).toEqual(["Hohe See"]);
  });

  it("reads a quote still open to the end, as it is typed", () => {
    expect(searchTerms('oil "North Se')).toEqual(["oil", "North Se"]);
  });

  it("takes a quote inside a word, or alone, for what it is", () => {
    expect(searchTerms('5" pipe')).toEqual(['5"', "pipe"]);
    expect(searchTerms("l'été")).toEqual(["l'été"]);
    expect(searchTerms('"')).toEqual(['"']);
    expect(searchTerms('""')).toEqual(['""']);
    expect(searchTerms('"  " oil')).toEqual(['"  "', "oil"]);
  });

  it("looks for a sentence as it is", () => {
    const sentence = "we agreed to deliver on Monday";
    expect(searchTerms(sentence)).toEqual([sentence]);
    expect(searchTerms("one two three four five")).toHaveLength(5);
  });

  it("looks for nothing where nothing is typed", () => {
    expect(searchTerms(undefined)).toEqual([]);
    expect(searchTerms(" ")).toEqual([]);
  });
});
