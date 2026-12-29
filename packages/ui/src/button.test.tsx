import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "./button";

/** The classes a button is drawn with. */
function classes(button: React.ReactElement): string[] {
  const [, names = ""] = /class="([^"]*)"/.exec(
    renderToStaticMarkup(button),
  ) ?? ["", ""];
  return names.split(" ");
}

describe("a button's height", () => {
  it.each([
    ["default", "min-h-9"],
    ["sm", "min-h-8"],
    ["xs", "min-h-7"],
  ] as const)("starts at a height and grows, %s", (size, least) => {
    const drawn = classes(<Button size={size}>Save</Button>);
    expect(drawn).toContain(least);
    // `fit-content` is no `auto`: a row's taller neighbour does not stretch it.
    expect(drawn).toContain("h-fit");
    expect(drawn.filter((name) => /^h-\d/.test(name))).toEqual([]);
  });

  it("is lowered by who draws it, and still grows", () => {
    const drawn = classes(
      <Button size="xs" className="min-h-6 px-1">
        Put this value back
      </Button>,
    );
    expect(drawn).toContain("min-h-6");
    expect(drawn).not.toContain("min-h-7");
    expect(drawn).toContain("h-fit");
  });

  it("stays a square where it holds an icon alone", () => {
    const drawn = classes(<Button size="icon" aria-label="Close" />);
    expect(drawn).toEqual(expect.arrayContaining(["h-8", "w-8", "shrink-0"]));
  });
});
