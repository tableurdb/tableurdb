/**
 * When, or by whom, chosen fields of a row last changed (ADR 0274): a field
 * "Last modified" or "Last modified by" that names the fields it follows is
 * kept in a column of its own, which the database writes; one that names
 * none is the row's.
 */
import type { ColumnConfig } from "./field-config";
import {
  hasPhysicalColumn,
  type FieldType,
  type StampedType,
} from "./field-types";
import { fnv } from "./fnv";

/** What each of the two types keeps. */
const KEEPS: Record<StampedType, "at" | "by"> = {
  last_modified_time: "at",
  last_modified_by: "by",
};

/** A column that keeps when, or by whom, chosen fields last changed. */
export type FieldStamp = {
  /** Under the reserved prefix, which the trail and a locked row leave out. */
  column: string;
  keeps: "at" | "by";
  /** The physical columns followed. */
  fields: readonly string[];
};

type Settled = {
  name: string;
  fieldType: FieldType;
  config: Pick<ColumnConfig, "watch">;
};

/** The longest name PostgreSQL keeps whole. */
const NAME_BYTES = 63;

/**
 * Where a field keeps it: told by the field's own name, which never
 * changes. A name too long for the prefix ends on its digest, so that two
 * fields alike in their first letters keep a column each.
 */
function stampColumn(name: string, keeps: "at" | "by"): string {
  const whole = `tableurdb_${keeps}_${name}`;
  return whole.length <= NAME_BYTES
    ? whole
    : `${whole.slice(0, NAME_BYTES - 9)}_${fnv(name)}`;
}

/** Whether a table's column keeps such a date or author: no field's own. */
export function isStampColumn(column: string): boolean {
  return /^tableurdb_(at|by)_/.test(column);
}

/** Whether a field of this type may follow others. */
export function followsFields(fieldType: FieldType): fieldType is StampedType {
  return Object.hasOwn(KEEPS, fieldType);
}

/** The stamp of a field that follows others; undefined for any other field. */
export function fieldStampOf(column: Settled): FieldStamp | undefined {
  const { config, fieldType } = column;
  if (!config.watch?.length || !followsFields(fieldType)) return;
  const keeps = KEEPS[fieldType];
  return {
    column: stampColumn(column.name, keeps),
    keeps,
    fields: config.watch,
  };
}

/**
 * Whether a field may be followed: one the row itself holds. What a formula
 * or a rollup shows changes with other rows, and a link to several rows is
 * kept beside them.
 */
export function isFollowable(fieldType: FieldType): boolean {
  return hasPhysicalColumn(fieldType);
}
