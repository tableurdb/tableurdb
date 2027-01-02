import { describe, expect, it } from "vitest";
import { mysqlEnumValues } from "./source-types";
import {
  cutAt,
  cutAtSpace,
  cutBetween,
  cutTo,
  holdsUnwritableText,
  unwritableTextAt,
  trimEndRun,
  trimRuns,
  withoutGroups,
  withoutOuterGroup,
  writableText,
} from "./plain-text";

const TYPES = [
  "numeric(12,2)",
  "timestamp(3) with time zone",
  "decimal(10, 2) unsigned",
  "a(b(c)d)e",
  "a(b)c(d",
  "a)b(c",
  "varchar",
  "",
  "(",
  "()",
];

describe("plain-text edits", () => {
  it("cut a text at a length, never inside a character", () => {
    expect(cutTo("abc", 3)).toBe("abc");
    expect(cutTo("abcd", 3)).toBe("abc");
    expect(cutTo("ab\u{1F600}", 4)).toBe("ab\u{1F600}");
    expect(cutTo("ab\u{1F600}c", 4)).toBe("ab\u{1F600}");
    expect(cutTo("ab\u{1F600}c", 3)).toBe("ab");
    expect(cutTo("\u{1F600}", 1)).toBe("");
    expect(cutTo("abc", 0)).toBe("");
  });

  it("say what the patterns they replace said", () => {
    for (const text of TYPES) {
      expect(withoutGroups(text), text).toBe(text.replace(/\([^)]*\)/g, ""));
      expect(withoutOuterGroup(text), text).toBe(text.replace(/\(.*\)/, ""));
      expect(cutAt(text, "("), text).toBe(text.replace(/\(.*$/, ""));
      expect(cutAtSpace(text), text).toBe(text.replace(/\s.*$/, ""));
    }
    for (const text of ["12.500", "0", "000", "1.0", "", "5"]) {
      expect(trimEndRun(text, "0"), text).toBe(text.replace(/0+$/, ""));
    }
    for (const text of ["__a_b__", "_", "a", "", "a__"]) {
      expect(trimRuns(text, "_"), text).toBe(text.replace(/^_+|_+$/g, ""));
    }
  });

  it("stay linear on texts built to make a pattern backtrack", () => {
    const hostile = [
      "(".repeat(100_000),
      `${"0".repeat(100_000)}1`,
      `${" ".repeat(100_000)}x`,
      `enum('${"\\'".repeat(50_000)}`,
    ];
    const started = performance.now();
    for (const text of hostile) {
      withoutGroups(text);
      withoutOuterGroup(text);
      cutAt(text, "(");
      cutAtSpace(text);
      trimEndRun(text, "0");
      trimRuns(text, " ");
      mysqlEnumValues(text);
    }
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("mysqlEnumValues", () => {
  it("reads escaped quotes and backslashes as MySQL prints them", () => {
    expect(mysqlEnumValues(String.raw`enum('it''s','a\'b','c\\d','')`)).toEqual(
      ["it's", "a'b", String.raw`c\d`, ""],
    );
  });

  it("stops at a label left open, and reads no enum from another type", () => {
    expect(mysqlEnumValues("enum('a','b)")).toEqual(["a"]);
    expect(mysqlEnumValues("varchar(20)")).toBeUndefined();
  });
});

describe("holdsUnwritableText", () => {
  it("takes every text a person can write", () => {
    for (const value of [
      "plain",
      "é € 日本語",
      "a 😀 b",
      "'quotes\"; --",
      "line\nbreak\ttab",
      "",
      42,
      null,
      undefined,
      true,
      { a: ["b", { c: "😀" }] },
    ]) {
      expect(holdsUnwritableText(value)).toBe(false);
    }
  });

  it("finds a NUL or half a pair, wherever it is", () => {
    for (const text of ["a\u0000b", "a\ud800b", "\udc00", "😀\ud83d"]) {
      expect(holdsUnwritableText(text)).toBe(true);
      expect(holdsUnwritableText([1, [text]])).toBe(true);
      expect(holdsUnwritableText({ a: { b: [{ c: text }] } })).toBe(true);
      expect(holdsUnwritableText({ [text]: 1 })).toBe(true);
      expect(
        holdsUnwritableText(Object.assign(Object.create(null), { a: text })),
      ).toBe(true);
    }
  });

  it("says where the first one is", () => {
    const record = (note: string) => ({ fields: { name: "a", note } });
    const body = {
      records: [record("plain"), record("old\u0000text"), record("\ud800")],
    };
    expect(unwritableTextAt(body)).toEqual(["records", 1, "fields", "note"]);
    expect(unwritableTextAt("\u0000")).toEqual([]);
    // A key nothing can keep is said by what holds it.
    expect(unwritableTextAt({ a: [{ "b\u0000": 1 }] })).toEqual(["a", 0]);
    expect(unwritableTextAt(body.records[0])).toBeUndefined();
  });

  it("reads the bare object a query string is parsed into", () => {
    const bare = Object.create(Object.create(null) as object) as object;
    const query = Object.assign(bare, { filter: "a\u0000b" });
    expect(holdsUnwritableText(query)).toBe(true);
  });

  it("leaves what the caller read and sends back to compare", () => {
    const update = { values: { a: "new" }, expected: { a: "held\u0000" } };
    const echoed = new Set(["expected"]);
    expect(unwritableTextAt(update, echoed)).toBeUndefined();
    expect(unwritableTextAt(update)).toEqual(["expected", "a"]);
    expect(
      unwritableTextAt({ values: { a: "\u0000" }, expected: {} }, echoed),
    ).toEqual(["values", "a"]);
  });

  it("walks a body nested deeper than a call stack", () => {
    let deep: unknown = "a\u0000";
    for (let level = 0; level < 200_000; level += 1) deep = [deep];
    expect(holdsUnwritableText(deep)).toBe(true);
  });

  it("does not read into a buffer or a stream", () => {
    expect(holdsUnwritableText(Buffer.from([0, 0, 0]))).toBe(false);
    expect(holdsUnwritableText(new Date())).toBe(false);
  });
});

describe("writableText", () => {
  it("marks a NUL and half a character as lost, and keeps the rest", () => {
    expect(writableText("a\u0000b \u{1F600}")).toBe("a\uFFFDb \u{1F600}");
    expect(writableText("cut \uD83D")).toBe("cut \uFFFD");
    expect(writableText("\uDE00 cut")).toBe("\uFFFD cut");
    expect(holdsUnwritableText(writableText("\uD83D\u0000"))).toBe(false);
  });
});

describe("a text cut between two words", () => {
  it("is whole where it has room", () => {
    expect(cutBetween("Margin: €1,234.50", 17)).toBe("Margin: €1,234.50");
  });

  it("ends after a line, or after a word where no line is near", () => {
    expect(cutBetween("Orders: 14\nMargin: €1,234.50", 26)).toBe(
      "Orders: 14\nMargin: …",
    );
    expect(cutBetween("Orders: 14\nMargin: €1,234.50", 20)).toBe(
      "Orders: 14\n…",
    );
    expect(cutBetween("One two three four five", 16)).toBe("One two three …");
    for (const length of [16, 20, 26]) {
      expect(
        cutBetween("Orders: 14\nMargin: €1,234.50", length).length,
      ).toBeLessThanOrEqual(length);
    }
  });

  it("is cut anywhere where neither is, but never inside a character", () => {
    expect(cutBetween("a".repeat(30), 10)).toBe(`${"a".repeat(8)}…`);
    expect(cutBetween("🧾".repeat(30), 11)).toBe(`${"🧾".repeat(4)}…`);
  });
});

describe("plain-text edits, at their edges", () => {
  it("cuts a text that starts with a space to nothing", () => {
    expect(cutAtSpace(" int")).toBe("");
  });

  it("looks for a group's end after its start only", () => {
    expect(withoutGroups("a)(b)")).toBe("a)");
    expect(withoutOuterGroup("x)yz")).toBe("x)yz");
  });

  it("walks no object of a class, only plain ones", () => {
    class Holder {
      text = "a\u0000b";
    }
    expect(holdsUnwritableText(new Holder())).toBe(false);
    expect(holdsUnwritableText({ text: "a\u0000b" })).toBe(true);
  });
});
