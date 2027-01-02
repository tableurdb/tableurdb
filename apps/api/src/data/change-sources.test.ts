import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGE_SOURCES } from "@tableurdb/core";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");

/** `source` there says where a setting was read, not who wrote a row. */
const OTHER = /^integrations\//;

/** What a trial sent to a webhook says: the trail holds none of it. */
const NOT_KEPT = new Set(["test"]);

/** What the server writes as the source of a change, and where. */
function written(): Map<string, string> {
  const found = new Map<string, string>();
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
    (file) =>
      file.endsWith(".ts") &&
      !/\.test(-helpers)?\./.test(file) &&
      !OTHER.test(file),
  );
  for (const file of files) {
    const text = readFileSync(join(SRC, file), "utf8");
    const words = [
      ...text.matchAll(
        /\bsource(?:: | = |: \w+\.\w+ \?\? )["`]([a-z_]+)["`:]/g,
      ),
      // A name given to one of them, read where it is used.
      ...[...text.matchAll(/\bsource: ([A-Z_]+)\b/g)].flatMap(([, name]) => [
        ...text.matchAll(new RegExp(`const ${name} = "([a-z_]+)"`, "g")),
      ]),
    ];
    for (const [, word = ""] of words) {
      if (!NOT_KEPT.has(word)) found.set(word, file);
    }
  }
  return found;
}

describe("what a change came through", () => {
  it("is always one of the words a history can say", () => {
    const known = new Set<string>(CHANGE_SOURCES);
    const unsaid = [...written()].filter(([word]) => !known.has(word));
    expect(unsaid).toEqual([]);
  });

  it("is a word the server writes, or wrote, and no other", () => {
    const words = written();
    expect(CHANGE_SOURCES.filter((word) => !words.has(word))).toEqual([
      "refused",
    ]);
  });
});
