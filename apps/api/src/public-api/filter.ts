import {
  AppError,
  checkFilter,
  describeColumns,
  type EngineCatalog,
  filterColumnNames,
  filterFault,
  filterGap,
  type FilterGroup,
  filterInputSchema,
  filterKindNote,
} from "@tableurdb/core";

/**
 * The filter a request sends as JSON text, read and checked against the
 * table. Whoever writes one by hand, a person or an assistant, has only the
 * refusal to learn from: it says where the filter is wrong and what goes
 * there. A value the field cannot hold is refused, not left out: the read
 * would answer rows the filter was sent to keep out. A field a rule hides is
 * one the caller does not have, as in a sort: read as empty, "is empty" would
 * answer every record.
 */
export function readFilter(
  engine: EngineCatalog,
  raw: string | undefined,
  me: string | undefined,
): FilterGroup | undefined {
  if (!raw) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new AppError("invalid_filter", "not JSON");
  }
  const fault = filterFault(json);
  if (fault) throw new AppError("invalid_filter", fault);
  const filter = filterInputSchema.parse(json);
  const hidden = filterColumnNames(filter).find((name) =>
    engine.access?.hidden(engine.table.id, name),
  );
  if (hidden !== undefined) throw new AppError("unknown_column", hidden);
  try {
    checkFilter(engine, filter, "values", me);
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== "invalid_filter")
      throw error;
    const column = describeColumns(engine).find(
      (item) => item.name === error.detail,
    );
    if (!column) throw error;
    throw new AppError(
      "invalid_filter",
      `${column.name}: ${filterKindNote(column.kind)}`,
      { cause: error },
    );
  }
  // A program's filter is whole when it is sent: a condition left out, as a
  // view being edited has it, would answer more records than were asked.
  const gap = filter.conditions.length > 0 ? filterGap(filter) : null;
  if (gap) {
    throw new AppError(
      "invalid_filter",
      gap.kind === "blank"
        ? `${gap.column}: a value to compare with, or is_empty`
        : "a group without a condition",
    );
  }
  return filter;
}
