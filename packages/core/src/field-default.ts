import {
  coerceCellValue,
  type CellColumn,
  type CellValue,
} from "./cell-values";
import type { ColumnConfig } from "./field-config";
import type { FieldType } from "./field-types";
import { dayInZone } from "./iso-date";
import { ownValue } from "./own-value";

/**
 * The defaults that hold no value but a rule, told when a row is made: the
 * day, the instant, or the person who makes it (ADR 0254).
 */
export const LIVE_DEFAULTS = {
  date: "today",
  datetime: "now",
  user: "me",
} as const satisfies Partial<Record<FieldType, string>>;

/** The default a field's own column gives by itself: a value, never a rule. */
export function storedDefault(
  fieldType: string,
  config: Pick<ColumnConfig, "defaultValue">,
): string | number | boolean | undefined {
  return Object.hasOwn(LIVE_DEFAULTS, fieldType)
    ? undefined
    : config.defaultValue;
}

/** Who makes a row, and where they read the day. */
export type RowMaker = {
  /** Their id; null for one the base does not know, as a form's visitor. */
  me: string | null;
  timeZone: string;
  now?: Date;
};

function liveValue(column: CellColumn, maker: RowMaker): unknown {
  const now = maker.now ?? new Date();
  switch (column.fieldType) {
    case "date":
      // A plain date is of no zone: today is the maker's, as in a filter.
      return dayInZone(now, maker.timeZone);
    case "datetime":
      return now.toISOString();
    case "user":
      return maker.me === null ? undefined : [maker.me];
    default:
      return undefined;
  }
}

/** Whether a field is given its value by who adds the row, or by when. */
export function hasLiveDefault(column: {
  fieldType: string;
  config: Pick<ColumnConfig, "defaultValue">;
}): boolean {
  return (
    column.config.defaultValue !== undefined &&
    ownValue(LIVE_DEFAULTS, column.fieldType) === column.config.defaultValue
  );
}

/** Where a day begins first, and where it begins last. */
const FIRST_AND_LAST_ZONES = ["Pacific/Kiritimati", "Etc/GMT+12"];

/**
 * Whether a field gives a new row a value whoever makes it, wherever they
 * are: a day or an instant its field refuses now, past its latest, is none.
 */
export function givesLiveDefault(
  column: CellColumn & { name: string },
  now = new Date(),
): boolean {
  if (!hasLiveDefault(column)) return false;
  return (
    column.fieldType === "user" ||
    FIRST_AND_LAST_ZONES.every((timeZone) =>
      Object.hasOwn(
        liveDefaults([column], { me: null, timeZone, now }),
        column.name,
      ),
    )
  );
}

/**
 * What a new row takes of the day and of its maker, by field. One its field
 * would refuse, a day past its latest, is left out: the row is made without.
 */
export function liveDefaults(
  columns: ReadonlyArray<CellColumn & { name: string }>,
  maker: RowMaker,
): Record<string, CellValue> {
  const values: Record<string, CellValue> = {};
  for (const column of columns) {
    if (!hasLiveDefault(column)) continue;
    const value = coerceCellValue(column, liveValue(column, maker));
    if (value !== undefined && value !== null) values[column.name] = value;
  }
  return values;
}
