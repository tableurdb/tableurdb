import { CHANGE_SOURCES } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { changeSourceWord } from "./change-source";

const word = (source: string) =>
  changeSourceWord(source, (said) => `«${said.message}»`);

describe("changeSourceWord", () => {
  it("has its own words for each, never the program's", () => {
    const said = CHANGE_SOURCES.map(word);
    expect(said.filter((text) => !text.startsWith("«"))).toEqual([]);
    expect(new Set(said).size).toBe(CHANGE_SOURCES.length);
  });

  it("leaves out the identifier of an automation or a form", () => {
    expect(word("automation:01a2d261-0776-7132-82d8-ed7a1d1456d4")).toBe(
      "«by an automation»",
    );
    expect(word("form:01a2d261-0a85-7620-ac06-68e306e7eb40")).toBe(
      "«by a form»",
    );
  });

  it("says a later version's as it is, without an identifier", () => {
    expect(word("robot:01a2d261")).toBe("robot");
    expect(word("constructor")).toBe("constructor");
  });
});
