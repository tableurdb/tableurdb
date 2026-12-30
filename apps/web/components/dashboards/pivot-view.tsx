/**
 * A pivot table on a dashboard (ADR 0152): a line for each value of one
 * field, a column for each value of another, an aggregate in each cell,
 * and the totals the server computed over the rows themselves. Its
 * lines are put in order by any of its columns, the totals staying last.
 */
import { isDecimalString } from "@tableurdb/core";
import { TableScroll } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import { formatAggregate } from "../../lib/format";
import { raw } from "../../lib/known-text";
import { useLocale } from "../../lib/i18n";
import { sortRows, type SortValue } from "../../lib/sort-rows";
import type { CatalogColumn } from "../../lib/types";
import { SortHeader, useColumnSort } from "../sort-header";
import { type RowStateName, useKeyLabel } from "./key-label";
import type { DateSpan } from "./span-label";
import type { People } from "../../lib/people";

type PivotData = {
  fn: string;
  keyTypes: { row: string | null; column: string | null };
  periods: { row: DateSpan | null; column: DateSpan | null };
  /** The circuit's states, when it groups by them: their names. */
  states?: readonly RowStateName[] | null;
  rows: Array<string | null>;
  columns: Array<string | null>;
  cells: unknown[][];
  rowTotals: unknown[];
  columnTotals: unknown[];
  /** Optional as the server's answer types a value it cannot name. */
  total?: unknown;
  omitted: { rows: number; columns: number; more: boolean };
};

/** A figure as a line is put in order by: exact decimals as numbers. */
export function figureOrder(value: unknown): SortValue {
  if (typeof value === "number") return value;
  if (isDecimalString(value)) return Number(value);
  return typeof value === "string" ? value : null;
}

const HEAD = "px-2 py-1 font-medium";
const FIGURE = "px-2 py-1 text-right";
/** The lines' names stay in sight while the columns scroll past. */
const PINNED = "sticky left-0 z-lifted bg-card";

export function PivotView(props: {
  data: PivotData;
  title: string;
  /** The field its cells measure, whose format a sum or a mean keeps. */
  measured: CatalogColumn | undefined;
  /** The names of the fields of its lines and its columns. */
  rowsLabel: string;
  columnsLabel: string;
  /** Those fields, which say how a number or a box names a line. */
  rowsBy: CatalogColumn | undefined;
  columnsBy: CatalogColumn | undefined;
  /** The base's people, who name the lines of a field that holds some. */
  people: People;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const keyLabel = useKeyLabel(props.people, props.data.states);
  const { data } = props;
  const format = (value: unknown) =>
    formatAggregate(value, data.fn, props.measured, locale, 2);
  const across = data.columns.length > 0;
  // What the cells hold: the measure, and the field it reads.
  const measure = t(AGGREGATE_LABELS[data.fn] ?? raw(data.fn));
  const measureLabel = props.measured
    ? `${measure} · ${props.measured.label}`
    : measure;
  const sort = useColumnSort<string>();
  // A column is sorted by its key, not its place: read again with a
  // month more before it, the lines stay in the order of the same one.
  const columnKeys = data.columns.map((key) => `column:${JSON.stringify(key)}`);
  const lines = sortRows(
    data.rows.map((key, index) => ({
      index,
      label: keyLabel(key, data.keyTypes.row, data.periods.row, props.rowsBy),
    })),
    sort.sort,
    (line, key) => {
      if (key === "line") return line.label;
      if (key === "total") return figureOrder(data.rowTotals[line.index]);
      return figureOrder(data.cells[line.index]?.[columnKeys.indexOf(key)]);
    },
    (line) => String(line.index).padStart(6, "0"),
  );
  const figureHeader = (key: string, label: string) => (
    <SortHeader
      key={key}
      label={label}
      active={sort.sort?.key === key}
      descending={sort.sort?.key === key && sort.sort.dir === "desc"}
      align="right"
      className={`${HEAD} text-right`}
      onSort={() => sort.toggle(key)}
    />
  );
  const columnLabels = data.columns.map((key) =>
    keyLabel(key, data.keyTypes.column, data.periods.column, props.columnsBy),
  );
  // No row at all, or lines too many to read whole: the notices say which.
  const nothing = data.rows.length === 0 && data.omitted.rows === 0;
  return (
    <div className="flex h-full min-h-0 flex-col gap-1">
      <TableScroll label={props.title} both className="min-h-0 flex-1 text-xs">
        {nothing ? (
          <p className="text-muted-foreground">{t`No row to count.`}</p>
        ) : data.rows.length === 0 ? null : (
          <table className="w-full border-collapse whitespace-nowrap text-left tabular-nums">
            <caption className="sr-only">{props.title}</caption>
            <thead className="sticky top-0 z-mark bg-card">
              {across ? (
                <tr>
                  <td className={`${PINNED} px-2 py-1 text-muted-foreground`}>
                    {measureLabel}
                  </td>
                  <th
                    scope="colgroup"
                    colSpan={data.columns.length}
                    className={`${HEAD} text-muted-foreground`}
                  >
                    {props.columnsLabel}
                  </th>
                  <td />
                </tr>
              ) : null}
              <tr className="border-b border-border">
                {sort.header("line", props.rowsLabel, `${HEAD} ${PINNED}`)}
                {columnLabels.map((label, index) =>
                  figureHeader(columnKeys[index] ?? String(index), label),
                )}
                {figureHeader("total", across ? t`Total` : measureLabel)}
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.index} className="border-t border-border">
                  <th scope="row" className={`${PINNED} px-2 py-1 font-normal`}>
                    {line.label}
                  </th>
                  {data.columns.map((_, column) => (
                    <td key={column} className={FIGURE}>
                      {format(data.cells[line.index]?.[column] ?? null)}
                    </td>
                  ))}
                  <td className={`${FIGURE} font-medium`}>
                    {format(data.rowTotals[line.index] ?? null)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="sticky bottom-0 z-mark bg-card">
              <tr className="border-t-2 border-strong-border font-medium">
                <th scope="row" className={`${PINNED} px-2 py-1`}>
                  {t`Total`}
                </th>
                {data.columnTotals.map((value, column) => (
                  <td key={column} className={FIGURE}>
                    {format(value ?? null)}
                  </td>
                ))}
                <td className={FIGURE}>{format(data.total)}</td>
              </tr>
            </tfoot>
          </table>
        )}
      </TableScroll>
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {data.omitted.rows > 0 ? (
          <span>
            {plural(data.omitted.rows, {
              one: "# more line is not shown.",
              other: "# more lines are not shown.",
            })}
          </span>
        ) : null}
        {data.omitted.more ? (
          <span>{t`Not every line and column is read: there may be more.`}</span>
        ) : null}
        {data.omitted.columns > 0 ? (
          <span>
            {plural(data.omitted.columns, {
              one: "# more column is not shown.",
              other: "# more columns are not shown.",
            })}
          </span>
        ) : null}
        {data.omitted.rows > 0 || data.omitted.columns > 0 ? (
          <span>{t`The totals count them.`}</span>
        ) : null}
      </div>
    </div>
  );
}
