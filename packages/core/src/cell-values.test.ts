import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import { ceilingOf } from "./limits";
import {
  assertCellValue,
  coerceCellValue,
  givingBack,
  MAX_CELL_FILES,
  readCellValue,
  refusalDetail,
  peopleByName,
} from "./cell-values";

const select = {
  fieldType: "single_select" as const,
  config: {
    options: [
      { name: "Open", color: "green" as const },
      { name: "Done", color: "gray" as const },
    ],
  },
};
const multi = { ...select, fieldType: "multi_select" as const };

describe("assertCellValue", () => {
  it("accepts typed values and rejects mismatches", () => {
    expect(() =>
      assertCellValue({ fieldType: "email", config: {} }, "a@example.org"),
    ).not.toThrow();
    expect(() =>
      assertCellValue({ fieldType: "email", config: {} }, "nope"),
    ).toThrow("Invalid cell");
    expect(() =>
      assertCellValue({ fieldType: "url", config: {} }, "javascript:alert(1)"),
    ).toThrow("Invalid cell");
    expect(() => assertCellValue(multi, ["Open", "Done"])).not.toThrow();
    expect(() => assertCellValue(multi, ["Open", "Open"])).toThrow(
      "Invalid cell",
    );
    expect(() => assertCellValue(select, "Other")).toThrow("Invalid cell");
    expect(() =>
      assertCellValue({ fieldType: "rating", config: { ratingMax: 5 } }, 6),
    ).toThrow();
    expect(() =>
      assertCellValue(
        { fieldType: "datetime", config: {} },
        "2026-11-07T10:00:00Z",
      ),
    ).not.toThrow();
    expect(() =>
      assertCellValue({ fieldType: "date", config: {} }, "2026-02-30"),
    ).toThrow();
    expect(() =>
      assertCellValue({ fieldType: "formula", config: {} }, 1),
    ).toThrow("Formula column is computed");
    expect(() =>
      assertCellValue({ fieldType: "autonumber", config: {} }, 1),
    ).toThrow("Column is read-only");
    expect(() =>
      assertCellValue({ fieldType: "row_id", config: {} }, "r1"),
    ).toThrow("Column is read-only");
    expect(() =>
      assertCellValue({ fieldType: "attachment", config: {} }, ["bad"]),
    ).toThrow("Invalid attachment");
  });

  const code = (
    column: Parameters<typeof assertCellValue>[0],
    value: unknown,
  ) => {
    try {
      assertCellValue(column, value);
      return "kept";
    } catch (error) {
      return error instanceof AppError ? error.code : String(error);
    }
  };
  const MAX_LIST_ITEMS = ceilingOf("cell.list_items");
  const ada = "11111111-1111-4111-8111-111111111111";
  const grace = "22222222-2222-4222-8222-222222222222";

  it("holds a list to its field: one person where one is taken, never more than its ceiling", () => {
    const one = { fieldType: "user" as const, config: {} };
    const many = { fieldType: "user" as const, config: { multiple: true } };
    expect(code(one, [ada])).toBe("kept");
    expect(code(one, [ada, grace])).toBe("invalid_cell");
    expect(code(many, [ada, grace])).toBe("kept");
    const options = Array.from({ length: 300 }, (_, index) => ({
      name: `o${String(index)}`,
      color: "gray" as const,
    }));
    const wide = { ...multi, config: { options } };
    const names = options.map((option) => option.name);
    expect(code(wide, names.slice(0, MAX_LIST_ITEMS))).toBe("kept");
    expect(code(wide, names.slice(0, MAX_LIST_ITEMS + 1))).toBe("invalid_cell");
    const file = (index: number) => `att${String(index).padStart(20, "0")}`;
    const files = Array.from({ length: MAX_CELL_FILES + 1 }, (_, index) =>
      file(index),
    );
    const attachment = { fieldType: "attachment" as const, config: {} };
    expect(code(attachment, files.slice(0, MAX_CELL_FILES))).toBe("kept");
    expect(code(attachment, files)).toBe("invalid_attachment");
  });

  it("refuses, by its code, a list that is no list", () => {
    for (const value of ["Open", 3, { 0: "Open" }]) {
      expect(code(multi, value)).toBe("invalid_cell");
      expect(code({ fieldType: "user", config: {} }, value)).toBe(
        "invalid_cell",
      );
      expect(code({ fieldType: "attachment", config: {} }, value)).toBe(
        "invalid_attachment",
      );
    }
  });

  it("refuses a link written as a cell", () => {
    expect(
      code({ fieldType: "relation_one_to_many", config: {} }, ["r1"]),
    ).toBe("invalid_relation");
  });

  it("refuses an address past what it can hold", () => {
    const email = { fieldType: "email" as const, config: {} };
    const at = (length: number) =>
      `${"a".repeat(64)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(length - 192)}.test`;
    expect(code(email, at(254))).toBe("kept");
    expect(code(email, at(255))).toBe("invalid_cell");
    const url = { fieldType: "url" as const, config: {} };
    const link = (length: number) =>
      `https://example.org/${"p".repeat(length - 20)}`;
    expect(code(url, link(2_000))).toBe("kept");
    expect(code(url, link(2_001))).toBe("invalid_cell");
  });
});

describe("a number field's bounds (ADR 0141)", () => {
  const stock = { fieldType: "number" as const, config: { min: "0" } };
  const dose = {
    fieldType: "number" as const,
    config: { min: "0.5", max: "12.25" },
  };
  const free = { fieldType: "number" as const, config: {} };

  it("takes the bounds and what lies between, as a decimal text or a number", () => {
    for (const value of ["0", "12.50", "-0", "-0.00", 0, 3, null]) {
      expect(() => assertCellValue(stock, value)).not.toThrow();
    }
    for (const value of ["0.5", "0.50", "12.25", "7", 12]) {
      expect(() => assertCellValue(dose, value)).not.toThrow();
    }
    // Pasted text goes through the same check.
    expect(coerceCellValue(stock, "7")).toBe("7");
  });

  it("refuses a value past a bound, saying the bounds, only where the field has them", () => {
    for (const value of ["-1", "-0.01", -3]) {
      expect(() => assertCellValue(stock, value)).toThrow(
        expect.objectContaining({ code: "value_out_of_range", detail: "≥ 0" }),
      );
      expect(() => assertCellValue(free, value)).not.toThrow();
    }
    for (const value of ["0.49", "12.251", "13", 100]) {
      expect(() => assertCellValue(dose, value)).toThrow(
        expect.objectContaining({ detail: "0.5 – 12.25" }),
      );
    }
    // Loose input never throws: what the field refuses does not fit.
    expect(coerceCellValue(stock, "-7")).toBeUndefined();
    expect(coerceCellValue(free, "-7")).toBe("-7");
  });
});

describe("a date's and an instant's bounds (ADR 0210)", () => {
  const born = {
    fieldType: "date" as const,
    config: { min: "1900-01-01", max: "2026-12-31" },
  };
  const seen = {
    fieldType: "datetime" as const,
    config: { min: "2026-01-01T00:00:00Z" },
  };
  const open = { fieldType: "date" as const, config: {} };

  it("takes a day and an instant inside, the bounds themselves included", () => {
    for (const value of ["1900-01-01", "2026-06-15", "2026-12-31", null]) {
      expect(() => assertCellValue(born, value)).not.toThrow();
    }
    expect(() => assertCellValue(open, "1800-01-01")).not.toThrow();
    // The same moment as the earliest, written with an offset.
    expect(() =>
      assertCellValue(seen, "2026-01-01T01:00:00+01:00"),
    ).not.toThrow();
    expect(() => assertCellValue(seen, "2026-06-01T00:00:00Z")).not.toThrow();
  });

  it("refuses a day or an instant outside, saying the bounds", () => {
    expect(() => assertCellValue(born, "1899-12-31")).toThrow(
      expect.objectContaining({
        code: "value_out_of_range",
        detail: "1900-01-01 – 2026-12-31",
      }),
    );
    expect(() => assertCellValue(born, "2027-01-01")).toThrow(
      expect.objectContaining({ detail: "1900-01-01 – 2026-12-31" }),
    );
    // 00:30 at +01:00 is the day before, in UTC.
    expect(() => assertCellValue(seen, "2026-01-01T00:30:00+01:00")).toThrow(
      expect.objectContaining({
        code: "value_out_of_range",
        detail: "≥ 2026-01-01T00:00:00Z",
      }),
    );
    expect(coerceCellValue(born, "1800-01-01")).toBeUndefined();
    expect(readCellValue(born, "1899-12-31")).toEqual({
      refused: {
        code: "value_out_of_range",
        bounds: "1900-01-01 – 2026-12-31",
      },
    });
  });
});

describe("a short text field's length and mask (ADR 0141)", () => {
  const code = {
    fieldType: "text" as const,
    config: { mask: "AA-####", maxLength: 7 },
  };
  const short = { fieldType: "text" as const, config: { maxLength: 3 } };

  it("takes a value that fits, and an empty one, which a required field judges", () => {
    for (const value of ["FR-0012", "be-1234", "", null]) {
      expect(() => assertCellValue(code, value)).not.toThrow();
    }
    expect(() => assertCellValue(short, "été")).not.toThrow();
  });

  it("refuses a value too long or out of the mask, saying the rule", () => {
    expect(() => assertCellValue(short, "abcd")).toThrow(
      expect.objectContaining({ code: "value_too_long", detail: "3" }),
    );
    expect(() => assertCellValue(code, "FR-12")).toThrow(
      expect.objectContaining({ code: "value_mismatch", detail: "AA-####" }),
    );
    expect(coerceCellValue(code, "fr 0012")).toBeUndefined();
  });

  it("says the rule a typed value missed, as a form reads it", () => {
    expect(readCellValue(code, "FR-12")).toEqual({
      refused: { code: "value_mismatch", mask: "AA-####" },
    });
    expect(readCellValue(short, "abcd")).toEqual({
      refused: { code: "value_too_long", limit: 3 },
    });
    expect(
      readCellValue(
        { fieldType: "number", config: { min: "0", max: "120" } },
        "121",
      ),
    ).toEqual({ refused: { code: "value_out_of_range", bounds: "0 – 120" } });
  });

  it("gives the rule as a refusal's detail, and none for a plain refusal", () => {
    expect(refusalDetail({ code: "value_mismatch", mask: "AA-####" })).toBe(
      "AA-####",
    );
    expect(refusalDetail({ code: "value_out_of_range", bounds: "≥ 0" })).toBe(
      "≥ 0",
    );
    expect(refusalDetail({ code: "value_too_long", limit: 3 })).toBe("3");
    expect(refusalDetail({ code: "invalid_cell" })).toBeUndefined();
  });
});

describe("a value that was already there (givingBack)", () => {
  const ada = "0197a3c1-0000-7000-8000-000000000001";
  const grace = "0197a3c1-0000-7000-8000-000000000002";
  const past = [
    { fieldType: "number", config: { max: "100" }, held: "500" },
    { fieldType: "text", config: { maxLength: 3 }, held: "abcd" },
    { fieldType: "text", config: { mask: "##" }, held: "free" },
    { fieldType: "date", config: { min: "2020-01-01" }, held: "1999-01-01" },
    {
      fieldType: "datetime",
      config: { max: "2020-01-01T00:00:00Z" },
      held: "2024-01-01T00:00:00Z",
    },
    { fieldType: "rating", config: { ratingMax: 3 }, held: 5 },
    { ...select, held: "Dropped since" },
    { ...multi, held: ["Open", "Dropped since"] },
    { fieldType: "user", config: {}, held: [ada, grace] },
  ] as const;

  it.each(past)(
    "is held to its type alone, where the same typed anew is refused: $fieldType $config",
    ({ held, ...column }) => {
      expect(() => assertCellValue(column, held)).toThrow(AppError);
      expect(() => assertCellValue(givingBack(column), held)).not.toThrow();
      expect(givingBack(column)).toMatchObject(column);
    },
  );

  it("is refused all the same when its type does not hold it", () => {
    const wrong = [
      [{ fieldType: "number" }, "many"],
      [{ fieldType: "number" }, 2 ** 60],
      [{ fieldType: "text" }, "x".repeat(4_001)],
      [{ fieldType: "date" }, "2024-02-31"],
      [{ fieldType: "datetime" }, "2024-02-01"],
      [{ fieldType: "rating" }, 11],
      [{ fieldType: "rating" }, 2.5],
      [{ fieldType: "rating" }, -1],
      [{ fieldType: "single_select" }, ["Open"]],
      [{ fieldType: "multi_select" }, ["Open", "Open"]],
      [{ fieldType: "user" }, ["someone"]],
      [{ fieldType: "user" }, Array.from({ length: 51 }, () => ada)],
      [{ fieldType: "formula" }, "1"],
    ] as const;
    for (const [{ fieldType }, held] of wrong) {
      expect(
        () => assertCellValue(givingBack({ fieldType, config: {} }), held),
        `${fieldType} ${JSON.stringify(held).slice(0, 40)}`,
      ).toThrow(AppError);
    }
  });
});

describe("coerceCellValue", () => {
  it("parses pasted text per type and refuses what does not fit", () => {
    expect(
      coerceCellValue({ fieldType: "number", config: {} }, "1 234,5"),
    ).toBe("1234.5");
    // Exact: a float would round these (ADR 0023).
    expect(
      coerceCellValue({ fieldType: "number", config: {} }, "9007199254740993"),
    ).toBe("9007199254740993");
    expect(coerceCellValue({ fieldType: "number", config: {} }, 0.1)).toBe(
      "0.1",
    );
    expect(
      coerceCellValue({ fieldType: "number", config: {} }, "12abc"),
    ).toBeUndefined();
    expect(coerceCellValue({ fieldType: "boolean", config: {} }, "Oui")).toBe(
      true,
    );
    expect(
      coerceCellValue({ fieldType: "date", config: {} }, "17/11/2026"),
    ).toBe("2026-11-17");
    expect(coerceCellValue({ fieldType: "duration", config: {} }, "1:30")).toBe(
      5400,
    );
    expect(coerceCellValue(select, "open")).toBe("Open");
    expect(coerceCellValue(multi, "done, open")).toEqual(["Done", "Open"]);
    expect(coerceCellValue(multi, "done, unknown")).toBeUndefined();
    // An option holding a separator, written in quotes as an export does.
    const marks = {
      fieldType: "multi_select" as const,
      config: {
        options: ["a,b", "c;d", '"x"', "plain"].map((name) => ({
          name,
          color: "gray" as const,
        })),
      },
    };
    expect(
      coerceCellValue(marks, '"a,b", "c;d", """x""", plain, "A,B"'),
    ).toEqual(["a,b", "c;d", '"x"', "plain"]);
    expect(coerceCellValue(marks, "a,b")).toBeUndefined();
    expect(coerceCellValue({ fieldType: "text", config: {} }, "")).toBeNull();
    expect(
      coerceCellValue(
        { fieldType: "user", config: { multiple: true } },
        "Ada",
        {
          people: peopleByName([
            { id: "11111111-1111-4111-8111-111111111111", displayName: "Ada" },
          ]),
        },
      ),
    ).toEqual(["11111111-1111-4111-8111-111111111111"]);
  });
});

describe("a person named by a text", () => {
  const [ada, first, second] = ["1", "2", "3"].map((digit) =>
    "11111111-1111-4111-8111-111111111111".replaceAll("1", digit),
  ) as [string, string, string];
  const people = peopleByName([
    { id: ada, displayName: "Ada Lovelace" },
    { id: first, displayName: "Jean Martin" },
    { id: second, displayName: "jean martin " },
  ]);
  const one = { fieldType: "user" as const, config: {} };
  const several = { fieldType: "user" as const, config: { multiple: true } };

  it("is the one who goes by the name, whatever its case", () => {
    expect(readCellValue(one, " ada LOVELACE", { people })).toEqual({
      value: [ada],
    });
    expect(readCellValue(one, second, { people })).toEqual({
      value: [second],
    });
  });

  it("is neither of two who share it, and the refusal says so", () => {
    const refused = { refused: { code: "ambiguous_person" } };
    expect(readCellValue(one, "Jean Martin", { people })).toEqual(refused);
    expect(
      readCellValue(several, "Ada Lovelace, Jean Martin", { people }),
    ).toEqual(refused);
    expect(readCellValue(several, ["Jean Martin"], { people })).toEqual(
      refused,
    );
    expect(readCellValue(one, "Nobody", { people })).toEqual({
      refused: { code: "invalid_cell" },
    });
  });
});

describe("a duration sent as a JSON number", () => {
  const duration = { fieldType: "duration" as const, config: {} };

  it("keeps a whole number of seconds JSON holds exactly", () => {
    expect(() =>
      assertCellValue(duration, 9_007_199_254_740_991),
    ).not.toThrow();
    expect(() => assertCellValue(duration, 90.5)).not.toThrow();
  });

  it("refuses one past 2^53, which JSON has already rounded", () => {
    for (const value of [JSON.parse("9007199254740993"), 2 ** 63, 1e300]) {
      expect(() => assertCellValue(duration, value)).toThrow("Invalid cell");
    }
  });
});

describe("a list sent as such", () => {
  const marks = {
    fieldType: "multi_select" as const,
    config: {
      options: [
        { name: "one", color: "gray" as const },
        { name: "a,b", color: "gray" as const },
        { name: "semi;colon", color: "gray" as const },
      ],
    },
  };

  it("takes each item whole, an option holding a comma or a semicolon", () => {
    expect(coerceCellValue(marks, ["one", "a,b"])).toEqual(["one", "a,b"]);
    expect(coerceCellValue(marks, ["semi;colon", "ONE", "one"])).toEqual([
      "semi;colon",
      "one",
    ]);
    expect(coerceCellValue(marks, [" ", ""])).toBeNull();
  });

  it("refuses an item that is no option, or not a text, never splitting it", () => {
    // Written out, the same text is split: "a" and "b" are no options.
    expect(coerceCellValue(marks, "one, a,b")).toBeUndefined();
    expect(coerceCellValue(marks, ["a", "b"])).toBeUndefined();
    expect(coerceCellValue(marks, ["one", { name: "one" }])).toBeUndefined();
    expect(coerceCellValue(marks, ["one", true])).toBeUndefined();
  });
});

describe("what a JSON request sends as such", () => {
  const kinds = {
    text: { fieldType: "text" as const, config: {} },
    long: { fieldType: "long_text" as const, config: {} },
    json: { fieldType: "json" as const, config: {} },
    number: { fieldType: "number" as const, config: {} },
  };
  const refused = { refused: { code: "invalid_cell" } };

  it("writes a list of plain values out as a text", () => {
    expect(readCellValue(kinds.text, ["a", 2, true])).toEqual({
      value: "a, 2, true",
    });
    expect(readCellValue(kinds.text, [])).toEqual({ value: null });
  });

  it("refuses a list no text says, rather than keep what it is not", () => {
    for (const list of [[{ name: "x" }], ["a", null], [["a", "b"], "c"]]) {
      expect(readCellValue(kinds.text, list)).toEqual(refused);
      expect(readCellValue(kinds.long, list)).toEqual(refused);
    }
    expect(readCellValue(kinds.text, { name: "x" })).toEqual(refused);
  });

  it("takes an object or a list as a JSON field's document", () => {
    expect(
      readCellValue(kinds.json, { a: [1, null, { b: true }], c: "d" }),
    ).toEqual({ value: '{"a": [1, null, {"b": true}], "c": "d"}' });
    expect(readCellValue(kinds.json, [{ a: 1.5 }])).toEqual({
      value: '[{"a": 1.5}]',
    });
    expect(readCellValue(kinds.json, [])).toEqual({ value: "[]" });
  });

  it("refuses a number JSON has already changed, however deep it lies", () => {
    const sent = (body: string): unknown => JSON.parse(body);
    for (const body of [
      "[9007199254740993]",
      '[{"n": 9007199254740993}]',
      '{"a": {"b": [9007199254740993]}}',
      '{"a": 1e400}',
    ]) {
      expect(readCellValue(kinds.json, sent(body)), body).toEqual(refused);
    }
    // Sent as a text, the same document keeps every digit.
    expect(readCellValue(kinds.json, '{"n": 9007199254740993}')).toEqual({
      value: '{"n": 9007199254740993}',
    });
    for (const kind of [kinds.text, kinds.number]) {
      expect(readCellValue(kind, sent("1e400"))).toEqual(refused);
      expect(readCellValue(kind, sent("[1e400]"))).toEqual(refused);
    }
  });

  it("refuses what nests past any document, without following it down", () => {
    const deep = (levels: number): unknown =>
      JSON.parse("[".repeat(levels) + "]".repeat(levels));
    expect(readCellValue(kinds.json, deep(100))).toEqual({
      value: "[".repeat(100) + "]".repeat(100),
    });
    for (const levels of [101, 100_000]) {
      expect(readCellValue(kinds.json, deep(levels))).toEqual(refused);
      expect(readCellValue(kinds.text, deep(levels))).toEqual(refused);
    }
  });
});

const number = { fieldType: "number" as const, config: {} };
const text = { fieldType: "text" as const, config: {} };
const longText = { fieldType: "long_text" as const, config: {} };
const rating = { fieldType: "rating" as const, config: { ratingMax: 5 } };
const duration = { fieldType: "duration" as const, config: {} };
const day = { fieldType: "date" as const, config: {} };
const usDay = {
  fieldType: "date" as const,
  config: { date: { format: "us" as const } },
};
const euDay = {
  fieldType: "date" as const,
  config: { date: { format: "eu" as const } },
};
const instant = { fieldType: "datetime" as const, config: {} };
const usInstant = {
  fieldType: "datetime" as const,
  config: { date: { format: "us" as const } },
};
const parisInstant = {
  fieldType: "datetime" as const,
  config: { date: { timeZone: "Europe/Paris" } },
};
const newYorkInstant = {
  fieldType: "datetime" as const,
  config: { date: { timeZone: "America/New_York" } },
};

describe("a number is read by the decimal mark declared", () => {
  it.each([
    ["1,234", ".", "1234"],
    ["1,234", ",", "1.234"],
    ["1,234.50", ".", "1234.5"],
    ["1,234.50", ",", "1234.5"],
    ["1.234,5", ".", "1234.5"],
    ["1.234,5", ",", "1234.5"],
    ["12,5", ".", "12.5"],
    ["12,5", ",", "12.5"],
    ["1,234,567", ".", "1234567"],
    ["1,234,567", ",", "1234567"],
    ["-1,234", ".", "-1234"],
    ["1 234,5", ",", "1234.5"],
    ["1 234", ",", "1234"],
    ["1,234.50 €", ".", "1234.5"],
  ] as const)("reads %s with mark %s as %s", (written, decimalMark, value) => {
    expect(coerceCellValue(number, written, { decimalMark })).toBe(value);
  });

  it.each(["1,234", "-1,234", "999,999", "1,234 €"])(
    "refuses %s when nothing says what its comma is",
    (written) => {
      expect(coerceCellValue(number, written)).toBeUndefined();
    },
  );

  it.each([
    ["12,5", "12.5"],
    ["0,123", "0.123"],
    ["1234,567", "1234.567"],
    ["1,234.50", "1234.5"],
    ["1.234,5", "1234.5"],
    ["1,234,567", "1234567"],
    ["1 234,5", "1234.5"],
    ["1.5", "1.5"],
    ["1e3", "1000"],
    ["1,5e3", "1500"],
  ])("reads %s the one way it can be read", (written, value) => {
    expect(coerceCellValue(number, written)).toBe(value);
  });

  describe("where a comma is the decimal mark", () => {
    it.each(["1.234", "-1.234", "999.999", "12.345 €"])(
      "refuses %s, whose point could group thousands",
      (written) => {
        expect(readCellValue(number, written, { decimalMark: "," })).toEqual({
          refused: { code: "ambiguous_point" },
        });
      },
    );

    it.each([
      ["1.5", "1.5"],
      ["1.2345", "1.2345"],
      ["0.123", "0.123"],
      ["1234.567", "1234.567"],
      ["1.234,5", "1234.5"],
      ["1.234.567", "1234567"],
      ["1234", "1234"],
      ["1,234", "1.234"],
    ])("reads %s as %s", (written, value) => {
      expect(coerceCellValue(number, written, { decimalMark: "," })).toBe(
        value,
      );
    });

    it("keeps the canonical point with no language, or an English one", () => {
      expect(coerceCellValue(number, "1.234")).toBe("1.234");
      expect(coerceCellValue(number, "1.234", { decimalMark: "." })).toBe(
        "1.234",
      );
    });
  });

  it.each(["1,2,3", "12,", ",5", "1 2 3", "12 5", "1.234.567"])(
    "refuses %s, which says no number",
    (written) => {
      expect(coerceCellValue(number, written, { decimalMark: "." })).toBe(
        undefined,
      );
    },
  );
});

describe("an integer past what JSON keeps exact", () => {
  it("is refused as a JSON number, and kept as text", () => {
    expect(coerceCellValue(number, 9007199254740991)).toBe("9007199254740991");
    expect(coerceCellValue(number, "9007199254740993")).toBe(
      "9007199254740993",
    );
    // eslint-disable-next-line no-loss-of-precision
    expect(coerceCellValue(number, 9007199254740993)).toBeUndefined();
    // eslint-disable-next-line no-loss-of-precision
    expect(coerceCellValue(text, 9007199254740993)).toBeUndefined();
    // eslint-disable-next-line no-loss-of-precision
    expect(coerceCellValue(text, [9007199254740993])).toBeUndefined();
    expect(coerceCellValue(number, 0.1)).toBe("0.1");
  });

  it("is refused by the strict check, as a JSON number only", () => {
    expect(() => assertCellValue(number, 9007199254740991)).not.toThrow();
    expect(() => assertCellValue(number, "9007199254740993")).not.toThrow();
    // eslint-disable-next-line no-loss-of-precision
    expect(() => assertCellValue(number, 9007199254740993)).toThrow(
      "Invalid cell",
    );
    expect(() => assertCellValue(number, 1e300)).toThrow("Invalid cell");
    expect(() => assertCellValue(number, 1.5)).not.toThrow();
  });
});

describe("why a value was not taken", () => {
  const twoWays = { refused: { code: "ambiguous_number" } };

  it("says a number reads two ways, for each field that takes one", () => {
    for (const column of [number, duration, rating]) {
      expect(readCellValue(column, "1,234")).toEqual(twoWays);
      expect(readCellValue(column, "1.234", { decimalMark: "," })).toEqual({
        refused: { code: "ambiguous_point" },
      });
      // Said to a comma's reader alone, and of a number alone.
      expect(readCellValue(column, "abc", { decimalMark: "," })).toEqual({
        refused: { code: "invalid_cell" },
      });
      expect(readCellValue(column, "abc")).toEqual({
        refused: { code: "invalid_cell" },
      });
    }
  });

  it("says no number is ambiguous once its mark is declared", () => {
    expect(readCellValue(rating, "1,234", { decimalMark: "." })).toEqual({
      refused: { code: "invalid_cell" },
    });
  });

  it("says how long a text may be, past it and not at it", () => {
    expect(readCellValue(text, "a".repeat(4_001))).toEqual({
      refused: { code: "value_too_long", limit: 4_000 },
    });
    expect(readCellValue(longText, "a".repeat(20_001))).toEqual({
      refused: { code: "value_too_long", limit: 20_000 },
    });
    expect(readCellValue(longText, "a".repeat(20_000))).toHaveProperty("value");
  });
});

describe("what is too long or not whole is refused, never cut", () => {
  it("holds a text to its field's limit", () => {
    expect(coerceCellValue(text, "a".repeat(4_000))).toHaveLength(4_000);
    expect(coerceCellValue(text, "a".repeat(4_001))).toBeUndefined();
    expect(coerceCellValue(longText, "a".repeat(20_000))).toHaveLength(20_000);
    expect(coerceCellValue(longText, "a".repeat(20_001))).toBeUndefined();
  });

  it("takes a whole rating, and refuses the rest", () => {
    expect(coerceCellValue(rating, "3")).toBe(3);
    expect(coerceCellValue(rating, "★★★")).toBe(3);
    expect(coerceCellValue(rating, "2.5")).toBeUndefined();
    expect(coerceCellValue(rating, "3.7")).toBeUndefined();
    expect(coerceCellValue(rating, 2.5)).toBeUndefined();
    expect(coerceCellValue(rating, "★ good")).toBeUndefined();
  });
});

describe("a day is read as its field writes it", () => {
  it.each([
    ["2024-03-07", "2024-03-07"],
    ["17/03/2024", "2024-03-17"],
    ["17.3.2024", "2024-03-17"],
    ["03/17/2024", "2024-03-17"],
    ["04/04/2026", "2026-04-04"],
    ["March 7, 2024", "2024-03-07"],
    ["7 March 2024", "2024-03-07"],
    ["7 mars 2024", "2024-03-07"],
    ["1er février 2024", "2024-02-01"],
    ["2024/03/07", "2024-03-07"],
  ])("reads %s as %s", (written, value) => {
    expect(coerceCellValue(day, written)).toBe(value);
  });

  it("follows the order its field declares", () => {
    expect(coerceCellValue(usDay, "03/04/2026")).toBe("2026-03-04");
    expect(coerceCellValue(euDay, "03/04/2026")).toBe("2026-04-03");
    expect(coerceCellValue(usDay, "13/25/2026")).toBeUndefined();
    expect(coerceCellValue(usDay, "14/03/2026")).toBeUndefined();
    expect(coerceCellValue(euDay, "04/13/2026")).toBeUndefined();
    // The field's format wins over the reader's language.
    expect(
      coerceCellValue(usDay, "03/04/2026", { dayOrder: "day-first" }),
    ).toBe("2026-03-04");
  });

  it("takes the order of a language that fixes it", () => {
    expect(coerceCellValue(day, "03/04/2026", { dayOrder: "day-first" })).toBe(
      "2026-04-03",
    );
    expect(
      coerceCellValue(day, "04/13/2026", { dayOrder: "day-first" }),
    ).toBeUndefined();
  });

  it.each(["03/04/2026", "3.4.2026", "03-04-2026"])(
    "refuses %s, two days, with nothing to say which",
    (written) => {
      for (const field of [day, instant]) {
        expect(readCellValue(field, written)).toEqual({
          refused: { code: "ambiguous_date" },
        });
      }
    },
  );

  it("refuses a date and time whose day reads two ways", () => {
    expect(readCellValue(instant, "03/04/2026 14:30")).toEqual({
      refused: { code: "ambiguous_date" },
    });
    expect(coerceCellValue(instant, "13/04/2026 14:30")).toBe(
      "2026-04-13T14:30:00Z",
    );
  });

  it.each(["Room 5", "1", "12", "Lot 3", "March 7", "2026", "13/25/2026"])(
    "refuses %s",
    (written) => {
      expect(coerceCellValue(day, written)).toBeUndefined();
      expect(coerceCellValue(instant, written)).toBeUndefined();
    },
  );

  it("takes the years the control offers, and no day that does not exist", () => {
    for (const value of [
      "0001-01-01",
      "0050-06-15",
      "0099-12-31",
      "0004-02-29",
    ]) {
      expect(() => assertCellValue(day, value)).not.toThrow();
    }
    for (const value of [
      "0000-01-01",
      "0050-02-30",
      "0099-02-30",
      "0003-02-29",
    ]) {
      expect(() => assertCellValue(day, value)).toThrow("Invalid cell");
    }
  });
});

describe("an instant", () => {
  it("puts a day alone at midnight where its field is", () => {
    expect(coerceCellValue(parisInstant, "14/03/2026")).toBe(
      "2026-03-13T23:00:00Z",
    );
    expect(coerceCellValue(newYorkInstant, "14/03/2026")).toBe(
      "2026-03-14T04:00:00Z",
    );
    expect(coerceCellValue(instant, "14/03/2026")).toBe("2026-03-14T00:00:00Z");
    expect(
      coerceCellValue(instant, "14/03/2026", { timeZone: "Europe/Paris" }),
    ).toBe("2026-03-13T23:00:00Z");
  });

  it("prefers the field's zone to the reader's", () => {
    expect(
      coerceCellValue(parisInstant, "2026-07-01", {
        timeZone: "America/New_York",
      }),
    ).toBe("2026-06-30T22:00:00Z");
  });

  it("reads the month first where its field says so", () => {
    expect(coerceCellValue(usInstant, "03/04/2026")).toBe(
      "2026-03-04T00:00:00Z",
    );
  });

  it("reads a time without a zone where the field is, to the microsecond", () => {
    expect(coerceCellValue(parisInstant, "2026-07-01 14:30")).toBe(
      "2026-07-01T12:30:00Z",
    );
    expect(coerceCellValue(parisInstant, "13/07/2026 14:30:05.123456")).toBe(
      "2026-07-13T12:30:05.123456Z",
    );
    expect(coerceCellValue(usInstant, "3/7/2026 2:30 PM")).toBe(
      "2026-03-07T14:30:00Z",
    );
  });

  it("keeps an instant that says its zone", () => {
    expect(coerceCellValue(instant, "2026-07-01T14:30:00+02:00")).toBe(
      "2026-07-01T14:30:00+02:00",
    );
    expect(coerceCellValue(instant, "2026-07-01 14:30:00+02")).toBe(
      "2026-07-01T14:30:00+02:00",
    );
  });

  it("refuses a time the zone's clocks skip", () => {
    expect(coerceCellValue(parisInstant, "2026-03-29 02:30")).toBeUndefined();
  });

  it("stays within the years a field takes, once in UTC", () => {
    expect(() =>
      assertCellValue(instant, "9999-12-31T23:59:59Z"),
    ).not.toThrow();
    expect(() => assertCellValue(instant, "9999-12-31T23:59:59-12:00")).toThrow(
      "Invalid cell",
    );
    expect(() => assertCellValue(instant, "0001-01-01T00:00:00+14:00")).toThrow(
      "Invalid cell",
    );
  });

  it("keeps an offset of at most 15:59, and refuses one past it as written or read", () => {
    expect(() =>
      assertCellValue(instant, "2026-12-06T00:00:00-15:59"),
    ).not.toThrow();
    expect(() => assertCellValue(instant, "2026-12-06T00:00:00+16:00")).toThrow(
      "Invalid cell",
    );
    expect(() => assertCellValue(instant, "2026-12-06T00:00:00-23:59")).toThrow(
      "Invalid cell",
    );
    expect(coerceCellValue(instant, "2026-12-06 00:00:00+15")).toBe(
      "2026-12-06T00:00:00+15:00",
    );
    expect(coerceCellValue(instant, "2026-12-06 00:00:00+16")).toBeUndefined();
    expect(
      coerceCellValue(instant, "2026-12-06 00:00:00+1600"),
    ).toBeUndefined();
  });
});

describe("a duration", () => {
  it.each(["1d 1:01", "1j 1:01", "1T 1:01"])("reads %s", (written) => {
    expect(coerceCellValue(duration, written)).toBe(90_060);
  });

  it.each([
    ["0:00:07", 7],
    ["12:34:56", 45_296],
    ["0:01:02.25", 62.25],
    ["1d 1:01:07.5", 90_067.5],
    ["  2d   0:30 ", 174_600],
    ["90.5", 90.5],
  ])("reads %s to its last second, and the part of one", (written, seconds) => {
    expect(coerceCellValue(duration, written)).toBe(seconds);
  });

  it.each([
    "1:60",
    "1:01:60",
    "1:1",
    "1:01:5",
    "1:01 h",
    "1:01:02.",
    "1:01:ab",
  ])("refuses %s, which is no time", (written) => {
    expect(coerceCellValue(duration, written)).toBeUndefined();
  });

  it("refuses an unknown unit", () => {
    expect(coerceCellValue(duration, "1x 1:01")).toBeUndefined();
  });
});

describe("a text nothing can keep", () => {
  const types = [
    "text",
    "long_text",
    "email",
    "url",
    "phone",
    "number",
    "date",
    "json",
  ] as const;

  it("refuses a NUL in any field, never removing it", () => {
    for (const fieldType of types) {
      expect(readCellValue({ fieldType, config: {} }, "a\0b")).toEqual({
        refused: { code: "invalid_cell" },
      });
    }
    expect(readCellValue(select, "Open\0")).toEqual({
      refused: { code: "invalid_cell" },
    });
  });

  it("refuses half of a surrogate pair", () => {
    expect(readCellValue({ fieldType: "text", config: {} }, "a\ud83d")).toEqual(
      { refused: { code: "invalid_cell" } },
    );
  });

  it("refuses a JSON document that spells a NUL, and keeps a backslash before u0000", () => {
    const json = { fieldType: "json" as const, config: {} };
    expect(readCellValue(json, '{"a":"x\\u0000"}')).toEqual({
      refused: { code: "invalid_cell" },
    });
    expect(readCellValue(json, '{"a\\u0000":1}')).toEqual({
      refused: { code: "invalid_cell" },
    });
    expect(readCellValue(json, '{"a":"x\\\\u0000"}')).toEqual({
      value: '{"a": "x\\\\u0000"}',
    });
  });

  it("keeps every other character", () => {
    expect(
      readCellValue({ fieldType: "text", config: {} }, "é 🌍 \u0001"),
    ).toEqual({ value: "é 🌍 \u0001" });
  });
});

describe("an instant's decimals follow its column", () => {
  const plain = { fieldType: "datetime" as const, config: {} };
  const seven = { ...plain, instantDigits: 7 };

  it("takes seven decimals where the column keeps them", () => {
    expect(() => {
      assertCellValue(seven, "2026-01-02T03:04:05.1234567+00:00");
    }).not.toThrow();
    expect(coerceCellValue(seven, "2026-01-02T03:04:05.1234567+00:00")).toBe(
      "2026-01-02T03:04:05.1234567+00:00",
    );
  });

  it("refuses them where it does not, and eight everywhere", () => {
    expect(() => {
      assertCellValue(plain, "2026-01-02T03:04:05.1234567+00:00");
    }).toThrow();
    expect(
      coerceCellValue(plain, "2026-01-02T03:04:05.1234567+00:00"),
    ).toBeUndefined();
    expect(() => {
      assertCellValue(seven, "2026-01-02T03:04:05.12345678+00:00");
    }).toThrow();
  });
});
