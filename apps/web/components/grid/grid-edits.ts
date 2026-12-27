import { ceilingOf, fieldZone, seriesAfter } from "@tableurdb/core";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { LinkValue } from "../../lib/format";
import type { CellUpdate, HeldValue } from "../table/row-writes";
import type { CellValue } from "../table/table-context";
import { isEditableColumn } from "./grid-clipboard";
import { linkedRows, linkRefusal, type LinkRefusal } from "./grid-links";

/** How many rows a series typed in figures reaches: each page is a read. */
export const MAX_SERIES_ROWS = ceilingOf("grid.series_rows");
/** How many rows a copy, a clear, or a delete of a selection reads at most. */
export const MAX_RANGE_ROWS = ceilingOf("grid.range_rows");

/** What a row holds in a field, as a write takes it. */
function held(row: RowItem, column: CatalogColumn): CellValue {
  return (row[column.name as keyof RowItem] ?? null) as CellValue;
}

/** What a range's gesture writes, and the links it leaves as they are. */
export type RangeEdit = {
  updates: CellUpdate[];
  /** Each field with a link left as it was, and why the first one was. */
  kept: ReadonlyMap<CatalogColumn, LinkRefusal>;
};

/**
 * Writes each row of a range: `valueAt` gives a field's new value there, and
 * `linksAt` a link's new rows. A link that cannot take them keeps its own.
 * `external`: the table is a client's (`linkRefusal`).
 */
function editRange(
  rows: ReadonlyArray<RowItem | undefined>,
  columns: readonly CatalogColumn[],
  external: boolean,
  valueAt: (column: CatalogColumn, offset: number) => CellValue,
  linksAt: (column: CatalogColumn, offset: number) => LinkValue[],
): RangeEdit {
  const fields = columns.filter(isEditableColumn);
  const links = columns.filter(({ relation }) => relation);
  const kept = new Map<CatalogColumn, LinkRefusal>();
  const updates = rows.flatMap((row, offset) => {
    if (!row) return [];
    const values: Record<string, HeldValue> = {};
    for (const column of fields) values[column.name] = valueAt(column, offset);
    for (const column of links) {
      const before = linkedRows(row, column);
      const after = linksAt(column, offset);
      const refusal = linkRefusal(column, before, after, external);
      if (refusal === null) values[column.name] = after;
      // A cell that would not change has nothing to say.
      else if (before.length + after.length > 0 && !kept.has(column))
        kept.set(column, refusal);
    }
    return Object.keys(values).length > 0 ? [{ rowId: row.id, values }] : [];
  });
  return { updates, kept };
}

/**
 * Empties a range: every field of it a person fills, in each of its rows.
 * Nothing when the range holds no such field.
 */
export function clearUpdates(
  rows: readonly RowItem[],
  columns: readonly CatalogColumn[],
  external = false,
): RangeEdit {
  return editRange(
    rows,
    columns,
    external,
    () => null,
    () => [],
  );
}

/**
 * Copies a range's first row down the range. A row not read yet (a hole
 * in `rows`) is skipped; with no first row there is nothing to copy.
 */
export function fillDownUpdates(
  rows: ReadonlyArray<RowItem | undefined>,
  columns: readonly CatalogColumn[],
  external = false,
): RangeEdit {
  const [source, ...below] = rows;
  return editRange(
    source ? below : [],
    columns,
    external,
    (column) => (source ? held(source, column) : null),
    (column) => linkedRows(source, column),
  );
}

/**
 * Carries a range on over the rows under it: each field continues the
 * series its cells begin (`seriesAfter`), or repeats them, as a link does.
 * An instant goes on by the clocks of its field's zone, else of `timeZone`.
 */
export function fillSeriesUpdates(
  source: readonly RowItem[],
  below: ReadonlyArray<RowItem | undefined>,
  columns: readonly CatalogColumn[],
  timeZone: string,
  external = false,
): RangeEdit {
  const series = new Map(
    columns.filter(isEditableColumn).map((column) => {
      const cells = source.map((row) => held(row, column));
      const next = seriesAfter(cells, below.length, {
        fieldType: column.fieldType,
        timeZone: fieldZone(column.config, { timeZone }),
      });
      return [column.name, next ?? cells];
    }),
  );
  return editRange(
    source.length > 0 ? below : [],
    columns,
    external,
    (column, offset) => {
      const values = series.get(column.name) ?? [];
      return values[offset % values.length] ?? null;
    },
    (column, offset) => linkedRows(source[offset % source.length], column),
  );
}
