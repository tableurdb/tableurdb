import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sources } from "./source-files.test-helpers";

// An <option> without a value answers its text, and a browser that
// translates the page changes that text: a form then sent the word in the
// reader's language, which the field does not know.

const WEB = fileURLToPath(new URL("..", import.meta.url));
const FOLDERS = ["app", "components", "lib"];

/** The options of a source that have no value of their own. */
function withoutValue(source: string): string[] {
  const options =
    source.match(/<option\b(?:[^>{]|\{(?:[^{}]|\{[^{}]*\})*\})*>/g) ?? [];
  return options.filter((option) => !/\svalue[=\s>]/.test(option));
}

describe("withoutValue", () => {
  it("finds an option that answers its text", () => {
    expect(
      withoutValue(
        "<option key={it.name}>{it.name}</option><option>a</option>",
      ),
    ).toEqual(["<option key={it.name}>", "<option>"]);
  });

  it("lets through one with its value, on one line or several", () => {
    expect(
      withoutValue(
        '<option value="">—</option><option\n key={a => a}\n value={it}\n>',
      ),
    ).toEqual([]);
  });
});

it("gives every option a value a translation leaves alone", () => {
  const found = FOLDERS.flatMap((folder) =>
    sources(join(WEB, folder)).flatMap((file) =>
      withoutValue(readFileSync(file, "utf8")).map(
        (option) => `${relative(WEB, file)}: ${option}`,
      ),
    ),
  );
  expect(found).toEqual([]);
});
