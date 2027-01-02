import { describe, expect, it } from "vitest";
import { keySpelling, sameAsSeen, sameFieldValue } from "./seen-cell";

describe("a cell compared with what its writer saw", () => {
  it("takes a value read twice the same way", () => {
    expect(sameAsSeen("text", "Ada", "Ada")).toBe(true);
    expect(sameAsSeen("single_select", "Done", "Done")).toBe(true);
    expect(sameAsSeen("multi_select", ["a", "b"], ["a", "b"])).toBe(true);
  });

  it("refuses a value that moved", () => {
    expect(sameAsSeen("text", "Ada", "Grace")).toBe(false);
    expect(sameAsSeen("number", "12.5", "12.6")).toBe(false);
    expect(sameAsSeen("multi_select", ["a", "b"], ["b", "a"])).toBe(false);
    expect(sameAsSeen("boolean", true, false)).toBe(false);
    expect(sameAsSeen("text", "Ada", null)).toBe(false);
  });

  it("reads a number by its value, not its spelling", () => {
    expect(sameAsSeen("number", "12.50", 12.5)).toBe(true);
    expect(sameAsSeen("rating", 3, "3")).toBe(true);
  });

  it("reads every empty cell alike", () => {
    expect(sameAsSeen("text", null, "")).toBe(true);
    expect(sameAsSeen("text", undefined, null)).toBe(true);
    expect(sameAsSeen("multi_select", null, [])).toBe(true);
    expect(sameAsSeen("boolean", null, false)).toBe(true);
    expect(sameAsSeen("boolean", false, true)).toBe(false);
  });

  it("reads a file by its key, as it is written", () => {
    const read = [{ key: "k1", name: "a.pdf", size: 12 }, { key: "k2" }];
    expect(sameAsSeen("attachment", read, ["k1", "k2"])).toBe(true);
    expect(sameAsSeen("attachment", read, ["k1"])).toBe(false);
    expect(sameAsSeen("attachment", read, ["k2", "k1"])).toBe(false);
  });

  it("reads a moment however it is spelled", () => {
    expect(
      sameAsSeen(
        "datetime",
        "2026-01-05T10:00:00+00:00",
        "2026-01-05T10:00:00.000Z",
      ),
    ).toBe(true);
    expect(
      sameAsSeen(
        "datetime",
        new Date("2026-01-05T10:00:00Z"),
        "2026-01-05 10:00:00Z",
      ),
    ).toBe(true);
    expect(sameAsSeen("date", "2026-01-05", "2026-01-05T00:00:00.000Z")).toBe(
      true,
    );
    expect(sameAsSeen("date", "2026-01-05", "2026-01-06")).toBe(false);
    // A text that looks like a date is a text.
    expect(sameAsSeen("text", "2026-01-05", "2026-01-05T00:00:00.000Z")).toBe(
      false,
    );
  });

  it("reads a document whatever order its keys come in", () => {
    expect(sameAsSeen("json", { a: 1, b: [1, 2] }, '{"b":[1,2],"a":1}')).toBe(
      true,
    );
    expect(sameAsSeen("json", { a: 1 }, { a: 2 })).toBe(false);
    expect(sameAsSeen("json", [{ a: 1 }], '[{"a":1}]')).toBe(true);
    expect(sameAsSeen("json", [{ a: 1 }], '[{"a":2}]')).toBe(false);
    expect(sameAsSeen("json", "not a document", "not a document")).toBe(true);
    expect(sameAsSeen("json", "not a document", "another text")).toBe(false);
    expect(sameAsSeen("json", { a: null }, '{"a":null}')).toBe(true);
    expect(sameAsSeen("json", { a: null }, '{"a":0}')).toBe(false);
    expect(sameAsSeen("json", '{"a":null,"b":1}', '{"b":1,"a":null}')).toBe(
      true,
    );
  });

  it("keeps apart two texts that are no moment", () => {
    expect(sameAsSeen("datetime", "soon", "later")).toBe(false);
    expect(sameAsSeen("datetime", "soon", "soon")).toBe(true);
    expect(sameAsSeen("date", "2026-01-05", "soon")).toBe(false);
  });
});

describe("a value compared as its field keeps it", () => {
  it.each(["text", "long_text", "phone", "email", "url", "single_select"])(
    "keeps apart two %s values that read as one number",
    (type) => {
      for (const [left, right] of [
        ["007", "7"],
        ["01000", "1000"],
        ["1.0", "1.00"],
        ["1.10", "1.1"],
        ["0", "-0"],
      ]) {
        expect(sameAsSeen(type, left, right)).toBe(false);
      }
      expect(sameAsSeen(type, "007", "007")).toBe(true);
    },
  );

  it("still reads two spellings of one number as one", () => {
    expect(sameAsSeen("number", "12.50", "12.5")).toBe(true);
    expect(sameAsSeen("number", "-0.0", "0")).toBe(true);
    expect(sameAsSeen("number", 3, "3.0")).toBe(true);
    expect(sameAsSeen("number", "1.000000000000000001", "1")).toBe(false);
    expect(
      sameAsSeen("number", "12345678901234567890", "12345678901234567891"),
    ).toBe(false);
  });

  it("tells two instants apart to the microsecond", () => {
    expect(
      sameAsSeen(
        "datetime",
        "2026-03-04T10:00:00.123456+00:00",
        "2026-03-04T10:00:00.123999Z",
      ),
    ).toBe(false);
    expect(
      sameAsSeen(
        "datetime",
        "2026-03-04T10:00:00.1234+00:00",
        "2026-03-04T11:00:00.123400+01:00",
      ),
    ).toBe(true);
    expect(
      sameAsSeen(
        "datetime",
        "2026-03-04T10:00:00.5+00:00",
        "2026-03-04T10:00:00.500Z",
      ),
    ).toBe(true);
  });

  it("keeps every digit of a document's numbers", () => {
    expect(
      sameAsSeen(
        "json",
        '{"v": 12345678901234567890}',
        '{"v": 12345678901234567891}',
      ),
    ).toBe(false);
    expect(sameAsSeen("json", '{"v": "1"}', '{"v": 1}')).toBe(false);
    expect(sameAsSeen("json", '{"b": 1, "a": [2]}', '{"a":[2],"b":1}')).toBe(
      true,
    );
    expect(sameAsSeen("json", '{"a": 1.50}', { a: 1.5 })).toBe(true);
    expect(sameAsSeen("json", '{"a": 1000}', '{"a": 1e3}')).toBe(true);
  });

  it("reads an exponent no longer than a number can be, and no further", () => {
    expect(sameAsSeen("json", '{"a": 1e999999}', '{"a": 1e999998}')).toBe(
      false,
    );
    expect(sameAsSeen("json", '{"a": 1e999999}', '{"a": 1e999999}')).toBe(true);
  });

  it("takes empty only for empty, whatever a text spells", () => {
    for (const empty of [null, undefined]) {
      expect(sameFieldValue("text", empty, "null")).toBe(false);
      expect(sameFieldValue("text", "null", empty)).toBe(false);
      expect(sameFieldValue("json", empty, "undefined")).toBe(false);
      expect(sameFieldValue("json", "undefined", empty)).toBe(false);
    }
    expect(sameFieldValue("text", null, undefined)).toBe(true);
    expect(sameFieldValue("text", undefined, null)).toBe(true);
    expect(sameAsSeen("text", null, "null")).toBe(false);
  });

  it("reads a text a client gave as a number as the text it spells", () => {
    expect(sameFieldValue("text", 7, "7")).toBe(true);
    expect(sameFieldValue("text", "7", 7)).toBe(true);
    expect(sameFieldValue("text", 7, "07")).toBe(false);
  });

  it("reads a document's number written with a point or a power as one", () => {
    expect(sameAsSeen("json", "[0.5]", "[5e-1]")).toBe(true);
    expect(sameAsSeen("json", "[0.005]", "[5e-3]")).toBe(true);
    expect(sameAsSeen("json", "[0.5]", "[5e-3]")).toBe(false);
    expect(sameAsSeen("json", "[5]", "[5.0]")).toBe(true);
    expect(sameAsSeen("json", "[1e1000]", "[10e999]")).toBe(true);
    // A string is marked as one, even one that spells a marked number.
    expect(sameAsSeen("json", '{"a":"n:1"}', '{"a":1}')).toBe(false);
  });

  it("does not spell out a power past a thousand", () => {
    // Spelled out, it would hold a billion zeros.
    expect(sameAsSeen("json", "[1e1000000000]", "[1E1000000000]")).toBe(true);
    expect(sameAsSeen("json", "[1e1000000000]", "[1e1000000001]")).toBe(false);
  });

  it("compares links by the rows they lead to, in any order", () => {
    const read = [
      { id: "b2", label: "Two" },
      { id: "a1", label: "One" },
    ];
    for (const type of ["relation_one_to_many", "relation_many_to_many"]) {
      expect(sameAsSeen(type, read, ["a1", "B2"])).toBe(true);
      expect(sameAsSeen(type, read, [...read].reverse())).toBe(true);
      expect(sameAsSeen(type, read, ["a1"])).toBe(false);
      expect(sameAsSeen(type, read, ["a1", "c3"])).toBe(false);
      expect(sameAsSeen(type, [], null)).toBe(true);
      expect(sameAsSeen(type, read, [])).toBe(false);
    }
    // A key held alone, as a row's own column gives it.
    expect(sameAsSeen("relation_one_to_many", "a1", ["a1"])).toBe(true);
  });

  it("compares a client's value without taking empty for false", () => {
    expect(sameFieldValue("boolean", false, null)).toBe(false);
    expect(sameFieldValue("text", "", null)).toBe(false);
    expect(sameFieldValue("text", "007", "7")).toBe(false);
    expect(sameFieldValue("number", "12.50", 12.5)).toBe(true);
    expect(
      sameFieldValue(
        "datetime",
        "2026-03-04T10:00:00Z",
        "2026-03-04T11:00:00+01:00",
      ),
    ).toBe(true);
    expect(sameFieldValue(undefined, "a", "a")).toBe(true);
    expect(sameFieldValue(undefined, "12.50", "12.5")).toBe(true);
  });
});

describe("a value spelled as a key", () => {
  it.each([
    ["text", " A-1 ", "A-1"],
    ["number", "12.50", 12.5],
    ["rating", 3, "3"],
    ["duration", 5400, "5400.0"],
    ["date", "2027-01-04", "2027-01-04"],
    ["datetime", "2027-01-04T07:00:00+00:00", "2027-01-04T08:00:00.000+01:00"],
    ["json", { b: [2], a: 1 }, '{"a":1.0,"b":[2]}'],
    ["boolean", true, "true"],
    ["multi_select", ["Red", "Blue"], ["Red", "Blue"]],
    ["relation_one_to_many", [{ id: "C7", label: "Ada" }], "C7"],
  ])("gives one spelling to two writings of one %s", (type, left, right) => {
    expect(keySpelling(type, left)).not.toBe("");
    expect(keySpelling(type, left)).toBe(keySpelling(type, right));
  });

  it.each([
    ["text", "007", "7"],
    ["text", "2027-01-04T07:00:00Z", "2027-01-04T07:00:00+00:00"],
    ["number", "1", "1.000000000000000001"],
    ["datetime", "2027-01-04T07:00:00.000001Z", "2027-01-04T07:00:00Z"],
    ["json", '{"a":1}', '{"a":"1"}'],
    ["multi_select", ["a, b"], ["a", "b"]],
    ["relation_one_to_many", [{ id: "c7" }], [{ id: "C7" }]],
  ])("keeps two %s apart", (type, left, right) => {
    expect(keySpelling(type, left)).not.toBe(keySpelling(type, right));
  });

  it("spells an empty cell as nothing, whatever its type", () => {
    for (const type of ["text", "number", "datetime", "json", "user"]) {
      for (const empty of [null, undefined, ""]) {
        expect(keySpelling(type, empty)).toBe("");
      }
    }
    expect(keySpelling("multi_select", [])).toBe("");
    expect(keySpelling("relation_one_to_many", [])).toBe("");
  });
});
