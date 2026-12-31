import { type EngineCatalog, slackEscaped } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { messageValues, worded } from "./message-values.js";

const field = (
  name: string,
  fieldType: string,
  config: Record<string, unknown> = {},
) => ({ id: name, name, label: name, fieldType, config, relation: null });

const table = {
  id: "t1",
  physicalName: "t_orders",
  columns: [
    field("amount", "number", {
      number: { style: "currency", currency: "EUR", precision: 2 },
    }),
    field("paid", "boolean"),
    field("due", "date", { date: { format: "relative" } }),
    field("sent", "datetime"),
    field("met", "datetime", { date: { timeZone: "Asia/Tokyo" } }),
    field("spent", "duration", { durationFormat: "h:mm" }),
    field("owner", "user"),
    field("title", "text"),
  ],
};
const engine = {
  table,
  tables: new Map([["t1", table]]),
} as unknown as EngineCatalog;

const row = {
  amount: "1250.5",
  paid: true,
  due: "2026-12-07",
  sent: "2026-12-07T13:45:00.000Z",
  met: "2026-12-07T13:45:00.000Z",
  spent: 5400,
  owner: ["u1"],
  title: "Order 1",
};
const people = new Map([["u1", "Ada"]]);
const plain = (values: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      value.replace(/\s/g, " "),
    ]),
  );

describe("messageValues", () => {
  it("says each value as the app shows it, in the instance's language", () => {
    const at = new Date("2026-12-07T08:00:00Z");
    expect(
      plain(
        messageValues(
          engine,
          row,
          people,
          { locale: "en", timeZone: null },
          at,
        ),
      ),
    ).toEqual({
      now: "7 December 2026 at 08:00 UTC",
      amount: "€1,250.50",
      paid: "Yes",
      // The day itself: "today" would not be, once the message is read.
      due: "7 December 2026",
      sent: "07/12/2026, 13:45 UTC",
      met: "07/12/2026, 22:45",
      spent: "1:30",
      owner: "Ada",
      title: "Order 1",
    });
    expect(
      plain(
        messageValues(
          engine,
          { ...row, paid: false },
          people,
          { locale: "fr", timeZone: "Europe/Paris" },
          at,
        ),
      ),
    ).toMatchObject({
      now: "7 décembre 2026 à 09:00",
      amount: "1 250,50 €",
      paid: "Non",
      due: "7 décembre 2026",
      sent: "07/12/2026 14:45",
      met: "07/12/2026 22:45",
    });
  });

  it("says what a lookup brings as the field it reads shows it", () => {
    const linked = {
      ...table,
      storage: "native",
      primaryColumn: "title",
      columns: [
        ...table.columns,
        {
          ...field("parent", "relation_one_to_many"),
          relation: {
            kind: "one_to_many",
            direction: "forward",
            targetTableId: "t1",
            fkColumn: "parent",
          },
        },
        field("their_amount", "lookup", {
          relation: "parent",
          target: "amount",
        }),
        field("their_time", "lookup", { relation: "parent", target: "spent" }),
        field("their_title", "lookup", { relation: "parent", target: "title" }),
        field("their_due", "lookup", { relation: "parent", target: "due" }),
        field("their_meeting", "lookup", { relation: "parent", target: "met" }),
        field("their_paid", "lookup", { relation: "parent", target: "paid" }),
        field("their_sending", "lookup", {
          relation: "parent",
          target: "sent",
        }),
      ],
    };
    const catalog = {
      table: linked,
      tables: new Map([["t1", linked]]),
      readable: () => true,
    } as unknown as EngineCatalog;
    expect(
      messageValues(
        catalog,
        {
          their_amount: ["1250.5"],
          their_time: [5400],
          their_title: ["12"],
          their_due: ["2026-12-07"],
          their_meeting: ["2026-12-07T13:45:00.000Z", null],
          their_sending: ["2026-12-07T13:45:00.000Z"],
          their_paid: [true, false],
        },
        people,
        { locale: "en", timeZone: null },
      ),
    ).toMatchObject({
      their_amount: "€1,250.50",
      their_time: "1:30",
      their_title: "12",
      // A day, not "today", and an instant where its field keeps it.
      their_due: "7 December 2026",
      their_meeting: "07/12/2026, 22:45",
      their_sending: "07/12/2026, 13:45 UTC",
      their_paid: "Yes, No",
    });
  });

  it("says a row's state by its circuit's word, and those a lookup brings", () => {
    const stateful = {
      ...table,
      storage: "native",
      primaryColumn: "title",
      states: [
        { key: "in_review", label: "In review" },
        { key: "priced", label: "Priced by hand" },
      ],
      columns: [
        ...table.columns,
        field("state", "row_state"),
        {
          ...field("parent", "relation_one_to_many"),
          relation: {
            kind: "one_to_many",
            direction: "forward",
            targetTableId: "t1",
            fkColumn: "parent",
          },
        },
        field("their_state", "lookup", { relation: "parent", target: "state" }),
        ...["max", "concatenate"].map((fn) =>
          field(fn, "rollup", { relation: "parent", target: "state", fn }),
        ),
      ],
    };
    const catalog = (more = {}) =>
      ({
        table: stateful,
        tables: new Map([["t1", stateful]]),
        readable: () => true,
        ...more,
      }) as unknown as EngineCatalog;
    const row = {
      state: "in_review",
      their_state: ["priced"],
      max: "in_review",
      concatenate: "in_review, priced",
    };
    const said = (engine: EngineCatalog) =>
      messageValues(engine, row, people, { locale: "fr", timeZone: null });
    expect(said(catalog())).toMatchObject({
      state: "En revue",
      their_state: "Priced by hand",
      max: "En revue",
      // Joined in one text, they stay the text they are filtered by.
      concatenate: "in_review, priced",
    });
    // What a hidden field brings is named to nobody.
    const access = {
      hidden: (_: string, name: string) => name === "state",
      rowFilter: () => undefined,
    };
    expect(said(catalog({ access }))).toMatchObject({ their_state: "priced" });
  });

  it("says nothing of a row that is not there, nor of a field it lacks", () => {
    const style = { locale: "en", timeZone: null } as const;
    expect(Object.keys(messageValues(engine, null, people, style))).toEqual([
      "now",
    ]);
    expect(messageValues(engine, { amount: null }, people, style)).toEqual({
      now: expect.any(String),
      amount: "",
    });
  });
});

describe("worded", () => {
  const stored = { number: "12345", day: "2026-12-07" };
  const shown = { number: "12,345", day: "07/12/2026" };

  it("writes a text for a person, and an address as it must be", () => {
    expect(
      worded(
        "Order {{number}}: https://shop.example.org/o/{{ number }}?d={{day}} due {{day}}.",
        stored,
        shown,
      ),
    ).toBe(
      "Order 12,345: https://shop.example.org/o/12345?d=2026-12-07 due 07/12/2026.",
    );
    expect(worded("{{number}}", stored, shown)).toBe("12,345");
  });

  it("knows an address that a key begins, or that has no scheme of the web", () => {
    const site = { site: "https://shop.example.org", note: "see below" };
    const cases: Array<[template: string, text: string]> = [
      ["{{site}}/o/{{number}}", "https://shop.example.org/o/12345"],
      [
        "[Order {{number}}]({{site}}/o/{{number}}?q={{note}}&d={{day}}) {{day}}",
        "[Order 12,345](https://shop.example.org/o/12345?q=see below&d=2026-12-07) 07/12/2026",
      ],
      ["www.example.org/o/{{number}}", "www.example.org/o/12345"],
      [
        "mailto:a@example.org?subject={{number}}",
        "mailto:a@example.org?subject=12345",
      ],
      // Only beside an address: a word after it is a text again.
      [
        "{{site}}\n{{number}} {{note}}/{{number}}",
        "https://shop.example.org\n12,345 see below/12,345",
      ],
    ];
    for (const [template, text] of cases) {
      expect(
        worded(template, { ...stored, ...site }, { ...shown, ...site }),
      ).toBe(text);
    }
  });

  it("escapes each value, and leaves the message's own words as written", () => {
    const values = { site: "https://x.example/?a=1&b=2", note: "<!here>" };
    expect(worded("<{{site}}|{{note}}>", values, values, slackEscaped)).toBe(
      "<https://x.example/?a=1&amp;b=2|&lt;!here&gt;>",
    );
    expect(worded("<{{site}}|{{note}}>", values, values)).toBe(
      "<https://x.example/?a=1&b=2|<!here>>",
    );
  });

  it("leaves nothing for a key it does not know", () => {
    expect(worded("a{{gone}}b https://x.example/{{gone}}", stored, shown)).toBe(
      "ab https://x.example/",
    );
  });
});
