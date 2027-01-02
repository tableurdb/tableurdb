import { describe, expect, it } from "vitest";
import {
  checkFormula,
  formatFormula,
  formulaExprSchema,
  formulaField,
  formulaFunction,
  formulaReading,
  formulaReferences,
  formulaTokens,
  parseFormula,
  readsLastChange,
  type FormulaExpr,
} from "./formula";

const refs = [
  { name: "price", label: "Prix TTC" },
  { name: "qty", label: "Quantité" },
  { name: "done", label: "done" },
];

describe("parseFormula", () => {
  it("parses references, precedence, functions, and aliases", () => {
    expect(parseFormula("{Prix TTC} * {Quantité} + 1", refs)).toEqual({
      op: "add",
      left: {
        op: "mul",
        left: { op: "col", name: "price" },
        right: { op: "col", name: "qty" },
      },
      right: { op: "num", value: 1 },
    });
    expect(parseFormula('IF(done, "ok", "")', refs)).toEqual({
      op: "if",
      cond: { op: "col", name: "done" },
      then: { op: "str", value: "ok" },
      else: { op: "str", value: "" },
    });
    expect(parseFormula("concatenate({qty} & 'x')", refs)).toMatchObject({
      op: "call",
      fn: "concat",
    });
    expect(parseFormula("-{qty} >= 2", refs)).toMatchObject({
      op: "gte",
      left: { op: "neg" },
    });
    expect(parseFormula("today()", refs)).toEqual({
      op: "call",
      fn: "today",
      args: [],
    });
    // TRUE() is a function; a bare TRUE stays a literal.
    expect(parseFormula("TRUE()", refs)).toEqual({
      op: "call",
      fn: "true",
      args: [],
    });
    expect(parseFormula("false", refs)).toEqual({ op: "bool", value: false });
    expect(parseFormula("SUBSTR({qty}, 2)", refs)).toMatchObject({
      fn: "mid",
      args: [{ op: "col" }, { op: "num", value: 2 }],
    });
    expect(parseFormula("isNotBlank({qty})", refs)).toMatchObject({
      fn: "is_not_blank",
    });
    expect(parseFormula("TextBefore({qty}, '-')", refs)).toMatchObject({
      fn: "text_before",
    });
    expect(parseFormula("SPLIT({qty}, ',')", refs)).toMatchObject({
      fn: "text_split",
    });
    expect(
      parseFormula("ArraySlice(SPLIT({qty}, ','), 2)", refs),
    ).toMatchObject({ fn: "array_slice" });
    expect(parseFormula("to_now({qty}, 'hours')", refs)).toMatchObject({
      fn: "tonow",
    });
    // A backslash before a letter stays: patterns read as written.
    expect(
      parseFormula('REGEX_MATCH({qty}, "\\d+\\.\\\\")', refs),
    ).toMatchObject({
      fn: "regex_match",
      args: [{ op: "col" }, { op: "str", value: "\\d+\\.\\" }],
    });
    const quoted = parseFormula('"a\\"b\\\\c\\nd"', refs);
    expect(quoted).toEqual({ op: "str", value: 'a"b\\c\nd' });
    expect(parseFormula(formatFormula(quoted, refs), refs)).toEqual(quoted);
  });

  it("rejects unknown fields, functions, arity, and dangling input", () => {
    expect(() => parseFormula("{Missing} + 1", refs)).toThrow(/Unknown field/);
    expect(() => parseFormula("EVAL(1)", refs)).toThrow(/Unknown function/);
    expect(() => parseFormula("ROUND()", refs)).toThrow(/Invalid arguments/);
    expect(() => parseFormula("1 +", refs)).toThrow();
    expect(() => parseFormula("(1", refs)).toThrow(/parenthesis/);
    expect(() => parseFormula("'open", refs)).toThrow(/Unterminated/);
    expect(() => parseFormula("", refs)).toThrow(/Invalid formula/);
  });
});

describe("formulaReading", () => {
  const fields = [
    { name: "price", label: "Price" },
    { name: "tax", label: "Tax" },
    { name: "gone", label: "Gone" },
  ];
  const reading = (source: string) =>
    formatFormula(
      formulaReading(parseFormula(source, fields), "price", "gone"),
      fields,
    );

  it("reads another field wherever it read the first, however deep", () => {
    expect(
      reading('IF({Price} > 1, ROUND(-{Price} * {Tax}, 2), {Price} & "Price")'),
    ).toBe('IF({Gone} > 1, ROUND(-{Gone} * {Tax}, 2), {Gone} & "Price")');
    expect(reading("IF({Tax} > 1, {Tax}, {Price})")).toBe(
      "IF({Tax} > 1, {Tax}, {Gone})",
    );
  });

  it("leaves a formula that does not read it as it is", () => {
    const expr = parseFormula('{Tax} & "price"', fields);
    expect(formulaReading(expr, "price", "gone")).toEqual(expr);
  });
});

describe("formatFormula", () => {
  it("round-trips through labels and keeps grouping", () => {
    const source = "({Prix TTC} + 1) * 2";
    const expr = parseFormula(source, refs);
    expect(formatFormula(expr, refs)).toBe("({Prix TTC} + 1) * 2");
    expect(parseFormula(formatFormula(expr, refs), refs)).toEqual(expr);
    expect(formulaReferences(expr)).toEqual(["price"]);
  });

  it("says whether the time of the last change is read, however deep", () => {
    const reads = (text: string) => readsLastChange(parseFormula(text, refs));
    expect(reads("LAST_MODIFIED_TIME()")).toBe(true);
    expect(
      reads('IF(done, DATETIME_DIFF(NOW(), LAST_MODIFIED_TIME(), "days"), 0)'),
    ).toBe(true);
    expect(reads("{Prix TTC} * 2")).toBe(false);
    expect(reads("YEAR(NOW())")).toBe(false);
  });

  it("writes a field by its name when another has its label, whatever their order", () => {
    const twins = [
      { name: "amount", label: "Amount" },
      { name: "amount_2", label: "Amount" },
      { name: "tax", label: "Tax {VAT}" },
    ];
    const expr = {
      op: "sub",
      left: { op: "col", name: "amount_2" },
      right: { op: "col", name: "amount" },
    } as const;
    for (const fields of [twins, [...twins].reverse()]) {
      const text = formatFormula(expr, fields);
      expect(text).toBe("{amount_2} - {amount}");
      expect(parseFormula(text, fields)).toEqual(expr);
    }
    // One of them has the label for a name too, as a client's links had.
    const lists = [
      { name: "orders_2", label: "orders" },
      { name: "orders", label: "orders" },
    ];
    for (const fields of [lists, [...lists].reverse()]) {
      for (const { name } of lists) {
        expect(parseFormula(formulaField(name, fields), fields)).toEqual({
          op: "col",
          name,
        });
      }
    }
    expect(formulaField("tax", twins)).toBe("{Tax {VAT\\}}");
    expect(formulaField("gone", twins)).toBe("{gone}");
  });
});

describe("the size of a formula", () => {
  /** Ten CONCATs of thirty texts of `length` characters, in one. */
  const concats = (item: string) =>
    `CONCAT(${Array.from({ length: 10 }, () => `CONCAT(${Array.from({ length: 30 }, () => item).join(",")})`).join(",")})`;

  it("takes back the text it writes, the spaces it adds included", () => {
    const written = concats('"aaaaaaaaaa"');
    expect(written.length).toBeLessThanOrEqual(4000);
    const expr = parseFormula(written, refs);
    const formatted = formatFormula(expr, refs);
    expect(formatted.length).toBeGreaterThan(4000);
    expect(parseFormula(formatted, refs)).toEqual(expr);
  });

  it("takes it back once its fields have longer names", () => {
    const expr = parseFormula(concats("{Prix TTC}"), refs);
    // A backslash is written twice: the longest a name of 100 is written.
    const renamed = refs.map((ref, at) => ({
      ...ref,
      label: `${"\\".repeat(99)}${String(at)}`,
    }));
    const formatted = formatFormula(expr, renamed);
    expect(formatted.length).toBeGreaterThan(60_000);
    expect(parseFormula(formatted, renamed)).toEqual(expr);
  });

  it("takes back the longest text a formula writes: 500 parts, names of 128 characters escaped", () => {
    const fields = Array.from({ length: 480 }, (_, at) => ({
      name: `f${String(at)}`,
      label: `${"\\".repeat(124)}${String(at).padStart(4, "0")}`,
    }));
    const expr: FormulaExpr = {
      op: "call",
      fn: "concat",
      args: Array.from({ length: 16 }, (_, group) => ({
        op: "call" as const,
        fn: "concat",
        args: Array.from({ length: 30 }, (_, at) => ({
          op: "col" as const,
          name: `f${String(group * 30 + at)}`,
        })),
      })),
    };
    const formatted = formatFormula(expr, fields);
    expect(formatted.length).toBeGreaterThan(120_000);
    expect(parseFormula(formatted, fields)).toEqual(expr);
  });

  it("counts a formula's own parts, up to 4,000 characters", () => {
    // CONCAT( and four texts in quotes, each after its comma or before ).
    const text = (last: number) =>
      `CONCAT(${[1000, 1000, 1000, last].map((length) => `"${"x".repeat(length)}"`).join(", ")})`;
    expect(parseFormula(text(981), refs)).toMatchObject({ fn: "concat" });
    expect(checkFormula(text(982), refs)?.code).toBe("invalid_formula");
    // Spaces and a field's name are not counted; the text still has an end.
    expect(
      parseFormula(`${" ".repeat(5000)}{Prix TTC}${" ".repeat(5000)}`, refs),
    ).toEqual({ op: "col", name: "price" });
    expect(checkFormula(`1${" ".repeat(300_000)}+ 1`, refs)?.code).toBe(
      "invalid_formula",
    );
  });
});

describe("formulaExprSchema", () => {
  it("accepts stored ASTs and rejects a wrong arity", () => {
    expect(
      formulaExprSchema.safeParse({
        op: "call",
        fn: "abs",
        args: [{ op: "num", value: 1 }],
      }).success,
    ).toBe(true);
    expect(
      formulaExprSchema.safeParse({ op: "call", fn: "abs", args: [] }).success,
    ).toBe(false);
    expect(
      formulaExprSchema.safeParse({ op: "col", name: "Bad Name" }).success,
    ).toBe(false);
  });

  /** What a stored AST is refused for, or "ok". */
  const refusal = (expr: unknown): string => {
    const parsed = formulaExprSchema.safeParse(expr);
    return parsed.success
      ? "ok"
      : parsed.error.issues.map((issue) => issue.message).join("; ");
  };
  const one: FormulaExpr = { op: "num", value: 1 };
  /** `count` nodes, the shallowest tree they make. */
  const tree = (count: number): FormulaExpr => {
    if (count === 1) return one;
    if (count === 2) return { op: "neg", arg: one };
    const left = Math.floor((count - 1) / 2);
    return { op: "add", left: tree(left), right: tree(count - 1 - left) };
  };
  /** A number under `levels` signs: the leaf is that deep. */
  const chain = (levels: number): FormulaExpr =>
    levels === 0 ? one : { op: "neg", arg: chain(levels - 1) };

  it("checks the arity of a call wherever it sits", () => {
    const inside = (args: FormulaExpr[]): FormulaExpr => ({
      op: "if",
      cond: { op: "bool", value: true },
      then: one,
      else: { op: "add", left: one, right: { op: "call", fn: "abs", args } },
    });
    expect(refusal(inside([one]))).toBe("ok");
    expect(refusal(inside([]))).toBe("Invalid arguments: abs");
    expect(refusal(inside([one, one]))).toBe("Invalid arguments: abs");
  });

  it("counts every node and every level, the deepest included", () => {
    expect(refusal(tree(500))).toBe("ok");
    expect(refusal(tree(501))).toBe("Formula too large");
    expect(refusal(chain(40))).toBe("ok");
    expect(refusal(chain(41))).toBe("Formula too large");
  });
});

describe("formula editing", () => {
  const refs = [{ name: "prix", label: "Prix" }];

  it("tokenizes with positions, and marks what it cannot read", () => {
    expect(formulaTokens('round({Prix} * 2, 1) & "€"')).toEqual([
      { kind: "function", from: 0, to: 5 },
      { kind: "punctuation", from: 5, to: 6 },
      { kind: "field", from: 6, to: 12 },
      { kind: "operator", from: 13, to: 14 },
      { kind: "number", from: 15, to: 16 },
      { kind: "punctuation", from: 16, to: 17 },
      { kind: "number", from: 18, to: 19 },
      { kind: "punctuation", from: 19, to: 20 },
      { kind: "operator", from: 21, to: 22 },
      { kind: "string", from: 23, to: 26 },
    ]);
    expect(formulaTokens('1 + "open').at(-1)).toEqual({
      kind: "invalid",
      from: 4,
      to: 9,
    });
  });

  it("places each problem on the text it is about", () => {
    expect(checkFormula("{Prix} * 2", refs)).toBeNull();
    expect(checkFormula("= {Prix} + {Taxe}", refs)).toEqual({
      code: "unknown_field",
      detail: "Taxe",
      from: 11,
      to: 17,
    });
    expect(checkFormula("roud({Prix})", refs)).toMatchObject({
      code: "unknown_function",
      from: 0,
      to: 4,
    });
    expect(checkFormula("round()", refs)).toMatchObject({
      code: "invalid_arguments",
      detail: "round",
      from: 0,
      to: 5,
    });
    expect(checkFormula("({Prix} + 1", refs)).toMatchObject({
      code: "missing_closing_parenthesis",
      from: 11,
      to: 11,
    });
    expect(checkFormula("1 # 2", refs)).toMatchObject({
      code: "unexpected_character",
      detail: "#",
      from: 2,
      to: 3,
    });
  });
});

describe("a number written in a formula", () => {
  const literal = (source: string) => parseFormula(source, []);

  it("keeps the digits a float would round", () => {
    expect(literal("9007199254740993")).toEqual({
      op: "num",
      value: 9007199254740992,
      exact: "9007199254740993",
    });
    expect(literal("-9007199254740993")).toEqual({
      op: "num",
      value: -9007199254740992,
      exact: "-9007199254740993",
    });
    expect(literal("99999999999999.99")).toMatchObject({
      exact: "99999999999999.99",
    });
    expect(formatFormula(literal("9007199254740993"), [])).toBe(
      "9007199254740993",
    );
  });

  it("adds nothing to a number a float holds", () => {
    expect(literal("12.5")).toEqual({ op: "num", value: 12.5 });
  });

  it("still reads a formula saved without the digits", () => {
    expect(
      formulaExprSchema.safeParse({ op: "num", value: 9007199254740992 })
        .success,
    ).toBe(true);
    expect(
      formulaExprSchema.safeParse({ op: "num", value: 1, exact: "abc" })
        .success,
    ).toBe(false);
  });

  it("refuses a number no float holds", () => {
    expect(() => literal("1e999")).toThrow();
  });
});

describe("what the formula language reads", () => {
  it("reads each other name of a function as the function, in any case", () => {
    for (const [alias, fn] of [
      ["CONCATENATE", "concat"],
      ["Ceiling", "ceil"],
      ["avg", "average"],
      ["ISBLANK", "is_blank"],
      ["isnotblank", "is_not_blank"],
      ["IsError", "is_error"],
      ["substr", "mid"],
      ["TEXTBEFORE", "text_before"],
      ["textafter", "text_after"],
      ["split", "text_split"],
      ["REGEXP_MATCH", "regex_match"],
      ["regexp_extract", "regex_extract"],
      ["regexp_replace", "regex_replace"],
      ["TextSplit", "text_split"],
      ["arraysort", "array_sort"],
      ["ArraySlice", "array_slice"],
      ["ARRAYJOIN", "array_join"],
      ["arrayunique", "array_unique"],
      ["arraycompact", "array_compact"],
      ["arrayflatten", "array_flatten"],
      ["REGEXMATCH", "regex_match"],
      ["regexextract", "regex_extract"],
      ["regexreplace", "regex_replace"],
      ["TRUNC", "rounddown"],
      ["LENGTH", "len"],
      ["datetime_add", "date_add"],
      ["DateAdd", "date_add"],
      ["DATEDIFF", "datetime_diff"],
      ["from_now", "fromnow"],
      ["to_now", "tonow"],
      ["encode_url", "encode_url_component"],
      ["ENCODEURL", "encode_url_component"],
    ] as const) {
      expect(formulaFunction(alias), alias).toBe(fn);
    }
    expect(formulaFunction("ROUND")).toBe("round");
    for (const raw of ["constructor", "toString", "hasOwnProperty", "eval"]) {
      expect(formulaFunction(raw), raw).toBeUndefined();
    }
  });

  it("reads && and || as AND and OR, && first", () => {
    expect(parseFormula("{Quantité} > 1 && done || false", refs)).toEqual({
      op: "call",
      fn: "or",
      args: [
        {
          op: "call",
          fn: "and",
          args: [
            {
              op: "gt",
              left: { op: "col", name: "qty" },
              right: { op: "num", value: 1 },
            },
            { op: "col", name: "done" },
          ],
        },
        { op: "bool", value: false },
      ],
    });
    expect(parseFormula("done || done && false", refs)).toMatchObject({
      fn: "or",
      args: [{ op: "col" }, { fn: "and" }],
    });
  });

  it("takes a semicolon between arguments, and == and <> for = and !=", () => {
    expect(parseFormula("ROUND({Quantité}; 2)", refs)).toEqual(
      parseFormula("ROUND({Quantité}, 2)", refs),
    );
    expect(parseFormula("1 == 2", refs)).toMatchObject({ op: "eq" });
    expect(parseFormula("1 <> 2", refs)).toMatchObject({ op: "neq" });
  });

  it("reads the signs and quotes a word processor writes, and writes them back plainly", () => {
    for (const [pasted, plain] of [
      ["{Quantité} × 2 ÷ 3", "{Quantité} * 2 / 3"],
      ["{Quantité} − 1 – 2", "{Quantité} - 1 - 2"],
      ["−{Quantité}", "-{Quantité}"],
      ["{Quantité} ≠ 2", "{Quantité} != 2"],
      ["{Quantité} ≤ 2", "{Quantité} <= 2"],
      ["{Quantité} ≥ 2", "{Quantité} >= 2"],
      ["IF(done, “yes”, ‘no’)", 'IF(done, "yes", "no")'],
      ["„ja“ & ‚nein‘ & ”si”", '"ja" & "nein" & "si"'],
      ['“it\'s "ok"”', '"it\'s \\"ok\\""'],
    ] as const) {
      const read = parseFormula(pasted, refs);
      expect(read, pasted).toEqual(parseFormula(plain, refs));
      expect(formatFormula(read, refs), pasted).not.toMatch(/[“”„‘’‚×÷−–≠≤≥]/);
    }
    // Inside a text they are the text's own.
    expect(parseFormula('"3 × “2” ≤ 7"', refs)).toEqual({
      op: "str",
      value: "3 × “2” ≤ 7",
    });
    expect(checkFormula("1 & “open", refs)).toMatchObject({
      code: "unterminated_string",
      from: 4,
      to: 9,
    });
  });

  it("reads a quote written twice in a text as one of its own", () => {
    for (const [source, value] of [
      ['"12"" pipe"', '12" pipe'],
      ['""""', '"'],
      ['""', ""],
      ["'it''s'", "it's"],
      ["\"it''s\"", "it''s"],
    ] as const) {
      expect(parseFormula(source, refs), source).toEqual({ op: "str", value });
    }
    expect(parseFormula('CONCAT("", "a")', refs)).toMatchObject({
      args: [{ value: "" }, { value: "a" }],
    });
    expect(checkFormula('"a""', refs)).toMatchObject({
      code: "unterminated_string",
    });
  });

  it("reads a tab and either quote escaped in a text", () => {
    expect(parseFormula('"a\\tb"', refs)).toEqual({ op: "str", value: "a\tb" });
    expect(parseFormula("'it\\'s'", refs)).toEqual({
      op: "str",
      value: "it's",
    });
    expect(parseFormula('"\\q"', refs)).toEqual({ op: "str", value: "\\q" });
  });

  it("takes a text of 1,000 characters, and refuses a longer one where it stands", () => {
    expect(parseFormula(`"${"x".repeat(1000)}"`, refs)).toMatchObject({
      op: "str",
    });
    expect(checkFormula(`1 & "${"x".repeat(1001)}"`, refs)).toMatchObject({
      code: "invalid_formula",
      from: 4,
      to: 1007,
    });
  });

  it("reads a field between braces without the spaces around its label", () => {
    expect(parseFormula("{  Prix TTC }", refs)).toEqual({
      op: "col",
      name: "price",
    });
  });

  it("reads a number however it is written, and refuses one no float holds where it stands", () => {
    for (const [text, value] of [
      [".5", 0.5],
      [".55", 0.55],
      ["1e3", 1000],
      ["1E+3", 1000],
      ["25e-1", 2.5],
      ["+2", 2],
    ] as const) {
      expect(parseFormula(text, refs), text).toStrictEqual({
        op: "num",
        value,
      });
    }
    expect(checkFormula(".e5", refs)).toMatchObject({
      code: "invalid_number",
      from: 0,
      to: 1,
    });
    expect(checkFormula("2 * 1e999", refs)).toMatchObject({
      code: "invalid_number",
      from: 4,
      to: 9,
    });
    // Negated twice, a number keeps the digits a float would round.
    expect(parseFormula("- -12345678901234567891", refs)).toStrictEqual({
      op: "num",
      value: 12_345_678_901_234_567_000,
      exact: "12345678901234567891",
    });
  });

  it("reads a plus before a value as nothing", () => {
    expect(parseFormula("1 - +{Quantité}", refs)).toEqual({
      op: "sub",
      left: { op: "num", value: 1 },
      right: { op: "col", name: "qty" },
    });
  });

  it("finds a field by its label as written, then whatever its case, then by its name", () => {
    const fields = [
      { name: "a", label: "TOTAL" },
      { name: "b", label: "total" },
      { name: "price", label: "Cost" },
      { name: "cost", label: "Price" },
    ];
    expect(parseFormula("{total}", fields)).toEqual({ op: "col", name: "b" });
    expect(parseFormula("{Total}", fields)).toEqual({ op: "col", name: "a" });
    // A label, whatever its case, before a name.
    expect(parseFormula("{price}", fields)).toEqual({
      op: "col",
      name: "cost",
    });
    expect(parseFormula("{a}", fields)).toEqual({ op: "col", name: "a" });
  });

  it("nests 40 levels deep and no deeper, each level left once closed", () => {
    const parens = (n: number) => `${"(".repeat(n)}1${")".repeat(n)}`;
    const minus = (n: number) => `${"-".repeat(n)}1`;
    const calls = (n: number) => `${"ABS(".repeat(n)}1${")".repeat(n)}`;
    expect(checkFormula(parens(40), refs)).toBeNull();
    expect(checkFormula(minus(40), refs)).toBeNull();
    for (const nested of [parens, minus, calls]) {
      expect(checkFormula(nested(39), refs), nested(2)).toBeNull();
      // Refused as it is read, before so deep a formula could exhaust the
      // stack: the stored formula's own check comes after.
      expect(checkFormula(nested(50_000), refs)?.code, nested(2)).toBe(
        "formula_too_large",
      );
      expect(checkFormula(nested(41), refs)?.code, nested(2)).toBe(
        "formula_too_large",
      );
      // Twenty levels, closed, then twenty more: forty-one if one stayed.
      expect(
        checkFormula(`CONCAT(${nested(20)}, ${nested(20)})`, refs),
        nested(2),
      ).toBeNull();
    }
  });

  it("closes a function's arguments, and takes no more of them than it has", () => {
    expect(checkFormula("ABS(", refs)).toMatchObject({
      code: "unexpected_end_of_formula",
      from: 4,
      to: 4,
    });
    expect(checkFormula("ROUND({Prix TTC}, 2", refs)).toMatchObject({
      code: "missing_closing_parenthesis",
      from: 19,
      to: 19,
    });
    expect(checkFormula("ROUND({Prix TTC}, 2, 3)", refs)).toMatchObject({
      code: "invalid_arguments",
      detail: "round",
      from: 0,
      to: 5,
    });
  });

  it("reads an IF of two arguments as blank otherwise", () => {
    expect(parseFormula("IF(done, 1)", refs)).toEqual({
      op: "if",
      cond: { op: "col", name: "done" },
      then: { op: "num", value: 1 },
      else: { op: "call", fn: "blank", args: [] },
    });
  });

  it("names what stands where nothing reads it, as it is written", () => {
    for (const [source, detail, from] of [
      ["{Quantité} {Prix TTC}", "{Prix TTC}", 11],
      ["SUM({Quantité} {Prix TTC})", "{Prix TTC}", 15],
      ["(1 2)", "2", 3],
      ["1, 2", ",", 1],
      ["(1))", ")", 3],
      ["= 1 + * 2", "*", 6],
      [`1 "${"x".repeat(60)}"`, `"${"x".repeat(39)}`, 2],
    ] as const) {
      expect(checkFormula(source, refs), source).toMatchObject({
        code: "invalid_formula",
        detail,
        from,
      });
    }
    // Nothing stands there at the end: the parenthesis is what is missing.
    expect(checkFormula("SUM({Quantité}", refs)).toEqual({
      code: "missing_closing_parenthesis",
      from: 14,
      to: 14,
    });
  });

  it("refuses what follows a whole formula, where it starts", () => {
    expect(checkFormula("1 2", refs)).toMatchObject({
      code: "invalid_formula",
      from: 2,
      to: 3,
    });
    expect(checkFormula("(1) )", refs)).toMatchObject({
      code: "invalid_formula",
      from: 4,
      to: 5,
    });
  });

  it("takes 500 parts, and refuses one more", () => {
    // CONCAT of 16 CONCATs of 30 numbers, and one of `last`.
    const parts = (last: number) =>
      `CONCAT(${[...Array.from({ length: 16 }, () => 30), last]
        .map(
          (count) =>
            `CONCAT(${Array.from({ length: count }, () => "1").join(",")})`,
        )
        .join(",")})`;
    expect(checkFormula(parts(2), refs)).toBeNull();
    expect(checkFormula(parts(3), refs)?.code).toBe("formula_too_large");
  });

  it("takes a formula's text up to 256,000 characters, spaces included", () => {
    const spaced = (spaces: number) => `1${" ".repeat(spaces)}+ 1`;
    expect(spaced(255_996)).toHaveLength(256_000);
    expect(checkFormula(spaced(255_996), refs)).toBeNull();
    expect(checkFormula(spaced(255_997), refs)?.code).toBe("invalid_formula");
  });

  it("places a problem past the spaces and the = before a formula, whatever follows it", () => {
    expect(checkFormula("  = 1 # 2 ", refs)).toMatchObject({
      code: "unexpected_character",
      from: 6,
      to: 7,
    });
    expect(checkFormula("   {Taxe}  ", refs)).toMatchObject({
      code: "unknown_field",
      from: 3,
      to: 9,
    });
  });

  it("counts a formula's size as it is written back, without the spaces it adds", () => {
    /** `formula` in a CONCAT, filled with texts up to `total`. */
    const filled = (formula: string, total: number) => {
      const size = formatFormula(parseFormula(formula, refs), refs).replaceAll(
        " ",
        "",
      ).length;
      // CONCAT( and the formula's comma or ), then each text and its own.
      let left = total - size - 8;
      const texts: string[] = [];
      while (left > 0) {
        const length = Math.min(1000, left - 3);
        if (length < 1) throw new Error(`cannot fill ${formula}`);
        texts.push(`"${"x".repeat(length)}"`);
        left -= length + 3;
      }
      return `CONCAT(${[formula, ...texts].join(",")})`;
    };
    for (const formula of [
      "TRUE & FALSE",
      "-ABS(1)",
      "-(1 + 2)",
      "IF(TRUE, 1, 22)",
      "TODAY()",
      "(1 + 2) * 3",
      "1 - (2 - 3)",
      "1 - 2 - 3",
      "1 & (2 = 3)",
      "ROUND(1.5, 2)",
    ]) {
      expect(checkFormula(filled(formula, 4000), refs), formula).toBeNull();
      expect(checkFormula(filled(formula, 4001), refs)?.code, formula).toBe(
        "invalid_formula",
      );
    }
  });
});

describe("a formula written back", () => {
  it("writes a field gone from the table by its name, a function in capitals, and brackets only where they are needed", () => {
    expect(formatFormula({ op: "col", name: "gone" }, refs)).toBe("{gone}");
    expect(formatFormula(parseFormula("round(1) - 2 - 3", refs), refs)).toBe(
      "ROUND(1) - 2 - 3",
    );
    expect(formatFormula(parseFormula("1 - (2 - 3)", refs), refs)).toBe(
      "1 - (2 - 3)",
    );
  });

  it("marks a name that calls nothing as a name, and what it cannot read to the end", () => {
    expect(formulaTokens("total")).toEqual([{ kind: "name", from: 0, to: 5 }]);
    expect(formulaTokens('1 + "open')).toEqual([
      { kind: "number", from: 0, to: 1 },
      { kind: "operator", from: 2, to: 3 },
      { kind: "invalid", from: 4, to: 9 },
    ]);
  });

  it("takes a stored IF, and a field's name only as a name is written", () => {
    expect(
      formulaExprSchema.safeParse({
        op: "if",
        cond: { op: "bool", value: true },
        then: { op: "num", value: 1 },
        else: { op: "num", value: 2 },
      }).success,
    ).toBe(true);
    for (const name of ["price", "_p2"]) {
      expect(formulaExprSchema.safeParse({ op: "col", name }).success).toBe(
        true,
      );
    }
    for (const name of ["Price", "a-b", "2a", "price x", "a".repeat(64)]) {
      expect(
        formulaExprSchema.safeParse({ op: "col", name }).success,
        name,
      ).toBe(false);
    }
  });
});
