import { cellFormatter, cellText, type FilterGroup } from "@tableurdb/core";
import {
  Button,
  cn,
  Loading,
  SkeletonRows,
  TableScroll,
  textLink,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { reasonOf, useErrorText } from "../../lib/errors";
import { answersLater, unreadable } from "../../lib/failed-reads";
import { formatNumber } from "../../lib/format";
import { shownText } from "../../lib/formatted-text";
import { useLocale } from "../../lib/i18n";
import { useTableChanges } from "../../lib/realtime";
import { useCatalog, useSession } from "../../lib/session";
import { formatClass } from "../table/cell-format";
import { useTRPC } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import { useWeekStart } from "../../lib/week";
import { CellValueView } from "../fields/cell-value";
import { orderColumns, visibleColumns } from "../table/column-layout";
import { rowContext } from "../table/filter-values";
import { HiddenReadingNote } from "../table/hidden-reading";
import { NotReadSince } from "./figures-read";
import { READ_FIGURE } from "./read-again";
import { WidgetFaultNote } from "./widget-fault-note";
import { rowsLeftOut, WIDGET_ROWS, widgetFault } from "./widget-view";
import { NO_PEOPLE, peopleOf } from "../../lib/people";

/**
 * A view of a table on a dashboard: its first rows, with the fields the
 * view shows, in its order, under its filter and its sort, as the reader
 * may read them, and read again once the table's rows change. Each row
 * opens in its table, and so does the view.
 */
export function ViewWidget(props: {
  baseId: string;
  tableId: string;
  viewId: string;
  /** The widget's title, which names its table of rows. */
  title: string;
  /** What the reader chose for the whole dashboard, on this table. */
  filter: FilterGroup | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const errorText = useErrorText();
  const api = useTRPC();
  const catalog = useCatalog();
  const table = catalog.data
    ?.find((base) => base.id === props.baseId)
    ?.tables.find((item) => item.id === props.tableId);
  const views = useQuery(
    api.catalog.views.queryOptions({ tableId: props.tableId }),
  );
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const read = useQuery({
    ...api.rows.read.queryOptions({
      tableId: props.tableId,
      viewId: props.viewId,
      limit: WIDGET_ROWS,
      withGroups: "none",
      timeZone,
      ...(props.filter ? { filter: props.filter } : {}),
    }),
    ...READ_FIGURE,
    placeholderData: keepPreviousData,
  });
  // Its table's rows changed: the view's first rows are read again.
  useTableChanges(props.tableId, () => void read.refetch());
  const view = views.data?.views.find((item) => item.id === props.viewId);
  const columns = visibleColumns(
    orderColumns(table?.columns ?? [], view?.config.fieldOrder),
    view?.config.hiddenFields,
  );
  const people = read.data ? peopleOf(read.data.named) : NO_PEOPLE;
  const session = useSession();
  const weekStart = useWeekStart();
  const formatOf = cellFormatter(
    view?.config.format,
    rowContext(table?.columns ?? [], timeZone, session.data?.id, weekStart),
  );
  const open = {
    to: "/b/$baseId/t/$tableId/{-$viewId}",
    params: {
      baseId: props.baseId,
      tableId: props.tableId,
      viewId: props.viewId,
    },
  } as const;
  if (catalog.data && !table) {
    return (
      <p className="flex h-full items-center text-sm text-muted-foreground">
        {t`This table is no longer in the base.`}
      </p>
    );
  }
  if (views.isError && !views.data) {
    return (
      <div className="flex h-full flex-col items-start justify-center gap-2">
        <p className="text-sm text-danger">{errorText(views.error)}</p>
        <Button
          size="xs"
          variant="outline"
          disabled={views.isFetching}
          onClick={() => void views.refetch()}
        >
          {t`Try again`}
        </Button>
      </div>
    );
  }
  if (read.isLoading || !table || views.isLoading) {
    return (
      <Loading className="h-full">
        <SkeletonRows rows={4} columns={3} />
      </Loading>
    );
  }
  if (unreadable(read, answersLater)) {
    // The view is gone, or someone's own: the widget's own read answered
    // as if it were there, and the rows' read says so.
    const fault = widgetFault(reasonOf(read.error).code);
    if (fault) return <WidgetFaultNote fault={fault} />;
    return (
      <div className="flex h-full flex-col items-start justify-center gap-2">
        <p className="text-sm text-danger">{errorText(read.error)}</p>
        <Button
          size="xs"
          variant="outline"
          disabled={read.isFetching}
          onClick={() => void read.refetch()}
        >
          {t`Try again`}
        </Button>
      </div>
    );
  }
  const rows: readonly RowItem[] = read.data?.rows ?? [];
  const leftOut = rowsLeftOut(rows.length, read.data?.total);
  const shown = formatNumber(rows.length, locale);
  const total = formatNumber(read.data?.total ?? rows.length, locale);
  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-col gap-2",
        read.isPlaceholderData && "opacity-60",
      )}
      aria-busy={read.isPlaceholderData || undefined}
    >
      <HiddenReadingNote
        // Its rows are a plain list here, wherever the view places them.
        reading={
          read.data?.hiddenReading === "place"
            ? undefined
            : read.data?.hiddenReading
        }
        className="shrink-0 text-xs text-muted-foreground"
      />
      {rows.length === 0 ? (
        <p className="flex-1 text-sm text-muted-foreground">
          {props.filter
            ? t`No rows with these filters.`
            : t`No rows in this view.`}
        </p>
      ) : (
        <TableScroll label={props.title} both className="min-h-0 flex-1">
          <table className="w-full text-left text-xs" aria-label={props.title}>
            <thead className="sticky top-0 bg-card">
              <tr>
                {columns.map((column) => (
                  <th
                    key={column.name}
                    scope="col"
                    className="border-b border-rule px-2 py-1 font-medium whitespace-nowrap text-muted-foreground"
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-border">
                  {columns.map((column) => {
                    const value = row[column.name as keyof RowItem];
                    return (
                      <td
                        key={column.name}
                        className={cn(
                          "px-2 py-1",
                          formatClass(formatOf(row, column.name)),
                        )}
                      >
                        {column.isPrimary ? (
                          // The row's name opens it, in its table.
                          <Link
                            {...open}
                            search={{ row: row.id }}
                            className={textLink(
                              "block max-w-56 truncate py-0.5 font-medium",
                            )}
                          >
                            {shownText(value, column, locale, people) ||
                              `#${cellText(row.tableurdb_seq)}`}
                          </Link>
                        ) : (
                          // A table cell takes no width limit of its own:
                          // its content does, and is cut there.
                          <span className="flex max-w-56 min-w-0">
                            <CellValueView
                              value={value}
                              column={column}
                              locale={locale}
                              people={people}
                              inColumn={false}
                              oneLine
                            />
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
      <p className="flex shrink-0 items-center justify-between gap-3 text-xs text-muted-foreground">
        <span>
          {leftOut > 0
            ? t`The first ${shown} of ${total} rows`
            : plural(rows.length, { one: "# row", other: "# rows" })}
        </span>
        <Link {...open} className={textLink("py-1")}>
          {t`Open view`}
        </Link>
      </p>
      <NotReadSince read={read} />
    </div>
  );
}
