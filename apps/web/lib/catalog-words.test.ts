import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// What only the catalogs show: a word translated once for several nouns,
// and a thing called two ways in one language (`docs/i18n-glossary.md`).

function catalog(locale: string): string {
  return readFileSync(
    new URL(`../locales/${locale}/messages.po`, import.meta.url),
    "utf8",
  );
}

/** The messages of a catalog that are one of `words` and name no context. */
function withoutNoun(po: string, words: readonly string[]): string[] {
  return po.split("\n\n").flatMap((entry) => {
    const word = /^msgid "(.*)"$/m.exec(entry)?.[1];
    return word !== undefined &&
      words.includes(word) &&
      !/^msgctxt /m.test(entry)
      ? [word]
      : [];
  });
}

describe("the words of the catalogs", () => {
  // French reads "Statut : Tous" and "Action : Toutes".
  it("says which noun “All” and “None” agree with", () => {
    expect(withoutNoun(catalog("en"), ["All", "None"])).toEqual([]);
    expect(
      withoutNoun(
        'msgid "All"\nmsgstr ""\n\nmsgctxt "events"\nmsgid "All"\nmsgstr ""',
        ["All"],
      ),
    ).toEqual(["All"]);
  });

  it("calls an email one way in French", () => {
    const others = catalog("fr")
      .split("\n")
      .filter(
        (line) =>
          line.startsWith("msgstr ") &&
          /e-mail|courriel|(?<![\w@.-])mails?(?![\w@.-])/i.test(line),
      );
    expect(others).toEqual([]);
  });
});
