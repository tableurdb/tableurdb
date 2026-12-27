import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Plus } from "lucide-react";
import { useEffect, useRef } from "react";
import { useKeptPlace } from "../../lib/kept-places";
import { lineOfRow, rowFrom } from "../grid/group-layout";
import { useTable } from "../table/table-context";
import { CardOpener } from "./card-opener";
import { useRegroup } from "../grid/use-regroup";
import { useGroupWords } from "../grid/group-words";
import { GroupHeader, GroupLimit, useGroupedItems } from "./grouped-items";
import { StackFigures } from "./stack-figures";
import {
  CardFields,
  cardColumns,
  useRowTitle,
  useTitleFormat,
  VIEW_BODY,
  type ViewProps,
} from "./view-common";

const CARD_ESTIMATE = 96;
const HEADER_ESTIMATE = 36;

/**
 * A grid's rows as a list of cards, on a screen too narrow for its columns
 * (a phone): each card names its row by its primary field, shows the
 * view's next fields, and opens the record panel. A grouped view keeps
 * its headers, folded as on the grid, and the last card adds a row.
 */
export function RowCards(
  props: ViewProps & { groupBy: ReadonlyArray<{ column: string }> },
) {
  const { t } = useLingui();
  const table = useTable();
  const title = useRowTitle();
  const titleFormat = useTitleFormat();
  const fields = cardColumns({}, props.columns, []);
  const { rowAt } = props;
  const figures = props.figures?.groups;
  const words = useGroupWords(props.allColumns);
  const { items, levels, collapsed, toggle, readOn } = useGroupedItems(
    props,
    props.groupBy,
  );
  const regroup = useRegroup({
    levels,
    columns: props.allColumns,
    canEdit: props.canEdit,
    rowAt,
    ordered: props.onMoveRows !== undefined,
  });
  const add = (values: Record<string, unknown>) =>
    void props.onCreate(values).then((id) => {
      if (id) table.openRecord(id);
    });
  const scrollRef = useRef<HTMLDivElement>(null);
  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written; its manual memoization stays.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) =>
      items[index]?.type === "group" ? HEADER_ESTIMATE : CARD_ESTIMATE,
    overscan: 6,
  });
  const lines = virtualizer.getVirtualItems();
  // The rows in view are read as they come into view; a grouped view that
  // lays out its rows as they are read reads on once its end is in view.
  let firstRow: number | undefined;
  let lastRow: number | undefined;
  for (const line of lines) {
    const item = items[line.index];
    if (item?.type !== "row") continue;
    firstRow ??= item.index;
    lastRow = item.index;
  }
  const lastLine = lines.at(-1)?.index ?? 0;
  const endInView = lastLine >= items.length - 1 - (props.canAdd ? 1 : 0);
  const next = endInView ? readOn : undefined;
  const { ensure } = props;
  useEffect(() => {
    if (firstRow !== undefined && lastRow !== undefined) {
      ensure(firstRow, lastRow);
    }
    if (next !== undefined) ensure(next, next);
  }, [ensure, firstRow, lastRow, next]);

  useKeptPlace({
    at: props.placeOf,
    scroller: scrollRef,
    topLine: () =>
      rowFrom(
        items,
        virtualizer.getVirtualItemForOffset(scrollRef.current?.scrollTop ?? 0)
          ?.index ?? 0,
      ),
    goTo: (row) => {
      if (row > 0) {
        virtualizer.scrollToIndex(lineOfRow(items, row), { align: "start" });
      } else virtualizer.scrollToOffset(0);
      return true;
    },
  });

  return (
    <div
      ref={scrollRef}
      className={cn(VIEW_BODY, "overflow-y-auto")}
      role="list"
      aria-label={t`Rows`}
    >
      <div
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() + 12 }}
      >
        {lines.map((line) => {
          const item = items[line.index];
          if (!item) return null;
          const row = item.type === "row" ? rowAt(item.index) : undefined;
          const known =
            item.type === "group" && props.canAdd
              ? regroup.valuesIn(item.values)
              : null;
          return (
            <div
              key={line.key}
              data-index={line.index}
              ref={virtualizer.measureElement}
              role="listitem"
              className="absolute top-0 right-0 left-0 px-3 pt-3"
              style={{ transform: `translateY(${String(line.start)}px)` }}
            >
              {item.type === "group" ? (
                <>
                  <GroupHeader
                    group={item}
                    title={words.title(item)}
                    collapsed={collapsed.has(item.key)}
                    onToggle={() => toggle(item.key)}
                    onAdd={known ? () => add(known) : undefined}
                  />
                  {figures &&
                  (!figures.values || figures.values.has(item.key)) ? (
                    <div style={{ paddingLeft: item.depth * 16 }}>
                      <StackFigures
                        columns={props.columns}
                        asked={figures.asked}
                        values={figures.values?.get(item.key)}
                        read={figures.values !== undefined}
                        failed={figures.failed}
                      />
                    </div>
                  ) : null}
                </>
              ) : item.type === "limit" ? (
                <GroupLimit />
              ) : item.type === "add" ? (
                <button
                  type="button"
                  onClick={() => add({})}
                  className="flex min-h-12 w-full items-center justify-center gap-1 rounded-sm border border-dashed border-border text-sm text-muted-foreground hover:bg-muted"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  {t`Add a row`}
                </button>
              ) : row ? (
                <div
                  className={cn(
                    "relative flex w-full flex-col gap-1 rounded-sm border border-border bg-card p-3 hover:border-strong-border",
                    props.tintOf?.(row) && `row-tint-${props.tintOf(row)}`,
                  )}
                >
                  <CardOpener
                    twoLines
                    name={title(row)}
                    onOpen={() => table.openRecord(row.id)}
                    className={titleFormat(row)}
                  />
                  <CardFields row={row} columns={fields} />
                </div>
              ) : (
                <div
                  aria-hidden
                  className="flex min-h-20 flex-col gap-2 rounded-sm border border-border bg-card p-3"
                >
                  <span className="h-3 w-2/3 animate-pulse rounded-sm bg-muted" />
                  <span className="h-2.5 w-1/2 animate-pulse rounded-sm bg-muted" />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
