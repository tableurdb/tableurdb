import {
  automationActionSchema,
  automationTriggerSchema,
  CALL_METHODS,
  COLUMN_CONFIG_SCHEMAS,
  dashboardFiltersSchema,
  dashboardWidgetConfigSchema,
  REVERT_FIELDS,
  viewConfigSchema,
  WEBHOOK_EVENTS,
} from "@tableurdb/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FIELD_WORDS, settingWords } from "./setting-words";

/** A setting a schema takes: where it is, and the words it is one of. */
type Setting = { path: string[]; choices: string[] };

type Def = {
  type: string;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  valueType?: z.ZodType;
  options?: z.ZodType[];
  innerType?: z.ZodType;
  in?: z.ZodType;
  getter?: () => z.ZodType;
  entries?: Record<string, string>;
  values?: unknown[];
};

/**
 * Every setting of a document, read from the schema it is saved by. A
 * group of conditions holds others: each schema is entered once on the
 * way to a setting, and a formula is told as its text.
 */
function settingsOf(
  schema: z.ZodType,
  path: string[] = [],
  entered: readonly z.ZodType[] = [],
): Setting[] {
  if (entered.includes(schema) || path.at(-1) === "expr") return [];
  const def = schema.def as unknown as Def;
  const into = (inner: z.ZodType | undefined, at = path) =>
    inner ? settingsOf(inner, at, [...entered, schema]) : [];
  const choices = (values: readonly unknown[]) => [
    { path, choices: values.filter((value) => typeof value === "string") },
  ];
  switch (def.type) {
    case "object":
      return Object.entries(def.shape ?? {}).flatMap(([key, item]) => [
        { path: [...path, key], choices: [] },
        ...into(item, [...path, key]),
      ]);
    case "array":
      return into(def.element, [...path, "1"]);
    case "record":
      return into(def.valueType, [...path, "a_field"]);
    case "union":
      return (def.options ?? []).flatMap((option) => into(option));
    case "lazy":
      return into(def.getter?.());
    case "pipe":
      return into(def.in);
    case "enum":
      return choices(Object.values(def.entries ?? {}));
    case "literal":
      return choices(def.values ?? []);
    default:
      return into(def.innerType);
  }
}

/** The words a field's editor shows, as the catalog says where each is. */
const EDITOR_WORDS = new Set(
  readFileSync(new URL("../../locales/en/messages.po", import.meta.url), "utf8")
    .split("\n\n")
    .filter((entry) => /^#: components\/fields\//m.test(entry))
    .flatMap((entry) => /^msgid "(.*)"$/m.exec(entry)?.[1] ?? []),
);

/** What no label of that editor says: a group of settings, or one it leaves. */
const WITHOUT_LABEL = ["number", "button", "preventNewOptions", "inverseOf"];

/** Written in every language as the program does. */
const AS_IT_IS = new Set<string>([
  "",
  ...CALL_METHODS,
  "h:mm",
  "h:mm:ss",
  "d h:mm",
]);

/** What a list of earlier versions would write as the program does. */
function unsaid(schema: z.ZodType, fieldType?: string): string[] {
  const words = settingWords(
    { fields: new Map(), ids: new Map(), tables: new Map(), fieldType },
    // Marked, so that a word spelt as its key is told from the key itself.
    (word) => `«${word.message}»`,
    (type) => `«${type}»`,
  );
  const missing = settingsOf(schema).flatMap(({ path, choices }) => {
    // The first of a path is the field that changed, which the list names.
    const [, ...inside] = path;
    const key = inside.at(-1);
    const named =
      key === undefined || /^(1|a_field)$/.test(key)
        ? true
        : words.place(inside).endsWith("»");
    return [
      ...(named ? [] : [path.join(".")]),
      ...choices.flatMap((choice) =>
        !AS_IT_IS.has(choice) && words.value(path, choice) === choice
          ? [`${path.join(".")} = ${choice}`]
          : [],
      ),
    ];
  });
  return [...new Set(missing)];
}

describe("the settings earlier versions tell", () => {
  it("has words for each thing an earlier version may put back", () => {
    const fields = Object.values(REVERT_FIELDS).flat();
    expect(fields.filter((field) => !FIELD_WORDS[field])).toEqual([]);
  });

  it.each(Object.entries(COLUMN_CONFIG_SCHEMAS))(
    "has words for a field: %s",
    (type, schema) => {
      expect(unsaid(z.object({ config: schema }), type)).toEqual([]);
    },
  );

  // A reader looks for the setting that changed in the dialog above.
  it("names a field's settings as its editor does", () => {
    const others = Object.entries(COLUMN_CONFIG_SCHEMAS).flatMap(
      ([type, schema]) => {
        const { place } = settingWords(
          {
            fields: new Map(),
            ids: new Map(),
            tables: new Map(),
            fieldType: type,
          },
          (word) => word.message ?? "",
          (kind) => kind,
        );
        return Object.keys((schema.def as unknown as Def).shape ?? {})
          .filter((key) => !WITHOUT_LABEL.includes(key))
          .filter((key) => !EDITOR_WORDS.has(place([key])))
          .map((key) => `${type}.${key}: ${place([key])}`);
      },
    );
    expect(others).toEqual([]);
    expect(
      REVERT_FIELDS.column
        .filter((field) => field !== "config")
        .filter(
          (field) => !EDITOR_WORDS.has(FIELD_WORDS[field]?.message ?? ""),
        ),
    ).toEqual([]);
  });

  it.each([
    ["a view", z.object({ config: viewConfigSchema })],
    ["a trigger", z.object({ trigger: automationTriggerSchema })],
    ["actions", z.object({ actions: z.array(automationActionSchema) })],
    ["a widget", dashboardWidgetConfigSchema],
    ["a dashboard's filters", z.object({ filters: dashboardFiltersSchema })],
    ["a webhook", z.object({ events: z.array(z.enum(WEBHOOK_EVENTS)) })],
  ])("has words for %s", (_name, schema) => {
    expect(unsaid(schema)).toEqual([]);
  });
});
