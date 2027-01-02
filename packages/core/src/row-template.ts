/**
 * What a new row of a table may start from (ADR 0228): a name, and the
 * values it puts in some fields.
 */
import { z } from "zod";
import {
  assertCellValue,
  type CellColumn,
  type CellValue,
} from "./cell-values";
import { aboutField, AppError } from "./errors";
import { canKeepValue, type KeptValues, keptValuesSchema } from "./kept-values";
import { ceilingOf } from "./limits";
import { labelSchema } from "./names";
import { isBlankCell } from "./schemas";

export const MAX_ROW_TEMPLATES = ceilingOf("table.row_templates");

export const rowTemplateValuesSchema = keptValuesSchema;
export type RowTemplateValues = KeptValues;

export const listRowTemplatesInputSchema = z.object({ tableId: z.uuid() });

export const createRowTemplateInputSchema = z.object({
  tableId: z.uuid(),
  name: labelSchema,
  values: rowTemplateValuesSchema,
});

export const updateRowTemplateInputSchema = z.object({
  templateId: z.uuid(),
  name: labelSchema.optional(),
  /** Those it changes, a blank one taken out: the others stay (ADR 0311). */
  values: rowTemplateValuesSchema.optional(),
});

export const deleteRowTemplateInputSchema = z.object({
  templateId: z.uuid(),
});

/**
 * The values the fields of now take, the others left out: a field is deleted,
 * hidden or converted, and an option goes, after a template was written.
 */
export function templateValuesTaken(
  columns: readonly (CellColumn & { name: string })[],
  values: Readonly<Record<string, unknown>>,
): RowTemplateValues {
  const taken: RowTemplateValues = {};
  for (const column of columns) {
    if (!Object.hasOwn(values, column.name) || !canKeepValue(column)) {
      continue;
    }
    const value = values[column.name];
    if (isBlankCell(value)) continue;
    try {
      assertCellValue(column, value);
    } catch {
      continue;
    }
    taken[column.name] = value as CellValue;
  }
  return taken;
}

/**
 * The values someone writes in a template, each checked as a cell's would
 * be. Blank ones are left out: a new row's field is empty by itself.
 */
export function assertTemplateValues(
  columns: readonly (CellColumn & { name: string })[],
  values: RowTemplateValues,
): RowTemplateValues {
  const byName = new Map(columns.map((column) => [column.name, column]));
  const kept = Object.entries(values).filter(([name, value]) => {
    const column = byName.get(name);
    if (!column) throw new AppError("unknown_column", name);
    if (isBlankCell(value)) return false;
    if (column.fieldType === "attachment") {
      throw new AppError("invalid_attachment", name);
    }
    aboutField(name, () => {
      assertCellValue(column, value);
    });
    return true;
  });
  return Object.fromEntries(kept);
}
