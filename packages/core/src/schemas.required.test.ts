import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import { canBeRequired } from "./field-types";
import { assertRequiredValues, isBlankCell, mustBeAnswered } from "./schemas";

const columns = [
  { name: "title", label: "Title", fieldType: "text", required: true },
  { name: "notes", label: "Notes", fieldType: "text", required: false },
];

function refusal(run: () => void): AppError | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  return undefined;
}

describe("assertRequiredValues", () => {
  it("accepts a new row that fills every required field", () => {
    expect(() =>
      assertRequiredValues(columns, [{ title: "Pay rent" }], "insert"),
    ).not.toThrow();
  });

  it("refuses a new row that leaves one empty, naming the field", () => {
    for (const values of [{}, { title: "" }, { title: "  " }, { title: [] }]) {
      const error = refusal(() =>
        assertRequiredValues(columns, [values], "insert"),
      );
      expect(error?.code).toBe("value_required");
      expect(error?.detail).toBe("Title");
    }
  });

  it("lets a change leave a required field it does not touch", () => {
    expect(() =>
      assertRequiredValues(columns, [{ notes: "" }], "update"),
    ).not.toThrow();
  });

  it("refuses a change that empties a required field", () => {
    expect(
      refusal(() => assertRequiredValues(columns, [{ title: null }], "update"))
        ?.code,
    ).toBe("value_required");
  });

  it("refuses a change that takes the last person or file away", () => {
    const people = [
      { name: "owner", label: "Owner", fieldType: "user", required: true },
    ];
    expect(
      refusal(() => assertRequiredValues(people, [{ owner: [] }], "update"))
        ?.detail,
    ).toBe("Owner");
    expect(() =>
      assertRequiredValues(people, [{ owner: ["a"] }], "update"),
    ).not.toThrow();
  });

  it("asks the values for a field, whatever its name", () => {
    const maker = [
      {
        name: "constructor",
        label: "Constructor",
        fieldType: "text",
        required: true,
      },
    ];
    expect(
      refusal(() => assertRequiredValues(maker, [{ title: "Car" }], "insert"))
        ?.detail,
    ).toBe("Constructor");
    expect(() =>
      assertRequiredValues(maker, [{ title: "Car" }], "update"),
    ).not.toThrow();
    expect(() =>
      assertRequiredValues(maker, [{ constructor: "Lotus" }], "insert"),
    ).not.toThrow();
  });

  it("leaves a new row that says nothing of a field to its default", () => {
    const rated = [
      {
        name: "level",
        label: "Level",
        fieldType: "number",
        required: true,
        config: { defaultValue: 0 },
      },
    ];
    expect(() =>
      assertRequiredValues(rated, [{ title: "Car" }], "insert"),
    ).not.toThrow();
    // Said to be empty, it is, whatever the default.
    for (const mode of ["insert", "update"] as const) {
      expect(
        refusal(() => assertRequiredValues(rated, [{ level: null }], mode))
          ?.detail,
      ).toBe("Level");
    }
    const blank = [
      {
        name: "code",
        label: "Code",
        fieldType: "text",
        required: true,
        config: { defaultValue: " " },
      },
    ];
    expect(
      refusal(() => assertRequiredValues(blank, [{}], "insert"))?.detail,
    ).toBe("Code");
  });

  it("takes no rule told as the row is made for a value", () => {
    const due = [
      {
        name: "due",
        label: "Due",
        fieldType: "date",
        required: true,
        config: { defaultValue: "today" },
      },
    ];
    expect(
      refusal(() => assertRequiredValues(due, [{}], "insert"))?.detail,
    ).toBe("Due");
    expect(() =>
      assertRequiredValues(due, [{ due: "2026-12-27" }], "insert"),
    ).not.toThrow();
  });

  it("asks nothing of a table without required fields", () => {
    expect(() =>
      assertRequiredValues(
        [{ name: "title", label: "Title", fieldType: "text", required: false }],
        [{}],
        "insert",
      ),
    ).not.toThrow();
  });
});

describe("mustBeAnswered", () => {
  it("asks a form for what the table requires and does not give", () => {
    const asked = (fieldType: string, required: boolean, config?: object) =>
      mustBeAnswered({ name: "f", fieldType, required, config });
    expect(asked("text", true)).toBe(true);
    expect(asked("text", true, { defaultValue: "" })).toBe(true);
    expect(asked("text", true, { defaultValue: "n/a" })).toBe(false);
    expect(asked("date", true, { defaultValue: "today" })).toBe(false);
    // One its field refuses today is asked for, or no row could be made.
    expect(
      asked("date", true, { defaultValue: "today", max: "2020-12-31" }),
    ).toBe(true);
    expect(asked("text", false)).toBe(false);
  });
});

describe("isBlankCell", () => {
  it("counts zero and false as values", () => {
    expect(isBlankCell(0)).toBe(false);
    expect(isBlankCell(false)).toBe(false);
    expect(isBlankCell(["a"])).toBe(false);
    expect(isBlankCell(undefined)).toBe(true);
  });
});

describe("canBeRequired", () => {
  it("offers it to what the row keeps itself, not a checkbox or a link", () => {
    expect(canBeRequired("text")).toBe(true);
    expect(canBeRequired("single_select")).toBe(true);
    expect(canBeRequired("date")).toBe(true);
    expect(canBeRequired("boolean")).toBe(false);
    expect(canBeRequired("attachment")).toBe(true);
    expect(canBeRequired("user")).toBe(true);
    expect(canBeRequired("formula")).toBe(false);
    expect(canBeRequired("relation_one_to_many")).toBe(false);
    expect(canBeRequired("relation_many_to_many")).toBe(false);
  });
});
