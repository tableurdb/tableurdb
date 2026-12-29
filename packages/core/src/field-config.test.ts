import { describe, expect, it } from "vitest";
import {
  boundsText,
  isTimeZone,
  linkColumnConfig,
  parseColumnConfig,
  readerColumnConfig,
  rollupFitsTarget,
  selectOptionNames,
  settingsFromBefore,
  withOptionDefault,
} from "./field-config";

describe("parseColumnConfig", () => {
  it("upgrades string options and validates per type", () => {
    expect(parseColumnConfig("single_select", { options: ["A", "B"] })).toEqual(
      {
        options: [
          { name: "A", color: "gray" },
          { name: "B", color: "red" },
        ],
      },
    );
    expect(
      parseColumnConfig("rollup", {
        relation: "client",
        target: "amount",
        fn: "sum",
      }),
    ).toEqual({
      relation: "client",
      target: "amount",
      fn: "sum",
    });
    expect(
      parseColumnConfig("lookup", {
        relation: "client",
        target: "name",
        fn: undefined,
      }),
    ).toEqual({
      relation: "client",
      target: "name",
    });
    expect(parseColumnConfig("text", null)).toEqual({});
  });

  it("rejects unknown keys and bad values", () => {
    expect(() => parseColumnConfig("text", { options: ["A"] })).toThrow(
      "Invalid column",
    );
    expect(() =>
      parseColumnConfig("single_select", { options: ["A", "A"] }),
    ).toThrow("Invalid column");
    expect(() =>
      parseColumnConfig("number", { number: { precision: 12 } }),
    ).toThrow("Invalid column");
    // A number's bounds are exact decimals, the smallest first, and its
    // default lies between them (ADR 0141).
    expect(
      parseColumnConfig("number", { min: "0", max: "10.5", defaultValue: 0 }),
    ).toMatchObject({ min: "0", max: "10.5" });
    expect(() =>
      parseColumnConfig("number", { min: "0", defaultValue: -1 }),
    ).toThrow("Invalid default");
    expect(
      parseColumnConfig("date", { min: "2020-01-01", max: "2026-12-31" }),
    ).toMatchObject({ min: "2020-01-01", max: "2026-12-31" });
    expect(
      parseColumnConfig("datetime", {
        min: "2026-01-01T00:00:00Z",
        max: "2026-01-01T01:00:00+01:00",
      }),
    ).toMatchObject({ max: "2026-01-01T01:00:00+01:00" });
    for (const [fieldType, config] of [
      ["date", { min: "2026-02-01", max: "2026-01-01" }],
      ["date", { min: "01/01/2026" }],
      ["date", { min: "2026-02-31" }],
      ["datetime", { min: "2026-01-01" }],
      [
        "datetime",
        { min: "2026-06-01T00:00:00Z", max: "2026-01-01T00:00:00Z" },
      ],
      ["datetime", { max: "2026-01-01T00:00:00" }],
    ] as const) {
      expect(() => parseColumnConfig(fieldType, config)).toThrow(
        "Invalid column",
      );
    }
    for (const config of [
      { min: "2", max: "1" },
      { min: "1e3" },
      { min: 0 },
      { nonNegative: true },
    ]) {
      expect(() => parseColumnConfig("number", config)).toThrow(
        "Invalid column",
      );
    }
    // A short text's mask and length, which its default fits.
    expect(
      parseColumnConfig("text", {
        mask: "AA-##",
        maxLength: 5,
        defaultValue: "FR-01",
      }),
    ).toMatchObject({ mask: "AA-##", maxLength: 5 });
    for (const config of [
      { mask: "AA-##", defaultValue: "FR" },
      { maxLength: 2, defaultValue: "abc" },
    ]) {
      expect(() => parseColumnConfig("text", config)).toThrow(
        "Invalid default",
      );
    }
    for (const config of [
      { mask: "" },
      { mask: "A\\" },
      { maxLength: 0 },
      { maxLength: 4_001 },
      { min: "0" },
    ]) {
      expect(() => parseColumnConfig("text", config)).toThrow("Invalid column");
    }
    expect(() =>
      parseColumnConfig("datetime", { date: { timeZone: "Mars/Base" } }),
    ).toThrow("Invalid column");
  });

  it("accepts appearance for selects and boolean, and rejects a bad one", () => {
    expect(
      parseColumnConfig("single_select", {
        options: ["Open"],
        appearance: "radio",
      }),
    ).toMatchObject({ appearance: "radio" });
    expect(
      parseColumnConfig("multi_select", {
        options: ["A"],
        appearance: "checklist",
      }),
    ).toMatchObject({ appearance: "checklist" });
    expect(
      parseColumnConfig("boolean", { appearance: "switch" }),
    ).toMatchObject({ appearance: "switch" });
    expect(
      parseColumnConfig("rating", {
        ratingMax: 5,
        ratingIcon: "heart",
        ratingColor: "pink",
      }),
    ).toEqual({
      ratingMax: 5,
      ratingIcon: "heart",
      ratingColor: "pink",
    });
    expect(() =>
      parseColumnConfig("single_select", {
        options: ["A"],
        appearance: "checklist",
      }),
    ).toThrow("Invalid column");
    expect(() => parseColumnConfig("boolean", { appearance: "badge" })).toThrow(
      "Invalid column",
    );
  });

  it("draws a short text as a code, where a field holds one", () => {
    // The field's own value, a link, a number the table gives, the row's
    // id, or what a formula makes of another field.
    for (const fieldType of ["text", "url", "autonumber", "row_id"] as const) {
      expect(parseColumnConfig(fieldType, { appearance: "qr" })).toEqual({
        appearance: "qr",
      });
    }
    expect(
      parseColumnConfig("formula", {
        expr: { op: "col", name: "reference" },
        appearance: "barcode",
      }),
    ).toMatchObject({ appearance: "barcode" });
    expect(parseColumnConfig("text", {})).toEqual({});
    // A code is one of the two, and a field that holds no short text
    // takes none.
    expect(() =>
      parseColumnConfig("text", { appearance: "datamatrix" }),
    ).toThrow("Invalid column");
    expect(() => parseColumnConfig("long_text", { appearance: "qr" })).toThrow(
      "Invalid column",
    );
    expect(() =>
      parseColumnConfig("number", { appearance: "barcode" }),
    ).toThrow("Invalid column");
  });
});

describe("rollupFitsTarget", () => {
  it("holds every function that computes on numbers to numbers", () => {
    for (const fn of [
      "sum",
      "avg",
      "sum_distinct",
      "avg_distinct",
      "std_dev",
      "variance",
      "std_dev_pop",
      "variance_pop",
    ] as const) {
      expect(rollupFitsTarget(fn, "rating")).toBe(true);
      expect(rollupFitsTarget(fn, "autonumber")).toBe(true);
      expect(rollupFitsTarget(fn, "text")).toBe(false);
      expect(rollupFitsTarget(fn, "lookup")).toBe(true);
    }
  });

  it("finds the first and last of any date, and of nothing else", () => {
    for (const fn of ["earliest", "latest"] as const) {
      for (const target of [
        "date",
        "datetime",
        "created_time",
        "last_modified_time",
      ] as const) {
        expect(rollupFitsTarget(fn, target)).toBe(true);
      }
      expect(rollupFitsTarget(fn, "number")).toBe(false);
    }
  });

  it("computes numbers on numbers, durations, and checkboxes", () => {
    for (const fn of ["sum", "avg", "std_dev_pop", "variance_pop"] as const) {
      expect(rollupFitsTarget(fn, "number")).toBe(true);
      expect(rollupFitsTarget(fn, "duration")).toBe(true);
      // A checked box counts 1.
      expect(rollupFitsTarget(fn, "boolean")).toBe(true);
      expect(rollupFitsTarget(fn, "text")).toBe(false);
      expect(rollupFitsTarget(fn, "date")).toBe(false);
    }
  });

  it("keeps dates for dates, and lets computed fields choose", () => {
    expect(rollupFitsTarget("earliest", "datetime")).toBe(true);
    expect(rollupFitsTarget("latest", "number")).toBe(false);
    expect(rollupFitsTarget("sum", "formula")).toBe(true);
    expect(rollupFitsTarget("sum", "rollup")).toBe(true);
    expect(rollupFitsTarget("concatenate", "text")).toBe(true);
    expect(rollupFitsTarget("count", "attachment")).toBe(true);
  });
});

describe("a field's settings, value by value", () => {
  const refused =
    (fieldType: Parameters<typeof parseColumnConfig>[0]) => (config: unknown) =>
      expect(() => parseColumnConfig(fieldType, config)).toThrow(
        "Invalid column",
      );

  it("takes a time zone by its name, never an offset nor a name unknown", () => {
    for (const zone of [
      "UTC",
      "GMT",
      "Europe/Paris",
      "America/Argentina/Buenos_Aires",
      "Etc/GMT+5",
    ]) {
      expect(isTimeZone(zone)).toBe(true);
    }
    // An offset's sign reads the other way round in a database's zone.
    for (const zone of ["+05:00", "-0300", "Etc/Unknown", "Europe/Paris "]) {
      expect(isTimeZone(zone)).toBe(false);
    }
    expect(
      parseColumnConfig("datetime", {
        date: { timeZone: "Europe/Paris", format: "eu", hour12: false },
      }),
    ).toEqual({
      date: { timeZone: "Europe/Paris", format: "eu", hour12: false },
    });
    refused("datetime")({ date: { timeZone: "+05:00" } });
  });

  it.each(["iso", "eu", "us", "long", "relative"])(
    "writes a date the %s way",
    (format) => {
      expect(parseColumnConfig("date", { date: { format } })).toEqual({
        date: { format },
      });
    },
  );

  it("writes a number as a decimal, a percent or an amount in a currency", () => {
    for (const number of [
      { style: "decimal", precision: 0, thousands: true },
      { style: "percent", precision: 8 },
      { style: "currency", currency: "EUR" },
    ]) {
      expect(parseColumnConfig("number", { number })).toEqual({ number });
    }
    for (const currency of ["EURO", "1EUR", "eur", "EU"]) {
      refused("number")({ number: { style: "currency", currency } });
    }
    refused("number")({ number: { style: "scientific" } });
  });

  it("reads a choice's name without its spaces, once", () => {
    expect(
      parseColumnConfig("single_select", {
        options: [{ name: " Red ", color: "red" }],
      }),
    ).toEqual({ options: [{ name: "Red", color: "red" }] });
    refused("single_select")({
      options: [
        { name: " Red", color: "red" },
        { name: "Red", color: "blue" },
      ],
    });
    refused("multi_select")({ options: [{ name: "   ", color: "red" }] });
  });

  it("names a lookup's link and field as a column is named", () => {
    expect(
      parseColumnConfig("lookup", { relation: "_client2", target: "name" }),
    ).toEqual({ relation: "_client2", target: "name" });
    for (const relation of ["Client", "client-x", "1client", "a".repeat(64)]) {
      refused("lookup")({ relation, target: "name" });
      refused("rollup")({ relation: "client", target: relation, fn: "sum" });
    }
  });

  it("offers a link's rows from a shared view or by a filter, never both", () => {
    const view = "00000000-0000-4000-8000-000000000001";
    const filter = {
      conjunction: "and",
      conditions: [{ column: "salary", op: "gt", value: 1 }],
    };
    for (const selectFrom of [{ view }, { filter }]) {
      expect(
        parseColumnConfig("relation_many_to_many", { selectFrom }),
      ).toEqual({ selectFrom });
    }
    for (const selectFrom of [{ view, filter }, { view: "list" }, {}]) {
      refused("relation_one_to_many")({ selectFrom });
    }
  });

  const onName = {
    conjunction: "and",
    conditions: [{ column: "name", op: "is", value: "A" }],
  };

  it.each([
    ["duration", { durationFormat: "h:mm:ss" }],
    ["user", { multiple: true, notify: false }],
    [
      "relation_one_to_many",
      { inverseOf: "00000000-0000-4000-8000-000000000003" },
    ],
    ["long_text", { richText: true, defaultValue: "Hello" }],
    ["created_time", { date: { format: "iso" } }],
    ["last_modified_time", { date: { format: "relative" } }],
    ["last_modified_time", { watch: ["status", "due"] }],
    ["last_modified_by", { watch: ["status"] }],
    [
      "single_select",
      { options: [{ name: "Red", color: "red" }], defaultValue: "Red" },
    ],
    ["number", { max: "10" }],
    ["number", { min: "5", max: "5", defaultValue: 5 }],
    ["lookup", { relation: "client", target: "name", filter: onName }],
    [
      "rollup",
      { relation: "client", target: "amount", fn: "sum", filter: onName },
    ],
  ] as const)("takes a %s's own settings: %j", (fieldType, config) => {
    expect(parseColumnConfig(fieldType, config)).toEqual(config);
  });

  it("follows each field once, and keeps no empty list of them", () => {
    expect(
      parseColumnConfig("last_modified_time", { watch: ["due", "due"] }),
    ).toEqual({ watch: ["due"] });
    expect(parseColumnConfig("last_modified_by", { watch: [] })).toEqual({});
  });

  it("refuses to follow what is no field's name, or from another type", () => {
    refused("last_modified_time")({ watch: ['due"; drop'] });
    refused("last_modified_by")({ watch: "due" });
    refused("created_time")({ watch: ["due"] });
  });

  it("refuses a default a number cannot hold, and choices that are no list", () => {
    expect(() => parseColumnConfig("number", { defaultValue: 1e300 })).toThrow(
      "Invalid default",
    );
    refused("single_select")({ options: "Red" });
  });

  it("reads settings that are no object as none", () => {
    expect(parseColumnConfig("text", "mask")).toEqual({});
    expect(parseColumnConfig("text", ["mask"])).toEqual({});
    expect(selectOptionNames({})).toEqual([]);
    expect(Object.keys(linkColumnConfig({}))).toEqual([]);
  });

  it("keeps a short text's empty default, whatever its mask", () => {
    expect(
      parseColumnConfig("text", { mask: "###", defaultValue: "" }),
    ).toEqual({ mask: "###", defaultValue: "" });
    expect(() =>
      parseColumnConfig("text", { mask: "###", defaultValue: "12" }),
    ).toThrow("Invalid default");
  });
});

describe("a button's settings", () => {
  const automationId = "00000000-0000-4000-8000-000000000002";
  const url = "https://example.org/{{record_id}}";

  it("opens an address, or runs automations, and says which in a label", () => {
    expect(
      parseColumnConfig("button", {
        button: { label: " Open ", action: "open_url", url: ` ${url} ` },
      }),
    ).toEqual({ button: { label: "Open", action: "open_url", url } });
    for (const button of [
      { label: "x".repeat(40), action: "open_url", url: "x".repeat(2_000) },
      { label: "Run", action: "run_automation", automationId },
      // The automations whose trigger is this button.
      { label: "Run", action: "run_automation" },
      // On some rows alone, and once it has asked.
      {
        label: "Approve",
        action: "run_automation",
        when: {
          conjunction: "and",
          conditions: [{ column: "state", op: "is", value: "Submitted" }],
        },
        confirm: "x".repeat(200),
      },
    ]) {
      expect(parseColumnConfig("button", { button })).toEqual({ button });
    }
  });

  it.each([
    ["no address to open", { label: "Open", action: "open_url" }],
    ["an empty address", { label: "Open", action: "open_url", url: "   " }],
    [
      "an address and an automation",
      { label: "Open", action: "open_url", url, automationId },
    ],
    [
      "an address for automations",
      { label: "Run", action: "run_automation", url },
    ],
    ["an empty label", { label: "   ", action: "open_url", url }],
    ["a label too long", { label: "x".repeat(41), action: "open_url", url }],
    [
      "an address too long",
      { label: "Open", action: "open_url", url: "x".repeat(2_001) },
    ],
    ["another action", { label: "Open", action: "close", url }],
    [
      "a question too long",
      { label: "Open", action: "open_url", url, confirm: "x".repeat(201) },
    ],
    [
      "an empty question",
      { label: "Open", action: "open_url", url, confirm: " " },
    ],
    [
      "a condition that is none",
      { label: "Open", action: "open_url", url, when: { column: "state" } },
    ],
  ])("refuses %s", (_, button) => {
    expect(() => parseColumnConfig("button", { button })).toThrow(
      "Invalid column",
    );
  });
});

describe("the kinds of file a field takes", () => {
  it("keeps those it knows, each once", () => {
    expect(parseColumnConfig("attachment", {})).toEqual({});
    expect(
      parseColumnConfig("attachment", { accepts: ["pdf", "image"] }),
    ).toEqual({ accepts: ["pdf", "image"] });
    for (const accepts of [[], ["pdf", "pdf"], ["archive"], "pdf"]) {
      expect(() => parseColumnConfig("attachment", { accepts })).toThrow(
        "Invalid column",
      );
    }
    expect(() => parseColumnConfig("text", { accepts: ["pdf"] })).toThrow(
      "Invalid column",
    );
  });
});

describe("a field's settings on a public link", () => {
  it("keeps how values are drawn, and nothing else", () => {
    const kept = linkColumnConfig({
      options: [{ name: "A", color: "red" }],
      preventNewOptions: true,
      appearance: "badge",
      number: { precision: 2, style: "currency", currency: "EUR" },
      min: "0",
      max: "10",
      maxLength: 8,
      mask: "AA-####",
      date: { format: "eu" },
      durationFormat: "h:mm",
      ratingMax: 5,
      ratingIcon: "star",
      ratingColor: "red",
      multiple: true,
      accepts: ["image"],
      richText: true,
      expr: { op: "col", name: "salary" },
      relation: "link",
      target: "salary",
      fn: "sum",
      defaultValue: "91234",
      notify: true,
      inverseOf: "00000000-0000-4000-8000-000000000000",
      selectFrom: {
        filter: {
          conjunction: "and",
          conditions: [{ column: "salary", op: "gt", value: 91234 }],
        },
      },
      filter: {
        conjunction: "and",
        conditions: [{ column: "salary", op: "gt", value: 91234 }],
      },
      button: { label: "Go", action: "open_url", url: "https://example.org" },
    });
    expect(Object.keys(kept).sort()).toEqual(
      [
        "accepts",
        "appearance",
        "date",
        "durationFormat",
        "mask",
        "max",
        "maxLength",
        "min",
        "multiple",
        "number",
        "options",
        "preventNewOptions",
        "ratingColor",
        "ratingIcon",
        "ratingMax",
        "richText",
      ].sort(),
    );
    expect(JSON.stringify(kept)).not.toContain("91234");
    expect(JSON.stringify(kept)).not.toContain("salary");
  });
});

describe("a field's settings under a reader's field rules", () => {
  const rules = {
    hidden: (name: string) => name === "salary",
    linkedHidden: (name: string) => name === "secret",
    seenWhole: (names: readonly string[]) => !names.includes("salary"),
  };
  const onSecret = {
    conjunction: "and" as const,
    conditions: [{ column: "secret", op: "is" as const, value: "S3" }],
  };

  it("takes out a formula that reads a hidden field", () => {
    const kept = readerColumnConfig(
      {
        expr: {
          op: "gt",
          left: { op: "col", name: "salary" },
          right: { op: "num", value: 91234 },
        },
        number: { precision: 2 },
      } as never,
      rules,
    );
    expect(kept.expr).toBeUndefined();
    expect(kept.number).toEqual({ precision: 2 });
  });

  it("keeps a formula on fields the reader sees", () => {
    const config = { expr: { op: "col", name: "title" } } as never;
    expect(readerColumnConfig(config, rules)).toEqual(config);
  });

  it("names the fields followed that the reader sees, and says there are some", () => {
    expect(readerColumnConfig({ watch: ["title", "salary"] }, rules)).toEqual({
      watch: ["title"],
    });
    expect(readerColumnConfig({ watch: ["salary"] }, rules)).toEqual({
      watch: [],
    });
    expect(readerColumnConfig({}, rules)).toEqual({});
  });

  it("takes out a formula that reads a hidden field beside others", () => {
    const kept = readerColumnConfig(
      {
        expr: {
          op: "gt",
          left: { op: "col", name: "title" },
          right: { op: "col", name: "salary" },
        },
      } as never,
      rules,
    );
    expect(kept.expr).toBeUndefined();
  });

  it("takes out a lookup through or onto a hidden field", () => {
    for (const config of [
      { relation: "salary", target: "name" },
      { relation: "link", target: "secret", fn: "sum" as const },
    ]) {
      const kept = readerColumnConfig(config, rules);
      expect(kept.relation).toBeUndefined();
      expect(kept.target).toBeUndefined();
      expect(kept.fn).toBeUndefined();
    }
  });

  it("keeps a lookup but not its condition on a hidden field", () => {
    const kept = readerColumnConfig(
      { relation: "link", target: "name", filter: onSecret },
      rules,
    );
    expect(kept).toEqual({ relation: "link", target: "name" });
    // One condition on a hidden field among others is enough.
    const beside = readerColumnConfig(
      {
        relation: "link",
        target: "name",
        filter: {
          conjunction: "or",
          conditions: [
            { column: "name", op: "is", value: "A" },
            ...onSecret.conditions,
          ],
        },
      },
      rules,
    );
    expect(beside).toEqual({ relation: "link", target: "name" });
  });

  it("keeps a lookup's condition on fields the reader sees", () => {
    const config = {
      relation: "link",
      target: "name",
      filter: {
        conjunction: "and" as const,
        conditions: [{ column: "name", op: "is" as const, value: "A" }],
      },
    };
    expect(readerColumnConfig(config, rules)).toEqual(config);
  });

  it("keeps a button but not its condition on a hidden field", () => {
    const button = {
      label: "Approve",
      action: "run_automation" as const,
      confirm: "Sure?",
    };
    const seen = {
      conjunction: "and" as const,
      conditions: [{ column: "title", op: "is" as const, value: "A" }],
    };
    expect(
      readerColumnConfig({ button: { ...button, when: seen } }, rules),
    ).toEqual({ button: { ...button, when: seen } });
    // Part of it would say that it acts where it does not.
    expect(
      readerColumnConfig(
        {
          button: {
            ...button,
            when: {
              conjunction: "and",
              conditions: [
                ...seen.conditions,
                { column: "salary", op: "gt", value: 91234 },
              ],
            },
          },
        },
        rules,
      ),
    ).toEqual({ button });
  });

  it("keeps a link's selection without its conditions on a hidden field", () => {
    const kept = readerColumnConfig(
      {
        selectFrom: {
          filter: {
            conjunction: "and",
            conditions: [
              { column: "secret", op: "is", value: "S3" },
              { column: "name", op: "is", value: "A" },
            ],
          },
        },
      },
      rules,
    );
    expect(JSON.stringify(kept)).not.toContain("secret");
    expect(JSON.stringify(kept)).toContain('"name"');
  });

  it("empties a button's address where it names a hidden field", () => {
    const kept = readerColumnConfig(
      {
        button: {
          label: "Open",
          action: "open_url",
          url: "https://example.org/{{ salary }}/{{title}}/{{salary}}/{{  salary  }}",
        },
      },
      rules,
    );
    expect(kept.button?.url).toBe("https://example.org//{{title}}//");
  });
});

describe("a list's default", () => {
  const list = (defaultValue: string | undefined, ...names: string[]) => ({
    options: names.map((name) => ({ name, color: "gray" as const })),
    ...(defaultValue === undefined ? {} : { defaultValue }),
  });

  it("stays while it is one of the options, or where there is none", () => {
    for (const config of [list("Open", "Open", "Done"), list(undefined, "A")]) {
      expect(withOptionDefault(config, undefined)).toEqual(config);
    }
  });

  it("follows its option when it is renamed, and goes with it when taken out", () => {
    const renames = [{ from: "Open", to: "Opened" }];
    expect(
      withOptionDefault(list("Open", "Opened", "Done"), "Open", renames),
    ).toEqual(list("Opened", "Opened", "Done"));
    expect(withOptionDefault(list("Open", "Done"), "Open")).toEqual(
      list(undefined, "Done"),
    );
    expect(withOptionDefault(list("Open", "Done"), "Open", renames)).toEqual(
      list(undefined, "Done"),
    );
  });

  it("stays the option it named when another takes its name", () => {
    const swap = [
      { from: "Open", to: "Done" },
      { from: "Done", to: "Open" },
    ];
    expect(
      withOptionDefault(list("Open", "Done", "Open"), "Open", swap),
    ).toEqual(list("Done", "Done", "Open"));
  });

  it("is refused when it is new and no option", () => {
    expect(() => withOptionDefault(list("Closed", "Open"), "Open")).toThrow(
      "Invalid default",
    );
    expect(() =>
      withOptionDefault({ ...list(undefined, "1"), defaultValue: 1 }, "1"),
    ).toThrow("Invalid default");
  });
});

describe("a field's settings from before its bounds (ADR 0141)", () => {
  it("reads a number that refused negatives as one whose smallest value is 0", () => {
    expect(
      settingsFromBefore("number", {
        nonNegative: true,
        number: { precision: 2 },
      }),
    ).toEqual({
      min: "0",
      number: { precision: 2 },
    });
    expect(settingsFromBefore("number", { nonNegative: false })).toEqual({});
    expect(
      settingsFromBefore("number", { nonNegative: true, min: "5" }),
    ).toEqual({ min: "5" });
    expect(settingsFromBefore("text", { appearance: "plain" })).toEqual({
      appearance: "plain",
    });
    // Only a number had that setting.
    expect(settingsFromBefore("rating", { nonNegative: true })).toEqual({});
  });

  it("says a number's bounds in no language", () => {
    expect(boundsText({ min: "0", max: "120" })).toBe("0 – 120");
    expect(boundsText({ min: "0" })).toBe("≥ 0");
    expect(boundsText({ max: "120" })).toBe("≤ 120");
    expect(boundsText({})).toBe("≤ ");
  });
});
