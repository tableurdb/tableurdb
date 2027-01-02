import { describe, expect, it } from "vitest";
import { isFormatted, shownText, withoutMarks } from "./formatted-text";
import type { CatalogColumn } from "./types";
import { NO_PEOPLE } from "./people";

const column = (config: object, fieldType = "long_text") =>
  ({ fieldType, kind: "text", config }) as unknown as CatalogColumn;

describe("a formatted text on a line", () => {
  it.each([
    ["# One\n## Two", "One\nTwo"],
    [
      "A **bold *both* word**, ~~gone~~, `a*b*c`",
      "A bold both word, gone, a*b*c",
    ],
    ["***all*** __low__ _lines_ a_b_c", "all low lines a_b_c"],
    ["- a\n  * b\n+ c\n1. d", "• a\n  • b\n• c\n1. d"],
    ["- [ ] to do\n- [x] done\n1. [X] too", "☐ to do\n☑ done\n☑ too"],
    ["> said\n> > twice", "said\ntwice"],
    ["before\n\n---\n* * *\nafter", "before\n\nafter"],
    ["```js\nlet a = **b**;\n```\nend", "let a = **b**;\nend"],
    [
      "[site](https://example.org/a) ![plan](https://example.org/p)",
      "site plan",
    ],
    ['[a](https://example.org "its title") [b] (c)', "a [b] (c)"],
    [
      "2 * 3 * 4, \\*not\\*, #tag, a - b, 5 > 3",
      "2 * 3 * 4, *not*, #tag, a - b, 5 > 3",
    ],
    ["** a ** and *", "** a ** and *"],
    // Marks of code that close on their line open nothing.
    ["```rm -rf``` first\n**then** restart", "rm -rf first\nthen restart"],
    ["~~~\n**a**\n~~~\n**b**", "**a**\nb"],
    // A table: its cells, without its bars nor its line of dashes.
    [
      "Prices\n\n| Kind | **Price** |\n|:---|---:|\n| One | 2 |\n| | `3` |\n\n| end",
      "Prices\n\nKind · Price\nOne · 2\n3\n\n| end",
    ],
    ["a | b\n-|-\nc \\| d | e\n- | f", "a · b\nc | d · e\n• | f"],
    ["> | a |\n> | - |\n> | b |", "a\nb"],
    ["```\n| a | b |\n|---|---|\n```", "| a | b |\n|---|---|"],
    // No table: no line of dashes, or one of another width.
    ["a | b\nc | d", "a | b\nc | d"],
    ["| a | b |\n|---|", "| a | b |\n|---|"],
  ])("reads %j as %j", (typed, read) => {
    expect(withoutMarks(typed)).toBe(read);
  });

  it("takes a text made to be slow in one go", () => {
    // Past what a field keeps: a client's own column may hold more.
    const size = 200_000;
    const fill = (piece: string) =>
      piece.repeat(Math.ceil(size / piece.length)).slice(0, size);
    const hostile = [
      ..."*_~`[]()>#-+ \t\\!".split(""),
      "**a ",
      "a** **",
      "*a ",
      "_a ",
      "~~a ",
      "`a",
      "[a](",
      "[a](b ",
      '[a](b "',
      "![",
      "> ",
      "- ",
      "- [ ] ",
      "\\*",
      "a_",
      "* ",
      "| ",
      "|-",
      "a|\n-|\n",
      "|a|\n",
    ].flatMap((piece) => [fill(piece), `a${fill(piece)}`]);
    const started = performance.now();
    for (const text of hostile) withoutMarks(text);
    // Well under a second for them all; one alone that is read again from each
    // mark takes more than twenty, on a machine that does nothing else.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("is a long text whose field says so, and no other", () => {
    expect(isFormatted(column({ richText: true }))).toBe(true);
    expect(isFormatted(column({ richText: false }))).toBe(false);
    expect(isFormatted(column({}))).toBe(false);
    expect(isFormatted(column({ richText: true }, "text"))).toBe(false);
  });

  it("leaves the text of any other field as it is", () => {
    const shown = (config: object) =>
      shownText("**a**", column(config), "en", NO_PEOPLE);
    expect(shown({ richText: true })).toBe("a");
    expect(shown({})).toBe("**a**");
  });
});
