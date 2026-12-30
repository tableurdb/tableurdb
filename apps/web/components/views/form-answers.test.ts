import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  answerLeftOut,
  answersToSend,
  fieldsSending,
  readFormAnswers,
  valuesChanged,
} from "./form-answers";

function column(
  name: string,
  fieldType: CatalogColumn["fieldType"],
  config: Record<string, unknown> = {},
): CatalogColumn {
  return {
    name,
    label: name,
    fieldType,
    kind: fieldType === "number" ? "number" : "text",
    config,
  } as CatalogColumn;
}

const fields = [
  { column: column("summary", "text"), label: "Summary", required: true },
  { column: column("count", "number"), label: "Count", required: false },
  { column: column("contact", "email"), label: "Contact", required: false },
  { column: column("seen_on", "date"), label: "Seen on", required: true },
];
const reading = { decimalMark: "." as const, timeZone: "UTC" };

describe("readFormAnswers", () => {
  it("reads every answer as its field writes it", () => {
    expect(
      readFormAnswers(
        fields,
        {
          summary: "A fall",
          count: "2",
          contact: "nurse@example.org",
          seen_on: "2026-11-24",
        },
        { reading },
      ),
    ).toEqual({
      values: {
        summary: "A fall",
        count: "2",
        contact: "nurse@example.org",
        seen_on: "2026-11-24",
      },
      problems: [],
    });
  });

  it("says every answer missing or refused, each by its field, in their order", () => {
    const { problems } = readFormAnswers(
      fields,
      { count: "twelve", contact: "not an address" },
      { reading },
    );
    expect(problems.map(({ column, kind }) => [column, kind])).toEqual([
      ["summary", "required"],
      ["count", "refused"],
      ["contact", "refused"],
      ["seen_on", "required"],
    ]);
    expect(problems[0]?.label).toBe("Summary");
  });

  it("takes spaces alone for no answer", () => {
    const { values, problems } = readFormAnswers(
      fields,
      { summary: "  ", contact: " ", seen_on: "2026-11-24" },
      { reading },
    );
    expect(problems.map(({ column, kind }) => [column, kind])).toEqual([
      ["summary", "required"],
    ]);
    expect(values).toEqual({ seen_on: "2026-11-24" });
  });

  it("leaves an empty answer out when the field may be empty", () => {
    expect(
      readFormAnswers(
        fields,
        {
          summary: "x",
          count: "",
          contact: [],
          seen_on: "2026-11-24",
        },
        { reading },
      ).values,
    ).toEqual({ summary: "x", seen_on: "2026-11-24" });
  });

  it("reads what a link gave with a decimal point, whatever the language", () => {
    const french = { decimalMark: "," as const, timeZone: "UTC" };
    const typed = readFormAnswers(
      fields.slice(1, 2),
      { count: "1.234" },
      { reading: french },
    );
    expect(typed.problems).toHaveLength(1);
    const given = readFormAnswers(
      fields.slice(1, 2),
      { count: "1.234" },
      {
        reading: french,
        given: { count: "1.234" },
      },
    );
    expect(given.values).toEqual({ count: "1.234" });
  });

  it("refuses a day and an instant outside the field's bounds", () => {
    const dated = [
      {
        column: column("seen_on", "date", {
          min: "2026-01-01",
          max: "2026-12-31",
        }),
        label: "Seen on",
        required: false,
      },
      {
        column: column("seen_at", "datetime", { min: "2026-06-01T00:00:00Z" }),
        label: "Seen at",
        required: false,
      },
    ];
    const early = readFormAnswers(
      dated,
      { seen_on: "2025-12-31", seen_at: "2026-08-01T12:00" },
      { reading },
    );
    expect(early.problems.map((problem) => problem.column)).toEqual([
      "seen_on",
    ]);
    expect(early.problems[0]).toMatchObject({
      kind: "refused",
      refused: {
        code: "value_out_of_range",
        bounds: "2026-01-01 – 2026-12-31",
      },
    });
    const late = readFormAnswers(
      dated.slice(1),
      { seen_at: "2026-01-15T12:00" },
      { reading },
    );
    expect(late.problems[0]).toMatchObject({
      refused: { code: "value_out_of_range" },
    });
    expect(
      readFormAnswers(
        dated,
        { seen_on: "2026-06-01", seen_at: "2026-08-01T12:00" },
        { reading },
      ).problems,
    ).toEqual([]);
  });

  it("asks that a required box be ticked, and takes the No of a Yes or No", () => {
    const read = (config: Record<string, unknown>, terms?: boolean) =>
      readFormAnswers(
        [
          {
            column: column("terms", "boolean", config),
            label: "Terms",
            required: true,
          },
        ],
        terms === undefined ? {} : { terms },
        { reading },
      );
    const missing = [
      {
        column: "terms",
        fieldType: "boolean",
        label: "Terms",
        kind: "required",
      },
    ];
    expect(read({}).problems).toEqual(missing);
    expect(read({}, false).problems).toEqual(missing);
    expect(read({}, true)).toEqual({ values: { terms: true }, problems: [] });
    expect(read({ appearance: "yes_no" }).problems).toEqual(missing);
    expect(read({ appearance: "yes_no" }, false)).toEqual({
      values: { terms: false },
      problems: [],
    });
  });

  it("sends the rows a link was given by their ids, and asks for one", () => {
    const link = column("patient", "relation_one_to_many");
    const asked = [{ column: link, label: "Patient", required: true }];
    expect(
      readFormAnswers(asked, { patient: ["1,250"] }, { reading }).values,
    ).toEqual({ patient: ["1,250"] });
    expect(readFormAnswers(asked, { patient: [] }, { reading })).toMatchObject({
      values: {},
      problems: [{ column: "patient", kind: "required" }],
    });
  });
});

describe("answerLeftOut", () => {
  const [when, detail, urgent] = ["when", "detail", "urgent"].map((name) => ({
    column: { name },
  })) as [Asked, Asked, Asked];
  type Asked = { column: { name: string } };

  it("names the field answered that the form no longer asks for", () => {
    const values = { when: "2026-03-02T09:30", detail: "Smoke", urgent: true };
    const drawn = [when, detail, urgent];
    expect(answerLeftOut(drawn, [when, urgent], values)).toBe(detail);
    expect(answerLeftOut(drawn, [when, detail], values)).toBe(urgent);
  });

  it("names none where nothing is lost", () => {
    const values = { when: "2026-03-02T09:30", detail: "  ", urgent: false };
    expect(answerLeftOut([when, detail, urgent], [when], values)).toBe(
      undefined,
    );
    // Not one its condition had hidden already, whatever it holds.
    const typed = { ...values, detail: "Smoke" };
    expect(answerLeftOut([when], [when], typed)).toBe(undefined);
    expect(answerLeftOut([when, detail], [when, detail], typed)).toBe(
      undefined,
    );
  });
});

describe("files on their way", () => {
  it("holds the form while any field's files are on their way", () => {
    let sending: ReadonlySet<string> = new Set();
    sending = fieldsSending(sending, "quote", true);
    sending = fieldsSending(sending, "photos", true);
    // The quote arrived; the photos are still on their way.
    sending = fieldsSending(sending, "quote", false);
    expect([...sending]).toEqual(["photos"]);
    sending = fieldsSending(sending, "photos", false);
    expect(sending.size).toBe(0);
  });

  it("changes nothing for a field already said so", () => {
    const sending: ReadonlySet<string> = new Set(["quote"]);
    expect(fieldsSending(sending, "quote", true)).toBe(sending);
    expect(fieldsSending(sending, "photos", false)).toBe(sending);
  });
});

describe("what a form opened on a row changes of it", () => {
  const asked = [
    { name: "title" },
    { name: "effort" },
    { name: "done" },
    { name: "who" },
  ];
  const opened = { title: "Pump", effort: "1", who: ["a"] };

  it("is each field whose answer changed, as its field writes it", () => {
    expect(
      valuesChanged(
        asked,
        opened,
        { title: "Pump 2", effort: "1", who: ["a"], done: true },
        { title: "Pump 2", effort: 1, who: ["a"], done: true },
      ),
    ).toEqual({ title: "Pump 2", done: true });
  });

  it("is null for a field emptied, and nothing for one left blank", () => {
    expect(
      valuesChanged(
        asked,
        opened,
        { title: "", effort: "1", who: [], done: false },
        { effort: 1 },
      ),
    ).toEqual({ title: null, who: null });
  });

  it("is false for a box no longer ticked", () => {
    expect(
      valuesChanged(asked, { done: true }, { done: false }, { done: false }),
    ).toEqual({ done: false });
  });

  it("is nothing when nothing changed", () => {
    expect(valuesChanged(asked, opened, { ...opened }, {})).toEqual({});
  });
});

describe("answersToSend", () => {
  const columns = [
    column("summary", "text"),
    column("count", "number"),
    column("contact", "email"),
    column("spent", "duration"),
    column("seen_on", "date"),
    column("urgent", "boolean"),
    column("client", "relation_many_to_many"),
  ];
  const sent = (
    values: Record<string, string | string[] | boolean>,
    decimalMark: "." | "," = ".",
  ) => answersToSend(columns, values, { reading: { ...reading, decimalMark } });

  it("is what each field sends, in its reader's own writing", () => {
    // Twelve thousand in English, and twelve in French.
    expect(sent({ count: "12,000" })).toEqual({ count: "12000" });
    expect(sent({ count: "12,000" }, ",")).toEqual({ count: "12" });
    expect(sent({ count: "1,234" })).toEqual({ count: "1234" });
    expect(sent({ count: "1,234" }, ",")).toEqual({ count: "1.234" });
    expect(sent({ spent: "1:30" })).toEqual({ spent: 5400 });
    expect(sent({ contact: " ada@example.org " })).toEqual({
      contact: "ada@example.org",
    });
    expect(sent({ urgent: true, client: ["a1"] })).toEqual({
      urgent: true,
      client: ["a1"],
    });
  });

  it("leaves out what is not sent: what cannot be read, or says nothing", () => {
    expect(
      sent({
        count: "twelve",
        contact: "not an address",
        summary: "  ",
        seen_on: "",
        client: [],
        elsewhere: "x",
      }),
    ).toEqual({});
  });

  it("agrees with what the form sends", () => {
    const values = {
      summary: " A fall ",
      count: "1,234.5",
      spent: "90",
      seen_on: "2026-11-24",
    };
    const asked = columns.map((item) => ({
      column: item,
      label: item.label,
      required: false,
    }));
    expect(sent(values)).toEqual(
      readFormAnswers(asked, values, { reading }).values,
    );
  });

  it("reads what a link gave as it was written there", () => {
    expect(
      answersToSend(
        columns,
        { count: "1.5" },
        { reading: { ...reading, decimalMark: "," }, given: { count: "1.5" } },
      ),
    ).toEqual({ count: "1.5" });
  });
});
