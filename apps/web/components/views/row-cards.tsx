import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Plus } from "lucide-react";
import { useCallback, useMemo, useRef } from "react";
import { observeDown, useEndKeys } from "../../lib/scrolled-down";
import { useKeptPlace } from "../../lib/kept-places";
import { lineOfRow, rowFrom } from "../grid/group-layout";
import { rowKeys } from "../grid/row-keys";
import { useTable } from "../table/table-context";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { useCardChanges } from "./card-changes";
import { cardColumns } from "./card-fields";
import { CardMenu } from "./card-menu";
import { CardOpener } from "./card-opener";
import { useRegroup } from "../grid/use-regroup";
import { useGroupWords } from "../grid/group-words";
import { useRowsInView } from "../grid/rows-in-view";
import { GroupHeader, GroupLimit, useGroupedItems } from "./grouped-items";
import { LIST_FOCUS, useCardLeft } from "./keyboard-left";
import { StackFigures } from "./stack-figures";
import {
  CardFields,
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
  const title = useRowTitle();
  const titleFormat = useTitleFormat();
  const fields = cardColumns({}, props.columns, []);
  const { rowAt } = props;
  const figures = props.figures?.groups;
  const words = useGroupWords(props.allColumns);
  const { items, levels, collapsed, toggle, readOn } = useGroupedItems(
    props,
    props.groupBy,
    props.placeOf?.view,
  );
  const regroup = useRegroup({
    levels,
    columns: props.allColumns,
    canEdit: props.canEdit,
    ordered: props.onMoveRows !== undefined,
  });
  const add = (values: Record<string, unknown>) => void props.onCreate(values);
  const scrollRef = useRef<HTMLDivElement>(null);
  // A line is its row's, and its height with it, wherever the row goes: what is
  // being changed on a card stays when another leaves. `rowAt` reads what
  // `rows` tells of.
  const { rows, indexOfRow } = props;
  const rowKey = useMemo(() => rowKeys(rows, indexOfRow), [rows, indexOfRow]);
  const keyOf = useCallback(
    (index: number) => {
      const item = items[index];
      if (item?.type === "group") return `group-${item.key}`;
      if (item?.type !== "row") return item?.type ?? index;
      const row = rows.length > 0 ? rowAt(item.index) : undefined;
      return row ? rowKey(row, item.index) : `waiting-${String(item.index)}`;
    },
    [items, rows, rowAt, rowKey],
  );
  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written; its manual memoization stays.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) =>
      items[index]?.type === "group" ? HEADER_ESTIMATE : CARD_ESTIMATE,
    getItemKey: keyOf,
    observeElementOffset: observeDown,
    overscan: 6,
  });
  const lines = virtualizer.getVirtualItems();
  // The rows in view are read as they come into view; a grouped view that
  // lays out its rows as they are read reads on once its end is in view.
  const places = lines.flatMap((line) => {
    const item = items[line.index];
    return item?.type === "row" ? [item.index] : [];
  });
  const onEnds = useEndKeys(
    virtualizer,
    places.every((place) => rowAt(place)),
  );
  const lastLine = lines.at(-1)?.index ?? 0;
  const endInView = lastLine >= items.length - 1 - (props.canAdd ? 1 : 0);
  useRowsInView(props.ensure, places, endInView ? readOn : undefined);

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
  const leaves = useCardLeft(
    scrollRef,
    (rowId) => indexOfRow?.(rowId),
    () => scrollRef.current?.querySelector("button"),
  );

  return (
    <div
      ref={scrollRef}
      tabIndex={-1}
      onKeyDown={onEnds}
      className={cn(VIEW_BODY, LIST_FOCUS, "overflow-y-auto")}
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
                <RowCard
                  row={row}
                  name={title(row)}
                  nameFormat={titleFormat(row)}
                  fields={fields}
                  mayChange={props.canEdit}
                  onAsk={() => leaves(row.id)}
                  tint={props.tintOf?.(row)}
                />
              ) : (
                <div
                  aria-hidden
                  className="flex min-h-21 flex-col gap-2 rounded-sm border border-border bg-card p-3"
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

function RowCard({
  row,
  name,
  nameFormat,
  fields,
  mayChange,
  onAsk,
  tint,
}: {
  row: RowItem;
  name: string;
  nameFormat: string | undefined;
  fields: readonly CatalogColumn[];
  /** Whether the fields it shows may be changed on it. */
  mayChange: boolean;
  /** One of them is about to be changed. */
  onAsk: () => void;
  tint: string | undefined;
}) {
  const table = useTable();
  const changes = useCardChanges(row, fields, mayChange, onAsk);
  const menu = changes.columns.length > 0;
  return (
    <div
      data-card={row.id}
      className={cn(
        "group/card relative flex w-full flex-col gap-1 rounded-sm border border-border bg-card p-3 hover:border-strong-border",
        tint && `row-tint-${tint}`,
      )}
    >
      <CardOpener
        twoLines
        name={name}
        onOpen={() => table.openRecord(row.id)}
        className={cn(menu && "pr-7", nameFormat)}
      />
      <CardFields row={row} columns={fields} changes={changes} />
      {menu ? (
        <CardMenu
          name={name}
          changes={changes.columns}
          onChange={changes.fromMenu}
          className="top-2.5 right-1.5"
        />
      ) : null}
      {changes.editor}
    </div>
  );
}
