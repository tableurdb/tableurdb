import { describe, expect, it } from "vitest";
import { assertCellValue, coerceCellValue } from "./cell-values";
import { isConvertible, isMetadataConversion } from "./query/conversion";
import { isSideFieldType, sideColumnType } from "./query/field-sql";
import {
  JSON_MAX_CHARS,
  JSON_MAX_DEPTH,
  jsonCellText,
  keptByMysql,
  parseJsonDocument,
  prettyJson,
} from "./json-text";

const column = { fieldType: "json" as const, config: {} };

describe("the document a JSON field keeps", () => {
  it("is an object or a list, a space after each colon and comma", () => {
    expect(parseJsonDocument('{"a":1,"b":[true,null,"x"]}')).toBe(
      '{"a": 1, "b": [true, null, "x"]}',
    );
    expect(parseJsonDocument(' {\n  "a" : 1 ,\n  "b" : { }\n} ')).toBe(
      '{"a": 1, "b": {}}',
    );
    expect(parseJsonDocument("[ ]")).toBe("[]");
    // What it reads from its own spelling is that spelling.
    const kept = '{"a": [1, {"b": "c, d: e"}], "f": "{\\"g\\":1}"}';
    expect(parseJsonDocument(kept)).toBe(kept);
  });

  it("keeps a number and a string as they were written", () => {
    expect(
      parseJsonDocument('{"big":12345678901234567890123,"exact":1.50}'),
    ).toBe('{"big": 12345678901234567890123, "exact": 1.50}');
    // Spaces, brackets and escaped quotes inside a string are its own.
    expect(parseJsonDocument('["a  b",":,{}[]","q\\"r\\\\"]')).toBe(
      '["a  b", ":,{}[]", "q\\"r\\\\"]',
    );
    expect(parseJsonDocument('{"é":"日本"}')).toBe('{"é": "日本"}');
  });

  it("writes an exponent out, as the database does", () => {
    for (const [typed, kept] of [
      ["1e2", "100"],
      ["1E+2", "100"],
      ["1.5e-7", "0.00000015"],
      ["2.50e3", "2500"],
      ["12.340e1", "123.40"],
      ["123e-3", "0.123"],
      ["-1.5e-3", "-0.0015"],
      ["0.00e1", "0.0"],
      ["-0", "0"],
      ["-0.0", "0.0"],
      ["-0.10", "-0.10"],
    ]) {
      expect([typed, parseJsonDocument(`[${typed}]`)]).toEqual([
        typed,
        `[${kept}]`,
      ]);
    }
  });

  it("takes no number the database does not hold, nor one too long written out", () => {
    const digits = (count: number) => "0".repeat(count);
    expect(parseJsonDocument("[1e-16383]")).toBe(`[0.${digits(16_382)}1]`);
    expect(parseJsonDocument("[1e-16384]")).toBeUndefined();
    // Two brackets, the 1 and its zeros.
    const most = JSON_MAX_CHARS - 3;
    expect(parseJsonDocument(`[1e${String(most)}]`)).toBe(`[1${digits(most)}]`);
    expect(parseJsonDocument(`[1e${String(most + 1)}]`)).toBeUndefined();
    for (const text of ["1e131072", "0e999999999", "1e99999999999"]) {
      expect([text, parseJsonDocument(`[${text}]`)]).toEqual([text, undefined]);
    }
  });

  it("is no bare value, and nothing that is not JSON", () => {
    for (const text of [
      "",
      "12",
      '"text"',
      "true",
      "null",
      "{bad",
      "{'a':1}",
      '{"a":1,}',
      "[1,2",
      '{"a":1} trailing',
      "hello",
    ]) {
      expect([text, parseJsonDocument(text)]).toEqual([text, undefined]);
    }
  });

  it("names each key once in an object, however it is spelled", () => {
    for (const text of [
      '{"a":1,"a":2}',
      '{"x":{"a":1,"a":"deux"}}',
      '[{"a":1},{"b":2,"b":3}]',
      '{"a":1,"\\u0061":2}',
    ]) {
      expect([text, parseJsonDocument(text)]).toEqual([text, undefined]);
    }
    // The same key in two objects, or as a string value, is no repeat.
    expect(parseJsonDocument('[{"a":1},{"a":2}]')).toBe('[{"a": 1}, {"a": 2}]');
    expect(parseJsonDocument('{"a":"a","b":{"a":1}}')).toBe(
      '{"a": "a", "b": {"a": 1}}',
    );
    expect(coerceCellValue(column, '{"a":1,"a":2}')).toBeUndefined();
  });

  it("holds no text the database refuses in a document", () => {
    // JSON takes a nul and half of a surrogate pair; PostgreSQL's jsonb
    // takes neither, and the write ended on its error.
    for (const text of [
      '{"a": "x\\u0000y"}',
      '{"a\\u0000": 1}',
      '["\\ud800"]',
      '{"\\udc00": [1]}',
      '{"a": {"b": ["ok", "half \\ud83d"]}}',
      ["{", '"a": "raw ', "\ud800", '"}'].join(""),
    ]) {
      expect([text, parseJsonDocument(text)]).toEqual([text, undefined]);
    }
    // A whole pair is a character like any other, written either way.
    expect(parseJsonDocument('{"a": "\\ud83d\\ude00 😀"}')).toBe(
      '{"a": "\\ud83d\\ude00 😀"}',
    );
    expect(() => assertCellValue(column, '{"a": "x\\u0000y"}')).toThrow();
  });

  it("nests and runs as far as every engine takes, and no further", () => {
    const nested = (depth: number) =>
      `${"[".repeat(depth)}${"]".repeat(depth)}`;
    expect(parseJsonDocument(nested(JSON_MAX_DEPTH))).toBe(
      nested(JSON_MAX_DEPTH),
    );
    expect(parseJsonDocument(nested(JSON_MAX_DEPTH + 1))).toBeUndefined();
    // Past what the parser itself takes: refused, not thrown.
    expect(parseJsonDocument(nested(200_000))).toBeUndefined();
    const fits = `["${"a".repeat(JSON_MAX_CHARS - 4)}"]`;
    expect(parseJsonDocument(fits)).toBe(fits);
    expect(parseJsonDocument(`["${"a".repeat(JSON_MAX_CHARS - 3)}"]`)).toBe(
      undefined,
    );
    // The length is that of the kept spelling: the spaces of a document
    // laid out do not count against it.
    const laidOut = `[\n${" ".repeat(JSON_MAX_CHARS)}1\n]`;
    expect(parseJsonDocument(laidOut)).toBe("[1]");
  });
});

describe("what MySQL keeps of a document's numbers", () => {
  it("is a 64-bit whole number, and what a double gives back", () => {
    for (const kept of [
      "[]",
      '{"a": "12345678901234567.89"}',
      "[0, -1, 1.50, 0.1, 0.000, 100.0]",
      "[9223372036854775807, -9223372036854775808, 18446744073709551615]",
      "[1000000000000000000000, 0.000001]",
    ]) {
      expect(keptByMysql(kept), kept).toBe(true);
    }
  });

  it("is no number a double rounds", () => {
    for (const rounded of [
      "[12345678901234567.89]",
      "[18446744073709551616001]",
      "[-9223372036854775809]",
      '{"a": {"b": [1, 0.12345678901234567890123]}}',
      `[1${"0".repeat(400)}]`,
      `[0.${"0".repeat(400)}1]`,
    ]) {
      expect(keptByMysql(rounded), rounded).toBe(false);
    }
  });
});

describe("a document laid out to be read", () => {
  it("puts a member and an item a line, two spaces a level", () => {
    expect(prettyJson('{"a": 1, "b": [true, {"c": null}], "d": {}}')).toBe(
      [
        "{",
        '  "a": 1,',
        '  "b": [',
        "    true,",
        "    {",
        '      "c": null',
        "    }",
        "  ],",
        '  "d": {}',
        "}",
      ].join("\n"),
    );
    expect(prettyJson("[]")).toBe("[]");
    expect(prettyJson("[[1, 2], []]")).toBe(
      ["[", "  [", "    1,", "    2", "  ],", "  []", "]"].join("\n"),
    );
  });

  it("reads back as the document it was, numbers untouched", () => {
    const kept = '{"big": 12345678901234567890123, "s": "a: b, c"}';
    expect(parseJsonDocument(prettyJson(kept))).toBe(kept);
  });

  it("leaves a text that is no document as it is", () => {
    expect(prettyJson("not json")).toBe("not json");
    expect(prettyJson("12")).toBe("12");
  });
});

describe("a document the change trail kept", () => {
  it("comes back as the text of a cell", () => {
    expect(jsonCellText({ a: 1, b: [true] })).toBe('{"a": 1, "b": [true]}');
    expect(jsonCellText(["x"])).toBe('["x"]');
    expect(jsonCellText('{"a": 1}')).toBe('{"a": 1}');
    expect(jsonCellText(null)).toBe("");
    expect(jsonCellText(12)).toBe("");
  });
});

describe("a JSON field's cell", () => {
  it("takes a document however it is spaced, and refuses the rest", () => {
    expect(() => assertCellValue(column, '{"a": 1}')).not.toThrow();
    expect(() => assertCellValue(column, '{\n  "a":1\n}')).not.toThrow();
    expect(() => assertCellValue(column, null)).not.toThrow();
    for (const value of ["{bad", "12", '"a"', "null", 12, true, ["a"]]) {
      expect(() => assertCellValue(column, value)).toThrow("Invalid cell");
    }
  });

  it("reads what a person types into its one spelling", () => {
    expect(coerceCellValue(column, ' { "a" : [ 1 , 2 ] } ')).toBe(
      '{"a": [1, 2]}',
    );
    // A list sent as a list is the document.
    expect(coerceCellValue(column, ["a", "b"])).toBe('["a", "b"]');
    expect(coerceCellValue(column, "")).toBeNull();
    expect(coerceCellValue(column, "   ")).toBeNull();
    expect(coerceCellValue(column, "{bad")).toBeUndefined();
    expect(coerceCellValue(column, "12")).toBeUndefined();
    expect(coerceCellValue(column, 12)).toBeUndefined();
  });
});

describe("a JSON field among the others", () => {
  it("is converted from and to a text, by rewriting the column", () => {
    expect(isConvertible("long_text", "json")).toBe(true);
    expect(isConvertible("json", "long_text")).toBe(true);
    expect(isMetadataConversion("long_text", "json")).toBe(false);
    expect(isMetadataConversion("json", "text")).toBe(false);
    expect(isConvertible("json", "attachment")).toBe(false);
  });

  it("is kept beside a client's table, in each engine's own type", () => {
    expect(isSideFieldType("json")).toBe(true);
    expect(
      (["postgres", "mysql", "mariadb", "sqlserver", "oracle"] as const).map(
        (engine) => sideColumnType(engine, "json"),
      ),
    ).toEqual(["jsonb", "json", "json", "nvarchar(max)", "clob"]);
  });
});

describe("a JSON document's spelling, at its edges", () => {
  it("names each key once in each object, whatever was nested before it", () => {
    expect(parseJsonDocument('{"a": {"b": 1}, "a": 2}')).toBeUndefined();
    expect(parseJsonDocument('{"a": [1], "a": 2}')).toBeUndefined();
    expect(parseJsonDocument('{"a": {"a": 1}, "b": {"a": 2}}')).toBe(
      '{"a": {"a": 1}, "b": {"a": 2}}',
    );
    expect(parseJsonDocument('[{"a": 1}, {"a": 2}]')).toBe(
      '[{"a": 1}, {"a": 2}]',
    );
    // A list may hold a value twice: it has no keys.
    expect(parseJsonDocument("[1,2,2]")).toBe("[1, 2, 2]");
    expect(parseJsonDocument('["a","b","b"]')).toBe('["a", "b", "b"]');
  });

  it("counts how deep a document nests, not how many lists it holds", () => {
    const siblings = `[${Array(JSON_MAX_DEPTH + 5)
      .fill("[]")
      .join(",")}]`;
    expect(parseJsonDocument(siblings)).toBe(
      `[${Array(JSON_MAX_DEPTH + 5)
        .fill("[]")
        .join(", ")}]`,
    );
    const numbers = `[${Array.from({ length: 200 }, (_, i) => i).join(",")}]`;
    expect(parseJsonDocument(numbers)?.length).toBeGreaterThan(200);
  });

  it("skips tabs and line ends between parts, and keeps an escaped quote in its string", () => {
    expect(parseJsonDocument('{\t"a":\r\n1}')).toBe('{"a": 1}');
    expect(parseJsonDocument('{"a\\"b": "c\\"d"}')).toBe('{"a\\"b": "c\\"d"}');
  });

  it("reads nothing of a text past ten times the longest document, however short its spelling", () => {
    const spaced = `[${" ".repeat(JSON_MAX_CHARS * 10)}]`;
    expect(parseJsonDocument(spaced)).toBeUndefined();
    expect(parseJsonDocument(`[${" ".repeat(JSON_MAX_CHARS * 10 - 2)}]`)).toBe(
      "[]",
    );
  });

  it("gives back the trail's document as a cell's text, and nothing for a value that is none", () => {
    expect(jsonCellText({ a: [1, "x"] })).toBe('{"a": [1, "x"]}');
    for (const value of [null, 12, true, undefined]) {
      expect(jsonCellText(value), String(value)).toBe("");
    }
    let deep: unknown = [];
    for (let level = 0; level < JSON_MAX_DEPTH; level += 1) deep = [deep];
    expect(jsonCellText(deep)).toBe("");
  });
});
