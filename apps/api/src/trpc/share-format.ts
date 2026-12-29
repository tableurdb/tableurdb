import {
  cellFormatter,
  describeColumns,
  filterColumnNames,
  filterFields,
  ROW_FORMAT,
  type EngineCatalog,
  type FormatRule,
  type FormatStyle,
} from "@tableurdb/core";
import type { RowRecord } from "../data/rows.js";

/**
 * The rows of a public link, each with the style its view's rules give the
 * fields the link shows (ADR 0217): worked out here, so that the link is
 * never given the rules. A rule whose condition reads a field the link does
 * not show paints nothing: its fill would tell what that field holds.
 */
export function paintedShareRows(
  rows: readonly RowRecord[],
  engine: EngineCatalog,
  fields: readonly string[],
  rules: readonly FormatRule[] | undefined,
  timeZone: string,
): readonly RowRecord[] {
  const told = rules?.filter((rule) =>
    filterColumnNames(rule.filter).every((name) => fields.includes(name)),
  );
  if (!told || told.length === 0) return rows;
  const formatOf = cellFormatter(told, {
    ...filterFields(describeColumns(engine)),
    timeZone,
    weekStart: engine.weekStart,
  });
  return rows.map((row) => {
    const styles = fields.flatMap((name): Array<[string, FormatStyle]> => {
      const style = formatOf(row, name);
      return style ? [[name, style]] : [];
    });
    return styles.length > 0
      ? { ...row, [ROW_FORMAT]: Object.fromEntries(styles) }
      : row;
  });
}
