import { isWritableType, ownZone } from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";
import type { DayField } from "../views/view-days";

/**
 * What a field can do on a screen beyond being shown, where only a screen
 * asks: whether rows are sorted, grouped or stacked by it is core's
 * (`field-roles.ts` there), which the server reads too.
 */

/**
 * The field can be duplicated. A formula stores nothing, so any table takes
 * its copy; a field that stores values needs a table that can keep them.
 */
export function canDuplicate(
  column: CatalogColumn,
  tableKeepsValues: boolean,
): boolean {
  return (
    column.fieldType === "formula" ||
    (tableKeepsValues && isWritableType(column.fieldType))
  );
}

/** The zone a date and time field keeps for itself, its target's included. */
export function zoneKept(
  column: Pick<CatalogColumn, "kind" | "config" | "dateFormat">,
): string | undefined {
  if (column.kind !== "datetime") return undefined;
  const { date } = column.config as { date?: Parameters<typeof ownZone>[0] };
  return ownZone(date ?? column.dateFormat ?? undefined);
}

/** A date field as a view that places rows by its days reads it. */
export function dayField(
  column: Pick<CatalogColumn, "name" | "kind" | "config" | "dateFormat">,
): DayField {
  return {
    name: column.name,
    withTime: column.kind === "datetime",
    zone: zoneKept(column),
  };
}

/**
 * A date a view may write when a row is carried to other days: one the
 * row holds, not one the table works out. A field that keeps a time says
 * so, and a move keeps the hour.
 */
export function writtenDate(
  column: CatalogColumn | undefined,
): DayField | undefined {
  if (column?.fieldType !== "date" && column?.fieldType !== "datetime") {
    return undefined;
  }
  return dayField(column);
}
