/**
 * Values of a row's fields kept beside its table, by field: what a template
 * of new rows puts in them (ADR 0228), what someone proposes for them (ADR
 * 0237). They are not in a row, so what a row's own values follow (a field
 * deleted, an option renamed) is asked of them apart, in one place.
 */
import { z } from "zod";
import {
  assertCellValue,
  type CellColumn,
  type CellValue,
  cellValueSchema,
} from "./cell-values";
import { newOptionNames, type OptionRename } from "./field-config";
import { isListType, isRelationType } from "./field-types";
import { columnNameSchema } from "./names";

export const keptValuesSchema = z.record(columnNameSchema, cellValueSchema);
export type KeptValues = z.infer<typeof keptValuesSchema>;

/**
 * Whether a value of this field can be kept apart from a row. A link is set
 * between two rows that exist, and a file is sent to the cell that holds it:
 * neither is a value to keep until it is used.
 */
export function canKeepValue(column: CellColumn): boolean {
  if (isRelationType(column.fieldType) || column.fieldType === "attachment") {
    return false;
  }
  try {
    assertCellValue(column, null);
    return true;
  } catch {
    // Computed, or written by TableurDB itself.
    return false;
  }
}

/**
 * What is kept for a field of options once they are renamed, as the rows'
 * own values are; two that become one stay once.
 */
export function keptOptionRenamed<Value>(
  value: Value,
  renames: readonly OptionRename[],
): Value {
  const names = newOptionNames(renames);
  const renamed = (option: unknown) =>
    typeof option === "string" ? (names.get(option) ?? option) : option;
  if (Array.isArray(value)) {
    return [...new Set(value.map(renamed))] as Value;
  }
  return renamed(value) as Value;
}

/** What the options of a field were renamed, change by change. */
export type RenamesSince = ReadonlyArray<readonly OptionRename[]>;

/** What is kept for a field of options after each of these changes in turn. */
export function keptOptionsSince<Value>(
  value: Value,
  since: RenamesSince,
): Value {
  return since.reduce<Value>(
    (held, renames) => keptOptionRenamed(held, renames),
    value,
  );
}

/**
 * A value read back from before its field's options were renamed, under the
 * names they have now: a rule of rows, a view or a link that names one holds
 * the row it held. `read` is how the field takes it back. An option merely
 * taken off the list keeps its name.
 */
export function readUnderNamesNow<Held>(
  column: Pick<CellColumn, "fieldType">,
  held: Held,
  since: RenamesSince,
  read: (held: Held) => CellValue | undefined,
): CellValue | undefined {
  // A list names whole options once read: a text converted since may say
  // several in one. Any other field holds the names the list had last.
  return isListType(column.fieldType)
    ? keptOptionsSince(read(held), since)
    : read(keptOptionsSince(held, since));
}

/**
 * What gives a list that held `names` their names back, after `since`, its
 * options being `now`. An option that became one with another is not told
 * from it any more, and a name that another option has taken is that one's:
 * neither is renamed, and no two become one.
 */
export function renamesBack(
  names: readonly string[],
  since: RenamesSince,
  now: readonly string[],
): OptionRename[] {
  const found = names.map((to) => ({
    from: keptOptionsSince(to, since),
    to,
  }));
  let back = found.filter(
    ({ from, to }) =>
      from !== to && found.filter((other) => other.from === from).length === 1,
  );
  for (;;) {
    const left = new Set(back.map(({ from }) => from));
    const free = back.filter(({ to }) => !now.includes(to) || left.has(to));
    if (free.length === back.length) return back;
    back = free;
  }
}
