import {
  EVENT_COLUMNS,
  isComputedType,
  isRelationType,
  isSystemType,
  IMPORTED_TYPES,
} from "@tableurdb/core";
import { dateFormatOf, editZone } from "../../lib/dates";
import type { CatalogColumn } from "../../lib/types";

/** Where one column of a file goes. */
export type Choice = {
  /** "" ignores the source column, "new" creates a field, else a column name. */
  target: string;
  label: string;
  fieldType: string;
};

/** One its reader sees and fills in no row, new or not. */
const onlyRead = (column: CatalogColumn) =>
  !column.insertable && column.access === "read";

/** The fields of a table an import writes: the list its columns choose from. */
export function writableColumns(
  columns: readonly CatalogColumn[],
  external: boolean,
): CatalogColumn[] {
  return columns.filter(
    (column) =>
      ((IMPORTED_TYPES as readonly string[]).includes(column.fieldType) &&
        !onlyRead(column)) ||
      // A client's table: its foreign keys import as the key they hold.
      (external &&
        column.fieldType === "relation_one_to_many" &&
        column.insertable),
  );
}

/** The field a file's column is named after, by its label or its name. */
function namedAfter(
  header: string,
  columns: readonly CatalogColumn[],
): CatalogColumn | undefined {
  const folded = header.trim().toLowerCase();
  return columns.find(
    (column) =>
      column.label.toLowerCase() === folded ||
      column.name.toLowerCase() === folded,
  );
}

/**
 * Where each column goes before anyone chooses. Into a table, the field of
 * its name when an import can write it: a formula, a link, or a file of the
 * table's own export is left out, for the rest to be read.
 */
export function initialChoices(
  preview: {
    headers: readonly string[];
    inferred: ReadonlyArray<{ fieldType: string }>;
  },
  into: readonly CatalogColumn[] | null,
): Choice[] {
  return preview.headers.map((label, index) => {
    const fieldType = preview.inferred[index]?.fieldType ?? "text";
    if (!into) return { target: "new", label, fieldType };
    const match = namedAfter(label, into);
    return { target: match?.name ?? "", label, fieldType };
  });
}

/**
 * The columns whose new field takes a name the table has, or another new
 * field has, by their place: two fields of a table never share one. The
 * case and the spaces around it tell no name apart.
 */
export function namesTaken(
  choices: readonly Choice[],
  into: readonly CatalogColumn[],
  nameOf: (choice: Choice, source: number) => string,
): ReadonlySet<number> {
  const folded = (name: string) => name.trim().toLowerCase();
  const held = new Set(into.map((column) => folded(column.label)));
  const taken = new Set<number>();
  choices.forEach((choice, source) => {
    if (choice.target !== "new") return;
    const name = folded(nameOf(choice, source));
    if (held.has(name)) taken.add(source);
    held.add(name);
  });
  return taken;
}

/**
 * The column an import into a table starts matched on: a calendar's last,
 * which names each of its events, when it goes to a field. A calendar read
 * again then updates its rows, where it added every one of them a second
 * time. Any other file adds its rows until its importer says which column
 * finds them.
 */
export function initialKey(
  preview: { format: string; headers: readonly string[] },
  choices: readonly Choice[],
): string {
  if (preview.format !== "ics") return "";
  const last = preview.headers.length - 1;
  const target = choices[last]?.target ?? "";
  return target !== "" && target !== "new" ? String(last) : "";
}

/**
 * The column rows are found by, as chosen, while it goes to a field: one
 * skipped since finds none, and every row is added.
 */
export function keyKept(chosen: string, choices: readonly Choice[]): string {
  return chosen !== "" && choices[Number(chosen)]?.target ? chosen : "";
}

/**
 * Why a column named after a field of the table is left out: its values are
 * calculated, they are links or files, which a file of values cannot give,
 * or the field is only to be read.
 */
export function leftOut(
  header: string,
  columns: readonly CatalogColumn[],
): "calculated" | "link" | "file" | "read" | undefined {
  const field = namedAfter(header, columns);
  if (!field) return undefined;
  const type = field.fieldType;
  if (type === "attachment") return "file";
  if (isRelationType(type)) return "link";
  if (isComputedType(type) || isSystemType(type)) return "calculated";
  return onlyRead(field) ? "read" : undefined;
}

/**
 * The time zone whose midnight a calendar's events of whole days are kept
 * at, when they go to a field that keeps an hour: that field's own, else
 * the reader's. Undefined where a day stays a day, or for another file.
 */
export function wholeDayZone(
  preview: { format: string },
  choices: readonly Choice[],
  columns: readonly CatalogColumn[],
): string | undefined {
  if (preview.format !== "ics") return undefined;
  const start = choices[EVENT_COLUMNS.indexOf("start")];
  if (!start) return undefined;
  if (start.target === "new") {
    return start.fieldType === "datetime" ? editZone({}) : undefined;
  }
  const field = columns.find((column) => column.name === start.target);
  return field?.fieldType === "datetime"
    ? editZone(dateFormatOf(field))
    : undefined;
}
