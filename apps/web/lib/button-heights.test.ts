import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, sources } from "./source-files.test-helpers";

// A button that holds words grows with them (`Button`, packages/ui): a height
// fixed where it is drawn cuts them on a phone, or in a longer language. An
// icon's button is a square, and may be a smaller one.

const FOLDERS = ["apps/web/app", "apps/web/components", "packages/ui/src"];

/** The opening tags of a file's buttons, their braces balanced. */
function buttons(source: string): string[] {
  return [...source.matchAll(/<Button\b/g)].map(({ index }) => {
    let depth = 0;
    let end = index;
    for (; end < source.length; end++) {
      const char = source[end];
      if (char === "{") depth++;
      else if (char === "}") depth--;
      else if (char === ">" && depth === 0) break;
    }
    return source.slice(index, end);
  });
}

function fixedHeights(source: string): string[] {
  return buttons(source)
    .filter((tag) => !tag.includes('size="icon"'))
    .flatMap((tag) => tag.match(/(?<![\w-])h-(?:\d[\d.]*|\[[^\]]+\])/g) ?? []);
}

describe("fixedHeights", () => {
  it("finds a height fixed on a button that holds words", () => {
    expect(
      fixedHeights(
        '<Button size="sm" onClick={() => go()} className={cn("h-7", on && "px-1")}>',
      ),
    ).toEqual(["h-7"]);
  });

  it("lets through an icon's square, a least height, and what is inside", () => {
    expect(
      fixedHeights(
        '<Button size="icon" className="h-6 w-6"><X /></Button><Button className="min-h-6"><Plus className="h-4 w-4" /></Button>',
      ),
    ).toEqual([]);
  });
});

it("no button that holds words is given a fixed height", () => {
  const found = FOLDERS.flatMap((folder) =>
    sources(join(ROOT, folder)).flatMap((file) =>
      fixedHeights(readFileSync(file, "utf8")).map(
        (height) => `${relative(ROOT, file)}: ${height}`,
      ),
    ),
  );
  expect(found).toEqual([]);
});
