import { rowError, rowHidden } from "@tableurdb/core";
import { cn } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Fragment } from "react";
import { createPortal } from "react-dom";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import { formatAggregate } from "../../lib/format";
import { shownText } from "../../lib/formatted-text";
import { useWhen } from "../../lib/i18n";
import { raw } from "../../lib/known-text";
import type { RouterOutputs } from "../../lib/trpc";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { rowStateWord } from "../fields/use-row-states";
import { formatClass } from "./cell-format";
import { OPERATOR_LABELS, periodLabel } from "./filter-builder";
import { shownFilterValue } from "./filter-values";
import { useTable } from "./table-context";
import { groupLevels, groupPath } from "../grid/group-layout";
import { type GroupValue, useGroupWords } from "../grid/group-words";
import { filterSentence, oneLineColumns, printLines } from "./view-print-model";

export type ViewPrint = RouterOutputs["rows"]["print"];

/**
 * A view as it is printed (ADR 0153): its name, what it holds, who printed
 * it and when, then its rows under their fields' names, the headings of
 * its groups, and its footer's totals over every row. Rendered under
 * <body>, where the print style shows it alone (`lib/print-alone.ts`).
 */
export function PrintedView(props: {
  printed: ViewPrint;
  baseName: string;
  viewName: string | undefined;
  printedBy: string;
}) {
  const { t, i18n } = useLingui();
  const table = useTable();
  const when = useWhen();
  const { printed } = props;
  const all = table.table.columns;
  const byName = (name: string) => all.find((column) => column.name === name);
  const label = (name: string) => byName(name)?.label ?? name;
  const columns = printed.fields.flatMap((name) => byName(name) ?? []);
  const rows = printed.rows as RowItem[];
  const lines = printLines(
    rows,
    groupLevels(printed.groupBy, all),
    printed.groups,
  );
  const text = (row: RowItem, column: CatalogColumn) => {
    if (rowHidden(row, column.name)) return t`Hidden`;
    const error = rowError(row, column.name);
    if (error !== null) return t`error, ${error}`;
    const value = row[column.name as keyof RowItem];
    if (column.fieldType === "row_state" && typeof value === "string") {
      return rowStateWord(table.states, value, i18n);
    }
    return shownText(value, column, table.locale, table.people);
  };
  const cells = rows.map((row) => columns.map((column) => text(row, column)));
  const oneLine = oneLineColumns(cells, columns.length);
  // A group named as the grid names it, after the field it is of.
  const { words } = useGroupWords(all);
  const heading = (group: GroupValue) =>
    t`${{ field: label(group.column) }}: ${{ value: words(group) }}`;
  const filter = filterSentence(printed.filter, {
    me: t`Me`,
    checked: t`checked`,
    unchecked: t`unchecked`,
    period: (mode, op) => t(periodLabel(mode, op)),
    person: (id) => table.people.get(id)?.displayName,
    and: t`and`,
    or: t`or`,
    field: label,
    operator: (op) => t(OPERATOR_LABELS[op]),
    state: (key) => rowStateWord(table.states, key, i18n),
    column: byName,
    value: (condition) =>
      shownFilterValue(condition.value, byName(condition.column), table.locale),
  });
  const sort = printed.sort
    .map((item) => {
      const way = item.direction === "desc" ? t`descending` : t`ascending`;
      return `${label(item.column)} (${item.emptyFirst ? t`${way}, empty first` : way})`;
    })
    .join(", ");
  const { items, groups } = printed.groupTotals;
  const ofGroups = new Map(
    groups.map(({ keys, values }) => [
      groupPath(keys),
      items.map((item, index) => ({ ...item, value: values[index] ?? null })),
    ]),
  );
  const width = columns.length + 1;
  return createPortal(
    <div data-print-root className="bg-white p-2 text-black">
      <header className="mb-3 space-y-0.5 text-xs">
        <p>
          {props.baseName} › {table.table.name}
        </p>
        <h1 className="text-title font-semibold">
          {props.viewName ?? table.table.name}
        </h1>
        <p>
          {plural(rows.length, { one: "# row", other: "# rows" })} ·{" "}
          {t`Printed by ${{ name: props.printedBy }} on ${{ when: when.instant(printed.readAt) }}`}
        </p>
        {filter ? <p>{t`Filter: ${{ filter }}`}</p> : null}
        {sort ? <p>{t`Sorted by ${{ sort }}`}</p> : null}
        {printed.search ? (
          <p>{t`Search: ${{ search: printed.search }}`}</p>
        ) : null}
      </header>
      <table className="w-full border-collapse text-micro leading-snug">
        <thead>
          <tr className="border-b border-black text-left align-bottom">
            <th
              scope="col"
              className="border-r-2 border-r-margin px-1 py-0.5 text-right font-medium"
            >
              #
            </th>
            {columns.map((column) => (
              <th
                key={column.name}
                scope="col"
                className={cn(
                  "px-1 py-0.5 font-medium break-words",
                  column.kind === "number" && "text-right",
                )}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) =>
            line.kind === "group" ? (
              <Fragment key={`group-${String(index)}`}>
                <tr
                  className={cn(
                    "break-after-avoid",
                    !ofGroups.has(line.path) && "border-b border-black/40",
                  )}
                >
                  <th
                    scope="colgroup"
                    colSpan={width}
                    className="px-1 pt-2 pb-0.5 text-left font-semibold"
                    style={{ paddingLeft: `${String(0.25 + line.depth)}rem` }}
                  >
                    {heading(line)} ·{" "}
                    {plural(line.count, { one: "# row", other: "# rows" })}
                  </th>
                </tr>
                <TotalsLine
                  className="break-after-avoid border-b border-black/40"
                  columns={columns}
                  totals={ofGroups.get(line.path)}
                />
              </Fragment>
            ) : (
              <tr
                key={line.row.id}
                className="border-b border-black/15 align-top"
              >
                <td className="border-r-2 border-r-margin px-1 py-0.5 text-right text-black/60">
                  {line.number}
                </td>
                {columns.map((column, at) => (
                  <td
                    key={column.name}
                    data-column={column.name}
                    className={cn(
                      "px-1 py-0.5",
                      oneLine[at]
                        ? "whitespace-nowrap"
                        : "break-words whitespace-pre-wrap",
                      column.kind === "number" && "text-right",
                      formatClass(table.formatOf?.(line.row, column.name)),
                    )}
                  >
                    {cells[line.number - 1]?.[at]}
                  </td>
                ))}
              </tr>
            ),
          )}
          <TotalsLine
            className="border-t border-black"
            columns={columns}
            totals={printed.totals}
          />
        </tbody>
      </table>
    </div>,
    document.body,
  );
}

/** A line of figures, each under the field it is of; none asked, no line. */
function TotalsLine(props: {
  columns: readonly CatalogColumn[];
  totals: ViewPrint["totals"] | undefined;
  className: string;
}) {
  const { t } = useLingui();
  const { locale } = useTable();
  const totals = new Map(props.totals?.map((item) => [item.column, item]));
  if (totals.size === 0) return null;
  return (
    <tr className={cn("align-top", props.className)}>
      <td className="border-r-2 border-r-margin px-1 py-0.5" />
      {props.columns.map((column) => {
        const total = totals.get(column.name);
        return (
          <td
            key={column.name}
            className="px-1 py-0.5 text-right font-medium whitespace-nowrap"
          >
            {total
              ? `${t(AGGREGATE_LABELS[total.fn] ?? raw(total.fn))} ${formatAggregate(total.value, total.fn, column, locale)}`
              : null}
          </td>
        );
      })}
    </tr>
  );
}
