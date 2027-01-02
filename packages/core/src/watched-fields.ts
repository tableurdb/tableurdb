/**
 * What tells a webhook or an automation that a field it waits for changed.
 * An update names the fields its row stores: a formula over them is compared
 * across the change, and what comes from other rows, from the clock or from
 * the instance changes with no update of the row that would say so.
 */
import { type FieldType, isRelationType, isWritableType } from "./field-types";
import { type CheckedField, checkReads } from "./row-check";

/** What never changes once its row is made: nobody waits for it. */
const FIXED: ReadonlySet<FieldType> = new Set([
  "created_time",
  "created_by",
  "autonumber",
  "row_id",
  "button",
]);

/**
 * The stored fields whose change may change this one: itself, or what a
 * formula reads in its own row. Undefined where nothing would tell a change
 * of it.
 */
export function toldByFields(
  fields: readonly CheckedField[],
  name: string,
): ReadonlySet<string> | undefined {
  const field = fields.find((one) => one.name === name);
  if (!field) return undefined;
  if (isWritableType(field.fieldType) || isRelationType(field.fieldType)) {
    return new Set([name]);
  }
  if (field.fieldType !== "formula") return undefined;
  const { fields: read, outside } = checkReads(fields, name, FIXED);
  return outside || read.size === 0 ? undefined : read;
}

/**
 * A table's fields, as a form that waits for a change offers them: those it
 * can be told of, and those that change untold.
 */
export function watchedFields<Field extends CheckedField>(
  fields: readonly Field[],
): { told: Field[]; untold: Field[] } {
  const told = fields.filter((one) => toldByFields(fields, one.name));
  const offered = new Set(told);
  return {
    told,
    untold: fields.filter(
      (one) => !offered.has(one) && !FIXED.has(one.fieldType),
    ),
  };
}
