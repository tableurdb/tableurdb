import { Paperclip, Plus } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useRowDrag, useRowPlaceDrop } from "../../lib/drag";
import { formerPlace, type RowPlace } from "../../lib/row-place";
import { attachmentList } from "../../lib/format";
import { useKeptPlace } from "../../lib/kept-places";
import { useNarrowScreen } from "../../lib/narrow-screen";
import type { RowItem } from "../../lib/types";
import { groupedLines, plainLines } from "./gallery-lines";
import { useRegroup } from "../grid/use-regroup";
import { useGroupWords } from "../grid/group-words";
import { GroupHeader, GroupLimit, useGroupedItems } from "./grouped-items";
import { useTable } from "../table/table-context";
import { cn, DragHandle, Select } from "@tableurdb/ui";
import { CardOpener } from "./card-opener";
import { OPEN_CARD, useOpenRowInView } from "./open-row";
import {
  cardColumns,
  CardFields,
  CardFieldsPicker,
  ColumnPicker,
  TitlePicker,
  useRowTitle,
  useTitleFormat,
  VIEW_BODY,
  ViewChoices,
  type ViewProps,
} from "./view-common";
import { useLingui } from "@lingui/react/macro";
import { rowLets } from "../record/row-status-model";

/** The gallery's cards, as one list to move rows within. */
const GALLERY_LIST = "gallery";

/**
 * A card that can be moved by hand: dragged by its handle, and a place to
 * drop another, which lands before or after it (a rule at its side).
 */
function MovableCard(props: {
  rowId: string;
  index: number;
  label: string;
  /** Locked and signed rows stay where they are; others can come beside them. */
  draggable: boolean;
  onPlace:
    | ((rowId: string, place: RowPlace, from: number | undefined) => void)
    | undefined;
  /** Whether a card dropped on it lands beside it, or only in its group. */
  beside: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const slot = { list: GALLERY_LIST, index: props.index };
  const movable = props.onPlace !== undefined;
  const draggable = movable && props.draggable;
  const { dragProps, dragButtonProps, isDragging } = useRowDrag(
    props.rowId,
    props.label,
    draggable,
    slot,
  );
  const ref = useRef<HTMLDivElement>(null);
  const { dropProps, side } = useRowPlaceDrop(
    ref,
    { ...slot, rowId: props.rowId },
    (rowId, place, from) => props.onPlace?.(rowId, place, from),
    movable,
  );
  return (
    <div
      ref={ref}
      // A place to drop a card, reached with Tab while one is carried:
      // it takes the keyboard and says which card it is beside.
      {...(movable
        ? {
            ...dropProps,
            role: "group",
            "aria-label": props.label,
            tabIndex: -1,
          }
        : {})}
      className={cn(
        "relative flex min-w-0 flex-1 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
        isDragging && "opacity-50",
      )}
    >
      {side ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute",
            props.beside
              ? cn(
                  "top-0 bottom-0 w-0.5 rounded-full bg-primary",
                  side === "before" ? "-left-[9px]" : "-right-[9px]",
                )
              : "inset-0 z-lifted rounded-sm border-2 border-primary",
          )}
        />
      ) : null}
      {/* The handle sits in what it drags: a pointer on it carries the card. */}
      <div
        {...(draggable ? dragProps : {})}
        className="relative flex min-w-0 flex-1"
      >
        {props.children}
        {draggable ? (
          <DragHandle
            {...dragButtonProps}
            label={t`Move ${{ name: props.label }}`}
            className="absolute top-1.5 right-1 bg-card/80"
          />
        ) : null}
      </div>
    </div>
  );
}

const CARD_MIN = 240;
const CARD_GAP = 16;

/** How many cards a row takes in what shows them, its margins aside. */
function lanesIn(element: HTMLElement): number {
  const width = element.clientWidth - 32;
  return Math.max(1, Math.floor((width + CARD_GAP) / (CARD_MIN + CARD_GAP)));
}
const NO_LEVELS: never[] = [];

export function GalleryView(props: ViewProps) {
  const { t } = useLingui();
  const table = useTable();
  const narrow = useNarrowScreen();
  const titleName = props.config.titleColumn;
  const title = useRowTitle(titleName);
  const titleFormat = useTitleFormat(titleName);
  const attachments = props.allColumns.filter(
    (column) => column.fieldType === "attachment",
  );
  const cover = props.config.coverColumn;
  const exclude = cover ? [cover] : [];
  const fields = cardColumns(props.config, props.columns, exclude);
  const cardFields = props.config.cardFields;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [lanes, setLanes] = useState(1);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setLanes(lanesIn(element));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const groupBy = props.config.groupBy ?? NO_LEVELS;
  const grouped = groupBy.length > 0;
  // Every row of the view has its place; the card that adds one comes last.
  const { total, canAdd } = props;
  const words = useGroupWords(props.allColumns);
  const { items, levels, collapsed, toggle, readOn } = useGroupedItems(
    // Without groups, a line is worked out as it is drawn.
    grouped ? props : { ...props, total: 0 },
    groupBy,
  );
  const layout = useMemo(
    () =>
      grouped ? groupedLines(items, lanes) : plainLines(total, lanes, canAdd),
    [grouped, items, lanes, total, canAdd],
  );
  // Rows of cards, each measured once drawn: a card is as tall as its
  // fields make it, and the cards of a row share the tallest one's height,
  // as in a plain grid.
  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written; its manual memoization stays.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: layout.count,
    getScrollElement: () => scrollRef.current,
    estimateSize: (line) =>
      layout.at(line)?.type === "group" ? 32 : cover ? 280 : 140,
    getItemKey: layout.keyOf,
    overscan: 4,
    gap: CARD_GAP,
  });
  const lines = virtualizer.getVirtualItems();
  // The rows of the cards drawn are read as they come into view.
  const drawn = lines.flatMap((virtual) => {
    const line = layout.at(virtual.index);
    return line?.type === "cards" ? line.places : [];
  });
  const firstCard = drawn[0];
  const lastCard = drawn.at(-1);
  const endInView =
    (lines.at(-1)?.index ?? 0) >= layout.count - 1 - (canAdd ? 1 : 0);
  const next = endInView ? readOn : undefined;
  const { ensure } = props;
  useEffect(() => {
    if (firstCard !== undefined && lastCard !== undefined) {
      ensure(firstCard, lastCard);
    }
    if (next !== undefined) ensure(next, next);
  }, [ensure, firstCard, lastCard, next]);
  useKeptPlace({
    at: props.placeOf,
    scroller: scrollRef,
    topLine: () =>
      layout.rowFrom(
        virtualizer.getVirtualItemForOffset(scrollRef.current?.scrollTop ?? 0)
          ?.index ?? 0,
      ),
    goTo: (card) => {
      // The first drawing has not measured how many cards a row takes.
      if (scrollRef.current && lanesIn(scrollRef.current) !== lanes) {
        return false;
      }
      const line = card > 0 ? layout.lineOf(card) : 0;
      if (line > 0) virtualizer.scrollToIndex(line, { align: "start" });
      else virtualizer.scrollToOffset(0);
      return true;
    },
  });
  useOpenRowInView(props.indexOfRow, (place) => {
    virtualizer.scrollToIndex(layout.lineOf(place), { align: "auto" });
  });
  const regroup = useRegroup({
    levels,
    columns: props.allColumns,
    canEdit: props.canEdit,
    rowAt: props.rowAt,
    ordered: props.onMoveRows !== undefined,
  });
  const onMoveRows = props.canEdit ? props.onMoveRows : undefined;
  const placeAmong = onMoveRows
    ? (rowId: string, to: RowPlace, from: number | undefined) => {
        void onMoveRows([rowId], to, formerPlace(from, props.rowAt));
      }
    : undefined;
  // Among groups, a card carried to another group takes its values.
  const groupedPlace = regroup.canTake ? regroup.drop : undefined;
  const place = grouped ? groupedPlace : placeAmong;
  const add = (values: Record<string, unknown>) =>
    void props.onCreate(values).then((id) => id && table.openRecord(id));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-4 border-b border-border px-4 py-1.5 empty:hidden">
        <ViewChoices>
          <TitlePicker
            label={t`Card title`}
            value={titleName}
            columns={props.columns}
            onPatch={props.onPatch}
          />
          {attachments.length > 0 ? (
            <ColumnPicker
              label={t`Cover`}
              value={cover}
              columns={attachments}
              allowNone
              onChange={(value) => props.onPatch({ coverColumn: value })}
            />
          ) : null}
          {cover ? (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              {t`Fit`}
              <Select
                className="h-7 w-28 text-xs"
                value={
                  props.config.coverFit === "contain" ? "contain" : "cover"
                }
                onChange={(event) =>
                  props.onPatch({
                    coverFit:
                      event.target.value === "contain" ? "contain" : "cover",
                  })
                }
              >
                <option value="cover">
                  {t({
                    message: "Fill",
                    context: "how a picture fits its card",
                  })}
                </option>
                <option value="contain">{t`Contain`}</option>
              </Select>
            </label>
          ) : null}
          <CardFieldsPicker
            columns={props.columns}
            exclude={exclude}
            value={cardFields}
            onChange={(next) => props.onPatch({ cardFields: next })}
          />
        </ViewChoices>
      </div>
      <div ref={scrollRef} className={cn(VIEW_BODY, "overflow-y-auto p-4")}>
        <div
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {/* The lines drawn share one grid, each card a cell of it: a
              card keeps its place in the page when the lines are cut
              otherwise (the row's panel opening beside them), and with
              it the keyboard, its picture, and a drag under way. */}
          <div
            className="absolute top-0 left-0 grid w-full gap-4"
            style={{
              transform: `translateY(${String(lines[0]?.start ?? 0)}px)`,
              gridTemplateColumns: `repeat(${String(lanes)}, minmax(0, 1fr))`,
            }}
          >
            {lines.flatMap((virtual) => {
              const line = layout.at(virtual.index);
              if (!line) return [];
              if (line.type !== "cards") {
                const group = line.type === "group" ? line.group : undefined;
                const known =
                  group && canAdd ? regroup.valuesIn(group.values) : null;
                return [
                  <div
                    key={
                      line.type === "group"
                        ? `group-${line.group.key}`
                        : "limit"
                    }
                    data-index={virtual.index}
                    ref={virtualizer.measureElement}
                    className="col-span-full"
                  >
                    {group ? (
                      <GroupHeader
                        group={group}
                        title={words.title(group)}
                        collapsed={collapsed.has(group.key)}
                        onToggle={() => toggle(group.key)}
                        onAdd={known ? () => add(known) : undefined}
                        onTake={
                          regroup.canTake
                            ? (rowId) => regroup.take(rowId, group.values)
                            : undefined
                        }
                      />
                    ) : (
                      <GroupLimit />
                    )}
                  </div>,
                ];
              }
              // A line is as tall as its first cell, which the grid
              // stretches to the tallest card of the line. That one starts
              // it: the cards of a group may not fill the line above.
              const cellAt = (at: number) => ({
                "data-index": virtual.index,
                ref: at === 0 ? virtualizer.measureElement : undefined,
                className: cn("flex min-w-0", at === 0 && "col-start-1"),
              });
              const cards = line.places.map((index, at) => {
                const cell = cellAt(at);
                const row = props.rowAt(index);
                if (row === undefined) {
                  return (
                    <div key={`waiting-${String(index)}`} {...cell} aria-hidden>
                      <div className="flex min-h-32 flex-1 flex-col gap-2 rounded-sm border border-border p-3">
                        <span className="h-3 w-2/3 animate-pulse rounded-sm bg-muted" />
                        <span className="h-2.5 w-1/2 animate-pulse rounded-sm bg-muted" />
                      </div>
                    </div>
                  );
                }
                const files = attachmentList(
                  cover ? row[cover as keyof RowItem] : undefined,
                );
                const image = files.find((file) => file.thumb);
                const tint = props.tintOf?.(row);
                const locked = !rowLets(row, table.states, { fields: [] });
                const current = table.openRowId === row.id;
                return (
                  <div key={row.id} {...cell}>
                    <MovableCard
                      rowId={row.id}
                      index={index}
                      label={title(row)}
                      draggable={!locked}
                      onPlace={place}
                      beside={onMoveRows !== undefined}
                    >
                      <div
                        className={cn(
                          "relative flex w-full flex-col overflow-hidden rounded-sm border border-border bg-card hover:border-strong-border",
                          tint && `row-tint-${tint}`,
                          current && OPEN_CARD,
                        )}
                      >
                        {cover ? (
                          <div className="flex h-36 shrink-0 items-center justify-center overflow-hidden bg-muted text-muted-foreground">
                            {image ? (
                              <img
                                src={`/api/attachments/${image.key}/thumb`}
                                alt={image.filename}
                                loading="lazy"
                                className={
                                  props.config.coverFit === "contain"
                                    ? "h-full w-full object-contain"
                                    : "h-full w-full object-cover"
                                }
                              />
                            ) : (
                              <>
                                <Paperclip className="h-4 w-4" aria-hidden />
                                {files.length > 0 ? (
                                  <span className="ml-1 text-xs">
                                    {files.length}
                                  </span>
                                ) : null}
                              </>
                            )}
                          </div>
                        ) : null}
                        <div className="p-3">
                          <CardOpener
                            twoLines={narrow}
                            current={current}
                            name={title(row)}
                            onOpen={() => table.openRecord(row.id)}
                            // Clear of the handle at the card's corner.
                            className={cn("pr-5", titleFormat(row))}
                          />
                          <CardFields row={row} columns={fields} />
                        </div>
                      </div>
                    </MovableCard>
                  </div>
                );
              });
              if (!line.adds) return cards;
              return [
                ...cards,
                <div key="add" {...cellAt(cards.length)}>
                  <button
                    type="button"
                    onClick={() => add({})}
                    className="flex min-h-32 flex-1 items-center justify-center gap-1 rounded-sm border border-dashed border-border text-sm text-muted-foreground hover:bg-muted"
                  >
                    <Plus className="h-4 w-4" aria-hidden />
                    {t`Add a card`}
                  </button>
                </div>,
              ];
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
