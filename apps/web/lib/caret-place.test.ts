import { describe, expect, it } from "vitest";
import { caretAfter } from "./caret-place";

describe("where the caret goes in a text opened by a click", () => {
  const after = (text: string, drawn: string) => {
    const caret = caretAfter(text, drawn);
    return `${text.slice(0, caret)}|${text.slice(caret)}`;
  };

  it("goes after the same words, whatever comes twice", () => {
    expect(after("one two one two", "one two one")).toBe("one two one| two");
    expect(after("first\n\nlast", "first\n\nla")).toBe("first\n\nla|st");
    expect(after("un été 🌞 ici", "un été 🌞")).toBe("un été 🌞| ici");
    expect(after("all of it", "all of it")).toBe("all of it|");
    expect(after("none", "")).toBe("|none");
  });

  it("goes over the marks a formatted text does not draw", () => {
    expect(after("# Title\n\nsome **bold** words", "Titlesome bold w")).toBe(
      "# Title\n\nsome **bold** w|ords",
    );
    expect(
      after("- [x] done\n- [read](https://example.org) it", "donerea"),
    ).toBe("- [x] done\n- [rea|d](https://example.org) it");
  });

  it("stays where it is for a character the text does not hold", () => {
    // A field that holds CRLF is drawn with both, and edited with one.
    expect(after("one\ntwo", "one\r\nt")).toBe("one\nt|wo");
    expect(after("", "No value")).toBe("|");
  });
});
