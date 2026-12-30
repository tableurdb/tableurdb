import { describe, expect, it } from "vitest";
import type { FilterGroup, FilterKind } from "./filter";
import { evaluateFilter } from "./filter-eval";
import {
  answerMissing,
  endingFault,
  formEnding,
  formPages,
  heldConditionFields,
  misplacedConditionFields,
  NEVER_SHOWN,
  saysSomething,
  shownOfForm,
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

describe("a form parted in sections", () => {
  const onKind = (value: string) => ({
    conjunction: "and" as const,
    conditions: [{ column: "kind", op: "is" as const, value }],
  });
  const items = [
    { column: "kind" },
    {
      section: "fault",
      title: "The fault",
      page: true,
      showIf: onKind("Panne"),
    },
    { column: "reason" },
    {
      column: "detail",
      showIf: {
        conjunction: "and" as const,
        conditions: [{ column: "reason", op: "is_not_empty" as const }],
      },
    },
    { section: "when", title: "When" },
    { column: "due" },
    { section: "end", title: "Last word", text: "Read this.", page: true },
  ];
  const shownFor = (answers: Record<string, unknown>) =>
    shownOfForm(items, answers, context);
  const pagesFor = (answers: Record<string, unknown>) =>
    formPages<(typeof items)[1] & { section: string }>(
      items,
      shownFor(answers),
    ).map(({ id, parts }) => [
      id,
      parts.map(({ section, fields }) => [section?.section ?? null, fields]),
    ]);

  it("asks the fields of a section with it, and none without", () => {
    expect(
      visibleFormFields(items, { kind: "Panne", reason: "x" }, context),
    ).toEqual(["kind", "reason", "detail", "due"]);
    // What a section hides reads as empty for what depends on it.
    expect(
      visibleFormFields(items, { kind: "Question", reason: "x" }, context),
    ).toEqual(["kind", "due"]);
    expect([...shownFor({ kind: "Question" }).sections]).toEqual([
      "when",
      "end",
    ]);
  });

  it("reads as empty, further on, what a section hides", () => {
    const later = [
      ...items,
      {
        column: "cost",
        showIf: {
          conjunction: "and" as const,
          conditions: [{ column: "reason", op: "is_not_empty" as const }],
        },
      },
    ];
    const asks = (kind: string) =>
      visibleFormFields(later, { kind, reason: "x" }, context).includes("cost");
    expect(asks("Panne")).toBe(true);
    expect(asks("Question")).toBe(false);
    expect(misplacedConditionFields(later)).toEqual(new Map());
  });

  it("ends a section where the next begins, whatever hid the first", () => {
    const [kind, fault, reason, , when, due] = items;
    const parted = [kind, fault, reason, when, due] as FormFieldRule[];
    expect(visibleFormFields(parted, { kind: "Question" }, context)).toEqual([
      "kind",
      "due",
    ]);
  });

  it("turns its pages where a section shown begins one", () => {
    expect(pagesFor({ kind: "Panne", reason: "x" })).toEqual([
      [null, [[null, ["kind"]]]],
      [
        "fault",
        [
          ["fault", ["reason", "detail"]],
          ["when", ["due"]],
        ],
      ],
      ["end", [["end", []]]],
    ]);
    // Its page goes with it: what follows stays on the one before.
    expect(pagesFor({ kind: "Question" })).toEqual([
      [
        null,
        [
          [null, ["kind"]],
          ["when", ["due"]],
        ],
      ],
      ["end", [["end", []]]],
    ]);
  });

  it("draws no part with nothing to answer nor to read, nor an empty page", () => {
    const shown = {
      fields: new Set(["kind"]),
      sections: new Set(["fault", "when", "end"]),
    };
    expect(
      formPages(
        items.map((item) =>
          "section" in item ? { ...item, text: "" } : item,
        ) as never,
        shown,
      ).map(({ id, parts }) => [id, parts.length]),
    ).toEqual([[null, 1]]);
    // A form that begins with a section has no page before it.
    const [first] = formPages([{ section: "one" }, { column: "kind" }], {
      fields: new Set(["kind"]),
      sections: new Set(["one"]),
    });
    expect(first).toEqual({
      id: null,
      parts: [{ section: { section: "one" }, fields: ["kind"] }],
    });
  });

  it("tells the sections whose condition is ignored, or held", () => {
    expect(
      misplacedConditionFields([
        { section: "late", showIf: onKind("Panne") },
        { column: "kind" },
      ]),
    ).toEqual(new Map([["section:late", ["kind"]]]));
    const gone = {
      conjunction: "or" as const,
      conditions: [
        ...onKind("Panne").conditions,
        { column: REMOVED_FIELD, op: "is" as const, value: "x" },
      ],
    };
    const held = [
      { column: "kind" },
      { section: "held", showIf: gone },
      { column: "reason" },
    ];
    expect(heldConditionFields(held)).toEqual(new Set(["section:held"]));
    expect(visibleFormFields(held, { kind: "Panne" }, context)).toEqual([
      "kind",
    ]);
  });
});

describe("the ending a form says", () => {
  const when = (
    column: string,
    value: string,
    more: { column: string; op: "is" | "is_empty"; value?: string }[] = [],
  ) => ({
    conjunction: "and" as const,
    conditions: [{ column, op: "is" as const, value }, ...more],
  });
  const endings = [
    { ending: "bare" },
    {
      ending: "empty",
      showIf: { conjunction: "and" as const, conditions: [] },
    },
    {
      ending: "off",
      showIf: when("kind", "Panne", [{ column: "due", op: "is_empty" }]),
    },
    { ending: "gone", showIf: when(REMOVED_FIELD, "Panne") },
    { ending: "half", showIf: when("kind", "") },
    {
      ending: "both",
      showIf: when("kind", "Panne", [
        { column: "reason", op: "is", value: "x" },
      ]),
    },
    { ending: "one", showIf: when("kind", "Panne") },
  ];
  const asked = new Set(["kind", "reason"]);
  const said = (
    answers: Record<string, unknown>,
    shown = asked,
  ): string | undefined =>
    formEnding(endings, { asked, shown, answers }, context)?.ending;

  it("is the first whose condition the answers meet", () => {
    expect(said({ kind: "Panne", reason: "x" })).toBe("both");
    expect(said({ kind: "Panne", reason: "y" })).toBe("one");
    expect(said({ kind: "Question" })).toBeUndefined();
    expect(
      formEnding(undefined, { asked, shown: asked, answers: {} }, context),
    ).toBeUndefined();
  });

  it("reads as empty what was not shown, whatever it held", () => {
    expect(said({ kind: "Panne", reason: "x" }, new Set(["kind"]))).toBe("one");
  });

  it("is never one that has no condition, or reads what nobody is asked", () => {
    expect(
      endings.map((ending) => endingFault(ending, asked, context) ?? "said"),
    ).toEqual([
      "no_condition",
      "no_condition",
      "not_asked",
      "not_asked",
      "says_nothing",
      "said",
      "said",
    ]);
  });
});

describe("an ending whose condition no longer says all it did", () => {
  const asked = new Set(["amount", "kind"]);
  const both = (...conditions: FilterGroup["conditions"]) => ({
    ending: "one",
    showIf: { conjunction: "and" as const, conditions },
  });
  const panne = { column: "kind", op: "is" as const, value: "Panne" };
  const read = (ending: ReturnType<typeof both>, now = context) => [
    endingFault(ending, asked, now),
    formEnding(
      [ending],
      { asked, shown: asked, answers: { kind: "Panne", amount: "5000" } },
      now,
    )?.ending,
  ];
  const kinds = (amount: FilterKind) => ({
    ...context,
    kinds: new Map([...context.kinds, ["amount", amount]]),
  });

  it("is not said once the type of a field it reads was changed", () => {
    const rich = both(panne, { column: "amount", op: "gt", value: "9000" });
    expect(read(rich, kinds("number"))).toEqual([undefined, undefined]);
    // Read without what a text cannot be asked, it would be said to all.
    expect(read(rich, kinds("text"))).toEqual(["says_nothing", undefined]);
  });

  it("is not said while a part of it has no value, in a group too", () => {
    expect(read(both(panne))).toEqual([undefined, "one"]);
    const blank = { column: "kind", op: "is" as const, value: "" };
    expect(read(both(panne, blank))).toEqual(["says_nothing", undefined]);
    expect(
      read(both(panne, { conjunction: "or", conditions: [panne, blank] })),
    ).toEqual(["says_nothing", undefined]);
    expect(read(both({ column: "kind", op: "is_not_empty" }))).toEqual([
      undefined,
      "one",
    ]);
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
