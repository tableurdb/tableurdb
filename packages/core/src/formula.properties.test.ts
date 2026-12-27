import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { ERROR_CODES } from "./errors";
import type { FieldType } from "./field-types";
import {
  checkFormula,
  formatFormula,
  FORMULA_FN_SPECS,
  FORMULA_FNS,
  formulaExprSchema,
  type FormulaExpr,
  type FormulaRef,
  parseFormula,
} from "./formula";
import { numberToDecimal, toDecimalString } from "./decimal";
import type { EngineColumn, EngineTable } from "./query/engine";
import { buildReadRows } from "./query/read";
import { PROPERTY_TIMEOUT, propertyRuns } from "./property.test-helpers";

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT });

/** The fields a formula reads here, of every type a cell holds. */
const FIELDS: ReadonlyArray<readonly [string, FieldType]> = [
  ["title", "text"],
  ["notes", "long_text"],
  ["amount", "number"],
  ["due", "date"],
  ["at", "datetime"],
  ["done", "boolean"],
  ["stage", "single_select"],
  ["tags", "multi_select"],
  ["stars", "rating"],
  ["spent", "duration"],
  ["doc", "json"],
  ["owner", "user"],
  ["files", "attachment"],
  ["mail", "email"],
];

/** Labels as a table keeps them: trimmed, no brace, unique in any case. */
const refs: fc.Arbitrary<FormulaRef[]> = fc
  .uniqueArray(
    fc
      .string({
        unit: fc.oneof(
          fc.constantFrom(
            " ",
            "\\",
            '"',
            "'",
            "(",
            ")",
            ",",
            "-",
            "&",
            "=",
            "1",
            "é",
            "İ",
          ),
          fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 }),
        ),
        minLength: 1,
        maxLength: 12,
      })
      .map((label) => label.trim())
      .filter((label) => /^[^\p{Cc}{}]+$/u.test(label)),
    {
      minLength: FIELDS.length,
      maxLength: FIELDS.length,
      selector: (label) => label.toLowerCase(),
    },
  )
  .map((labels) =>
    FIELDS.map(([name], at) => ({ name, label: labels[at] ?? name })),
  );

/** A number literal as the parser keeps it: its float, and its digits when the float loses them. */
const literal: fc.Arbitrary<FormulaExpr> = fc.oneof(
  fc
    .double({ noNaN: true, noDefaultInfinity: true })
    .map((value) => ({ op: "num" as const, value: value === 0 ? 0 : value })),
  fc
    .tuple(
      fc.constantFrom("", "-"),
      fc.stringMatching(/^[1-9]\d{15,40}$/),
      fc.stringMatching(/^\d{0,12}$/),
    )
    .map(([sign, whole, fraction]): FormulaExpr => {
      const exact = toDecimalString(`${sign}${whole}.${fraction}`) ?? "0";
      const value = Number(exact);
      return exact === numberToDecimal(value)
        ? { op: "num", value }
        : { op: "num", value, exact };
    }),
);

const CALLED = FORMULA_FNS.filter((fn) => fn !== "if");

/** Formulas as the parser gives them, a few levels deep. */
const formula = (names: readonly string[]) =>
  fc.letrec<{ expr: FormulaExpr }>((tie) => ({
    expr: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      literal,
      fc
        .string({ maxLength: 20 })
        .map((value) => ({ op: "str" as const, value })),
      fc.boolean().map((value) => ({ op: "bool" as const, value })),
      fc.constantFrom(...names).map((name) => ({ op: "col" as const, name })),
      tie("expr")
        .filter((arg) => arg.op !== "num")
        .map((arg) => ({ op: "neg" as const, arg })),
      fc
        .tuple(
          fc.constantFrom(
            "add",
            "sub",
            "mul",
            "div",
            "mod",
            "concat",
            "eq",
            "neq",
            "gt",
            "gte",
            "lt",
            "lte",
          ),
          tie("expr"),
          tie("expr"),
        )
        .map(([op, left, right]) => ({ op, left, right })),
      fc
        .tuple(tie("expr"), tie("expr"), tie("expr"))
        .map(([cond, then, otherwise]) => ({
          op: "if" as const,
          cond,
          then,
          else: otherwise,
        })),
      fc.constantFrom(...CALLED).chain((fn) => {
        const { min, max } = FORMULA_FN_SPECS[fn];
        return fc
          .array(tie("expr"), {
            minLength: min,
            maxLength: Math.min(max, min + 2),
          })
          .map((args) => ({ op: "call" as const, fn, args }));
      }),
    ),
  })).expr;

const NAMES = FIELDS.map(([name]) => name);

describe("formula text", () => {
  it("reads back, as a formula, the text written from it, whatever its fields are called", async () => {
    await fc.assert(
      fc.property(formula(NAMES), refs, refs, (expr, labels, renamed) => {
        const problem = checkFormula(formatFormula(expr, labels), labels);
        // Only a formula past its own size is refused, under any names.
        if (problem) {
          expect(problem.code).toBe("invalid_formula");
          expect(
            checkFormula(formatFormula(expr, renamed), renamed)?.code,
          ).toBe("invalid_formula");
          return;
        }
        expect(parseFormula(formatFormula(expr, labels), labels)).toEqual(expr);
        expect(parseFormula(formatFormula(expr, renamed), renamed)).toEqual(
          expr,
        );
      }),
      propertyRuns(1000),
    );
  });

  /** Pieces of formula text, well formed or not. */
  const source = fc.oneof(
    fc.string({
      unit: fc.constantFrom(
        "{",
        "}",
        "(",
        ")",
        ",",
        ";",
        '"',
        "'",
        "\\",
        "-",
        "+",
        "*",
        "/",
        "&",
        "=",
        "<",
        ">",
        "!",
        "|",
        "%",
        " ",
        "\n",
        "1",
        "1.5e3",
        ".",
        "e",
        "IF",
        "SUM",
        "concat",
        "LEN",
        "x",
        "{amount}",
        "{title}",
        "TRUE",
        "é",
        "😀",
        "#",
        "@",
        "^",
      ),
      maxLength: 40,
    }),
    fc.string({ maxLength: 40 }),
    fc
      .tuple(
        fc.constantFrom("(", "-", "+", "NOT(", "-(", "{a}&"),
        fc.integer({ min: 30, max: 2_000 }),
      )
      .map(([open, times]) => `${open.repeat(times)}1`),
  );

  it("is read, or refused with a registered code over a stretch of the text", async () => {
    const labels = FIELDS.map(([name]) => ({ name, label: name }));
    await fc.assert(
      fc.property(source, (text) => {
        const problem = checkFormula(text, labels);
        if (problem === null) {
          const parsed = parseFormula(text, labels);
          expect(formulaExprSchema.safeParse(parsed).success).toBe(true);
          return;
        }
        expect(ERROR_CODES).toContain(problem.code);
        expect(problem.from).toBeGreaterThanOrEqual(0);
        expect(problem.from).toBeLessThanOrEqual(problem.to);
        expect(problem.to).toBeLessThanOrEqual(text.length);
      }),
      propertyRuns(3000),
    );
  });
});

/** Where each kind of field is stored on a client's engine. */
const CLIENT_TYPES: Record<string, Partial<Record<FieldType, string>>> = {
  mysql: {
    text: "varchar(200)",
    long_text: "text",
    number: "decimal(20,6)",
    date: "date",
    datetime: "datetime(6)",
    boolean: "tinyint(1)",
  },
  mariadb: {
    text: "varchar(200)",
    long_text: "text",
    number: "decimal(20,6)",
    date: "date",
    datetime: "datetime(6)",
    boolean: "tinyint(1)",
  },
  sqlserver: {
    text: "nvarchar(200)",
    long_text: "nvarchar(max)",
    number: "decimal(20,6)",
    date: "date",
    datetime: "datetime2",
    boolean: "bit",
  },
  oracle: {
    text: "VARCHAR2(200)",
    long_text: "CLOB",
    number: "NUMBER(20,6)",
    date: "DATE",
    datetime: "TIMESTAMP(6)",
    boolean: "NUMBER(1)",
  },
};

function tableOn(engine: string, expr: FormulaExpr): EngineTable {
  const physical = CLIENT_TYPES[engine];
  const fields = FIELDS.filter(
    ([, type]) => physical === undefined || physical[type] !== undefined,
  );
  const columns: EngineColumn[] = fields.map(([name, fieldType]) => ({
    id: name,
    name,
    label: name,
    fieldType,
    config:
      fieldType === "single_select" || fieldType === "multi_select"
        ? { options: [{ name: "Open", color: "green" }] }
        : {},
    ...(physical
      ? { physical: { name, type: physical[fieldType] ?? "", zone: "UTC" } }
      : {}),
  }));
  columns.push({
    id: "f",
    name: "computed",
    label: "Computed",
    fieldType: "formula",
    config: { expr },
  });
  return {
    id: "00000000-0000-4000-8000-0000000000f1",
    storage: physical ? "external" : "native",
    physicalName: "t_formulas",
    primaryColumn: "title",
    columns,
    ...(physical
      ? {
          external: {
            sourceId: "s",
            dialect: engine as "mysql" | "mariadb" | "sqlserver" | "oracle",
            schema: "app",
            name: "formulas",
            key: ["title"],
          },
        }
      : {}),
  };
}

describe("a formula compiled for an engine", () => {
  const engines = ["postgres", "mysql", "mariadb", "sqlserver", "oracle"];

  it("is SQL, or a field error with a registered code; never a crash", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...engines),
        fc.constantFrom(...engines).chain((engine) => {
          const physical = CLIENT_TYPES[engine];
          const names = FIELDS.filter(
            ([, type]) =>
              physical === undefined || physical[type] !== undefined,
          ).map(([name]) => name);
          return fc.tuple(fc.constant(engine), formula(names));
        }),
        (_unused, [engine, expr]) => {
          const table = tableOn(engine, expr);
          const read = buildReadRows(
            {
              table,
              tables: new Map([[table.id, table]]),
              readable: () => true,
            },
            { limit: 10, timeZone: "Europe/Paris" },
          );
          const computed = read.columns.find(
            (column) => column.name === "computed",
          );
          if (computed?.error !== undefined) {
            expect(computed.cause?.code).toBeDefined();
            expect(ERROR_CODES).toContain(computed.cause?.code);
          }
          expect(read.text).not.toContain("undefined");
          expect(read.text).not.toContain("NaN");
        },
      ),
      propertyRuns(1500),
    );
  });
});
