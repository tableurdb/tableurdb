/**
 * What tells a webhook or an automation that a field it waits for changed.
 * An update names the fields its row stores: a formula over them is compared
 * across the change, and what comes from other rows, from the clock or from
 * the instance changes with no update of the row that would say so.
 */
import { isRelationType, isWritableType } from "./field-types";
import { type CheckedField, checkReads } from "./row-check";

/**
 * The stored fields whose change may change this one: itself, or what a
 * formula reads in its own row. Undefined where nothing would tell a change
 * of it, a formula of a connected table's included: what it was worth before
 * is not kept.
 */
export function toldByFields(
  fields: readonly CheckedField[],
  name: string,
  connected: boolean,
): ReadonlySet<string> | undefined {
  const field = fields.find((one) => one.name === name);
  if (!field) return undefined;
  if (isWritableType(field.fieldType) || isRelationType(field.fieldType)) {
    return new Set([name]);
  }
  if (field.fieldType !== "formula" || connected) return undefined;
  const { fields: read, outside } = checkReads(fields, name);
  return outside || read.size === 0 ? undefined : read;
}

/** What never changes once its row is made: nobody waits for it. */
const FIXED: ReadonlySet<string> = new Set([
  "created_time",
  "created_by",
  "autonumber",
  "row_id",
  "button",
]);

/**
 * A table's fields, as a form that waits for a change offers them: those it
 * can be told of, and those that change untold.
 */
export function watchedFields<Field extends CheckedField>(
  fields: readonly Field[],
  connected: boolean,
): { told: Field[]; untold: Field[] } {
  const told = fields.filter((one) =>
    toldByFields(fields, one.name, connected),
  );
  const offered = new Set(told);
  return {
    told,
    untold: fields.filter(
      (one) => !offered.has(one) && !FIXED.has(one.fieldType),
    ),
  };
}
