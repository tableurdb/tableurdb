import { describe, expect, it } from "vitest";
import type { FilterKind } from "./filter";
import { evaluateFilter } from "./filter-eval";
import {
  answerMissing,
  heldConditionFields,
  misplacedConditionFields,
  NEVER_SHOWN,
  saysSomething,
  visibleFormFields,
  type FormFieldRule,
} from "./form-visibility";
import { REMOVED_FIELD } from "./view-config";

const kinds = new Map<string, FilterKind>([
  ["kind", "text"],
  ["amount", "number"],
  ["urgent", "boolean"],
  ["due", "date"],
  ["at", "datetime"],
  ["tags", "options"],
  ["owner", "user"],
  ["reason", "text"],
  ["detail", "text"],
]);
const context = {
  kinds,
  timeZone: "Europe/Paris",
  weekStart: undefined,
  me: "u1",
  // Monday 9 March 2026, 00:30 in Paris (23:30 UTC the day before).
  now: new Date("2026-03-08T23:30:00Z"),
};
const when = (condition: object) =>
  evaluateFilter(
    { conjunction: "and", conditions: [condition as never] },
    {
      kind: "Panne",
      amount: "1500",
      urgent: true,
      due: "2026-03-10",
      at: "2026-03-08T23:30:00Z",
      tags: ["vip", "eu"],
      owner: ["u1"],
      reason: "",
    },
    context,
  );

describe("evaluateFilter", () => {
  it("reads text without case, numbers, and booleans as the SQL does", () => {
    expect(when({ column: "kind", op: "is", value: "panne" })).toBe(true);
    expect(when({ column: "kind", op: "contains", value: "ANN" })).toBe(true);
    expect(when({ column: "kind", op: "is_any_of", value: ["panne"] })).toBe(
      false,
    );
    expect(when({ column: "detail", op: "is_not", value: "x" })).toBe(true);
    expect(when({ column: "amount", op: "gt", value: "1000" })).toBe(true);
    expect(
      when({ column: "amount", op: "is_between", value: ["", "1500"] }),
    ).toBe(true);
    expect(when({ column: "urgent", op: "is", value: false })).toBe(false);
    expect(when({ column: "reason", op: "is_empty" })).toBe(true);
  });

  it("reads dates in the reader's zone, relative ones from today there", () => {
    expect(when({ column: "at", op: "is", value: { mode: "today" } })).toBe(
      true,
    );
    expect(
      when({ column: "due", op: "is", value: { mode: "this_week" } }),
    ).toBe(true);
    expect(
      when({
        column: "due",
        op: "is_within",
        value: { mode: "next_days", days: 1 },
      }),
    ).toBe(true);
    expect(when({ column: "due", op: "is_before", value: "2026-03-10" })).toBe(
      false,
    );
    expect(
      when({ column: "due", op: "is_on_or_before", value: "2026-03-10" }),
    ).toBe(true);
  });

  it("reads lists and people, `me` included", () => {
    expect(when({ column: "tags", op: "has_all_of", value: ["vip"] })).toBe(
      true,
    );
    expect(when({ column: "tags", op: "is_exactly", value: ["vip"] })).toBe(
      false,
    );
    expect(when({ column: "owner", op: "is", value: ["me"] })).toBe(true);
  });

  it("leaves out blank values, unknown fields, and operators a kind refuses", () => {
    expect(when({ column: "kind", op: "is", value: "" })).toBeNull();
    expect(when({ column: "gone", op: "is", value: "x" })).toBeNull();
    expect(when({ column: "amount", op: "contains", value: "1" })).toBeNull();
  });
});

describe("answerMissing", () => {
  const box = { fieldType: "boolean" as const, config: {} };
  const missing = (answer: unknown) => answerMissing(box, answer);

  it("asks that a box be ticked, and not only touched", () => {
    expect([undefined, null, "", false, "false"].map(missing)).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(missing(true)).toBe(false);
    expect(
      answerMissing({ ...box, config: { appearance: "switch" } }, false),
    ).toBe(true);
  });

  it("takes No where a field shows Yes and No, and still asks for one", () => {
    const choice = { ...box, config: { appearance: "yes_no" as const } };
    expect(answerMissing(choice, false)).toBe(false);
    expect(answerMissing(choice, "")).toBe(true);
  });

  it("asks of any other field that it says something", () => {
    const text = { fieldType: "text" as const, config: {} };
    expect(answerMissing(text, "  ")).toBe(true);
    expect(answerMissing(text, "false")).toBe(false);
    expect(answerMissing({ fieldType: "multi_select", config: {} }, [])).toBe(
      true,
    );
  });
});

describe("visibleFormFields", () => {
  const fields: FormFieldRule[] = [
    { column: "kind" },
    {
      column: "reason",
      showIf: {
        conjunction: "and",
        conditions: [{ column: "kind", op: "is", value: "Panne" }],
      },
    },
    {
      column: "detail",
      showIf: {
        conjunction: "and",
        conditions: [{ column: "reason", op: "is_not_empty" }],
      },
    },
    { column: "amount", hidden: true },
    {
      column: "urgent",
      // On a field placed after: left out, so the field shows.
      showIf: {
        conjunction: "and",
        conditions: [{ column: "due", op: "is_empty" }],
      },
    },
    { column: "due" },
  ];

  it("leaves out a condition on a field the form does not ask, and says it", () => {
    const asked: FormFieldRule[] = [
      { column: "kind", hidden: true },
      {
        column: "reason",
        showIf: {
          conjunction: "and",
          conditions: [{ column: "kind", op: "is", value: "Panne" }],
        },
      },
    ];
    expect(visibleFormFields(asked, {}, context)).toEqual(["reason"]);
    expect(misplacedConditionFields(asked)).toEqual(
      new Map([["reason", ["kind"]]]),
    );
    // One left out of the form is not shown: nothing is wrong with it.
    expect(
      misplacedConditionFields(
        asked.map((field) => ({ ...field, hidden: true })),
      ),
    ).toEqual(new Map());
  });

  it("reads as empty a field that is asked no more", () => {
    const closed = fields.map((field) =>
      field.column === "reason" ? { ...field, showIf: NEVER_SHOWN } : field,
    );
    expect(
      visibleFormFields(closed, { kind: "Panne", reason: "x" }, context),
    ).toEqual(["kind", "urgent", "due"]);
  });

  it("shows a field when earlier answers match, and hides in cascade", () => {
    expect(
      visibleFormFields(fields, { kind: "Panne", reason: "x" }, context),
    ).toEqual(["kind", "reason", "detail", "urgent", "due"]);
    // `reason` is hidden, so it reads as empty for `detail`, whatever it held.
    expect(
      visibleFormFields(fields, { kind: "Question", reason: "x" }, context),
    ).toEqual(["kind", "urgent", "due"]);
  });

  it("names the conditions on fields placed after", () => {
    expect(misplacedConditionFields(fields)).toEqual(
      new Map([["urgent", ["due"]]]),
    );
  });

  it("hides a field whose condition names a field deleted for good, whatever the answers", () => {
    const held: FormFieldRule[] = [
      { column: "kind" },
      {
        column: "reason",
        showIf: {
          conjunction: "or",
          conditions: [
            { column: "kind", op: "is", value: "Panne" },
            { column: REMOVED_FIELD, op: "is", value: "x" },
          ],
        },
      },
      { column: "detail" },
    ];
    expect(visibleFormFields(held, { kind: "Panne" }, context)).toEqual([
      "kind",
      "detail",
    ]);
    expect(heldConditionFields(held)).toEqual(new Set(["reason"]));
    // Said as held, not as placed after.
    expect(misplacedConditionFields(held)).toEqual(new Map());
    expect(heldConditionFields(fields)).toEqual(new Set());
  });
});

describe("a form's condition that holds a group", () => {
  it("keeps the group, without its conditions on fields placed after", () => {
    const nested: FormFieldRule[] = [
      { column: "kind" },
      {
        column: "reason",
        showIf: {
          conjunction: "and",
          conditions: [
            {
              conjunction: "or",
              conditions: [
                { column: "kind", op: "is", value: "Panne" },
                { column: "due", op: "is_empty" },
              ],
            },
          ],
        },
      },
      { column: "due" },
    ];
    expect(visibleFormFields(nested, { kind: "Question" }, context)).toEqual([
      "kind",
      "due",
    ]);
    expect(visibleFormFields(nested, { kind: "Panne" }, context)).toEqual([
      "kind",
      "reason",
      "due",
    ]);
  });
});

describe("saysSomething", () => {
  it("is what would be lost with its field", () => {
    for (const answer of ["Smoke", 0, true, ["key"]]) {
      expect(saysSomething(answer), JSON.stringify(answer)).toBe(true);
    }
    for (const answer of [undefined, null, "", "  ", [], false]) {
      expect(saysSomething(answer), String(answer)).toBe(false);
    }
  });
});
