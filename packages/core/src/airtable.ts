/**
 * An Airtable base as a TableurDB snapshot: what Airtable's Web API
 * gives (tables, fields, views, records) becomes tables, fields, links,
 * lookups, views, and rows, and the snapshot import builds the base.
 * What has no equivalent comes with a note in the report, never dropped
 * silently.
 */
import {
  assertCellValue,
  CELL_TEXT_LIMITS,
  MAX_CELL_FILES,
} from "./cell-values";
import { numberToDecimal } from "./decimal";
import { AppError } from "./errors";
import type { BaseSnapshot, SnapshotLink, SnapshotTable } from "./snapshot";
import {
  MAX_SNAPSHOT_TABLES,
  SNAPSHOT_KIND,
  snapshotFileRefSchema,
} from "./snapshot";
import { madeNames, type MadeNames } from "./made-names";
import {
  deriveColumnName,
  labelSchema,
  onOneLine,
  shortFilename,
  tidyLabel,
} from "./names";
import {
  OPTION_COLORS,
  type OptionColor,
  selectOptionsSchema,
} from "./field-config";
import { parseFormula } from "./formula";
import type { ViewType } from "./view-config";
import { cutTo, writableText } from "./plain-text";

type AirtableField = {
  id: string;
  name: string;
  type: string;
  description?: string;
  options?: Record<string, unknown>;
};

type AirtableView = { id: string; name: string; type: string };

export type AirtableTable = {
  id: string;
  name: string;
  description?: string;
  primaryFieldId: string;
  fields: AirtableField[];
  views: AirtableView[];
};

/** A record, its fields keyed by field id (`returnFieldsByFieldId`). */
export type AirtableRecord = {
  id: string;
  createdTime?: string;
  fields: Record<string, unknown>;
};

/** Why files of a field stayed in Airtable. */
export type AirtableFileNote =
  | "files_past_cell"
  | "files_too_large"
  | "files_refused"
  | "files_no_room"
  | "files_unread";

/** Why a table, a field or a view did not come over as it was. */
export type AirtableNote =
  | "attachments_as_names"
  | AirtableFileNote
  | "people_as_text"
  | "rollup_as_values"
  | "formula_as_values"
  | "lookup_as_values"
  | "system_as_values"
  | "unknown_as_text"
  | "select_as_text"
  | "values_as_text"
  | "values_as_numbers"
  | "text_cut"
  | "button_skipped"
  | "view_settings"
  | "view_skipped"
  | "table_skipped";

type AirtableReportItem = {
  table: string;
  field?: string;
  view?: string;
  note: AirtableNote;
  /** Of a note on files: how many, and the first of them by name. */
  count?: number;
  files?: string[];
};

/** A file a cell names, as Airtable gives it: where to read it, for a while. */
export type AirtableFile = {
  /** Its id, which the snapshot's cells name it by. */
  id: string;
  name: string;
  /** What Airtable says it weighs, when it does. */
  size?: number;
  url: string;
  /** The record it is read from: asked again, it gives a new address. */
  tableId: string;
  recordId: string;
  /** The fields that hold it, as the report names them, by table's key. */
  heldBy: Map<string, AirtableFilePlace[]>;
};

/** A field of Airtable's that holds files. */
export type AirtableFilePlace = { table: string; field: string };

type Cell =
  | string
  | number
  | boolean
  | null
  | string[]
  | Array<{ file: string; name: string }>;

/** A field that comes as a column of values. */
type ColumnPlan = {
  as: "column";
  column: SnapshotTable["columns"][number];
  cell: (value: unknown) => Cell;
};

/** How a field comes over. */
type Plan =
  | ColumnPlan
  | { as: "link" }
  | { as: "lookup"; relation: string; target: string }
  | { as: "count"; relation: string }
  | { as: "skip" };

/** TableurDB's labels: no control characters, no braces, 100 at most. */
function fieldLabel(name: string, fallback: string): string {
  const clean = name
    .replace(/[\p{Cc}{}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cutTo(clean || fallback, 100);
}

/** Base, table, and view names, as a name may hold them. */
function plainLabel(name: string, fallback: string): string {
  const clean = tidyLabel(name);
  return labelSchema.safeParse(clean).success ? clean : fallback;
}

function unique(label: string, taken: Set<string>, max: number): string {
  let candidate = label;
  for (let index = 2; taken.has(candidate.toLowerCase()); index += 1) {
    const suffix = ` ${String(index)}`;
    candidate = `${cutTo(label, max - suffix.length)}${suffix}`;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

const COLOR_WORDS: Array<[string, OptionColor]> = [
  ["blue", "blue"],
  ["cyan", "teal"],
  ["teal", "teal"],
  ["green", "green"],
  ["yellow", "yellow"],
  ["orange", "orange"],
  ["red", "red"],
  ["pink", "pink"],
  ["purple", "purple"],
  ["gray", "gray"],
];

function optionColor(color: unknown, index: number): OptionColor {
  const found =
    typeof color === "string"
      ? COLOR_WORDS.find(([word]) => color.startsWith(word))?.[1]
      : undefined;
  return found ?? OPTION_COLORS[index % OPTION_COLORS.length] ?? "gray";
}

function choices(
  field: AirtableField,
): Array<{ name: string; color: OptionColor }> {
  const list = Array.isArray(field.options?.choices)
    ? field.options.choices
    : [];
  const seen = new Set<string>();
  return list.flatMap((choice: unknown, index) => {
    const name =
      choice && typeof choice === "object" && "name" in choice
        ? String(choice.name).trim()
        : "";
    if (!name || seen.has(name)) return [];
    seen.add(name);
    const color = (choice as { color?: unknown }).color;
    return [{ name, color: optionColor(color, index) }];
  });
}

const CURRENCIES: Record<string, string> = {
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  CHF: "CHF",
};

/** A text option of a field, or "". */
function optionText(field: AirtableField, key: string): string {
  const value = field.options?.[key];
  return typeof value === "string" ? value : "";
}

function precision(field: AirtableField): number | undefined {
  const value = field.options?.precision;
  return typeof value === "number" && value >= 0 && value <= 8
    ? value
    : undefined;
}

/* Cells. */

const text = (value: unknown): string | null =>
  value === null || value === undefined
    ? null
    : Array.isArray(value)
      ? value.map(textOf).join(", ")
      : textOf(value);

function textOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (typeof value === "object") {
    const item = value as Record<string, unknown>;
    if (typeof item.name === "string" && typeof item.email === "string") {
      return `${item.name} <${item.email}>`;
    }
    for (const key of ["name", "email", "filename", "text", "label"]) {
      if (typeof item[key] === "string") return item[key];
    }
  }
  return JSON.stringify(value);
}

/**
 * Airtable keeps a number as a float: past 2^53 it travels as the decimal
 * it prints as, which a write takes where it refuses a rounded JSON integer.
 */
const number = (value: unknown): Cell => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Number.isInteger(value) && !Number.isSafeInteger(value)
    ? (numberToDecimal(value) ?? null)
    : value;
};

const percent = (value: unknown): Cell =>
  typeof value === "number" && Number.isFinite(value)
    ? number(Number((value * 100).toPrecision(15)))
    : null;

const day = (value: unknown): Cell =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)
    ? value.slice(0, 10)
    : null;

const instant = (value: unknown): Cell =>
  typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;

const choice = (value: unknown): Cell =>
  typeof value === "string" ? value.trim() : null;

/** Several choices, each once; none when one of them is not a name. */
const chosen = (value: unknown): Cell =>
  Array.isArray(value) && value.every((item) => typeof item === "string")
    ? [...new Set(value.map((item: string) => item.trim()))]
    : null;

/** The name of a file that Airtable gives none. */
const UNNAMED_FILE = "file";

/**
 * A file's name there. A slash is part of it, where a file sent here keeps
 * only what follows its folders.
 */
const fileName = (given: unknown): string =>
  (typeof given === "string" &&
    shortFilename(given.replace(/[\\/]+/g, "-").trim())) ||
  UNNAMED_FILE;

/**
 * An attachment field's files, each once, in their order, and the names of
 * those it gives no way to read.
 */
export function airtableFilesIn(value: unknown): {
  files: Array<Pick<AirtableFile, "id" | "name" | "size" | "url">>;
  unreadable: string[];
} {
  const files = new Map<
    string,
    Pick<AirtableFile, "id" | "name" | "size" | "url">
  >();
  const unreadable: string[] = [];
  for (const item of Array.isArray(value) ? (value as unknown[]) : []) {
    if (!item || typeof item !== "object") continue;
    const { id, url, filename, size } = item as Record<string, unknown>;
    const name = fileName(filename);
    if (
      typeof id !== "string" ||
      typeof url !== "string" ||
      !snapshotFileRefSchema.safeParse({ file: id, name }).success
    ) {
      unreadable.push(name);
    } else if (!files.has(id)) {
      const known = Number.isSafeInteger(size) && Number(size) >= 0;
      files.set(id, {
        id,
        name,
        url,
        ...(known ? { size: Number(size) } : {}),
      });
    }
  }
  return { files: [...files.values()], unreadable };
}

/** The files named in a note: enough to look for them, not a list of all. */
const FILES_NAMED = 10;

type AirtableFilesLeft = {
  add: (at: AirtableFilePlace, note: AirtableFileNote, name: string) => void;
  report: () => AirtableReportItem[];
};

/** A name from there as the report can keep it: a job's result takes no NUL. */
const reported = (name: string): string => onOneLine(writableText(name));

/** Counts files left in Airtable, one line of the report by field and reason. */
export function airtableFilesLeft(): AirtableFilesLeft {
  const lines = new Map<
    string,
    AirtableReportItem & { count: number; files: string[] }
  >();
  return {
    add: ({ table, field }, note, name) => {
      const key = JSON.stringify([table, field, note]);
      const line = lines.get(key) ?? {
        table: reported(table),
        field: reported(field),
        note,
        count: 0,
        files: [],
      };
      line.count += 1;
      if (line.files.length < FILES_NAMED) line.files.push(reported(name));
      lines.set(key, line);
    },
    report: () => [...lines.values()],
  };
}

/** The records a link's value names. */
const linkedRecords = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

/**
 * Whether Airtable gives nothing there: an empty value, a list of them, or
 * the error a computed field stopped on.
 */
function isNothing(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.every(isNothing);
  return (
    typeof value === "object" && ("error" in value || "specialValue" in value)
  );
}

/** Whether a column takes a cell, as it will be asked when it is written. */
function takes(column: ColumnPlan["column"], cell: Cell): boolean {
  try {
    assertCellValue(
      { fieldType: column.fieldType, config: column.config ?? {} },
      cell,
    );
    return true;
  } catch (error) {
    if (error instanceof AppError) return false;
    throw error;
  }
}

/**
 * A column that takes every value the field has. Airtable keeps whatever is
 * typed in a link, an address or a phone number, and longer texts: one
 * value its type refuses here, and the whole field comes as numbers when
 * they all are, as text otherwise. Refused when it is written, that value
 * would refuse the base. With the note that says so, when there is one.
 */
function fitting(
  plan: ColumnPlan,
  values: readonly unknown[],
): { plan: ColumnPlan; note?: AirtableNote } {
  const given = values.filter((value) => !isNothing(value));
  const fits = given.every((value) => {
    const cell = plan.cell(value);
    return cell !== null && takes(plan.column, cell);
  });
  if (fits) return { plan };
  const { name, label, description, fieldType } = plan.column;
  const as = (
    type: ColumnPlan["column"]["fieldType"],
    cell: ColumnPlan["cell"],
  ): ColumnPlan => ({
    as: "column",
    column: {
      name,
      label,
      fieldType: type,
      ...(description ? { description } : {}),
    },
    cell,
  });
  const single = given.map(onlyOne);
  if (single.every((value) => typeof value === "number")) {
    return {
      plan: as("number", (value) => number(onlyOne(value))),
      note: "values_as_numbers",
    };
  }
  const longest = given.reduce<number>(
    (most, value) => Math.max(most, String(text(value)).length),
    0,
  );
  const wide = fieldType === "long_text" || longest > CELL_TEXT_LIMITS.text;
  return {
    plan: as(wide ? "long_text" : "text", (value) =>
      isNothing(value)
        ? null
        : cutTo(String(text(value)), CELL_TEXT_LIMITS.long_text),
    ),
    ...(longest > CELL_TEXT_LIMITS.long_text
      ? { note: "text_cut" as const }
      : fieldType === "text"
        ? {}
        : { note: "values_as_text" as const }),
  };
}

/** The one value of a list of one, as a lookup gives it; else as it is. */
function onlyOne(value: unknown): unknown {
  return Array.isArray(value) && value.length === 1 ? value[0] : value;
}

/** A field of a computed result (formula, rollup, lookup) kept as values. */
function resultColumn(
  field: AirtableField,
  name: string,
  label: string,
): ColumnPlan {
  const result = field.options?.result as { type?: string } | undefined;
  switch (result?.type) {
    case "number":
    case "currency":
    case "percent":
    case "rating":
    case "duration":
    case "autoNumber":
    case "count":
      return {
        as: "column",
        column: { name, label, fieldType: "number" },
        cell: (value) =>
          (result.type === "percent" ? percent : number)(onlyOne(value)),
      };
    case "checkbox":
      return {
        as: "column",
        column: { name, label, fieldType: "boolean" },
        cell: (value) => {
          const checked = onlyOne(value);
          return typeof checked === "boolean" ? checked : null;
        },
      };
    case "date":
      return {
        as: "column",
        column: { name, label, fieldType: "date" },
        cell: (value) => day(onlyOne(value)),
      };
    case "dateTime":
      return {
        as: "column",
        column: { name, label, fieldType: "datetime" },
        cell: (value) => instant(onlyOne(value)),
      };
    default:
      return {
        as: "column",
        column: { name, label, fieldType: "long_text" },
        cell: text,
      };
  }
}

function viewType(type: string): ViewType | undefined {
  switch (type) {
    case "grid":
    case "form":
    case "kanban":
    case "calendar":
    case "gallery":
    case "timeline":
      return type;
    case "gantt":
      return "timeline";
    default:
      return undefined;
  }
}

/**
 * The snapshot of an Airtable base, and what did not come over as it was.
 * With `withFiles`, attachment cells name their files, which are given beside
 * it for whoever builds the base to read; else they keep the files' names.
 */
export function airtableToSnapshot(input: {
  name: string;
  tables: readonly AirtableTable[];
  records: ReadonlyMap<string, readonly AirtableRecord[]>;
  /** Names for what Airtable left unnamed; English by default. */
  names?: MadeNames;
  withFiles?: boolean;
}): {
  snapshot: BaseSnapshot;
  report: AirtableReportItem[];
  files: Map<string, AirtableFile>;
  /** Those already left, past a cell or out of reach: whoever reads adds. */
  left: AirtableFilesLeft;
} {
  const made = input.names ?? madeNames();
  const report: AirtableReportItem[] = [];
  const tables = input.tables.slice(0, MAX_SNAPSHOT_TABLES);
  for (const table of input.tables.slice(MAX_SNAPSHOT_TABLES)) {
    report.push({ table: table.name, note: "table_skipped" });
  }
  const keyOf = new Map(
    tables.map((table, index) => [table.id, `t${String(index + 1)}`]),
  );
  const tableNames = new Set<string>();
  const tableLabel = new Map(
    tables.map((table, index) => [
      table.id,
      unique(
        plainLabel(table.name, `Table ${String(index + 1)}`),
        tableNames,
        80,
      ),
    ]),
  );
  // Every field's name and label first: links and lookups name the other end.
  const fieldName = new Map<string, string>();
  const fieldLabelOf = new Map<string, string>();
  const fieldTable = new Map<string, string>();
  for (const table of tables) {
    const takenNames = new Set<string>();
    const takenLabels = new Set<string>();
    for (const field of table.fields) {
      const label = unique(
        fieldLabel(field.name, made.field),
        takenLabels,
        100,
      );
      fieldLabelOf.set(field.id, label);
      fieldName.set(field.id, deriveColumnName(label, takenNames));
      takenNames.add(fieldName.get(field.id) ?? "");
      fieldTable.set(field.id, table.id);
    }
  }
  const fieldById = new Map(
    tables.flatMap((table) =>
      table.fields.map((field) => [field.id, field] as const),
    ),
  );
  const plain = (fieldId: string) => {
    const field = fieldById.get(fieldId);
    return field
      ? !PLAN_COMPUTED.has(field.type) && field.type !== "multipleRecordLinks"
      : false;
  };

  /** What a formula reads as Airtable's does: a file's name is not its key. */
  const readByFormula = (fieldId: string) =>
    plain(fieldId) &&
    !(
      input.withFiles && fieldById.get(fieldId)?.type === "multipleAttachments"
    );

  const plans = new Map<string, Plan>();
  const plan = (table: AirtableTable, field: AirtableField): Plan => {
    const name = fieldName.get(field.id) ?? "champ";
    const label = fieldLabelOf.get(field.id) ?? made.field;
    const note = (what: AirtableNote) =>
      report.push({ table: table.name, field: field.name, note: what });
    const column = (
      definition: Omit<SnapshotTable["columns"][number], "name" | "label">,
      cell: (value: unknown) => Cell,
    ): Plan => ({
      as: "column",
      column: {
        name,
        label,
        ...definition,
        ...(field.description
          ? { description: cutTo(field.description, 1_000) }
          : {}),
      },
      cell,
    });
    switch (field.type) {
      case "singleLineText":
        return column({ fieldType: "text" }, text);
      case "multilineText":
        return column({ fieldType: "long_text" }, text);
      case "richText":
        // Its values come as Markdown.
        return column(
          { fieldType: "long_text", config: { richText: true } },
          text,
        );
      case "email":
        return column({ fieldType: "email" }, text);
      case "url":
        return column({ fieldType: "url" }, text);
      case "phoneNumber":
        return column({ fieldType: "phone" }, text);
      case "barcode":
        return column({ fieldType: "text" }, text);
      case "number":
      case "currency": {
        const symbol =
          typeof field.options?.symbol === "string"
            ? field.options.symbol.trim()
            : "";
        const code = CURRENCIES[symbol];
        return column(
          {
            fieldType: "number",
            config: {
              number: {
                ...(precision(field) === undefined
                  ? {}
                  : { precision: precision(field) }),
                ...(code ? { style: "currency", currency: code } : {}),
              },
            },
          },
          number,
        );
      }
      case "percent":
        return column(
          { fieldType: "number", config: { number: { style: "percent" } } },
          percent,
        );
      case "checkbox":
        return column({ fieldType: "boolean" }, (value) => value === true);
      case "singleSelect":
      case "multipleSelects": {
        const options = choices(field);
        if (!selectOptionsSchema.safeParse(options).success) {
          note("select_as_text");
          return column({ fieldType: "text" }, text);
        }
        return field.type === "singleSelect"
          ? column({ fieldType: "single_select", config: { options } }, choice)
          : column({ fieldType: "multi_select", config: { options } }, chosen);
      }
      case "date":
        return column({ fieldType: "date" }, day);
      case "dateTime":
        return column({ fieldType: "datetime" }, instant);
      case "rating": {
        const max =
          typeof field.options?.max === "number"
            ? Math.min(10, Math.max(1, field.options.max))
            : 5;
        return column(
          { fieldType: "rating", config: { ratingMax: max } },
          number,
        );
      }
      case "duration":
        return column({ fieldType: "duration" }, number);
      case "createdTime":
      case "lastModifiedTime":
        // As values: TableurDB's own times would be those of the import.
        note("system_as_values");
        return column({ fieldType: "datetime" }, instant);
      case "autoNumber":
        note("system_as_values");
        return column({ fieldType: "number" }, number);
      case "singleCollaborator":
      case "multipleCollaborators":
      case "createdBy":
      case "lastModifiedBy":
        note("people_as_text");
        return column({ fieldType: "text" }, text);
      case "multipleAttachments":
        if (input.withFiles) {
          return column({ fieldType: "attachment" }, (value) => {
            const held = airtableFilesIn(value).files.slice(0, MAX_CELL_FILES);
            return held.length > 0
              ? held.map(({ id, name: file }) => ({ file: id, name: file }))
              : null;
          });
        }
        note("attachments_as_names");
        return column({ fieldType: "long_text" }, (value) =>
          Array.isArray(value) ? value.map(textOf).join("\n") : null,
        );
      case "button":
        note("button_skipped");
        return { as: "skip" };
      case "multipleRecordLinks":
        return keyOf.has(optionText(field, "linkedTableId"))
          ? { as: "link" }
          : (note("unknown_as_text"), column({ fieldType: "long_text" }, text));
      case "multipleLookupValues": {
        const relation = optionText(field, "recordLinkFieldId");
        const target = optionText(field, "fieldIdInLinkedTable");
        const relationName = fieldName.get(relation);
        const targetName = fieldName.get(target);
        if (
          relationName &&
          targetName &&
          plain(target) &&
          fieldTable.get(relation) === table.id
        ) {
          return { as: "lookup", relation: relationName, target: targetName };
        }
        note("lookup_as_values");
        return resultColumn(field, name, label);
      }
      case "count": {
        const relation = fieldName.get(optionText(field, "recordLinkFieldId"));
        if (relation) return { as: "count", relation };
        note("rollup_as_values");
        return resultColumn(field, name, label);
      }
      case "rollup":
        // The Web API does not give a rollup's aggregation: its values come.
        note("rollup_as_values");
        return resultColumn(field, name, label);
      case "formula": {
        const source =
          typeof field.options?.formula === "string"
            ? field.options.formula
            : "";
        const converted = formulaSource(
          source,
          table,
          fieldById,
          fieldLabelOf,
          readByFormula,
        );
        if (converted !== undefined) {
          try {
            parseFormula(
              converted,
              table.fields.map((item) => ({
                name: fieldName.get(item.id) ?? "",
                label: fieldLabelOf.get(item.id) ?? "",
              })),
            );
            return {
              as: "column",
              column: {
                name,
                label,
                fieldType: "formula",
                formulaSource: converted,
              },
              cell: () => null,
            };
          } catch {
            // Read as values below.
          }
        }
        note("formula_as_values");
        return resultColumn(field, name, label);
      }
      default:
        note("unknown_as_text");
        return column({ fieldType: "long_text" }, text);
    }
  };
  for (const table of tables) {
    for (const field of table.fields) plans.set(field.id, plan(table, field));
  }

  // Links: one per pair of fields that point at each other.
  const links: SnapshotLink[] = [];
  const paired = new Set<string>();
  for (const table of tables) {
    for (const field of table.fields) {
      if (plans.get(field.id)?.as !== "link" || paired.has(field.id)) continue;
      const target = optionText(field, "linkedTableId");
      const inverseId =
        typeof field.options?.inverseLinkFieldId === "string"
          ? field.options.inverseLinkFieldId
          : undefined;
      const inverse =
        inverseId && target !== table.id && fieldById.has(inverseId)
          ? inverseId
          : undefined;
      if (inverse) paired.add(inverse);
      const rows = (input.records.get(table.id) ?? []).flatMap((record) => {
        const to = linkedRecords(record.fields[field.id]);
        return to.length > 0 ? [{ from: record.id, to }] : [];
      });
      links.push({
        from: keyOf.get(table.id) ?? "",
        to: keyOf.get(target) ?? "",
        name: fieldName.get(field.id),
        label: fieldLabelOf.get(field.id) ?? "Lien",
        inverseLabel:
          (inverse ? fieldLabelOf.get(inverse) : undefined) ??
          tableLabel.get(table.id) ??
          "Lien",
        ...(inverse ? { inverseName: fieldName.get(inverse) } : {}),
        twoWay: inverse !== undefined,
        // Airtable prefers one, and keeps several all the same.
        multiple:
          field.options?.prefersSingleRecordLink !== true ||
          rows.some((row) => row.to.length > 1),
        ...(rows.length > 0 ? { links: rows } : {}),
      });
    }
  }
  for (const table of tables) {
    for (const field of table.fields) {
      const planned = plans.get(field.id);
      if (planned?.as !== "lookup" && planned?.as !== "count") continue;
      const relation = table.fields.find(
        (item) => fieldName.get(item.id) === planned.relation,
      );
      if (relation && plans.get(relation.id)?.as === "link") continue;
      report.push({
        table: table.name,
        field: field.name,
        note: planned.as === "lookup" ? "lookup_as_values" : "rollup_as_values",
      });
      plans.set(
        field.id,
        resultColumn(
          field,
          fieldName.get(field.id) ?? "champ",
          fieldLabelOf.get(field.id) ?? made.field,
        ),
      );
    }
  }

  const files = new Map<string, AirtableFile>();
  const left = airtableFilesLeft();
  const keepFiles = (table: AirtableTable, field: AirtableField) => {
    const at = { table: table.name, field: field.name };
    const key = keyOf.get(table.id) ?? "";
    for (const record of input.records.get(table.id) ?? []) {
      const held = airtableFilesIn(record.fields[field.id]);
      for (const name of held.unreadable) left.add(at, "files_unread", name);
      for (const [index, file] of held.files.entries()) {
        if (index >= MAX_CELL_FILES) {
          left.add(at, "files_past_cell", file.name);
          continue;
        }
        const known = files.get(file.id) ?? {
          ...file,
          tableId: table.id,
          recordId: record.id,
          heldBy: new Map<string, AirtableFilePlace[]>(),
        };
        const places = known.heldBy.get(key) ?? [];
        if (!places.some((place) => place.field === at.field)) places.push(at);
        files.set(file.id, known);
        known.heldBy.set(key, places);
      }
    }
  };

  const computed: BaseSnapshot["computed"] = [];
  const snapshotTables: SnapshotTable[] = tables.map((table) => {
    const key = keyOf.get(table.id) ?? "";
    const records = input.records.get(table.id) ?? [];
    const columns: SnapshotTable["columns"] = [];
    const cells: Array<[string, (value: unknown) => Cell, string]> = [];
    for (const field of table.fields) {
      const planned = plans.get(field.id);
      if (planned?.as === "column") {
        if (planned.column.fieldType === "formula") {
          columns.push(planned.column);
          continue;
        }
        if (planned.column.fieldType === "attachment") {
          keepFiles(table, field);
          columns.push(planned.column);
          cells.push([field.id, planned.cell, planned.column.name ?? ""]);
          continue;
        }
        const { plan: kept, note } = fitting(
          planned,
          records.map((record) => record.fields[field.id]),
        );
        if (note) report.push({ table: table.name, field: field.name, note });
        columns.push(kept.column);
        cells.push([field.id, kept.cell, kept.column.name ?? ""]);
      } else if (planned?.as === "lookup" || planned?.as === "count") {
        const relationField = table.fields.find(
          (item) => fieldName.get(item.id) === planned.relation,
        );
        const linked = relationField
          ? optionText(relationField, "linkedTableId")
          : "";
        const linkedTable = tables.find((item) => item.id === linked);
        computed.push({
          table: key,
          name: fieldName.get(field.id),
          label: fieldLabelOf.get(field.id) ?? made.field,
          relation: planned.relation,
          target:
            planned.as === "lookup"
              ? planned.target
              : (fieldName.get(linkedTable?.primaryFieldId ?? "") ??
                planned.relation),
          ...(planned.as === "count" ? { fn: "count" as const } : {}),
        });
      }
    }
    // Formulas after the fields they read, which TableurDB creates in order.
    columns.sort(
      (a, b) =>
        Number(a.fieldType === "formula") - Number(b.fieldType === "formula"),
    );
    if (columns.length === 0) {
      columns.push({
        name: made.name.toLowerCase(),
        label: made.name,
        fieldType: "text",
      });
    }
    const primaryName = fieldName.get(table.primaryFieldId);
    const primary = columns.some((column) => column.name === primaryName)
      ? primaryName
      : columns.find((column) => column.fieldType !== "attachment")?.name;
    const viewNames = new Set<string>();
    const views = table.views.flatMap((view) => {
      const type = viewType(view.type);
      if (!type) {
        report.push({
          table: table.name,
          view: view.name,
          note: "view_skipped",
        });
        return [];
      }
      return [
        {
          name: unique(plainLabel(view.name, made.view), viewNames, 80),
          viewType: type,
        },
      ];
    });
    if (views.length > 0) {
      report.push({ table: table.name, note: "view_settings" });
    }
    const rows = records.map((record) => {
      const row: Record<string, Cell> = { __id: record.id };
      for (const [fieldId, cell, name] of cells) {
        const value = cell(record.fields[fieldId]);
        if (value !== null) row[name] = value;
      }
      return row;
    });
    return {
      key,
      name: tableLabel.get(table.id) ?? key,
      ...(table.description
        ? { description: cutTo(table.description, 1_000) }
        : {}),
      columns,
      ...(primary ? { primary } : {}),
      views,
      rows,
    };
  });

  return {
    snapshot: {
      kind: SNAPSHOT_KIND,
      // Read whole through Airtable's API, its rows travel inside the JSON,
      // as a version 2 snapshot carries them.
      version: 2,
      base: { name: plainLabel(input.name, "Airtable") },
      tables: snapshotTables,
      links,
      computed,
    },
    report,
    files,
    left,
  };
}

/** Computed fields Airtable gives as values only, or as lookups and rollups. */
const PLAN_COMPUTED = new Set([
  "formula",
  "rollup",
  "count",
  "multipleLookupValues",
  "button",
  "createdTime",
  "lastModifiedTime",
  "autoNumber",
  "createdBy",
  "lastModifiedBy",
]);

/**
 * A formula Airtable writes with field ids (`{fldX}`) or names, written
 * with TableurDB's labels; undefined when it reads anything but plain
 * fields of its own table.
 */
function formulaSource(
  source: string,
  table: AirtableTable,
  fields: ReadonlyMap<string, AirtableField>,
  labels: ReadonlyMap<string, string>,
  plain: (fieldId: string) => boolean,
): string | undefined {
  if (!source.trim()) return undefined;
  const byName = new Map(table.fields.map((field) => [field.name, field.id]));
  const state = { fine: true };
  const written = source.replace(/\{([^{}]+)\}/g, (_, reference: string) => {
    const id = fields.has(reference) ? reference : byName.get(reference);
    if (!id || !table.fields.some((field) => field.id === id) || !plain(id)) {
      state.fine = false;
      return "{}";
    }
    return `{${labels.get(id) ?? reference}}`;
  });
  return state.fine ? written : undefined;
}
