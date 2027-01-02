import {
  FIELD_LABEL_CHARS,
  type FieldType,
  type FilterGroup,
  type Locale,
  OPTION_COLORS,
} from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import {
  codeAppearance,
  configOf,
  conversionAsksFirst,
  conversionTimeZone,
  convertsValues,
  defaultForType,
  draftOf as draftIn,
  draftOver,
  draftProblems,
  fieldRequest,
  formulaConfigOf,
  listToFill,
  nextMain,
  misnamedOptions,
  moveOption,
  optionsNamed,
  readsAs,
  typesOffered,
  type FieldDraft,
  withProposed,
} from "./field-draft";

function column(partial: Partial<CatalogColumn>): CatalogColumn {
  return {
    id: "c1",
    name: "field",
    label: "Field",
    description: null,
    fieldType: "text",
    kind: "text",
    isPrimary: false,
    isUnique: false,
    required: false,
    requireReason: false,
    controlPlane: false,
    config: {},
    relation: null,
    formulaSource: null,
    limits: [],
    ...partial,
  } as CatalogColumn;
}

function tableOf(partial: Partial<CatalogTable> = {}): CatalogTable {
  return {
    id: "t1",
    name: "Samples",
    external: null,
    columns: [],
    ...partial,
  } as CatalogTable;
}

/** The dialog as it opens in English. */
const draftOf = (
  editing: CatalogColumn | null,
  held: CatalogTable,
  tables: readonly CatalogTable[],
  starts?: FieldType,
) => draftIn(editing, held, tables, "en", starts);

const table = tableOf();
const other = tableOf({ id: "t2", name: "Projects" });
const tables = [table, other];
const fresh = (change: Partial<FieldDraft> = {}): FieldDraft => ({
  ...draftOf(null, table, tables),
  ...change,
});

describe("draftOf", () => {
  it("opens a new field as a text, its links reaching another table", () => {
    const draft = draftOf(null, table, tables);
    expect(draft).toMatchObject({
      label: "",
      fieldType: "text",
      currency: "EUR",
      dateFormat: "eu",
      ratingMax: "5",
      notify: true,
      linkTable: "t2",
      linkMultiple: true,
      twoWay: true,
    });
    // A client's table takes a computed field first.
    const client = tableOf({ external: {} as CatalogTable["external"] });
    expect(draftOf(null, client, [client]).fieldType).toBe("formula");
    // Asked by a view that lacks its field, it opens on that field's type.
    expect(draftOf(null, table, tables, "place").fieldType).toBe("place");
    expect(draftOf(null, client, [client], "place").fieldType).toBe("formula");
    // With no other table, a link reaches its own.
    expect(draftOf(null, table, [table]).linkTable).toBe("t1");
  });

  it("opens a field with what it holds", () => {
    const draft = draftOf(
      column({
        label: "Price",
        fieldType: "number",
        isUnique: true,
        requireReason: true,
        config: {
          number: { precision: 2, style: "currency", currency: "USD" },
          min: "0",
          max: "999.99",
        },
      }),
      table,
      tables,
    );
    expect(draft).toMatchObject({
      label: "Price",
      fieldType: "number",
      unique: true,
      requireReason: true,
      precision: "2",
      numberStyle: "currency",
      currency: "USD",
      numberMin: "0",
      numberMax: "999.99",
    });
    // A link, whichever its kind, opens as a link; an option keeps the
    // name it was stored under.
    expect(
      draftOf(column({ fieldType: "relation_many_to_many" }), table, tables)
        .fieldType,
    ).toBe("link");
    expect(
      draftOf(
        column({
          fieldType: "single_select",
          config: { options: [{ name: "Open", color: "gray" }] },
        }),
        table,
        tables,
      ).options,
    ).toEqual([{ name: "Open", color: "gray", original: "Open", id: "Open" }]);
  });
  it("opens a new field on its defaults", () => {
    expect(draftOf(null, table, tables)).toMatchObject({
      description: "",
      unique: false,
      primary: false,
      appearance: "",
      numberMin: "",
      numberMax: "",
      textMaxLength: "",
      textMask: "",
      ratingIcon: "star",
      ratingColor: "",
      durationFormat: "h:mm",
      multiple: false,
      formula: "",
      buttonAction: "open_url",
      buttonUrl: "",
      relation: "",
      targetColumn: "",
      rollupFn: "count",
      linkedFilter: { conjunction: "and", conditions: [] },
    });
  });

  it("opens each type with the settings it holds", () => {
    const open = (partial: Partial<CatalogColumn>) =>
      draftOf(column(partial), table, tables);
    expect(
      open({
        fieldType: "text",
        description: "The order's reference",
        isPrimary: true,
        config: { appearance: "qr", maxLength: 40, mask: "AA-####" },
      }),
    ).toMatchObject({
      description: "The order's reference",
      primary: true,
      appearance: "qr",
      textMaxLength: "40",
      textMask: "AA-####",
    });
    // A setting of the wrong kind is no setting.
    expect(
      open({
        fieldType: "text",
        config: {
          maxLength: "40",
          mask: 7,
          min: 1,
        } as unknown as CatalogColumn["config"],
      }),
    ).toMatchObject({ textMaxLength: "", textMask: "", numberMin: "" });
    expect(
      open({
        fieldType: "rating",
        config: { ratingMax: 3, ratingIcon: "heart", ratingColor: "red" },
      }),
    ).toMatchObject({
      ratingMax: "3",
      ratingIcon: "heart",
      ratingColor: "red",
    });
    expect(
      open({ fieldType: "duration", config: { durationFormat: "h:mm:ss" } }),
    ).toMatchObject({ durationFormat: "h:mm:ss" });
    expect(
      open({ fieldType: "user", config: { multiple: true } }),
    ).toMatchObject({ multiple: true });
    expect(
      open({ fieldType: "formula", formulaSource: "{amount} * 2" }),
    ).toMatchObject({ formula: "{amount} * 2" });
    expect(
      open({
        fieldType: "button",
        config: {
          button: {
            label: "Send",
            action: "run_automation",
            url: "https://example.org/a",
            color: "red",
            confirm: "Sure?",
          },
        },
      }),
    ).toMatchObject({
      buttonConfirm: "Sure?",
      buttonWhen: { conjunction: "and", conditions: [] },
      buttonLabel: "Send",
      buttonAction: "run_automation",
      buttonUrl: "https://example.org/a",
      buttonColor: "red",
    });
    const filter = {
      conjunction: "or" as const,
      conditions: [{ column: "name", op: "is" as const, value: "Apollo" }],
    };
    expect(
      open({
        fieldType: "rollup",
        config: { relation: "project", target: "budget", fn: "sum", filter },
      }),
    ).toMatchObject({
      relation: "project",
      targetColumn: "budget",
      rollupFn: "sum",
      linkedFilter: filter,
    });
  });
});

describe("the currency a field starts in", () => {
  const money = (currency?: string) =>
    column({
      fieldType: "number",
      config: { number: { style: "currency", ...(currency && { currency }) } },
    });
  const holding = (id: string, columns: CatalogColumn[]) =>
    tableOf({ id, columns });

  it("is the one most money of the table is in, then of the others", () => {
    const own = holding("t1", [money("USD"), money("GBP"), money("GBP")]);
    const others = [
      holding("t2", [money("CHF"), money("CHF"), money("CHF"), money("CHF")]),
    ];
    expect(draftOf(null, own, [own, ...others]).currency).toBe("GBP");
    const bare = holding("t3", [column({ fieldType: "number" })]);
    expect(draftOf(null, bare, [own, bare, ...others]).currency).toBe("CHF");
  });

  it("is the euro while no field holds money, or for one that names none", () => {
    expect(draftOf(null, table, tables).currency).toBe("EUR");
    // Such a field is drawn in euros: its dialog says so.
    const own = holding("t1", [money("USD"), money()]);
    expect(draftOf(money(), own, [own]).currency).toBe("EUR");
    // A plain number turned into money starts as a new field does.
    const plain = column({ fieldType: "number" });
    expect(draftOf(plain, own, [own]).currency).toBe("USD");
  });
});

describe("typesOffered", () => {
  it("offers every type for a new field of TableurDB's own table", () => {
    const types = typesOffered(null, table);
    expect(types).toEqual(
      expect.arrayContaining(["text", "number", "link", "formula", "button"]),
    );
  });

  it("offers a client's table computed fields, and stored ones only beside it", () => {
    const closed = tableOf({
      external: { enrichable: false } as CatalogTable["external"],
    });
    expect(typesOffered(null, closed).sort()).toEqual(
      ["button", "formula", "lookup", "rollup", "row_id"].sort(),
    );
    const open = tableOf({
      external: { enrichable: true } as CatalogTable["external"],
    });
    expect(typesOffered(null, open)).toContain("text");
    expect(typesOffered(null, open)).not.toContain("link");
  });

  it("keeps a field's type, or offers those its values convert to", () => {
    expect(typesOffered(column({ fieldType: "text" }), table)).toEqual(
      expect.arrayContaining(["text", "number", "date", "single_select"]),
    );
    expect(typesOffered(column({ fieldType: "text" }), table)).not.toContain(
      "formula",
    );
    for (const fieldType of ["formula", "lookup", "rollup"] as const) {
      expect(typesOffered(column({ fieldType }), table)).toEqual([fieldType]);
    }
    expect(
      typesOffered(column({ fieldType: "relation_one_to_many" }), table),
    ).toEqual(["link"]);
    expect(typesOffered(column({ fieldType: "user" }), table)).toEqual([
      "user",
    ]);
  });
  it("keeps the type of a client's field: its database holds it", () => {
    const client = tableOf({
      external: { enrichable: true } as CatalogTable["external"],
    });
    expect(typesOffered(column({ fieldType: "text" }), client)).toEqual([
      "text",
    ]);
  });
});

describe("configOf", () => {
  it("keeps the named options, trimmed, and how the list is drawn", () => {
    expect(
      configOf(
        fresh({
          fieldType: "single_select",
          appearance: "radio",
          options: [
            { name: " Open ", color: "gray" },
            { name: "  ", color: "red" },
          ],
        }),
        {},
      ),
    ).toEqual({
      options: [{ name: "Open", color: "gray" }],
      appearance: "radio",
    });
    // A way of drawing that another type has is not kept.
    expect(
      configOf(fresh({ fieldType: "multi_select", appearance: "radio" }), {}),
    ).toEqual({ options: [] });
  });

  it("writes a number's format, with its currency only as money", () => {
    expect(
      configOf(
        fresh({
          fieldType: "number",
          numberStyle: "currency",
          precision: "2",
          currency: "USD",
          numberMin: " 0.5 ",
          numberMax: "",
        }),
        {},
      ),
    ).toEqual({
      number: { precision: 2, style: "currency", currency: "USD" },
      min: "0.5",
    });
    expect(
      configOf(
        fresh({ fieldType: "text", textMaxLength: "7", textMask: "AA-####" }),
        {},
      ),
    ).toEqual({ maxLength: 7, mask: "AA-####" });
    expect(configOf(fresh({ fieldType: "number" }), {})).toEqual({
      number: { style: "decimal" },
    });
  });

  it("writes a rating, people, a button, a date, and a duration", () => {
    expect(
      configOf(
        fresh({
          fieldType: "rating",
          ratingMax: "3",
          ratingIcon: "heart",
          ratingColor: "red",
        }),
        {},
      ),
    ).toEqual({ ratingMax: 3, ratingIcon: "heart", ratingColor: "red" });
    expect(configOf(fresh({ fieldType: "rating" }), {})).toEqual({
      ratingMax: 5,
    });
    expect(
      configOf(fresh({ fieldType: "user", multiple: true, notify: false }), {}),
    ).toEqual({ multiple: true, notify: false });
    const changed = fresh({ fieldType: "last_modified_by" });
    expect(configOf(changed, {})).toEqual({});
    expect(configOf({ ...changed, watch: ["price"] }, {})).toEqual({
      watch: ["price"],
    });
    // A date the row is given has no bounds: the server takes none.
    const dated = fresh({
      fieldType: "last_modified_time",
      watch: ["price"],
      dateMin: "2026-01-01",
    });
    expect(configOf(dated, {})).toEqual({
      date: { format: "eu" },
      watch: ["price"],
    });
    expect(configOf({ ...dated, fieldType: "created_time" }, {})).toEqual({
      date: { format: "eu" },
    });
    const files = fresh({ fieldType: "attachment" });
    expect(configOf(files, {})).toEqual({});
    expect(configOf({ ...files, accepts: ["image", "pdf"] }, {})).toEqual({
      accepts: ["image", "pdf"],
    });
    expect(
      configOf(
        fresh({
          fieldType: "button",
          label: "Go",
          buttonUrl: " https://example.org/{{record_id}} ",
        }),
        {},
      ),
    ).toEqual({
      button: {
        label: "Go",
        color: "blue",
        action: "open_url",
        url: "https://example.org/{{record_id}}",
      },
    });
    expect(
      configOf(
        fresh({ fieldType: "button", buttonAction: "run_automation" }),
        {},
      ).button,
    ).toEqual({ label: "Action", color: "blue", action: "run_automation" });
    // The rows it acts on, and what it asks, when they are said.
    const when: FilterGroup = {
      conjunction: "and",
      conditions: [{ column: "state", op: "is", value: "Submitted" }],
    };
    expect(
      configOf(
        fresh({
          fieldType: "button",
          buttonAction: "run_automation",
          buttonWhen: when,
          buttonConfirm: " Sure? ",
        }),
        {},
      ).button,
    ).toMatchObject({ when, confirm: "Sure?" });
    expect(
      configOf(fresh({ fieldType: "date", dateFormat: "iso" }), {}),
    ).toEqual({ date: { format: "iso" } });
    expect(
      configOf(
        fresh({
          fieldType: "date",
          dateFormat: "iso",
          dateMin: "2020-01-01",
          dateMax: "2026-12-31",
        }),
        {},
      ),
    ).toEqual({
      date: { format: "iso" },
      min: "2020-01-01",
      max: "2026-12-31",
    });
    expect(
      configOf(
        fresh({
          fieldType: "datetime",
          dateMin: "2026-01-01T00:00:00Z",
        }),
        {},
      ),
    ).toMatchObject({ min: "2026-01-01T00:00:00Z" });
    expect(
      configOf(fresh({ fieldType: "duration", durationFormat: "h:mm:ss" }), {}),
    ).toEqual({ durationFormat: "h:mm:ss" });
  });

  it("sends a text's default as typed, and draws a code only where a field holds one", () => {
    expect(
      configOf(
        fresh({ fieldType: "text", appearance: "qr", defaultValue: " n/a" }),
        {},
      ),
    ).toEqual({ defaultValue: " n/a", appearance: "qr" });
    expect(
      codeAppearance(fresh({ fieldType: "number", appearance: "qr" })),
    ).toBeNull();
    expect(configOf(fresh({ fieldType: "long_text" }), {})).toEqual({});
  });
  it("sends the default of each type as the server keeps it", () => {
    const sent = (
      fieldType: string,
      defaultValue: string,
      stored: Record<string, unknown> = {},
    ) =>
      configOf(fresh({ fieldType, defaultValue }), stored).defaultValue as
        string | number | boolean | undefined;
    expect(sent("number", "1.5")).toBe(1.5);
    expect(sent("number", "")).toBeUndefined();
    expect(sent("number", "ten")).toBeUndefined();
    expect(sent("boolean", "true")).toBe(true);
    expect(sent("boolean", "")).toBeUndefined();
    expect(sent("date", "today")).toBe("today");
    expect(sent("datetime", "now")).toBe("now");
    expect(sent("user", "me")).toBe("me");
    // What another type was given is no rule of this one.
    expect(sent("date", "now")).toBeUndefined();
    expect(sent("rating", "3")).toBeUndefined();
    // Two the API may keep, which an empty control does not take away.
    expect(sent("text", "", { defaultValue: "" })).toBe("");
    expect(sent("boolean", "", { defaultValue: false })).toBe(false);
  });

  it("reads a number's boxes as a cell of their language", () => {
    const sent = (locale: Locale, typed: string) =>
      configOf(
        fresh({
          locale,
          fieldType: "number",
          numberMax: typed,
          defaultValue: typed,
        }),
        {},
      );
    const plain = { number: { style: "decimal" } };
    expect(sent("en", "10,000")).toMatchObject({
      max: "10000",
      defaultValue: 10000,
    });
    expect(sent("en", "1.500")).toMatchObject({ max: "1.5" });
    expect(sent("de", "1,5")).toMatchObject({ max: "1.5", defaultValue: 1.5 });
    expect(sent("fr", "1 500,5")).toMatchObject({
      max: "1500.5",
      defaultValue: 1500.5,
    });
    // A point where the decimal mark is a comma: a thousand, or one and a half.
    expect(sent("de", "1.500")).toEqual(plain);
    expect(
      draftProblems(
        fresh({
          label: "Hours",
          locale: "de",
          fieldType: "number",
          numberMin: "1.500",
          numberMax: "10.000",
          defaultValue: "2.000",
        }),
        true,
      ),
    ).toEqual(["numberMin", "numberMax", "defaultValue"]);
  });

  it.each(["en", "fr", "de", "es", "pt"] as const)(
    "sends back what a number field holds, opened in %s",
    (locale) => {
      const config = {
        number: { style: "decimal" as const },
        min: "0.125",
        max: "10000.125",
        defaultValue: 1.125,
      };
      const held = column({ fieldType: "number", config });
      const draft = draftIn(held, table, tables, locale);
      expect(draftProblems(draft, false)).toEqual([]);
      expect(configOf(draft, config)).toEqual(config);
    },
  );

  it("sends a list's default under the name its option has now", () => {
    const options = [
      { id: "Open", name: " Opened ", color: "gray", original: "Open" },
      { id: "x", name: "Done", color: "green" },
    ];
    const sent = (defaultValue: string) =>
      configOf(fresh({ fieldType: "single_select", options, defaultValue }), {})
        .defaultValue;
    expect(sent("Open")).toBe("Opened");
    expect(sent("x")).toBe("Done");
    expect(sent("gone")).toBeUndefined();
    expect(sent("")).toBeUndefined();
  });

  it("sends no default a text does not hold, nor a length left blank", () => {
    expect(configOf(fresh({ fieldType: "text" }), {})).toStrictEqual({});
    expect(
      configOf(fresh({ fieldType: "text", textMaxLength: "  " }), {
        defaultValue: 5,
      }),
    ).toStrictEqual({});
  });

  it("writes a number's largest value, and a button named by its field", () => {
    expect(
      configOf(fresh({ fieldType: "number", numberMax: "10" }), {}),
    ).toEqual({ number: { style: "decimal" }, max: "10" });
    expect(
      configOf(
        fresh({
          fieldType: "button",
          buttonLabel: "  ",
          label: " Run ",
          buttonAction: "run_automation",
        }),
        {},
      ).button,
    ).toEqual({ label: "Run", color: "blue", action: "run_automation" });
  });

  it("draws a code only when one is chosen", () => {
    expect(
      codeAppearance(fresh({ fieldType: "text", appearance: "barcode" })),
    ).toBe("barcode");
    expect(
      codeAppearance(fresh({ fieldType: "text", appearance: "" })),
    ).toBeNull();
  });
});

describe("defaultForType", () => {
  const editing = column({ fieldType: "text", config: { defaultValue: "-" } });
  const opened = draftOf(editing, table, [table]);

  it("goes from one kind of text to the other, and comes back with its type", () => {
    const typed = { ...opened, defaultValue: "n/a" };
    expect(defaultForType(typed, opened, "long_text")).toBe("n/a");
    expect(defaultForType(typed, opened, "date")).toBe("");
    const dated = { ...opened, fieldType: "date", defaultValue: "today" };
    expect(defaultForType(dated, opened, "text")).toBe("-");
    expect(defaultForType(dated, opened, "number")).toBe("");
  });
});

describe("moveOption", () => {
  const options = [
    { name: "Open", color: "gray" },
    { name: "Waiting", color: "red" },
    { name: "Closed", color: "green" },
  ];
  const names = (list: Array<{ name: string }>) =>
    list.map((item) => item.name);

  it("moves an option a place up or down", () => {
    expect(names(moveOption(options, 2, -1))).toEqual([
      "Open",
      "Closed",
      "Waiting",
    ]);
    expect(names(moveOption(options, 0, 1))).toEqual([
      "Waiting",
      "Open",
      "Closed",
    ]);
  });

  it("leaves the order as it is past either end", () => {
    expect(names(moveOption(options, 0, -1))).toEqual(names(options));
    expect(names(moveOption(options, 2, 1))).toEqual(names(options));
    expect(names(moveOption(options, 7, -1))).toEqual(names(options));
  });
  it("moves the second option first", () => {
    expect(names(moveOption(options, 1, -1))).toEqual([
      "Waiting",
      "Open",
      "Closed",
    ]);
  });
});

describe("formulaConfigOf", () => {
  it("sends a formula's code with the formats it had, or nothing at all", () => {
    const formula = fresh({ fieldType: "formula", appearance: "barcode" });
    expect(formulaConfigOf(formula, { number: { precision: 1 } })).toEqual({
      number: { precision: 1 },
      appearance: "barcode",
    });
    // A code taken away is sent too: the formats alone.
    expect(
      formulaConfigOf(fresh({ fieldType: "formula" }), { appearance: "qr" }),
    ).toEqual({});
    expect(
      formulaConfigOf(fresh({ fieldType: "formula" }), {}),
    ).toBeUndefined();
    expect(
      formulaConfigOf(formula, { date: { format: "iso" }, appearance: "qr" }),
    ).toEqual({ date: { format: "iso" }, appearance: "barcode" });
  });

  it("sends that a formula is a rule of its rows, or is one no more", () => {
    const rule = fresh({ fieldType: "formula", check: true });
    expect(formulaConfigOf(rule, {})).toEqual({ check: true });
    expect(formulaConfigOf(rule, { check: true, appearance: "qr" })).toEqual({
      check: true,
    });
    // Let go: the settings are sent without it, and the server keeps the rest.
    expect(
      formulaConfigOf(fresh({ fieldType: "formula" }), { check: true }),
    ).toEqual({});
    // The dialog opens on what the field holds.
    const held = column({ fieldType: "formula", config: { check: true } });
    expect(draftOf(held, table, tables).check).toBe(true);
    expect(
      draftOf(column({ config: { check: true } }), table, tables).check,
    ).toBe(false);
  });
});

describe("convertsValues", () => {
  it("asks first when a type changes between two that convert", () => {
    expect(
      convertsValues(
        fresh({ fieldType: "number" }),
        column({ fieldType: "text" }),
      ),
    ).toBe(true);
  });

  it("does not for a new field, the same type, or a link", () => {
    expect(convertsValues(fresh({ fieldType: "number" }), null)).toBe(false);
    expect(
      convertsValues(
        fresh({ fieldType: "text" }),
        column({ fieldType: "text" }),
      ),
    ).toBe(false);
    expect(
      convertsValues(
        fresh({ fieldType: "link" }),
        column({ fieldType: "relation_many_to_many" }),
      ),
    ).toBe(false);
  });
});

describe("a field that becomes a list", () => {
  const text = column({ fieldType: "text" });

  it("takes its options from its values when none is named", () => {
    expect(listToFill(fresh(), text, "single_select", null)).toBe(
      "single_select",
    );
    const read = optionsNamed(["Open", "Closed"]);
    expect(read.map(({ name, color }) => [name, color])).toEqual([
      ["Open", OPTION_COLORS[0]],
      ["Closed", OPTION_COLORS[1]],
    ]);
    const filled = withProposed(fresh({ options: [] }), read);
    expect(filled.options).toBe(read);
    // Left as they came, they are read again for the other kind of list.
    expect(listToFill(filled, text, "multi_select", read)).toBe("multi_select");
  });

  it("keeps the options a person named or trimmed", () => {
    const read = optionsNamed(["Open", "Closed"]);
    const trimmed = fresh({ options: read.slice(0, 1) });
    expect(listToFill(trimmed, text, "multi_select", read)).toBeNull();
    const typed = [
      { name: "Late", color: "red" },
      { name: "Open", color: "red" },
    ];
    expect(
      withProposed(fresh({ options: typed }), read).options.map(
        (option) => option.name,
      ),
    ).toEqual(["Open", "Closed", "Late"]);
  });

  it("asks nothing of a new field, a list already, or a type without options", () => {
    expect(listToFill(fresh(), null, "single_select", null)).toBeNull();
    expect(
      listToFill(
        fresh(),
        column({ fieldType: "single_select" }),
        "single_select",
        null,
      ),
    ).toBeNull();
    expect(listToFill(fresh(), text, "number", null)).toBeNull();
  });
});

describe("the field that names the rows next", () => {
  const ref = column({ name: "ref", fieldType: "text", isPrimary: true });
  const data = column({ name: "data", fieldType: "json" });
  const apart = column({ name: "own", fieldType: "text", controlPlane: true });
  const day = column({ name: "day", fieldType: "date" });

  it("is the next that can, never one a client's query is without", () => {
    const held = tableOf({ columns: [ref, data, apart, day] });
    expect(nextMain(held, ref)?.name).toBe("day");
    expect(nextMain(tableOf({ columns: [ref, data] }), ref)).toBeUndefined();
  });

  it("is not asked of a field that names nothing", () => {
    expect(nextMain(tableOf({ columns: [ref, day] }), day)).toBeUndefined();
  });
});

describe("a conversion's confirmation", () => {
  const quiet = {
    lost: 0,
    rewritten: 0,
    timeZone: null,
    background: false,
    views: [],
    fields: [],
    fieldsElsewhere: 0,
  };

  it("says nothing when every value stays as it is", () => {
    expect(conversionAsksFirst(quiet)).toBe(false);
  });

  it("asks when it loses or rewrites a value, reads a zone, runs long, or stops something", () => {
    for (const change of [
      { lost: 1 },
      { rewritten: 1 },
      { timeZone: "Europe/Paris" },
      { background: true },
      { views: [{ id: "v", name: "View" }] },
      { fields: [{ name: "f" }] },
      { fieldsElsewhere: 1 },
    ]) {
      expect(conversionAsksFirst({ ...quiet, ...change })).toBe(true);
    }
  });

  it("reads days in the field's own zone, else the browser's, else UTC", () => {
    const zoned = column({
      fieldType: "datetime",
      config: { date: { timeZone: "Asia/Tokyo" } },
    });
    expect(conversionTimeZone(zoned, "Europe/Paris")).toBe("Asia/Tokyo");
    expect(
      conversionTimeZone(column({ fieldType: "datetime" }), "Europe/Paris"),
    ).toBe("Europe/Paris");
    expect(conversionTimeZone(null, "Etc/Unknown")).toBe("UTC");
  });
});

describe("fieldRequest", () => {
  it("lets a field that becomes a list take its options from its values", () => {
    const request = fieldRequest(
      fresh({ fieldType: "single_select", label: "Status", options: [] }),
      { mode: "edit", column: column({ fieldType: "text" }) },
      table,
    );
    expect(request.call).toBe("updateColumn");
    expect(
      request.call === "updateColumn" ? request.input.config : undefined,
    ).not.toHaveProperty("options");
  });

  it("keeps the options named for a field that becomes a list", () => {
    const request = fieldRequest(
      fresh({
        fieldType: "single_select",
        label: "Status",
        options: [{ name: "Open", color: "gray" }],
      }),
      { mode: "edit", column: column({ fieldType: "text" }) },
      table,
    );
    expect(
      request.call === "updateColumn" ? request.input.config : undefined,
    ).toMatchObject({ options: [{ name: "Open", color: "gray" }] });
  });

  it("makes a link, a lookup, and a rollup by their own calls", () => {
    expect(
      fieldRequest(
        fresh({ fieldType: "link", label: " Project ", linkMultiple: false }),
        { mode: "create" },
        table,
      ),
    ).toEqual({
      call: "addRelation",
      input: {
        tableId: "t1",
        label: "Project",
        kind: "one_to_many",
        targetTableId: "t2",
        twoWay: true,
      },
    });
    // A link to its own table has no field that leads back.
    expect(
      fieldRequest(
        fresh({ fieldType: "link", linkTable: "t1" }),
        { mode: "create" },
        table,
      ),
    ).toMatchObject({ input: { label: undefined, twoWay: false } });
    expect(
      fieldRequest(
        fresh({
          fieldType: "lookup",
          relation: "project",
          targetColumn: "name",
        }),
        { mode: "create" },
        table,
      ),
    ).toEqual({
      call: "addLookup",
      input: {
        tableId: "t1",
        label: undefined,
        relation: "project",
        target: "name",
        filter: undefined,
      },
    });
    const condition = {
      conjunction: "and" as const,
      conditions: [{ column: "name", op: "is" as const, value: "Apollo" }],
    };
    expect(
      fieldRequest(
        fresh({
          fieldType: "rollup",
          relation: "project",
          targetColumn: "name",
          rollupFn: "counta",
          linkedFilter: condition,
        }),
        { mode: "create" },
        table,
      ),
    ).toMatchObject({
      call: "addRollup",
      input: { fn: "counta", filter: condition },
    });
  });

  it("adds any other field with its settings, where it was asked for", () => {
    expect(
      fieldRequest(
        fresh({
          fieldType: "text",
          label: "Ref",
          unique: true,
          primary: true,
          description: "A reference",
        }),
        { mode: "create", position: 2 },
        table,
      ),
    ).toEqual({
      call: "addColumn",
      input: {
        tableId: "t1",
        position: 2,
        column: {
          label: "Ref",
          fieldType: "text",
          description: "A reference",
          requireReason: false,
          required: false,
          unique: true,
          config: {},
          formulaSource: undefined,
        },
      },
      makePrimary: true,
    });
    // A client's table says itself what it requires and what is unique.
    const client = tableOf({ external: {} as CatalogTable["external"] });
    expect(
      fieldRequest(
        fresh({
          fieldType: "text",
          label: "Ref",
          unique: true,
          required: true,
        }),
        { mode: "create" },
        client,
      ),
    ).toMatchObject({
      input: { column: { unique: undefined, required: undefined } },
    });
    // A checkbox cannot name a row.
    expect(
      fieldRequest(
        fresh({ fieldType: "boolean", label: "Ok", primary: true }),
        { mode: "create" },
        table,
      ),
    ).toMatchObject({ makePrimary: false });
  });

  it("sends a formula's code only when it changes: one that no longer reads keeps its new name", () => {
    const editing = column({
      name: "placed",
      label: "Placed",
      fieldType: "formula",
      formulaSource: "{tableurdb_removed} & 1",
    });
    const sent = (change: Partial<ReturnType<typeof draftOf>>) =>
      fieldRequest(
        { ...draftOf(editing, table, tables), ...change },
        { mode: "edit", column: editing },
        table,
      );
    expect(sent({ label: "Once placed" })).toMatchObject({
      input: { tableId: "t1", name: "placed", label: "Once placed" },
    });
    expect(sent({ label: "Once placed" }).input).not.toHaveProperty(
      "formulaSource",
    );
    expect(sent({ formula: "{amount} & 1" })).toMatchObject({
      input: { formulaSource: "{amount} & 1" },
    });
  });

  it("changes a field: its renamed options, its new type, its place as primary", () => {
    const editing = column({
      name: "stage",
      label: "Stage",
      fieldType: "single_select",
      config: { options: [{ name: "Open", color: "gray" }] },
    });
    const draft = draftOf(editing, table, tables);
    const first = draft.options[0];
    expect(
      fieldRequest(
        {
          ...draft,
          options: first ? [{ ...first, name: "Opened" }] : [],
          primary: true,
        },
        { mode: "edit", column: editing },
        table,
      ),
    ).toEqual({
      call: "updateColumn",
      input: {
        tableId: "t1",
        name: "stage",
        fieldType: undefined,
        config: { options: [{ name: "Opened", color: "gray" }] },
        formulaSource: undefined,
        optionRenames: [{ from: "Open", to: "Opened" }],
        opened: {
          fieldType: "single_select",
          config: { options: [{ name: "Open", color: "gray" }] },
        },
      },
      makePrimary: true,
    });
    expect(
      fieldRequest(
        { ...draft, fieldType: "text" },
        { mode: "edit", column: editing },
        table,
      ),
    ).toMatchObject({
      input: { fieldType: "text", config: {}, optionRenames: undefined },
      makePrimary: false,
    });
  });

  it("sends each thing alone, and the settings only where one changed", () => {
    const number = { precision: 2, style: "decimal" };
    const held: Array<[FieldType, Record<string, unknown>]> = [
      ["text", { maxLength: 4, defaultValue: "" }],
      ["number", { number, min: "0", defaultValue: 5 }],
      ["single_select", { options: [{ name: "Open", color: "gray" }] }],
      ["date", { date: { format: "iso" }, max: "2026-12-31" }],
      ["button", { button: { label: "Go", color: "red", url: "https://a" } }],
      ["relation_many_to_many", { selectFrom: { view: "v1" } }],
      ["lookup", { relation: "project", target: "name", number }],
      ["formula", { appearance: "qr" }],
      ["last_modified_by", { watch: [] }],
    ];
    for (const [fieldType, config] of held) {
      const editing = column({
        name: "f",
        label: "F",
        fieldType,
        config,
        formulaSource: fieldType === "formula" ? "1 + 1" : null,
      });
      const sent = (change: Partial<FieldDraft>) =>
        fieldRequest(
          { ...draftOf(editing, table, tables), ...change },
          { mode: "edit", column: editing },
          table,
        ).input;
      const named = { tableId: "t1", name: "f" };
      expect(sent({})).toEqual(named);
      expect(sent({ label: " Ref " })).toEqual({ ...named, label: "Ref" });
      expect(sent({ description: "Why" })).toEqual({
        ...named,
        description: "Why",
      });
      expect(sent({ requireReason: true })).toEqual({
        ...named,
        requireReason: true,
      });
    }
    const described = column({ name: "f", description: "Old", required: true });
    const draft = draftOf(described, table, tables);
    expect(
      fieldRequest(
        { ...draft, description: "", required: false, unique: true },
        { mode: "edit", column: described },
        table,
      ).input,
    ).toEqual({
      tableId: "t1",
      name: "f",
      description: null,
      required: false,
      unique: true,
    });
  });

  it("makes a formula with its code, and a link to many rows", () => {
    expect(
      fieldRequest(
        fresh({
          fieldType: "formula",
          label: "Total",
          formula: "{amount} * 2",
        }),
        { mode: "create" },
        table,
      ),
    ).toMatchObject({
      call: "addColumn",
      input: {
        column: { config: undefined, formulaSource: "{amount} * 2" },
      },
    });
    expect(
      fieldRequest(fresh({ fieldType: "link" }), { mode: "create" }, table),
    ).toMatchObject({ input: { kind: "many_to_many" } });
    for (const fieldType of ["lookup", "rollup"]) {
      const named = (label: string) =>
        fieldRequest(
          fresh({
            fieldType,
            label,
            relation: "project",
            targetColumn: "name",
          }),
          { mode: "create" },
          table,
        );
      expect(named(" Budget ")).toMatchObject({ input: { label: "Budget" } });
      expect(named("  ")).toMatchObject({ input: { label: undefined } });
    }
  });

  it("keeps what it has no control for, whatever the setting changed", () => {
    const sent = (
      fieldType: FieldType,
      config: Record<string, unknown>,
      change: Partial<FieldDraft> = {},
    ) => {
      const editing = column({ name: "f", fieldType, config });
      const request = fieldRequest(
        { ...draftOf(editing, table, tables), ...change },
        { mode: "edit", column: editing },
        table,
      );
      return request.call === "updateColumn" ? request.input.config : null;
    };
    // A client's key, shown in plain digits; a default given through the API.
    expect(
      sent(
        "number",
        {
          number: { precision: 0, thousands: false },
          min: "0",
          defaultValue: 5,
        },
        { precision: "2", numberMin: "" },
      ),
    ).toEqual({
      number: { precision: 2, style: "decimal", thousands: false },
      defaultValue: 5,
    });
    expect(
      sent(
        "datetime",
        { date: { format: "iso", timeZone: "Asia/Tokyo", hour12: true } },
        { dateFormat: "eu" },
      ),
    ).toEqual({ date: { format: "eu", timeZone: "Asia/Tokyo", hour12: true } });
    // Its zone is chosen, or given back to each reader.
    const zoned = { date: { format: "eu", timeZone: "Asia/Tokyo" } };
    expect(sent("datetime", zoned, { dateZone: "Europe/Paris" })).toEqual({
      date: { format: "eu", timeZone: "Europe/Paris" },
    });
    expect(sent("datetime", zoned, { dateZone: "" })).toEqual({
      date: { format: "eu" },
    });
    const options = [{ name: "Open", color: "gray" }];
    expect(
      sent(
        "single_select",
        { options, preventNewOptions: true, defaultValue: "Open" },
        { appearance: "radio" },
      ),
    ).toEqual({
      options,
      preventNewOptions: true,
      defaultValue: "Open",
      appearance: "radio",
    });
    expect(
      sent(
        "long_text",
        { richText: true, defaultValue: "-" },
        { defaultValue: "+" },
      ),
    ).toEqual({ richText: true, defaultValue: "+" });
    const paid = {
      conjunction: "and" as const,
      conditions: [{ column: "paid", op: "is" as const, value: true }],
    };
    expect(
      sent(
        "rollup",
        {
          relation: "project",
          target: "name",
          fn: "count",
          number: { precision: 1 },
        },
        { linkedFilter: paid },
      ),
    ).toEqual({ number: { precision: 1 }, filter: paid });
    // A long text begins to be drawn from its Markdown, and ends.
    expect(sent("long_text", {}, { formatted: true })).toEqual({
      richText: true,
    });
    expect(
      sent(
        "long_text",
        { richText: true, defaultValue: "-" },
        { formatted: false },
      ),
    ).toEqual({ defaultValue: "-" });
    // A setting it has a control for goes when its control is emptied.
    expect(
      sent(
        "text",
        { mask: "AA", maxLength: 2, appearance: "qr" },
        { textMask: "", textMaxLength: "", appearance: "" },
      ),
    ).toEqual({});
  });

  it("keeps none of another type's settings when the type changes", () => {
    const editing = column({
      name: "f",
      fieldType: "number",
      config: { number: { thousands: false }, defaultValue: 5 },
    });
    expect(
      fieldRequest(
        { ...draftOf(editing, table, tables), fieldType: "duration" },
        { mode: "edit", column: editing },
        table,
      ),
    ).toMatchObject({ input: { config: { durationFormat: "h:mm" } } });
  });

  it("renames an option only when its name changed, spaces aside", () => {
    const editing = column({
      name: "stage",
      fieldType: "single_select",
      config: {
        options: [
          { name: "Open", color: "gray" },
          { name: "Done", color: "green" },
        ],
      },
    });
    const draft = draftOf(editing, table, tables);
    const [open, done] = draft.options;
    const request = fieldRequest(
      {
        ...draft,
        options: [
          ...(open ? [{ ...open, name: " Open " }] : []),
          ...(done ? [{ ...done, name: " Closed " }] : []),
        ],
      },
      { mode: "edit", column: editing },
      table,
    );
    expect(
      request.call === "updateColumn" ? request.input.optionRenames : null,
    ).toEqual([{ from: "Done", to: "Closed" }]);
  });

  it("sends a link the rows it picks from, and a lookup the rows it reads", () => {
    const link = column({
      name: "project",
      fieldType: "relation_many_to_many",
      config: { selectFrom: { view: "v0" } },
    });
    const condition = {
      conjunction: "and" as const,
      conditions: [{ column: "name", op: "is" as const, value: "Apollo" }],
    };
    const linked = (selection: FieldDraft["selection"]) =>
      fieldRequest(
        { ...draftOf(link, table, tables), selection },
        { mode: "edit", column: link },
        table,
      );
    expect(linked({ filter: condition })).toMatchObject({
      input: { config: { selectFrom: { filter: condition } } },
    });
    expect(linked({ view: "v1" })).toMatchObject({
      input: { config: { selectFrom: { view: "v1" } } },
    });
    // A condition emptied picks from every row: nothing to keep.
    const emptied = linked({ filter: { conjunction: "and", conditions: [] } });
    expect(
      emptied.call === "updateColumn" ? emptied.input.config : null,
    ).toStrictEqual({});
    for (const fieldType of ["lookup", "rollup"] as const) {
      const computed = column({
        name: "project_name",
        fieldType,
        config: { relation: "project", target: "name" },
      });
      expect(
        fieldRequest(
          { ...draftOf(computed, table, tables), linkedFilter: condition },
          { mode: "edit", column: computed },
          table,
        ),
      ).toMatchObject({ input: { config: { filter: condition } } });
    }
  });

  it("keeps how a field becoming a list is drawn while it takes its options from its values", () => {
    for (const fieldType of ["single_select", "multi_select"]) {
      const request = fieldRequest(
        fresh({ fieldType, label: "Status", options: [], appearance: "radio" }),
        { mode: "edit", column: column({ fieldType: "text" }) },
        table,
      );
      const config =
        request.call === "updateColumn" ? request.input.config : null;
      expect(config).not.toHaveProperty("options");
      if (fieldType === "single_select") {
        expect(config).toEqual({ appearance: "radio" });
      }
    }
  });
});

describe("draftOver", () => {
  const option = (
    name: string,
    color: (typeof OPTION_COLORS)[number] = "gray",
  ) => ({ name, color });
  const stage = (
    options: Array<{ name: string; color: (typeof OPTION_COLORS)[number] }>,
    more: Partial<CatalogColumn> = {},
  ) =>
    column({
      name: "stage",
      label: "Stage",
      fieldType: "single_select",
      ...more,
      config: { options, ...more.config },
    });
  const opened = stage([option("Open"), option("Shut")]);
  const was = draftOf(opened, table, tables);
  /** What is sent of `typed` once the field is `now`. */
  const over = (
    change: (draft: FieldDraft) => Partial<FieldDraft>,
    now: CatalogColumn,
  ) => {
    const typed = { ...was, ...change(was) };
    const draft = draftOver(typed, was, draftOf(now, table, tables));
    const request = fieldRequest(draft, { mode: "edit", column: now }, table);
    return { draft, input: request.input as Record<string, unknown> };
  };
  const renamed = (from: string, name: string) => (draft: FieldDraft) => ({
    options: draft.options.map((item) =>
      item.name === from ? { ...item, name } : item,
    ),
  });
  const theirs = stage([
    option("To do"),
    option("Waiting", "blue"),
    option("Shut", "red"),
  ]);

  it("keeps what was changed here, and what someone else left of the rest", () => {
    const { draft, input } = over(
      () => ({ description: "Where it stands", appearance: "radio" }),
      stage([option("Open"), option("Late")], { label: "State" }),
    );
    expect(draft).toMatchObject({ label: "State", appearance: "radio" });
    expect(input).toEqual({
      tableId: "t1",
      name: "stage",
      description: "Where it stands",
      config: {
        options: [option("Open"), option("Late")],
        appearance: "radio",
      },
      opened: {
        fieldType: "single_select",
        config: { options: [option("Open"), option("Late")] },
      },
    });
  });

  it("loses no option added or renamed meanwhile, which rows hold", () => {
    const { input } = over(
      (draft) => ({
        options: [
          ...draft.options,
          { ...option("Late", "green"), id: "new" },
        ].reverse(),
      }),
      theirs,
    );
    expect((input.config as { options: unknown }).options).toEqual([
      option("To do"),
      option("Waiting", "blue"),
      option("Late", "green"),
      option("Shut", "red"),
    ]);
    expect(input.optionRenames).toBeUndefined();
    // Renamed here, its rows follow; one renamed there stays beside it.
    const shut = over(renamed("Shut", "Closed"), theirs).input;
    expect(shut).toMatchObject({
      config: {
        options: [
          option("To do"),
          option("Waiting", "blue"),
          option("Closed", "red"),
        ],
      },
      optionRenames: [{ from: "Shut", to: "Closed" }],
    });
    const open = over(renamed("Open", "Doing"), theirs).input;
    expect(open.optionRenames).toBeUndefined();
    expect(
      (open.config as { options: Array<{ name: string }> }).options.map(
        ({ name }) => name,
      ),
    ).toEqual(["To do", "Waiting", "Doing", "Shut"]);
  });

  it("takes an option away where it was taken away here, or there", () => {
    const names = (input: Record<string, unknown>) =>
      (input.config as { options: Array<{ name: string }> }).options.map(
        ({ name }) => name,
      );
    const late = (draft: FieldDraft) => ({
      options: [...draft.options.slice(1), { ...option("Late"), id: "new" }],
    });
    expect(
      names(over(late, stage([option("Open"), option("Shut")])).input),
    ).toEqual(["Shut", "Late"]);
    expect(
      names(
        over(
          (draft) => ({
            options: [...draft.options, ...late(draft).options.slice(-1)],
          }),
          stage([option("Open"), option("Held")]),
        ).input,
      ),
    ).toEqual(["Open", "Held", "Late"]);
    // Both added one of the same name: it is one.
    expect(
      names(over(late, stage([option("Late"), option("Shut")])).input),
    ).toEqual(["Shut", "Late"]);
  });

  it("keeps the option chosen for a new row, whatever it is called since", () => {
    const { input } = over(
      (draft) => ({
        ...renamed("Shut", "Closed")(draft),
        defaultValue: "Shut",
      }),
      theirs,
    );
    expect(input.config).toMatchObject({ defaultValue: "Closed" });
  });

  it("goes on from what was saved here with no answer heard", () => {
    // Renamed twice, the first time saved without its answer.
    const sent = { ...was, ...renamed("Open", "To do")(was) };
    const typed = { ...was, ...renamed("Open", "Doing")(was) };
    const now = stage([option("To do"), option("Shut")]);
    expect(readsAs(sent, now, table)).toBe(true);
    expect(readsAs(typed, now, table)).toBe(false);
    expect(readsAs(sent, opened, table)).toBe(false);
    const draft = draftOver(typed, sent, draftOf(now, table, tables));
    expect(
      fieldRequest(draft, { mode: "edit", column: now }, table).input,
    ).toMatchObject({
      config: { options: [option("Doing"), option("Shut")] },
      optionRenames: [{ from: "To do", to: "Doing" }],
    });
  });

  it("brings back the type its settings were typed for, and no other", () => {
    const text = column({ name: "ref", label: "Ref", fieldType: "text" });
    const now = column({
      name: "ref",
      label: "Number",
      fieldType: "number",
      config: { min: "0" },
    });
    const from = draftOf(text, table, tables);
    const next = draftOf(now, table, tables);
    expect(
      draftOver({ ...from, textMaxLength: "4" }, from, next),
    ).toMatchObject({
      label: "Number",
      fieldType: "text",
      textMaxLength: "4",
      numberMin: "",
    });
    expect(draftOver({ ...from, description: "Why" }, from, next)).toEqual({
      ...next,
      description: "Why",
    });
  });
});

describe("draftProblems", () => {
  // A field named, as the dialog asks first.
  const labelled = (change: Partial<FieldDraft> = {}) =>
    fresh({ label: "Field", ...change });
  const option = { name: "Open", color: "blue" };

  it("asks nothing of a type that needs nothing more", () => {
    expect(draftProblems(labelled({ fieldType: "text" }), true)).toEqual([]);
    expect(draftProblems(labelled({ fieldType: "long_text" }), true)).toEqual(
      [],
    );
    // A link to make is no type of its own: its dialog asks for a table.
    expect(draftProblems(labelled({ fieldType: "link" }), true)).toEqual([]);
    expect(
      draftProblems(
        labelled({ fieldType: "single_select", options: [option] }),
        true,
      ),
    ).toEqual([]);
    expect(
      draftProblems(
        labelled({
          fieldType: "rollup",
          relation: "client",
          targetColumn: "amount",
        }),
        true,
      ),
    ).toEqual([]);
    expect(
      draftProblems(
        labelled({
          fieldType: "button",
          buttonAction: "run_automation",
          buttonUrl: "",
        }),
        true,
      ),
    ).toEqual([]);
  });

  it("asks a number's bounds to be numbers, the largest not below the smallest", () => {
    const number = (numberMin: string, numberMax: string) =>
      draftProblems(
        labelled({ fieldType: "number", numberMin, numberMax }),
        true,
      );
    expect(number("", "")).toEqual([]);
    expect(number("0", "10,5")).toEqual([]);
    expect(number("5", "5")).toEqual([]);
    expect(number("ten", "")).toEqual(["numberMin"]);
    expect(number("", "1.2.3")).toEqual(["numberMax"]);
    expect(number("10", "9.99")).toEqual(["numberMax"]);
    // Money is in a currency of three letters; any other number in none.
    const money = (currency: string, numberStyle = "currency") =>
      draftProblems(
        labelled({ fieldType: "number", numberStyle, currency }),
        true,
      );
    expect(money("XOF")).toEqual([]);
    expect(money("XO")).toEqual(["currency"]);
    expect(money("")).toEqual(["currency"]);
    expect(money("", "percent")).toEqual([]);
    const dated = (
      fieldType: "date" | "datetime",
      dateMin: string,
      dateMax: string,
    ) => draftProblems(labelled({ fieldType, dateMin, dateMax }), true);
    expect(dated("date", "", "")).toEqual([]);
    expect(dated("date", "2020-01-01", "2026-12-31")).toEqual([]);
    expect(dated("date", "tomorrow", "")).toEqual(["dateMin"]);
    expect(dated("date", "2026-12-31", "2020-01-01")).toEqual(["dateMax"]);
    expect(
      dated("datetime", "2026-01-01T00:00:00Z", "2026-06-01T00:00:00+02:00"),
    ).toEqual([]);
    expect(dated("datetime", "2026-06-01", "")).toEqual(["dateMin"]);
    expect(
      dated("datetime", "2026-06-01T00:00:00Z", "2026-01-01T00:00:00Z"),
    ).toEqual(["dateMax"]);
  });

  it("asks a default to be a value its field takes", () => {
    const wrong = (change: Partial<FieldDraft>) =>
      draftProblems(labelled(change), true);
    const number = (defaultValue: string) =>
      wrong({
        fieldType: "number",
        numberMin: "0",
        numberMax: "",
        defaultValue,
      });
    expect(number("")).toEqual([]);
    expect(number("0")).toEqual([]);
    expect(number("0,25")).toEqual([]);
    expect(number("-1")).toEqual(["defaultValue"]);
    expect(number("ten")).toEqual(["defaultValue"]);
    // More digits than the setting keeps would be another number.
    expect(number("12345678901234567890")).toEqual(["defaultValue"]);
    const text = (defaultValue: string, textMask = "AA-#") =>
      wrong({ fieldType: "text", textMask, textMaxLength: "4", defaultValue });
    expect(text("FR-1")).toEqual([]);
    expect(text("")).toEqual([]);
    expect(text("FR1")).toEqual(["defaultValue"]);
    expect(text("Paris", "")).toEqual(["defaultValue"]);
    expect(text("FR-1", "AA\\")).toEqual(["textMask"]);
  });

  it("asks a short text's length and mask to be ones the field takes", () => {
    const text = (textMaxLength: string, textMask: string) =>
      draftProblems(
        labelled({ fieldType: "text", textMaxLength, textMask }),
        true,
      );
    expect(text("40", "AA-####")).toEqual([]);
    expect(text("0", "")).toEqual(["textMaxLength"]);
    expect(text("4001", "")).toEqual(["textMaxLength"]);
    expect(text("1.5", "")).toEqual(["textMaxLength"]);
    expect(text("", "AA\\")).toEqual(["textMask"]);
  });

  it("names each part still missing, in the dialog's order", () => {
    for (const fieldType of ["single_select", "multi_select"]) {
      expect(
        draftProblems(labelled({ fieldType, options: [] }), false),
      ).toEqual(["options"]);
    }
    expect(
      draftProblems(
        labelled({ fieldType: "lookup", relation: "", targetColumn: "" }),
        true,
      ),
    ).toEqual(["relation", "target"]);
    expect(
      draftProblems(
        labelled({ fieldType: "rollup", relation: "client", targetColumn: "" }),
        true,
      ),
    ).toEqual(["target"]);
    expect(
      draftProblems(
        labelled({
          fieldType: "button",
          buttonAction: "open_url",
          buttonUrl: "  ",
        }),
        true,
      ),
    ).toEqual(["buttonUrl"]);
  });

  it("leaves a lookup's link alone once the lookup is made", () => {
    expect(
      draftProblems(
        labelled({ fieldType: "lookup", relation: "", targetColumn: "" }),
        false,
      ),
    ).toEqual([]);
  });
  it("takes one bound alone, and a length or its ends as typed", () => {
    const number = (numberMin: string, numberMax: string) =>
      draftProblems(
        labelled({ fieldType: "number", numberMin, numberMax }),
        true,
      );
    expect(number("5", "")).toEqual([]);
    expect(number("", "3")).toEqual([]);
    expect(number("  ", "")).toEqual([]);
    const text = (textMaxLength: string) =>
      draftProblems(labelled({ fieldType: "text", textMaxLength }), true);
    expect(text(" 40 ")).toEqual([]);
    expect(text("1")).toEqual([]);
    expect(text("4000")).toEqual([]);
  });
  it("asks each option of a list for a name of its own", () => {
    const named = (...names: string[]) =>
      names.map((name) => ({ name, color: "gray" }));
    expect(misnamedOptions(named("Open", "Done"))).toEqual(new Set());
    // Spaces aside, as the server keeps a name; a case of its own is a name.
    expect(misnamedOptions(named("Open", " Done ", "open"))).toEqual(new Set());
    expect(misnamedOptions(named("Open", "  ", "Done"))).toEqual(new Set([1]));
    // The option named as one above it is the one to name again.
    expect(misnamedOptions(named("Open", "Done", " Open", "Done"))).toEqual(
      new Set([2, 3]),
    );
    expect(misnamedOptions(named("", " "))).toEqual(new Set([0, 1]));
    for (const fieldType of ["single_select", "multi_select"]) {
      expect(
        draftProblems(
          labelled({ fieldType, options: named("Open", "") }),
          false,
        ),
      ).toEqual(["optionNames"]);
      expect(
        draftProblems(labelled({ fieldType, options: named("A", "A") }), true),
      ).toEqual(["optionNames"]);
    }
  });
  it("asks for a name first, but of a lookup, a rollup, or a link to make", () => {
    expect(draftProblems(fresh({ fieldType: "text" }), true)).toEqual([
      "label",
    ]);
    expect(
      draftProblems(fresh({ fieldType: "number", label: "  " }), false),
    ).toEqual(["label"]);
    expect(
      draftProblems(fresh({ fieldType: "single_select", options: [] }), true),
    ).toEqual(["label", "options"]);
    expect(draftProblems(fresh({ fieldType: "link" }), true)).toEqual([]);
    expect(
      draftProblems(
        fresh({ fieldType: "lookup", relation: "client", targetColumn: "x" }),
        true,
      ),
    ).toEqual([]);
  });

  it("refuses a name the server would: a brace, which a formula names a field between", () => {
    const named = (label: string, fieldType = "text") =>
      draftProblems(
        fresh({ fieldType, label, relation: "client", targetColumn: "x" }),
        true,
      );
    expect(named("{Total}")).toEqual(["label"]);
    expect(named("Total }", "lookup")).toEqual(["label"]);
    expect(named("Total (€), 2026 [net]")).toEqual([]);
    // The longest the dialog lets be typed is the longest the server takes.
    expect(named("x".repeat(FIELD_LABEL_CHARS))).toEqual([]);
    expect(named("x".repeat(FIELD_LABEL_CHARS + 1))).toEqual(["label"]);
  });

  it("asks a formula to be written", () => {
    expect(
      draftProblems(labelled({ fieldType: "formula", formula: " " }), true),
    ).toEqual(["formula"]);
    expect(
      draftProblems(labelled({ fieldType: "formula", formula: "1 + 1" }), true),
    ).toEqual([]);
  });
});
